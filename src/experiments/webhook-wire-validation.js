import assert from 'node:assert/strict'
import {mkdir,open,writeFile} from 'node:fs/promises'
import {join,isAbsolute} from 'node:path'
import {hash,armId} from '../selector/contracts.js'
import {canonicalJson} from '../contracts/bank.js'
import {StrategyBank} from '../bank/index.js'
import {advanceFeedback,readFeedback} from '../feedback/index.js'
import {seededIndex} from '../selector/index.js'
import {runAdaptiveAttempt} from '../orchestration/index.js'
import {prepareScenarioJob,planScenarioJob} from './scenario-study.js'
import {createScenarioRuntime} from './scenario-runtime.js'
import {strictWireScenario,prepareStrictScenarioJob,strictWireCompatibility,createStrictScenarioRuntime} from './scenario-runtime-v3.js'
import {calibrationCompatibility,extractNodeCalibrationObservations} from './node-calibration.js'

export const WIRE_VALIDATION_ID='webhook-wire-validation-v1'
const STRATA=[
 {name:'analysis',layout:'monolith',roles:['analyze','implement','refactor'],required:['analyze']},
 {name:'review',layout:'monolith',roles:['implement','review','refactor'],required:['review']},
 {name:'components-tests',layout:'components',roles:['design','implement-a','implement-b','implement-c','write-tests','integrate','refactor'],required:['design','write-tests']},
]
const ELIGIBLE_ROLES=new Set(['analyze','review','write-tests','design','component'])

/** All decisions are fixed before the first runtime call. */
export async function buildWireValidationMatrix(original,{signal}={}){
 if(original.split!=='validation-candidate'||original.request.taskId!=='webhook-ordered-outbox-validation-v1')throw Error('Wire validation requires its pinned validation task')
 const strict=strictWireScenario(original),rows=[],cells=[]
 for(const {version,task} of [{version:2,task:original},{version:3,task:strict}])for(const seed of [7,11])for(const stratum of STRATA){
  const job=version===2?prepareScenarioJob(task,{seed}):prepareStrictScenarioJob(task,{seed})
  job.policy.maxCostMicrounits=5000000
  const retained=new Set(['implement',...stratum.roles])
  job.skills=Object.fromEntries(Object.entries(job.skills).filter(([id])=>retained.has(id)))
  const model=seed===7?'deepseek-flash':'deepseek-v4-pro'
  const training={requiredLayout:stratum.layout,requiredSkills:stratum.required,
    requiredRoutes:Object.fromEntries([...retained].map(id=>[id,{provider:'deepseek',model}]))}
  const planned=await planScenarioJob(job,{training,signal})
  assert.deepEqual(planned.plan.tasks.map(t=>t.id).sort(),[...stratum.roles].sort())
  assert.ok(planned.plan.tasks.every(t=>t.model.model===model))
  const row={version,seed,stratum:stratum.name,model,taskId:task.request.taskId,taskHashes:task.hashes,training,
    route:planned.plan.tasks.map(t=>({id:t.id,model:t.model,dependsOn:t.dependsOn})),
    forecastCostMicrounits:planned.selection.estimatedCostMicrounits,forecastMakespanSeconds:planned.selection.makespanSeconds}
  rows.push(row);cells.push({...row,task,job,planned})
 }
 for(const row of rows.filter(r=>r.version===2)){
  const paired=rows.find(r=>r.version===3&&r.seed===row.seed&&r.stratum===row.stratum)
  assert.deepEqual(row.route,paired.route)
 }
 const payload={schemaVersion:1,protocol:WIRE_VALIDATION_ID,paidCalls:0,legacyCompatibility:await calibrationCompatibility(),
   strictCompatibility:await strictWireCompatibility(),maximumAttempts:rows.length,maximumCalls:rows.reduce((n,r)=>n+r.route.length,0),
   fixedForecastCostMicrounits:rows.reduce((n,r)=>n+r.forecastCostMicrounits,0),rows}
 return {artifact:{...payload,artifactHash:hash(payload)},cells}
}

