import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {analyzeTask} from '../analyzer/index.js'
import {promisify} from 'node:util'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {StrategyBank} from '../bank/index.js'
import {advanceFeedback} from '../feedback/index.js'
import {armId,hash} from '../selector/contracts.js'
import {runAdaptiveAttempt} from '../orchestration/index.js'
import {runDirectAttempt} from './direct-attempt.js'
import {validateDag} from '../execution/contracts.js'
import {validateSnapshot,validateSpec} from '../evaluation/runner.js'
import {createDeepSeekAdapter} from '../adapters/harness/deepseek.js'
import {responseContractFor} from './scenario-response.js'
import {calculateCost} from '../metrics/pricing.js'
import {skillDescriptor,createScenarioRuntime} from './scenario-runtime.js'
import {applyNodeForecastPolicy} from './node-forecast-policy.js'

export const SCENARIO_METHODS=['direct-flash','direct-pro','fixed','components','metaaco']
export const STRUCTURAL_INIT_ONLY = 'structural-init-only-v1'
export const SCENARIO_LIMITS={maxTokens:8192,totalOutputTokens:32768,maxInputBytes:262144,requestTimeoutMs:120000}
const models=['deepseek-flash','deepseek-v4-pro']

export function prepareScenarioJob(scenario,{method='metaaco',seed=7}={}) {
  if(!SCENARIO_METHODS.includes(method)||!Number.isInteger(seed)||seed<0||seed>0xffffffff)throw Error('Invalid scenario method or seed')
  validateSnapshot(scenario.baseSnapshot);validateSpec(scenario.request.testSpec)
  const jobVersion=responseContractFor(scenario)?3:2
  const limits={...SCENARIO_LIMITS},componentIds=['a','b','c']
  const {quote}=createDeepSeekAdapter({key:'offline-quote-only',...limits})
  const prices=Object.fromEntries(models.map(model=>[model,quote({provider:'deepseek',model,system:'Pinned scenario request'})]))
  const inputTokenPrior=Buffer.byteLength(scenario.request.description)+1024
  const forecasts=Object.fromEntries(models.map(model=>[model,{
    inputTokens:inputTokenPrior,outputTokens:4096,
    costMicrounits:calculateCost({inputTokens:inputTokenPrior,cacheReadTokens:0,outputTokens:4096},prices[model].pricing).microunits,
    source:'Uncalibrated byte-length-plus-1024 input prior and 4096 output prior; not a guaranteed bound',
  }]))
  const resources={agentSlots:2,timeoutMs:300000,maxArtifactBytes:65536,maxInputBytes:limits.maxInputBytes}
  const instruction=(skill,componentId)=>skillDescriptor(skill,componentId)
  const skills={}
  for(const skill of ['implement','refactor','design','integrate','analyze','review','write-tests',...componentIds.map(id=>'implement-'+id)]){
    skills[skill]=models.map(model=>({model:{provider:'deepseek',model},prompt:instruction(skill.startsWith('implement-')?'component':skill,skill.startsWith('implement-')?skill.slice(10):null),
      seconds:10,costMicrounits:forecasts[model].costMicrounits}))
  }
  const policy={schemaVersion:1,revision:`scenario-v${jobVersion}`,alpha:0,lambda:1,weights:{quality:1,time:0,cost:0},
    normalization:{wallTimeMs:300000,costMicrounits:1000000},currency:'USD',allowedModels:models.map(model=>'deepseek/'+model),
    allowedTools:[],maxConcurrency:2,maxWallTimeMs:300000,maxCostMicrounits:9*prices[models[1]].upperBoundMicrounits,minQuality:null}
  return {schemaVersion:jobVersion,scenario:structuredClone(scenario),method,seed,limits,componentIds,resources,skills,policy,prices,forecasts,
    history:'empty; no stock observations',forecastSource:'uncalibrated equal 10-second duration and explicit input/output token priors; tariff bounds separate'}
}

