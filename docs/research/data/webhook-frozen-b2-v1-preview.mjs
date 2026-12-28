/** Freeze same-task baseline choices using A/B1 train evidence; no runtime/provider calls. */
import assert from 'node:assert/strict'
import { readFile,writeFile,mkdtemp,rm } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { hash } from '../../../src/selector/contracts.js'
import { canonicalJson } from '../../../src/contracts/bank.js'
import { validateDag } from '../../../src/execution/contracts.js'
import { prepareScenarioJob,planScenarioJob,STRUCTURAL_INIT_ONLY } from '../../../src/experiments/scenario-study.js'
import { routeIdentity } from '../../../src/experiments/skill-search.js'
import { chooseOnlineRoute } from '../../../src/experiments/online.js'
import { createNodeForecastPolicy } from '../../../src/experiments/node-forecast-policy.js'
import { calibrationCompatibility,predictNodeForecast } from '../../../src/experiments/node-calibration.js'
import { webhookScenario } from '../../../examples/webhook-scenario/index.js'

const load=async file=>JSON.parse(await readFile(new URL(file,import.meta.url),'utf8'))
const a=await load('./webhook-forecast-a-v1-results.json'),b1=await load('./webhook-forecast-b1-v1-results.json')
const candidate=await load('./node-priors-legacy-v1.json')
const compatibility=await calibrationCompatibility()
assert.equal(canonicalJson(a.compatibility),canonicalJson(compatibility))
assert.equal(canonicalJson(b1.compatibility),canonicalJson(compatibility))
assert.equal(a.priorArtifactHash,candidate.artifactHash)
assert.equal(b1.priorArtifactHash,candidate.artifactHash)
const prior=createNodeForecastPolicy(candidate)
const original=await webhookScenario({version:3})
const task={...original,split:'validation-candidate',request:{...original.request,taskId:'webhook-retry-v3-frozen-b2-eval-v1'}}
const budgetMicrounits=5000000, repeats=3
const seeds=[7,11,19,23,31]
const job=prepareScenarioJob(task)
job.policy.maxCostMicrounits=budgetMicrounits
const catalogInput={skills:job.skills,resources:job.resources,budgetMicrounits}
const temp=await mkdtemp(join(tmpdir(),'webhook-b2-catalog-'))
let catalog
try{
  const input=join(temp,'catalog.json')
  await writeFile(input,JSON.stringify(catalogInput))
  const {stdout}=await promisify(execFile)('python3',['-B',fileURLToPath(new URL('./webhook-frozen-b2-v1-catalog.py',import.meta.url)),input],
    {maxBuffer:64*1024*1024,timeout:120000})
  catalog=JSON.parse(stdout)
}finally{await rm(temp,{recursive:true,force:true})}
const routes=catalog.routes.map(row=>{
  const plan=validateDag(row.plan)
  assert.equal(routeIdentity(plan),JSON.stringify(row.identity))
  return {id:'webhook-'+hash(row.identity).slice(0,24),identity:row.identity,plan,costMicrounits:row.costMicrounits,wallTimeMs:row.wallTimeMs}
})
assert.equal(new Set(routes.map(r=>r.id)).size,routes.length)
const byIdentity=new Map(routes.map(r=>[canonicalJson(r.identity),r]))
const fixedIdentity=JSON.parse(routeIdentity((await planScenarioJob(prepareScenarioJob(task,{method:'fixed'}))).plan))
const fixed=byIdentity.get(canonicalJson(fixedIdentity))
assert.ok(fixed)
const pooled = [...a.rows.map(r=>({...r,source:'A',verifiedSuccess:r.state==='succeeded'&&r.evaluationStatus==='success'&&r.tddCompliance==='passed'})),
  ...b1.rows.map(r=>({...r,source:'B1'}))]
const history=pooled.map(row=>{
  const route=byIdentity.get(canonicalJson(row.route))
  assert.ok(route,'Known train route outside B2 catalog')
  assert.ok(['succeeded','failed'].includes(row.state))
  return {attemptId:row.source+'/'+row.attemptId,routeId:route.id,reward:row.verifiedSuccess?1:-1}
})
const quality=new Map()
for(const record of history){
  const route=routes.find(r=>r.id===record.routeId)
  const row=quality.get(route.id)??{route:route.identity,attempts:0,successes:0}
  row.attempts++
  if(record.reward===1)row.successes++
  quality.set(route.id,row)
}
const qualityEvidence=[...quality.values()]
const past=[...a.observations,...b1.observations]
const modes=['random','fixed','cheapest','historical-best','contextual-bandit','metaaco-without-bank','metaaco-with-bank',
  'structural-only','calibrated-with-bank','updated-with-bank','direct-flash','direct-pro']
