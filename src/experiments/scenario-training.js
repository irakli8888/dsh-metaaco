import {mkdir,writeFile,open} from 'node:fs/promises'
import {join,isAbsolute} from 'node:path'
import {StrategyBank} from '../bank/index.js'
import {advanceFeedback,readFeedback} from '../feedback/index.js'
import {armId,hash} from '../selector/contracts.js'
import {seededIndex} from '../selector/index.js'
import {runAdaptiveAttempt} from '../orchestration/index.js'
import {prepareScenarioJob,planScenarioJob} from './scenario-study.js'
import {createScenarioRuntime} from './scenario-runtime.js'
import {routeIdentity} from './skill-search.js'
import {NODE_CALIBRATION_ID,calibrationIntervention,calibrationCompatibility,buildCalibrationArtifact} from './node-calibration.js'
import {ADAPTIVE_NODE_FORECAST_ID,createNodeForecastPolicy,createWebhookB1ForecastPolicy} from './node-forecast-policy.js'
import {WEBHOOK_FORECAST_A_ID,webhookForecastStratum,shadowPredictions,buildWebhookShadowHistory,scoreWebhookShadowAttempt,summarizeWebhookShadow} from './webhook-forecast-shadow.js'
import {WEBHOOK_B1_ID,WEBHOOK_B1_ARMS,WEBHOOK_B1_SEEDS,WEBHOOK_B1_ROUNDS,WEBHOOK_B1_TASK_ID,WEBHOOK_B1_PRIOR_HASH,webhookB1Cell} from './webhook-forecast-b1-contract.js'
import {prepareWebhookB1Round,summarizeWebhookB1} from './webhook-forecast-b1.js'
import {canonicalJson} from '../contracts/bank.js'

export function buildTrainingEvidence(records,decisions,taskId){
 const stats=new Map(),observedAttemptIds=[]
 for(const r of records.filter(r=>r.taskId===taskId)){
  observedAttemptIds.push(r.attemptId)
  const d=decisions.get(r.attemptId)
  if(!d)throw Error('Sealed history has no pinned decision')
  const success=r.state==='succeeded'&&r.evaluationVerified&&r.evaluation?.status==='success'
  const failed=r.state==='failed'&&r.outcome?.measured?.coverageComplete===true
  if(!r.outcome?.measured?.coverageComplete||(!success&&!failed))continue
  const key=JSON.stringify(d.route),row=stats.get(key)??{route:d.route,attempts:0,successes:0,choices:d.choices,cost:d.costMicrounits}
  row.attempts++;if(success)row.successes++;stats.set(key,row)
 }
 const best=[...stats.values()].filter(r=>r.successes>0).sort((a,b)=>(b.successes+1)/(b.attempts+2)-(a.successes+1)/(a.attempts+2)||a.cost-b.cost||JSON.stringify(a.route).localeCompare(JSON.stringify(b.route),'en'))[0]
 return {observedAttemptIds,qualityEvidence:[...stats.values()].map(({route,attempts,successes})=>({route,attempts,successes})),warmStartChoices:best?[best.choices]:[]}
}

export function trainingIntervention(round,seed,seeds){
 if(round===0)return {requiredLayout:'monolith',requiredRoutes:seed===seeds[0]?{}:{implement:{provider:'deepseek',model:'deepseek-v4-pro'}}}
 if(round===1)return {requiredLayout:'components',requiredRoutes:{[seed===seeds[0]?'design':'integrate']:{provider:'deepseek',model:'deepseek-v4-pro'}}}
 return {requiredLayout:null,requiredRoutes:{}}
}