/** Classify only observed evidence; evaluator failure is not a wire failure. */
export function classifyWireNode(node,calls){
 if(!node)return {wire:'unknown',category:'missing-node-evidence'}
 if(!node.callIds.length)return {wire:'not-dispatched',category:node.state}
 const reason=node.reason??''
 if(calls.length!==node.callIds.length||calls.some(call=>call.status!=='completed')){
  return {wire:'unknown',category:/timeout|timed out/i.test(reason)?'provider-timeout':'incomplete-call'}
 }
 if(node.state==='completed')return {wire:'accepted',category:null}
 if(/Independent (GREEN|REFACTOR) gate did not pass/.test(reason))return {wire:'accepted',category:'evaluator-failure'}
 const categories=[
  [/Notes must contain only the assigned note file/,'note-file-contract'],
  [/Invalid or overlapping architecture file ownership|Architecture omits|Invalid architecture|Design must return/,'architecture-contract'],
  [/Component violated architecture ownership/,'component-ownership'],
  [/Scenario response requires|Unexpected response version or kind|Model output contains|Final snapshot omitted|Final snapshot changed|Invalid snapshot/,'response-contract'],
  [/Bad (control|escaped) character|Unexpected token|Unterminated string|Unexpected end of JSON|Expected .* JSON|JSON at position/i,'invalid-json'],
 ]
 const matched=categories.find(([pattern])=>pattern.test(reason))
 return matched?{wire:'rejected',category:matched[1]}:{wire:'unknown',category:'unclassified-node-failure'}
}

function counts(nodes){
 const eligible=nodes.filter(n=>ELIGIBLE_ROLES.has(n.role))
 const dispatched=eligible.filter(n=>n.dispatched)
 const accepted=dispatched.filter(n=>n.wire==='accepted').length
 const rejected=dispatched.filter(n=>n.wire==='rejected').length
 return {eligibleObserved:eligible.length,eligibleDispatched:dispatched.length,eligibleAccepted:accepted,eligibleRejected:rejected,
  eligibleUnknown:dispatched.length-accepted-rejected,eligibleNotDispatched:eligible.length-dispatched.length,
  eligibleClassified:accepted+rejected,eligibleWireCoverage:dispatched.length?(accepted+rejected)/dispatched.length:null,
  eligibleAcceptanceRate:accepted+rejected?accepted/(accepted+rejected):null}
}

export function summarizeWireValidation(rows){
 const summary=version=>{
  const attempts=rows.filter(r=>r.version===version),nodes=attempts.flatMap(r=>r.nodes)
  return {plannedAttempts:6,observedAttempts:attempts.length,successes:attempts.filter(r=>r.verifiedSuccess).length,
   ...counts(nodes),knownCostMicrounits:attempts.reduce((n,r)=>n+r.knownCostMicrounits,0),
   completeCostMicrounits:attempts.length&&attempts.every(r=>r.costMicrounits!==null)?attempts.reduce((n,r)=>n+r.costMicrounits,0):null,
   categories:Object.fromEntries([...new Set(nodes.map(n=>n.category).filter(Boolean))].map(category=>[category,nodes.filter(n=>n.category===category).length])),
   byRoleModel:Object.fromEntries([...new Set(nodes.filter(n=>ELIGIBLE_ROLES.has(n.role)).map(n=>n.role+'/'+n.model))].map(key=>[key,counts(nodes.filter(n=>n.role+'/'+n.model===key))]))}
 }
 return {byVersion:{'2':summary(2),'3':summary(3)}}
}

