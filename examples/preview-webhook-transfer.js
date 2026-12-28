// Offline scope manifest and validation-only choices. Held-out tasks are never planned here.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {orderedOutboxScenario} from './webhook-transfer/ordered-outbox.js'
import {webhookHeldoutTasks} from './webhook-transfer/heldout.js'
import {prepareScenarioJob,planScenarioJob,STRUCTURAL_INIT_ONLY} from '../src/experiments/scenario-study.js'
import {createNodeForecastPolicy} from '../src/experiments/node-forecast-policy.js'
import {calibrationCompatibility,predictNodeForecast} from '../src/experiments/node-calibration.js'
import {hash} from '../src/selector/contracts.js'
import {canonicalJson} from '../src/contracts/bank.js'

const load=async name=>JSON.parse(await readFile(new URL('../docs/research/data/'+name,import.meta.url),'utf8'))
const validation=await orderedOutboxScenario(),heldout=await webhookHeldoutTasks()
const a=await load('webhook-forecast-a-v1-results.json'),b1=await load('webhook-forecast-b1-v1-results.json')
const candidate=await load('node-priors-legacy-v1.json'),frozen=createNodeForecastPolicy(candidate)
const compatibility=await calibrationCompatibility()
assert.equal(canonicalJson(compatibility),canonicalJson(a.compatibility))
assert.equal(canonicalJson(compatibility),canonicalJson(b1.compatibility))
assert.equal(a.priorArtifactHash,candidate.artifactHash)
assert.equal(b1.priorArtifactHash,candidate.artifactHash)
const past=[...a.observations,...b1.observations]
const choices=[]
for(const seed of [7,11])for(const mode of ['fixed','legacy-frozen','updated-frozen','structural-only','direct-flash','direct-pro']){
 const direct=mode.startsWith('direct-')
 const job=prepareScenarioJob(validation,{method:direct?mode:'metaaco',seed})
 job.policy.maxCostMicrounits=5000000
 if(mode==='updated-frozen'){
  job.skills=Object.fromEntries(Object.entries(job.skills).map(([id,routes])=>[id,routes.map(route=>{
   const descriptor=JSON.parse(route.prompt),pricing=job.prices[route.model.model].pricing
   const input={role:descriptor.skill,...route.model,modelRevision:pricing.modelRevision,promptContract:descriptor.kind,
     tariffHash:hash(pricing),durationSeconds:route.seconds,costMicrounits:route.costMicrounits}
   const estimate=predictNodeForecast(frozen.prior,input,compatibility,past)
   return {...route,seconds:estimate.durationSeconds,costMicrounits:estimate.costMicrounits}
  })]))
 }
 const result=await planScenarioJob(job,{nodeForecastPolicy:mode==='legacy-frozen'?frozen:null,searchMode:mode==='structural-only'?STRUCTURAL_INIT_ONLY:null})
 choices.push({seed,mode,route:result.plan.tasks.map(t=>({id:t.id,model:t.model,dependsOn:t.dependsOn})),
   forecastCostMicrounits:result.selection?.estimatedCostMicrounits??result.nodeForecasts.nodes[0].costMicrounits,
   forecastMakespanSeconds:result.selection?.makespanSeconds??result.nodeForecasts.nodes[0].durationSeconds,
   evaluations:result.selection?.evaluations??0})
}
const fixtures=[validation,...heldout].map(t=>({taskId:t.request.taskId,split:t.split,hashes:t.hashes,
 targetTests:t.request.testSpec.suites[0].expectedRedTests.length,regressionTests:1}))
const payload={schemaVersion:1,protocol:'webhook-transfer-v1-preview',paidCalls:0,
 validationTaskId:validation.request.taskId,heldoutTaskIds:heldout.map(t=>t.request.taskId),fixtures,
 trainingEvidence:{auditHashes:{A:hash(a),B1:hash(b1)},attempts:a.rows.length+b1.rows.length,observations:past.length,
 legacyPriorHash:candidate.artifactHash},validationChoices:choices,heldoutSelections:0}
console.log(JSON.stringify({...payload,artifactHash:hash(payload)},null,2))