/** One shared transactional series ledger; seed-specific train IDs isolate feedback. */
export async function runScenarioTraining({tasks,seeds=[7,11],rounds=4,out,budgetMicrounits,evaluationDockerImage,
 key,fetchImpl,allowLlm=false,signal,provenance={},createRuntime,protocol='multitask-training-v1',nodePriorArtifact=null}){
 if(allowLlm!==true)throw Error('Explicit allowLlm: true required')
 signal?.throwIfAborted()
 const calibration=protocol===NODE_CALIBRATION_ID,adaptiveForecast=protocol===ADAPTIVE_NODE_FORECAST_ID,shadow=protocol===WEBHOOK_FORECAST_A_ID,b1=protocol===WEBHOOK_B1_ID
 if(protocol!=='multitask-training-v1'&&!calibration&&!adaptiveForecast&&!shadow&&!b1)throw Error('Unknown training protocol')
 if(calibration&&(rounds!==2||JSON.stringify(seeds)!=='[7,11]'))throw Error('Calibration requires two fixed model strata and two layouts')
 if(shadow&&(rounds!==6||JSON.stringify(seeds)!=='[7,11]'||tasks.length!==1||tasks[0].request.taskId!=='webhook-retry-v3-forecast-train-v1'))throw Error('Webhook forecast A requires its pinned task and twelve strata')
 if(b1&&(rounds!==WEBHOOK_B1_ROUNDS||JSON.stringify(seeds)!==JSON.stringify(WEBHOOK_B1_SEEDS)||tasks.length!==1||tasks[0].request.taskId!==WEBHOOK_B1_TASK_ID))throw Error('Webhook B1 requires its pinned task, seeds and rounds')
 const arms=b1?WEBHOOK_B1_ARMS:[null]
 const frozen=(adaptiveForecast||shadow||b1)?createNodeForecastPolicy(nodePriorArtifact):null
 if(!frozen&&nodePriorArtifact!==null)throw Error('Node prior requires forecast protocol')
 const compatibility=(calibration||shadow||b1)?await calibrationCompatibility():null
 if(b1&&(frozen.priorArtifactHash!==WEBHOOK_B1_PRIOR_HASH||canonicalJson(compatibility)!==canonicalJson(frozen.prior.compatibility)))throw Error('Incompatible Webhook B1 prior')
 if(!isAbsolute(out)||!Number.isSafeInteger(budgetMicrounits)||budgetMicrounits<=0||!Number.isInteger(rounds)||rounds<1||rounds>(shadow?6:4)||
   !Array.isArray(seeds)||!seeds.length||seeds.length>2||new Set(seeds).size!==seeds.length||!tasks.length||tasks.some(t=>t.split!=='train')||new Set(tasks.map(t=>t.request.taskId)).size!==tasks.length)throw Error('Invalid training series')
 for(const seed of seeds)seededIndex(seed,'validate',1)
 const prepared=tasks.map(t=>prepareScenarioJob(t))
 if(prepared.some(j=>j.schemaVersion!==3))throw Error('Training requires typed scenario job v3')
 const reserveFloor=2*prepared[0].prices['deepseek-v4-pro'].upperBoundMicrounits
 await mkdir(out,{mode:0o700});await mkdir(join(out,'decisions'),{mode:0o700})
 const config={schemaVersion:1,id:protocol,tasks,seeds,rounds,budgetMicrounits,reserveFloor,evaluationDockerImage:evaluationDockerImage??null,provenance,
  ...((calibration||shadow||b1)?{compatibility}:{}),
  ...((adaptiveForecast||shadow||b1)?{nodePriorArtifact}:{}),
  ...(b1?{arms,maximumPotentialCalls:arms.length*seeds.length*(2+6+9+9)}:{}),
  learning:b1?'Isolated arm/seed Beta quality; adaptive node forecasts in A1/A3/E; E explores only round 2; fixed crossed interventions first two rounds':shadow?'Fixed strata; four predispatch forecasts share actual nodes; only prior same-seed measurements enter A1/A3':calibration?'Fixed calibration strata; no learned outcome enters selection':adaptiveForecast?'Frozen initial node priors plus prior same-seed train node measurements; task-scoped Beta quality':'Task-scoped Beta(1,1) route quality; round 0/1 stratified layout/model interventions, round 2/3 unrestricted MetaACO with observed warm seed',
  splits:{train:tasks.map(t=>t.request.taskId),validation:[],test:[]},scope:b1?'Known Webhook v3, train-only online diagnostic; independent API outcomes; no held-out evaluation.':shadow?'Known Webhook v3 task, train-only paired diagnostic; no held-out evaluation.':calibration?'Calibration train only; independent tasks held out for later evaluation.':adaptiveForecast?'Adaptive node forecasts in train only; no held-out outcomes.':'Training only. Pilots excluded; no cross-task transfer or held-out evaluation.'}
 await writeFile(join(out,'manifest.json'),JSON.stringify({...config,configHash:hash(config),startedAt:new Date().toISOString()},null,2),{flag:'wx',mode:0o600})
 const bank=new StrategyBank({dataDir:join(out,'bank')}),journal=await open(join(out,'journal.jsonl'),'wx',0o600)
 const log=async row=>{await journal.writeFile(JSON.stringify(row)+'\n');await journal.sync()}
 const seriesBudget={budgetId:'series/'+protocol,currency:'USD',limitMicrounits:budgetMicrounits}
 bank.createBudget(seriesBudget)
 const cells=new Map(),decisions=new Map(),rows=[]
 let reason=null
 const checkpoint=async()=>{const ledger=bank.getBudget(seriesBudget.budgetId);await writeFile(join(out,'summary.json'),JSON.stringify({schemaVersion:1,rows,budget:ledger,finished:rows.length===tasks.length*seeds.length*rounds*arms.length,stopReason:reason,...(shadow?{shadowMetrics:summarizeWebhookShadow(rows)}:{}),...(b1?{b1Metrics:summarizeWebhookB1(rows)}:{})},null,2),{mode:0o600})}
 try{
  for(const seed of seeds)for(const arm of arms){
   const binding=b1?webhookB1Cell(arm,seed):null
   const manifest={schemaVersion:1,experimentId:binding?.experimentId??`${protocol}/seed-${seed}`,mode:'online-train',
    splits:{train:binding?[binding.taskId]:tasks.map(t=>`${t.request.taskId}-seed-${seed}`),validation:[],test:[]}}
   const policy={...prepared[0].policy,revision:protocol,maxCostMicrounits:budgetMicrounits}
   const feedback=advanceFeedback(bank,{manifest,policy,cutoff:'2000-01-01T00:00:00.000Z'})
   cells.set(binding?.key??seed,{manifest,policy,feedback,...(b1?{arm,seed}:{})});await log({type:'empty-history',seed,feedback,...(b1?{arm}:{})})
  }
  await checkpoint()
  outer:for(let round=0;round<rounds;round++){
   const order=tasks.flatMap((task,i)=>seeds.flatMap(seed=>arms.map(arm=>({task,i,seed,arm}))))
   for(let i=order.length-1;i>0;i--){const j=seededIndex(seeds[0],`round/${round}/shuffle/${i}`,i+1);[order[i],order[j]]=[order[j],order[i]]}
   for(const{task,i,seed,arm}of order){
    signal?.throwIfAborted()
    const attemptStart=performance.now()
    const ledger=bank.getBudget(seriesBudget.budgetId)
    if(ledger.heldMicrounits||ledger.violated||ledger.remainingMicrounits<reserveFloor){reason='Conservative series reserve/hold stop';break outer}
    const binding=b1?webhookB1Cell(arm,seed):null
    const cell=cells.get(binding?.key??seed),request={...structuredClone(task.request),taskId:binding?.taskId??`${task.request.taskId}-seed-${seed}`}
    const snapshot=readFeedback(bank,cell.feedback).snapshot
    if(snapshot.records.some(r=>!cell.manifest.splits.train.includes(r.taskId)))throw Error('Seed history leakage')
    const evidence=buildTrainingEvidence(snapshot.records,decisions,request.taskId)
    if(evidence.observedAttemptIds.length!==round)throw Error('Same-task history differs from completed rounds')
    const attemptId=(b1?arm.toLowerCase()+'-':'')+`s${seed}-r${round}-t${i}`;let intervention=calibration?calibrationIntervention(round,seed):trainingIntervention(round,seed,seeds)
    const selectionEvidence=(calibration||shadow)?{observedAttemptIds:evidence.observedAttemptIds,qualityEvidence:[],warmStartChoices:[]}:b1?{...evidence,warmStartChoices:[]}:evidence
    const b1Round=b1?prepareWebhookB1Round(task,{arm,seed,round,budgetMicrounits}):null
    let job=b1Round?.job??prepareScenarioJob(task,{method:'metaaco',seed:seededIndex(seed,`${task.request.taskId}/${round}`,0xffffffff)})
    job.policy=cell.policy
    if(b1)intervention=b1Round.training
    if(shadow){const stratum=webhookForecastStratum(job,round,seed);job=stratum.job;intervention=stratum.training}
    const shadowHistory=shadow?buildWebhookShadowHistory({bank,feedback:cell.feedback,decisions,seed,priorArtifactHash:frozen.priorArtifactHash,priorCutoff:nodePriorArtifact.scope.cutoff}):null
    const nodeForecastPolicy=adaptiveForecast?createNodeForecastPolicy(nodePriorArtifact,{mode:'adaptive',bank,feedback:cell.feedback,decisions,seed}):b1?createWebhookB1ForecastPolicy(nodePriorArtifact,{arm,seed,bank,feedback:cell.feedback,decisions}):null
    await log({type:'start',attemptId,taskId:task.request.taskId,seed,round,history:cell.feedback,observedAttemptIds:evidence.observedAttemptIds,intervention,...(b1?{arm}:{})})
    const start=b1?attemptStart:performance.now(),planned=await planScenarioJob(job,{signal,nodeForecastPolicy,searchMode:b1Round?.searchMode??null,training:{...selectionEvidence,...intervention,exploreTraining:b1?intervention.exploreTraining:!calibration&&!shadow&&round<2}})
    const plan=planned.plan,route=JSON.parse(routeIdentity(plan)),routeId='learn-'+hash(route).slice(0,24)
    const cost=(adaptiveForecast||shadow||b1)?planned.selection.estimatedCostMicrounits:plan.tasks.reduce((n,t)=>n+job.forecasts[t.model.model].costMicrounits,0)
    const decision={attemptId,taskId:request.taskId,logicalTaskId:task.request.taskId,seed,round,history:cell.feedback,...selectionEvidence,intervention,
      ...((calibration||adaptiveForecast||shadow||b1)?{protocol}:{}),
      ...(b1?{arm,forecast:b1Round.forecast}:{}),
      ...(shadow?{shadowForecasts:shadowPredictions(planned.nodeForecasts,frozen,compatibility,shadowHistory)}:{}),
      route,choices:planned.selection.choices,costMicrounits:cost,planned,selectionWallTimeMs:performance.now()-start}
    if(adaptiveForecast||shadow||b1)decision.decisionHash=hash(decision)
    await writeFile(join(out,'decisions',attemptId+'.json'),JSON.stringify(decision,null,2),{flag:'wx',mode:0o600});decisions.set(attemptId,decision)
    const strategy=bank.register({schemaVersion:1,strategyId:routeId,version:1,provenance:{source:protocol},workflow:{name:routeId,description:'Learned skill graph',stages:[{title:'Code',agents:[{id:'coder',prompt:'Implement'}]}]}})
    const candidate={schemaVersion:1,strategy,route:{models:[...new Set(plan.tasks.map(t=>`${t.model.provider}/${t.model.model}`))],tools:[],maxConcurrency:2,tdd:true},taskTypes:[],
      estimates:{wallTimeMs:(adaptiveForecast||shadow||b1)?planned.selection.makespanSeconds*1000:plan.tasks.length*10000,costMicrounits:cost,quality:null,currency:'USD',source:(adaptiveForecast||b1)?planned.nodeForecasts.source:job.forecastSource}}
    const result=await runAdaptiveAttempt({bank,attemptId,request,baseSnapshot:task.baseSnapshot,feedback:cell.feedback,candidates:[candidate],
      bindings:[{schemaVersion:1,armId:armId(candidate),plan,greenTaskId:plan.tasks.find(t=>t.id==='refactor').dependsOn[0],refactorTaskId:'refactor'}],
      templateSelection:{schemaVersion:1,trainingDecision:decision},componentTaskIds:plan.tasks.filter(t=>t.id.startsWith('implement-')).map(t=>t.id),
      guardedCallsOnly:true,seriesBudget,evaluationDockerImage,allowLlm:true,signal,
      createRuntime:args=>createRuntime?createRuntime({...args,job,task,round,seed,bank,...(b1?{arm}:{})}):createScenarioRuntime({...args,scenario:task,componentIds:job.componentIds,limits:job.limits,key,fetchImpl,bank})})
    const a=result.attempt
    rows.push({attemptId,taskId:task.request.taskId,seed,round,routeId,state:a.state,correctness:a.evaluation?.correctness??null,tddCompliance:a.evaluation?.tddCompliance??null,
      historyCount:evidence.observedAttemptIds.length,evidenceCount:selectionEvidence.qualityEvidence.reduce((n,r)=>n+r.attempts,0),memorySeeds:planned.selection.initialization?.memorySeeds??0,
      ...(adaptiveForecast?{nodeForecastPolicyHash:nodeForecastPolicy.policyHash,adaptiveObservations:nodeForecastPolicy.history.observations.length,forecastMakespanSeconds:planned.selection.makespanSeconds,forecastCostMicrounits:cost}:{}),
      ...(shadow?{shadowMeasurements:scoreWebhookShadowAttempt(a,decision)}:{}),
      ...(b1?{arm,verifiedSuccess:a.state==='succeeded'&&a.evaluation?.provenance?.source==='independent-node-evaluator'&&a.evaluation.status==='success'&&a.evaluation.correctness==='passed'&&a.evaluation.tddCompliance==='passed',
        acceptancePassed:a.evaluation?.provenance?.source==='independent-node-evaluator'&&a.evaluation.correctness==='passed',
        forecastPolicyHash:nodeForecastPolicy?.policyHash??null,adaptiveObservations:nodeForecastPolicy?.history?.observations.length??0,
        forecastMakespanSeconds:planned.selection.makespanSeconds,forecastCostMicrounits:cost,solverEvaluations:planned.selection.evaluations,
        selectionWallTimeMs:decision.selectionWallTimeMs}:{}),
      intervention,feedbackBefore:cell.feedback,feedbackAfter:result.feedback,modelCalls:a.outcome?.measured?.observedCallCount??0,costs:a.outcome?.calculated?.costs??[],totalWallTimeMs:performance.now()-start})
    await log({type:'result',row:rows.at(-1)});cell.feedback=result.feedback;await checkpoint()
    if(result.feedbackError)throw Error('Feedback update failed: '+result.feedbackError)
    const events=JSON.stringify(bank.getEvents(attemptId).filter(e=>e.kind==='orchestration-error-v1'||e.kind==='dag-finish-v1'))
    if((b1&&['inconclusive','interrupted','cancelled'].includes(a.state))||/DeepSeek HTTP (401|402|403|429)|Baseline regression gate|Expected RED gate|spawn.*ENOENT|Cannot connect to the Docker daemon/.test(events)||!a.outcome?.measured?.coverageComplete||((calibration||adaptiveForecast||shadow||b1)&&!a.outcome?.dagNodes?.coverageComplete))throw Error('Infrastructure/accounting failure; series stopped')
   }
  }
  await writeFile(join(out,'frozen-training-refs.json'),JSON.stringify(Object.fromEntries([...cells].map(([seed,c])=>[seed,{feedback:c.feedback,manifest:c.manifest}])),null,2),{flag:'wx',mode:0o600})
  if(calibration){
   const sealedIds=new Set([...cells.values()].flatMap(cell=>readFeedback(bank,cell.feedback).snapshot.records.map(r=>r.attemptId)))
   if(sealedIds.size!==rows.length||rows.some(row=>!sealedIds.has(row.attemptId)))throw Error('Calibration differs from sealed feedback')
   const attempts=rows.map(row=>bank.getAttempt(row.attemptId))
   const cutoff=new Date(Math.max(Date.now(),...attempts.map(a=>Date.parse(a.finishedAt)+1))).toISOString()
   const artifact=buildCalibrationArtifact({attempts,decisions,taskIds:tasks.map(t=>t.request.taskId),cutoff,compatibility,expectedAttempts:tasks.length*seeds.length*rounds,
    feedbackRefs:Object.fromEntries([...cells].map(([seed,cell])=>[seed,cell.feedback])),provenance,
    budget:bank.getBudget(seriesBudget.budgetId)})
   await writeFile(join(out,'node-calibration.json'),JSON.stringify(artifact,null,2),{flag:'wx',mode:0o600})
  }
  if(adaptiveForecast){
   const policies=Object.fromEntries([...cells].map(([seed,cell])=>[seed,createNodeForecastPolicy(nodePriorArtifact,{mode:'adaptive',bank,feedback:cell.feedback,decisions,seed})]))
   await writeFile(join(out,'node-forecast-history-final.json'),JSON.stringify(policies,null,2),{flag:'wx',mode:0o600})
  }
  if(shadow){
   const histories=Object.fromEntries([...cells].map(([seed,cell])=>[seed,buildWebhookShadowHistory({bank,feedback:cell.feedback,decisions,seed,priorArtifactHash:frozen.priorArtifactHash,priorCutoff:nodePriorArtifact.scope.cutoff})]))
   await writeFile(join(out,'webhook-shadow-history-final.json'),JSON.stringify(histories,null,2),{flag:'wx',mode:0o600})
  }
  if(b1){
   const policies=Object.fromEntries([...cells].map(([key,cell])=>[key,createWebhookB1ForecastPolicy(nodePriorArtifact,{arm:cell.arm,seed:cell.seed,bank,feedback:cell.feedback,decisions})]))
   await writeFile(join(out,'webhook-b1-policy-final.json'),JSON.stringify(policies,null,2),{flag:'wx',mode:0o600})
  }
  await checkpoint();await log({type:'completed',count:rows.length,reason})
  return {rows,budget:bank.getBudget(seriesBudget.budgetId),stopReason:reason,...(shadow?{shadowMetrics:summarizeWebhookShadow(rows)}:{}),...(b1?{b1Metrics:summarizeWebhookB1(rows)}:{})}
 }catch(error){reason=error.message;await checkpoint();await log({type:'stopped',reason});throw error}
 finally{try{await writeFile(join(out,'bank-export.jsonl'),bank.exportJsonl(),{flag:'wx',mode:0o600})}finally{try{await journal.close()}finally{bank.close()}}}
}
