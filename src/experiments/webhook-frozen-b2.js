import { mkdir, open, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { StrategyBank } from '../bank/index.js'
import { canonicalJson } from '../contracts/bank.js'
import { advanceFeedback, readFeedback } from '../feedback/index.js'
import { armId, hash } from '../selector/contracts.js'
import { seededIndex } from '../selector/index.js'
import { validateDag } from '../execution/contracts.js'
import { runAdaptiveAttempt } from '../orchestration/index.js'
import { runDirectAttempt } from './direct-attempt.js'
import { prepareScenarioJob } from './scenario-study.js'
import { createScenarioRuntime } from './scenario-runtime.js'
import { routeIdentity } from './skill-search.js'

const PROTOCOL='webhook-frozen-b2-v1'
const MODES=['random','fixed','cheapest','historical-best','contextual-bandit','metaaco-without-bank','metaaco-with-bank',
  'structural-only','calibrated-with-bank','updated-with-bank','direct-flash','direct-pro']
const SEEDS=[7,11,19,23,31]
const same=(a,b)=>canonicalJson(a)===canonicalJson(b)
const memberKey=({mode,seed})=>mode+'/'+seed

export function validateWebhookFrozenB2(task, preview) {
  const {artifactHash,...payload}=preview??{}
  if(preview?.schemaVersion!==1||preview.protocol!==PROTOCOL||preview.paidCalls!==0||artifactHash!==hash(payload)
    ||preview.taskId!==task.request.taskId||task.request.taskId!=='webhook-retry-v3-frozen-b2-eval-v1'
    ||!same(preview.taskHashes,task.hashes)||!same(preview.modes,MODES)||!same(preview.seeds,SEEDS)||preview.repeats!==3){
    throw Error('Invalid frozen B2 artifact or scope')
  }
  const job=prepareScenarioJob(task)
  const prices=Object.fromEntries(Object.entries(job.prices).map(([model,quote])=>[model,quote.pricing]))
  const selected=new Map(preview.choices.map(row=>[memberKey(row),row]))
  const expected=MODES.flatMap(mode=>SEEDS.map(seed=>memberKey({mode,seed})))
  if(selected.size!==expected.length||preview.choices.length!==expected.length||expected.some(key=>!selected.has(key)))throw Error('Invalid frozen baseline cells')
  const members=new Set(),ids=new Set()
  const groups=preview.executions.map(group=>{
    const signature=group.signature,direct=signature.kind==='direct-acceptance'
    const routeId='b2-'+group.executionHash.slice(0,24)
    if(ids.has(routeId)||group.executionHash!==hash(signature)||!['direct-acceptance','dag-full-tdd'].includes(signature.kind)
      ||!same(signature.taskHashes,task.hashes)||!same(signature.resources,job.resources)
      ||!same(signature.limits,job.limits)||!same(signature.pricing,prices)){
      throw Error('Invalid B2 execution signature')
    }
    ids.add(routeId)
    const plan=validateDag({version:3,execution:'dag',name:direct?'scenario-'+group.members[0].mode:'skill-search',
      description:direct?'Task-aware scenario workflow':'Workflow assembled by MetaACO',resources:signature.resources,tasks:signature.tasks})
    if(!same(JSON.parse(routeIdentity(plan)),group.route)||group.plannedNodes!==plan.tasks.length
      ||plan.tasks.some(t=>!t.model||!job.policy.allowedModels.includes(t.model.provider+'/'+t.model.model)))throw Error('Invalid B2 route')
    const refactor=plan.tasks.find(t=>t.id==='refactor')
    if(direct?plan.tasks.length!==1||signature.greenTaskId!==plan.tasks[0].id||signature.refactorTaskId!==null
      :signature.refactorTaskId!=='refactor'||!refactor?.dependsOn.includes(signature.greenTaskId))throw Error('Invalid B2 evaluation binding')
    const expectedCost=plan.tasks.reduce((sum,t)=>sum+job.forecasts[t.model.model].costMicrounits,0)
    if(group.fixedForecastCostMicrounits!==expectedCost||!Number.isFinite(group.fixedForecastMakespanMs)||group.fixedForecastMakespanMs<=0)throw Error('Invalid B2 fixed estimates')
    if(!group.members.length)throw Error('Empty B2 execution group')
    for(const member of group.members){
      const key=memberKey(member),choice=selected.get(key)
      if(members.has(key)||!choice||choice.executionHash!==group.executionHash||!same(choice.route,group.route)
        ||!same(choice.dispatchOrder,plan.tasks.map(t=>t.id))||member.mode.startsWith('direct-')!==direct)throw Error('B2 baseline mapping differs from frozen choice')
      members.add(key)
    }
    return {executionHash:group.executionHash,routeId,direct,plan,members:group.members,greenTaskId:signature.greenTaskId,
      refactorTaskId:signature.refactorTaskId,costMicrounits:expectedCost,wallTimeMs:group.fixedForecastMakespanMs}
  })
  if(members.size!==expected.length||preview.maximumAttempts!==groups.length*preview.repeats
    ||preview.maximumPotentialCalls!==groups.reduce((n,g)=>n+g.plan.tasks.length*preview.repeats,0)
    ||preview.fixedForecastCostMicrounits!==groups.reduce((n,g)=>n+g.costMicrounits*preview.repeats,0))throw Error('B2 frozen execution counts differ')
  return {job,groups}
}

function completeSum(rows,key){
  return rows.length&&rows.every(r=>Number.isFinite(r[key]))?rows.reduce((n,r)=>n+r[key],0):null
}

/** One row per executed action. Members are a policy mapping, never independent repeats. */
export function summarizeWebhookFrozenB2(preview,rows){
  return {independentExecutions:rows.length,plannedExecutions:preview.maximumAttempts,groups:preview.executions.map(group=>{
    const observed=rows.filter(r=>r.executionHash===group.executionHash).sort((a,b)=>a.repeat-b.repeat)
    const direct=group.signature.kind==='direct-acceptance'
    const success=row=>direct?row.acceptancePassed:row.verifiedSuccess
    const first=observed.findIndex(success),until=first<0?observed:observed.slice(0,first+1)
    return {executionHash:group.executionHash,members:group.members,primaryMetric:direct?'acceptance':'full-tdd',
      observedAttempts:observed.length,primarySuccesses:observed.filter(success).length,
      fullSuccesses:observed.filter(r=>r.verifiedSuccess).length,acceptancePassed:observed.filter(r=>r.acceptancePassed).length,
      firstSuccessAttempt:first<0?null:observed[first].repeat+1,censored:first<0,
      costToFirstOrCensorMicrounits:completeSum(until,'costMicrounits'),
      timeToFirstOrCensorMs:completeSum(until,'totalWallTimeMs'),
      totalCostMicrounits:completeSum(observed,'costMicrounits'),
      knownCostMicrounits:observed.reduce((n,r)=>n+r.knownCostMicrounits,0),
      modelCalls:observed.reduce((n,r)=>n+r.modelCalls,0)}
  })}
}

export async function runWebhookFrozenB2({task,preview,out,budgetMicrounits,evaluationDockerImage,
  key,fetchImpl,createRuntime,allowLlm=false,signal,provenance={}}){
  if(allowLlm!==true)throw Error('Explicit allowLlm: true required')
  signal?.throwIfAborted()
  if(!isAbsolute(out)||!Number.isSafeInteger(budgetMicrounits)||budgetMicrounits<=0)throw Error('Invalid frozen B2 output or budget')
  task=structuredClone(task);preview=structuredClone(preview)
  const {job,groups}=validateWebhookFrozenB2(task,preview)
  const policy={...job.policy,revision:PROTOCOL,maxCostMicrounits:budgetMicrounits}
  const reserveFloor=2*job.prices['deepseek-v4-pro'].upperBoundMicrounits
  const frozenHash=preview.artifactHash
  const config={schemaVersion:1,protocol:PROTOCOL,task,preview,budgetMicrounits,reserveFloor,evaluationDockerImage:evaluationDockerImage??null,provenance}
  await mkdir(out,{mode:0o700})
  await writeFile(join(out,'manifest.json'),JSON.stringify({...config,configHash:hash(config),startedAt:new Date().toISOString()},null,2),{flag:'wx',mode:0o600})
  const bank=new StrategyBank({dataDir:join(out,'bank')}),journal=await open(join(out,'journal.jsonl'),'wx',0o600)
  const seriesBudget={budgetId:'series/'+PROTOCOL,currency:policy.currency,limitMicrounits:budgetMicrounits}
  bank.createBudget(seriesBudget)
  const log=async data=>{await journal.writeFile(JSON.stringify(data)+'\n');await journal.sync()}
  const rows=[]
  let reason=null
  const checkpoint=async()=>writeFile(join(out,'summary.json'),JSON.stringify({schemaVersion:1,finished:rows.length===preview.maximumAttempts,
    stopReason:reason,rows,budget:bank.getBudget(seriesBudget.budgetId),metrics:summarizeWebhookFrozenB2(preview,rows)},null,2),{mode:0o600})
  try{
    for(const group of groups){
      group.request={...task.request,taskId:task.request.taskId+'-'+group.routeId}
      group.feedback=advanceFeedback(bank,{manifest:{schemaVersion:1,experimentId:PROTOCOL+'/'+group.routeId,mode:'frozen',
        splits:{train:[],validation:[],test:[group.request.taskId]}},policy,cutoff:'2000-01-01T00:00:00.000Z'})
      await log({type:'frozen-group',executionHash:group.executionHash,members:group.members,feedback:group.feedback})
    }
    await checkpoint()
    outer:for(let repeat=0;repeat<preview.repeats;repeat++){
      const order=[...groups]
      for(let i=order.length-1;i>0;i--){
        const j=seededIndex(SEEDS[0],'b2/'+repeat+'/'+i,i+1)
        ;[order[i],order[j]]=[order[j],order[i]]
      }
      for(const group of order){
        signal?.throwIfAborted()
        const ledger=bank.getBudget(seriesBudget.budgetId)
        if(ledger.heldMicrounits||ledger.violated||ledger.remainingMicrounits<reserveFloor){reason='Conservative series reserve/hold stop';break outer}
        if(preview.artifactHash!==frozenHash)throw Error('Frozen B2 plan changed')
        const attemptId=group.routeId+'-r'+repeat
        const selection={schemaVersion:1,protocol:PROTOCOL,frozenHash,executionHash:group.executionHash,members:group.members,repeat}
        await log({type:'start',attemptId,executionHash:group.executionHash,repeat})
        const started=performance.now()
        const runtime=args=>createRuntime?createRuntime({...args,task,job,group,repeat,bank}):createScenarioRuntime({...args,scenario:task,
          componentIds:job.componentIds,limits:job.limits,key,fetchImpl,bank})
        const route={id:group.routeId,plan:group.plan,wallTimeMs:group.wallTimeMs,costMicrounits:group.costMicrounits}
        let result
        if(group.direct){
          result=await runDirectAttempt({bank,attemptId,task:{...task,request:group.request},route,policy,seriesBudget,
            evaluationDockerImage,createRuntime:runtime,allowLlm:true,signal,selection})
        }else{
          const strategy=bank.register({schemaVersion:1,strategyId:group.routeId,version:1,provenance:{source:PROTOCOL},
            workflow:{name:group.routeId,description:'Frozen Webhook action',stages:[{title:'Code',agents:[{id:'coder',prompt:'Implement'}]}]}})
          const candidate={schemaVersion:1,strategy,route:{models:[...new Set(group.plan.tasks.map(t=>t.model.provider+'/'+t.model.model))],
            tools:[],maxConcurrency:group.plan.resources.agentSlots,tdd:true},taskTypes:[],
            estimates:{wallTimeMs:group.wallTimeMs,costMicrounits:group.costMicrounits,quality:null,currency:policy.currency,source:'Pinned B2 fixed route estimate'}}
          result=await runAdaptiveAttempt({bank,attemptId,request:group.request,baseSnapshot:task.baseSnapshot,
            feedback:group.feedback,candidates:[candidate],bindings:[{schemaVersion:1,armId:armId(candidate),plan:group.plan,
              greenTaskId:group.greenTaskId,refactorTaskId:group.refactorTaskId}],templateSelection:selection,
            componentTaskIds:group.plan.tasks.filter(t=>t.id.startsWith('implement-')).map(t=>t.id),
            guardedCallsOnly:true,seriesBudget,evaluationDockerImage,createRuntime:runtime,allowLlm:true,signal})
        }
        const attempt=result.attempt,evaluation=attempt.evaluation
        const acceptancePassed=['succeeded','inconclusive'].includes(attempt.state)&&evaluation?.provenance?.source==='independent-node-evaluator'&&evaluation.correctness==='passed'
        const verifiedSuccess=acceptancePassed&&attempt.state==='succeeded'&&evaluation.status==='success'&&evaluation.tddCompliance==='passed'
        const cost=attempt.outcome?.calculated?.costs.find(c=>c.currency===policy.currency)
        const row={attemptId,repeat,executionHash:group.executionHash,direct:group.direct,state:attempt.state,
          acceptancePassed,verifiedSuccess,correctness:evaluation?.correctness??null,tddCompliance:evaluation?.tddCompliance??null,
          totalWallTimeMs:performance.now()-started,costMicrounits:cost?.microunits??null,knownCostMicrounits:cost?.knownMicrounits??0,
          modelCalls:attempt.outcome?.measured?.observedCallCount??0}
        rows.push(row)
        await log({type:'result',row});await checkpoint()
        if(result.feedbackError||(!group.direct&&!same(result.feedback,group.feedback))
          ||readFeedback(bank,group.feedback).snapshot.records.length)throw Error('B2 frozen history contaminated')
        const events=JSON.stringify(bank.getEvents(attemptId).filter(e=>['dag-finish-v1','orchestration-error-v1','direct-error-v1'].includes(e.kind)))
        if((['inconclusive','interrupted','cancelled'].includes(attempt.state)&&!(group.direct&&acceptancePassed))
          ||!attempt.outcome?.measured?.coverageComplete
          ||/DeepSeek HTTP (401|402|403|429)|Baseline regression gate|Expected RED gate|spawn.*ENOENT|Cannot connect to the Docker daemon/.test(events)){
          throw Error('B2 infrastructure/accounting failure; series stopped')
        }
      }
    }
    await checkpoint();await log({type:'completed',count:rows.length,reason})
    return {rows,budget:bank.getBudget(seriesBudget.budgetId),metrics:summarizeWebhookFrozenB2(preview,rows),stopReason:reason}
  }catch(error){reason=error.message;await checkpoint();await log({type:'stopped',reason});throw error}
  finally{
    try{await writeFile(join(out,'bank-export.jsonl'),bank.exportJsonl(),{flag:'wx',mode:0o600})}
    finally{try{await journal.close()}finally{bank.close()}}
  }
}