// Pin the exact per-node forecast inputs before dispatch, including skipped
// availability filtering. All fields here are forecasts, pinned before execution.
function pinNodeForecasts(job, plan, skills, selection, applied = null, nodeForecastPolicy = null) {
  const nodes = plan.tasks.map(task => {
    const matching = skills[task.id]?.filter(route => route.model.provider === task.model.provider
      && route.model.model === task.model.model && route.prompt === task.prompt) ?? []
    const choice = selection?.choices[task.id]
    const route = choice ? skills[task.id][Number(choice.split('/').at(-1))] : matching.length === 1 ? matching[0] : null
    let descriptor = null
    try { descriptor = JSON.parse(task.prompt) } catch { /* Older custom prompts may have no descriptor. */ }
    const prior = job.forecasts?.[task.model.model]
    const forecast = applied && choice ? applied.forecasts[task.id][Number(choice.split('/').at(-1))] : null
    return {
      nodeId: task.id, role: typeof descriptor?.skill === 'string' ? descriptor.skill : task.id,
      promptContract: typeof descriptor?.kind === 'string' ? descriptor.kind : null,
      promptDescriptorSha256: createHash('sha256').update(task.prompt).digest('hex'),
      model: task.model, modelRevision: job.prices[task.model.model]?.pricing?.modelRevision ?? null,
      tariffHash: job.prices[task.model.model]?.pricing ? hash(job.prices[task.model.model].pricing) : null,
      parentCount: task.dependsOn.length, estimatedParentBytes: null,
      estimatedParentBytesReason: 'Parent artifacts have not been generated',
      durationSeconds: route?.seconds ?? null, costMicrounits: route?.costMicrounits ?? null,
      tokenPrior: prior ? { inputTokens: prior.inputTokens ?? null, outputTokens: prior.outputTokens ?? null } : null,
      reason: route ? null : 'no-unique-catalog-forecast',
      ...(forecast ? { fixedDurationSeconds: forecast.fixedDurationSeconds, fixedCostMicrounits: forecast.fixedCostMicrounits,
        calibrationCount: forecast.calibrationCount, adaptiveObservationCount: forecast.adaptiveObservationCount,
        priorSources: forecast.priorSources, forecastReason: forecast.forecastReason } : {}),
    }
  })
  const analysis = analyzeTask(job.scenario.request)
  return { schemaVersion: 1, scenarioJobVersion: job.schemaVersion, source: applied ? nodeForecastPolicy.protocol : job.forecastSource ?? null,
    taskContext: { classification: analysis.classification, stack: analysis.stack, descriptionBytes: Buffer.byteLength(job.scenario.request.description),
      sourceBytes: Object.values(job.scenario.baseSnapshot.files).reduce((n, content) => n + Buffer.byteLength(content), 0) },
    nodes }
}

export async function planScenarioJob(job,{signal,training=null,nodeForecastPolicy=null,searchMode=null}={}) {
  if(job.scenario.responseContract?.schemaVersion===3&&nodeForecastPolicy)throw Error('Strict wire requires separate compatible calibration')

  if(searchMode!==null){
    if(searchMode!==STRUCTURAL_INIT_ONLY)throw Error('Unknown scenario search mode')
    if(job.method!=='metaaco'||job.schemaVersion<2||training?.exploreTraining||training?.warmStartChoices?.length){
      throw Error('Structural-only control requires a MetaACO job without exploration or memory seeds')
    }
  }
  if(nodeForecastPolicy)nodeForecastPolicy=structuredClone(nodeForecastPolicy)
  const unavailableModels=job.schemaVersion>=2&&job.policy.maxCostMicrounits!==null
    ? models.filter(model=>job.prices[model].upperBoundMicrounits>job.policy.maxCostMicrounits):[]
  let skills=Object.fromEntries(Object.entries(job.skills).map(([skill,routes])=>[skill,
    routes.filter(route=>!unavailableModels.includes(route.model.model))]))
  const catalogFilter={reason:'Per-call reservation exceeds attempt budget; not a quality prediction',unavailableModels}
  if((job.method==='direct-pro'&&unavailableModels.includes(models[1]))||(job.method==='direct-flash'&&unavailableModels.includes(models[0]))||
    (!job.method.startsWith('direct-')&&Object.values(skills).some(routes=>!routes.length))){
    throw Error('No dispatchable model: per-call reservation exceeds attempt budget')
  }
  const applied=nodeForecastPolicy?await applyNodeForecastPolicy(job,skills,nodeForecastPolicy):null
  if(applied)skills=applied.skills
  if(job.method==='metaaco') {
    const dir=await mkdtemp(join(tmpdir(),'scenario-plan-'))
    try{
      const path=join(dir,'input.json')
      await writeFile(path,JSON.stringify({skills,resources:job.resources,budgetMicrounits:job.policy.maxCostMicrounits,
        qualityEvidence:training?.qualityEvidence??[],requiredSkills:training?.requiredSkills??[],componentDesignRequired:true,ensureFeasibleStart:job.schemaVersion>=2,
        requiredLayout:training?.requiredLayout??null,requiredRoutes:training?.requiredRoutes??null,
        warmStartChoices:training?.warmStartChoices??[],exploreTraining:training?.exploreTraining===true,
        ...(searchMode?{searchMode}:{})}),{mode:0o600})
      const {stdout}=await promisify(execFile)('python3',['-B',fileURLToPath(new URL('../../python/skill_decisions.py',import.meta.url)),path,'--seed',String(job.seed)],{signal,timeout:30000,maxBuffer:4*1024*1024})
      const selection=JSON.parse(stdout)
      const byId=new Map(selection.problem.plan.tasks.map(task=>[task.id,task]))
      const plan=validateDag({...selection.problem.plan,tasks:selection.dispatchOrder.map(id=>byId.get(id))})
      return {plan,selection,catalogFilter,nodeForecasts:pinNodeForecasts(job,plan,skills,selection,applied,nodeForecastPolicy),
        ...(applied?{nodeForecastPolicy,forecastCatalog:applied.catalog}:{})}
    }finally{await rm(dir,{recursive:true,force:true})}
  }
  const tasks=[]
  const add=(id,skill,parents=[],componentId=null,model=models[0])=>tasks.push({id,prompt:skillDescriptor(skill,componentId),dependsOn:parents,
    inputs:parents.map(taskId=>({name:taskId,taskId})),slots:1,model:{provider:'deepseek',model}})
  if(job.method.startsWith('direct-'))add('implement','implement',[],null,job.method==='direct-pro'?models[1]:models[0])
  else if(job.method==='components'){
    add('design','design')
    for(const id of job.componentIds)add('implement-'+id,'component',['design'],id)
    add('integrate','integrate',['design',...job.componentIds.map(id=>'implement-'+id)])
    add('refactor','refactor',['integrate'])
  }else{add('implement','implement');add('refactor','refactor',['implement'])}
  const plan=validateDag({version:3,execution:'dag',name:'scenario-'+job.method,description:'Task-aware scenario workflow',resources:job.resources,tasks})
  return {plan,selection:null,catalogFilter,nodeForecasts:pinNodeForecasts(job,plan,skills,null)}
}