const baselineModes=modes.slice(0,5)
const choices=[],groups=new Map()
for(const seed of seeds)for(const mode of modes){
  const started=performance.now()
  const policyJob=prepareScenarioJob(task,{seed,method:mode.startsWith('direct-')?mode:'metaaco'})
  policyJob.policy.maxCostMicrounits=budgetMicrounits
  let plan,estimatedCost,estimatedTime,score=null,evaluations=0
  if(baselineModes.includes(mode)){
    const route=chooseOnlineRoute({mode,routes,fixedRouteId:fixed.id,seed,round:0,history,alpha:0,lambda:1})
    ;({plan,costMicrounits:estimatedCost,wallTimeMs:estimatedTime}=route)
  }else{
    if(mode==='updated-with-bank'){
      policyJob.skills=Object.fromEntries(Object.entries(policyJob.skills).map(([id,alternatives])=>[id,alternatives.map(route=>{
        const descriptor=JSON.parse(route.prompt),pricing=policyJob.prices[route.model.model].pricing
        const initial={role:descriptor.skill,...route.model,modelRevision:pricing.modelRevision,promptContract:descriptor.kind,
          tariffHash:hash(pricing),durationSeconds:route.seconds,costMicrounits:route.costMicrounits}
        const forecast=predictNodeForecast(prior.prior,initial,compatibility,past)
        return {...route,seconds:forecast.durationSeconds,costMicrounits:forecast.costMicrounits}
      })]))
    }
    const planned=await planScenarioJob(policyJob,{training:{qualityEvidence:mode==='metaaco-without-bank'?[]:qualityEvidence},
      nodeForecastPolicy:mode==='calibrated-with-bank'?prior:null,searchMode:mode==='structural-only'?STRUCTURAL_INIT_ONLY:null})
    plan=planned.plan
    estimatedCost=planned.selection?.estimatedCostMicrounits??planned.nodeForecasts.nodes.reduce((n,t)=>n+t.costMicrounits,0)
    estimatedTime=planned.selection?planned.selection.makespanSeconds*1000:planned.nodeForecasts.nodes[0].durationSeconds*1000
    score=planned.selection?.score??null
    evaluations=planned.selection?.evaluations??0
  }
  const identity=JSON.parse(routeIdentity(plan))
  const direct=mode.startsWith('direct-')
  if(!direct)assert.ok(byIdentity.has(canonicalJson(identity)))
  const signature={kind:direct?'direct-acceptance':'dag-full-tdd',taskHashes:task.hashes,resources:plan.resources,
    tasks:plan.tasks,limits:job.limits,pricing:Object.fromEntries(Object.entries(job.prices).map(([model,quote])=>[model,quote.pricing])),
    greenTaskId:direct?plan.tasks[0].id:plan.tasks.find(t=>t.id==='refactor').dependsOn[0],refactorTaskId:direct?null:'refactor'}
  const executionHash=hash(signature)
  const result={seed,mode,route:identity,dispatchOrder:plan.tasks.map(t=>t.id),executionHash,
    estimatedCostMicrounits:estimatedCost,estimatedWallTimeMs:estimatedTime,score,evaluations,selectionWallTimeMs:performance.now()-started}
  choices.push(result)
  const group=groups.get(executionHash)??{executionHash,signature,route:identity,plannedNodes:plan.tasks.length,
    fixedForecastCostMicrounits:plan.tasks.reduce((n,t)=>n+job.forecasts[t.model.model].costMicrounits,0),
    fixedForecastMakespanMs:direct?10000:byIdentity.get(canonicalJson(identity)).wallTimeMs,members:[]}
  group.members.push({seed,mode})
  groups.set(executionHash,group)
}
const executions=[...groups.values()]
const payload={schemaVersion:1,protocol:'webhook-frozen-b2-v1',paidCalls:0,taskId:task.request.taskId,taskHashes:task.hashes,
  sourceAuditHashes:{A:hash(a),B1:hash(b1)},priorArtifactHash:candidate.artifactHash,
  historyHash:hash(history),qualityEvidenceHash:hash(qualityEvidence),trainingAttempts:history.length,
  trainingSuccesses:history.filter(r=>r.reward===1).length,trainingObservations:past.length,qualityEvidence,
  catalogHash:hash(routes),catalog:{uniqueRoutes:routes.length,routePriorityEvaluations:catalog.routePriorityEvaluations,
    rawAssignments:catalog.rawAssignments,rejectedAssignments:catalog.rejectedAssignments},
  modes,seeds,repeats,choices,executions,maximumAttempts:executions.length*repeats,
  maximumPotentialCalls:executions.reduce((n,g)=>n+g.plannedNodes*repeats,0),
  fixedForecastCostMicrounits:executions.reduce((n,g)=>n+g.fixedForecastCostMicrounits*repeats,0)}
await writeFile(resolve(process.argv[2]),JSON.stringify({...payload,artifactHash:hash(payload)},null,2)+'\n',{flag:'wx'})
console.log(JSON.stringify({choices:choices.length,groups:executions.length,maximumAttempts:payload.maximumAttempts,
  maximumPotentialCalls:payload.maximumPotentialCalls,fixedForecastCostMicrounits:payload.fixedForecastCostMicrounits}))