export async function runWireValidation({task,preview,out,budgetMicrounits,evaluationDockerImage,
 key,fetchImpl,createRuntime,allowLlm=false,signal,provenance={}}){
 if(allowLlm!==true)throw Error('Explicit allowLlm: true required')
 signal?.throwIfAborted()
 if(!isAbsolute(out)||!Number.isSafeInteger(budgetMicrounits)||budgetMicrounits<=0||budgetMicrounits>5000000)throw Error('Invalid wire validation output or budget')
 const {artifact,cells}=await buildWireValidationMatrix(task,{signal})
 if(canonicalJson(preview)!==canonicalJson(artifact))throw Error('Wire validation preview changed')
 const reserveFloor=2*cells[0].job.prices['deepseek-v4-pro'].upperBoundMicrounits
 const config={schemaVersion:1,protocol:WIRE_VALIDATION_ID,preview:artifact,budgetMicrounits,reserveFloor,
  evaluationDockerImage:evaluationDockerImage??null,provenance}
 await mkdir(out,{mode:0o700})
 await mkdir(join(out,'decisions'),{mode:0o700})
 await writeFile(join(out,'manifest.json'),JSON.stringify({...config,configHash:hash(config),startedAt:new Date().toISOString()},null,2),{flag:'wx',mode:0o600})
 const bank=new StrategyBank({dataDir:join(out,'bank')}),journal=await open(join(out,'journal.jsonl'),'wx',0o600)
 const seriesBudget={budgetId:'series/'+WIRE_VALIDATION_ID,currency:'USD',limitMicrounits:budgetMicrounits}
 bank.createBudget(seriesBudget)
 const log=async row=>{await journal.writeFile(JSON.stringify(row)+'\n');await journal.sync()}
 const rows=[],versions={'2':{compatibility:artifact.legacyCompatibility,observations:[],exclusions:[]},
  '3':{compatibility:artifact.strictCompatibility,observations:[],exclusions:[]}}
 let reason=null
 const checkpoint=async()=>writeFile(join(out,'summary.json'),JSON.stringify({schemaVersion:1,rows,budget:bank.getBudget(seriesBudget.budgetId),
  finished:rows.length===cells.length,stopReason:reason,metrics:summarizeWireValidation(rows)},null,2),{mode:0o600})
 try{
  for(const cell of cells){
   const attemptId='wire'+cell.version+'-s'+cell.seed+'-'+cell.stratum
   cell.attemptId=attemptId
   cell.request={...cell.task.request,taskId:cell.task.request.taskId+'-'+attemptId}
   cell.policy={...cell.job.policy,revision:WIRE_VALIDATION_ID,maxCostMicrounits:budgetMicrounits}
   cell.feedback=advanceFeedback(bank,{manifest:{schemaVersion:1,experimentId:WIRE_VALIDATION_ID+'/'+attemptId,mode:'frozen',
    splits:{train:[],validation:[],test:[cell.request.taskId]}},policy:cell.policy,cutoff:'2000-01-01T00:00:00.000Z'})
   const payload={protocol:WIRE_VALIDATION_ID,attemptId,logicalTaskId:cell.taskId,taskId:cell.request.taskId,version:cell.version,
    seed:cell.seed,stratum:cell.stratum,feedback:cell.feedback,planned:cell.planned,compatibility:versions[cell.version].compatibility}
   cell.decision={...payload,decisionHash:hash(payload)}
   await writeFile(join(out,'decisions',attemptId+'.json'),JSON.stringify(cell.decision,null,2),{flag:'wx',mode:0o600})
  }
  await checkpoint()
  const order=[...cells]
  for(let i=order.length-1;i>0;i--){
   const j=seededIndex(7,'wire-validation/shuffle/'+i,i+1)
   ;[order[i],order[j]]=[order[j],order[i]]
  }
  for(const cell of order){
   signal?.throwIfAborted()
   const ledger=bank.getBudget(seriesBudget.budgetId)
   if(ledger.heldMicrounits||ledger.violated||ledger.remainingMicrounits<reserveFloor){reason='Conservative series reserve/hold stop';break}
   const {attemptId,planned}=cell,plan=planned.plan
   await log({type:'start',attemptId,decisionHash:cell.decision.decisionHash})
   const started=performance.now()
   const strategy=bank.register({schemaVersion:1,strategyId:attemptId,version:1,provenance:{source:WIRE_VALIDATION_ID},
    workflow:{name:attemptId,description:'Fixed wire validation graph',stages:[{title:'Code',agents:[{id:'coder',prompt:'Implement'}]}]}})
   const candidate={schemaVersion:1,strategy,route:{models:[...new Set(plan.tasks.map(t=>t.model.provider+'/'+t.model.model))],
    tools:[],maxConcurrency:plan.resources.agentSlots,tdd:true},taskTypes:[],
    estimates:{wallTimeMs:cell.forecastMakespanSeconds*1000,costMicrounits:cell.forecastCostMicrounits,quality:null,currency:'USD',source:'Fixed wire diagnostic forecasts'}}
   const runtime=cell.version===3?createStrictScenarioRuntime:createScenarioRuntime
   const result=await runAdaptiveAttempt({bank,attemptId,request:cell.request,baseSnapshot:cell.task.baseSnapshot,feedback:cell.feedback,
    candidates:[candidate],bindings:[{schemaVersion:1,armId:armId(candidate),plan,greenTaskId:plan.tasks.find(t=>t.id==='refactor').dependsOn[0],refactorTaskId:'refactor'}],
    templateSelection:cell.decision,componentTaskIds:plan.tasks.filter(t=>t.id.startsWith('implement-')).map(t=>t.id),
    guardedCallsOnly:true,seriesBudget,evaluationDockerImage,allowLlm:true,signal,
    createRuntime:args=>createRuntime?createRuntime({...args,cell,bank}):runtime({...args,scenario:cell.task,componentIds:cell.job.componentIds,
      limits:cell.job.limits,key,fetchImpl,bank})})
   const a=result.attempt,cost=a.outcome?.calculated?.costs.find(c=>c.currency==='USD')
   const measured=extractNodeCalibrationObservations(a,cell.decision)
   versions[cell.version].observations.push(...measured.observations)
   versions[cell.version].exclusions.push(...measured.exclusions)
   const nodes=planned.nodeForecasts.nodes.map(n=>{
    const node=a.outcome?.dagNodes?.nodes.find(row=>row.nodeId===n.nodeId)
    const calls=(node?.callIds??[]).map(id=>a.outcome?.calls.find(c=>c.callId===id)).filter(Boolean)
    return {nodeId:n.nodeId,role:n.role,model:n.model.model,state:node?.state??null,dispatched:!!node?.callIds.length,...classifyWireNode(node,calls)}
   })
   const row={attemptId,version:cell.version,seed:cell.seed,stratum:cell.stratum,state:a.state,
    verifiedSuccess:a.state==='succeeded'&&a.evaluation?.status==='success'&&a.evaluation.tddCompliance==='passed',
    correctness:a.evaluation?.correctness??null,tddCompliance:a.evaluation?.tddCompliance??null,nodes,
    modelCalls:a.outcome?.measured?.observedCallCount??0,costMicrounits:cost?.microunits??null,
    knownCostMicrounits:cost?.knownMicrounits??0,totalWallTimeMs:performance.now()-started}
   rows.push(row);await log({type:'result',row});await checkpoint()
   if(result.feedbackError||canonicalJson(result.feedback)!==canonicalJson(cell.feedback)||readFeedback(bank,cell.feedback).snapshot.records.length)throw Error('Wire validation history contaminated')
   const events=JSON.stringify(bank.getEvents(attemptId).filter(e=>['dag-finish-v1','orchestration-error-v1'].includes(e.kind)))
   if(['inconclusive','interrupted','cancelled'].includes(a.state)||!a.outcome?.measured?.coverageComplete||!a.outcome?.dagNodes?.coverageComplete
     ||/DeepSeek HTTP (401|402|403|429)|Baseline regression gate|Expected RED gate|spawn.*ENOENT|Cannot connect to the Docker daemon/.test(events)){
    throw Error('Wire validation infrastructure/accounting failure; series stopped')
   }
  }
  await checkpoint();await log({type:'completed',count:rows.length,reason})
  return {rows,budget:bank.getBudget(seriesBudget.budgetId),metrics:summarizeWireValidation(rows),stopReason:reason}
 }catch(error){reason=error.message;await checkpoint();await log({type:'stopped',reason});throw error}
 finally{
  try{
   await writeFile(join(out,'node-observations.json'),JSON.stringify({schemaVersion:1,protocol:WIRE_VALIDATION_ID,versions,finished:rows.length===cells.length,stopReason:reason},null,2),{flag:'wx',mode:0o600})
   await writeFile(join(out,'bank-export.jsonl'),bank.exportJsonl(),{flag:'wx',mode:0o600})
  }finally{try{await journal.close()}finally{bank.close()}}
 }
}