export async function runScenarioJob({job,out,evaluationDockerImage,createRuntime,key,fetchImpl,allowLlm=false,signal,nodeForecastPolicy=null,searchMode=null}) {
  if(allowLlm!==true)throw Error('Explicit allowLlm: true required')
  signal?.throwIfAborted()
  if(nodeForecastPolicy&&nodeForecastPolicy.mode!=='frozen')throw Error('Single scenario job requires frozen node forecasts')
  const {mkdir}=await import('node:fs/promises')
  await mkdir(out,{mode:0o700})
  await writeFile(join(out,'job.json'),JSON.stringify(job,null,2),{flag:'wx',mode:0o600})
  const start=performance.now()
  let planned,bank,selectionWallTimeMs=null,runtimeInvoked=false
  try{
    try{planned=await planScenarioJob(job,{signal,nodeForecastPolicy,searchMode})}catch(error){
      await writeFile(join(out,'planning-error.json'),JSON.stringify({schemaVersion:1,state:signal?.aborted?'cancelled':'failed',message:error.message},null,2),{mode:0o600})
      throw error
    }
    const manifest={schemaVersion:1,job,planned,evaluationDockerImage:evaluationDockerImage??null,node:process.version}
    await writeFile(join(out,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx',mode:0o600})
    selectionWallTimeMs=performance.now()-start
    bank=new StrategyBank({dataDir:join(out,'bank')})
    const attemptId='scenario-attempt'
    const runtime=args=>{
      runtimeInvoked=true
      return createRuntime?createRuntime({...args,job,bank}):createScenarioRuntime({...args,bank,key,fetchImpl,
        scenario:job.scenario,componentIds:job.componentIds,limits:job.limits})
    }
    const direct=job.method.startsWith('direct-')
    const plan=planned.plan
    const cost=(planned.nodeForecastPolicy||searchMode)?planned.selection.estimatedCostMicrounits:plan.tasks.reduce((sum,t)=>sum+(job.forecasts?.[t.model.model]?.costMicrounits??job.prices[t.model.model].upperBoundMicrounits),0)
    const route={id:'scenario-'+(searchMode??job.method),plan,wallTimeMs:(planned.nodeForecastPolicy||searchMode)?planned.selection.makespanSeconds*1000:plan.tasks.length*10000,costMicrounits:cost}
    let result
    if(direct) result=await runDirectAttempt({bank,attemptId,task:job.scenario,route,policy:job.policy,createRuntime:runtime,
      evaluationDockerImage,allowLlm:true,signal,selection:{manifest:'scenario-v2',selectionWallTimeMs,nodeForecasts:planned.nodeForecasts}})
    else {
      const strategy=bank.register({schemaVersion:1,strategyId:route.id,version:1,provenance:{source:'scenario-v1'},
        workflow:{name:route.id,description:'Task-aware workflow',stages:[{title:'Code',agents:[{id:'coder',prompt:'Implement'}]}]}})
      const candidate={schemaVersion:1,strategy,route:{models:job.policy.allowedModels,tools:[],maxConcurrency:2,tdd:true},taskTypes:[],
        estimates:{wallTimeMs:route.wallTimeMs,costMicrounits:cost,quality:null,currency:'USD',source:planned.nodeForecasts.source}}
      const feedback=advanceFeedback(bank,{manifest:{schemaVersion:1,experimentId:route.id,mode:'frozen',splits:{train:[],validation:[],test:[job.scenario.request.taskId]}},
        policy:job.policy,cutoff:'2000-01-01T00:00:00.000Z'})
      result=await runAdaptiveAttempt({...job.scenario,bank,attemptId,feedback,candidates:[candidate],
        bindings:[{schemaVersion:1,armId:armId(candidate),plan,greenTaskId:plan.tasks.find(t=>t.id==='refactor').dependsOn[0],refactorTaskId:'refactor'}],
        templateSelection:{...(planned.selection??{schemaVersion:1,method:job.method}),nodeForecasts:planned.nodeForecasts,...(planned.nodeForecastPolicy?{nodeForecastPolicy:planned.nodeForecastPolicy,forecastCatalog:planned.forecastCatalog}:{})},componentTaskIds:plan.tasks.filter(t=>t.id.startsWith('implement-')).map(t=>t.id),
        guardedCallsOnly:true,createRuntime:runtime,evaluationDockerImage,allowLlm:true,signal})
    }
    const report={schemaVersion:2,method:job.method,...(searchMode?{searchMode}:{}),state:result.attempt.state,selectionWallTimeMs,attempt:result.attempt,accounting:scenarioAccounting(bank,runtimeInvoked),
      acceptancePassed:['succeeded','inconclusive'].includes(result.attempt.state)&&result.attempt.evaluation?.provenance?.source==='independent-node-evaluator'&&result.attempt.evaluation.correctness==='passed'}
    await writeFile(join(out,'report.json'),JSON.stringify(report,null,2),{mode:0o600})
    return report
  }catch(error){
    await writeFile(join(out,'run-error.json'),JSON.stringify({schemaVersion:1,state:signal?.aborted?'cancelled':'failed',message:error.message},null,2),{mode:0o600})
    const report={schemaVersion:2,method:job.method,...(searchMode?{searchMode}:{}),state:signal?.aborted?'cancelled':'failed',
      selectionWallTimeMs:selectionWallTimeMs??performance.now()-start,totalWallTimeMs:performance.now()-start,attempt:bank?.getAttempt('scenario-attempt')??null,
      acceptancePassed:false,error:{phase:planned?'execution':'planning',message:error.message},
      accounting:scenarioAccounting(bank,runtimeInvoked)}
    await writeFile(join(out,'report.json'),JSON.stringify(report,null,2),{mode:0o600})
    error.scenarioReport=report
    throw error
  }finally{bank?.close()}
}

function scenarioAccounting(bank,runtimeInvoked){
  if(bank){
    try{
      const ledger=bank.getBudget('attempt/scenario-attempt')
      return {ledgerCreated:true,spentMicrounits:ledger.spentMicrounits,heldMicrounits:ledger.heldMicrounits,
        violated:ledger.violated,coverageComplete:ledger.heldMicrounits===0,source:'Persistent attempt budget; cost calculated from usage and pinned tariff'}
    }catch(error){if(error.message!=='Unknown budget')throw error}
  }
  return {ledgerCreated:false,spentMicrounits:runtimeInvoked?null:0,heldMicrounits:runtimeInvoked?null:0,
    violated:null,coverageComplete:!runtimeInvoked,source:runtimeInvoked?'Runtime invoked without accounting proof; expenditure unknown':'Runtime never invoked; no provider dispatch'}
}

// Study drivers use this versioned result for both pre-dispatch and attempt failures.
export async function runScenarioTrial(options){
  try{return await runScenarioJob(options)}catch(error){
    if(error.scenarioReport)return error.scenarioReport
    throw error
  }
}
