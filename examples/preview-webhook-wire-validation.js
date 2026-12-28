// No paid calls. Identical prescribed routes isolate the old/new response contract.
import assert from 'node:assert/strict'
import {orderedOutboxScenario} from './webhook-transfer/ordered-outbox.js'
import {strictWireScenario,prepareStrictScenarioJob,strictWireCompatibility} from '../src/experiments/scenario-runtime-v3.js'
import {prepareScenarioJob,planScenarioJob} from '../src/experiments/scenario-study.js'
import {calibrationCompatibility} from '../src/experiments/node-calibration.js'
import {hash} from '../src/selector/contracts.js'

const original=await orderedOutboxScenario(),strict=strictWireScenario(original)
const modes=[{version:2,task:original},{version:3,task:strict}]
const strata=[
 {name:'analysis',layout:'monolith',roles:['analyze','implement','refactor'],required:['analyze']},
 {name:'review',layout:'monolith',roles:['implement','review','refactor'],required:['review']},
 {name:'components-tests',layout:'components',roles:['design','implement-a','implement-b','implement-c','write-tests','integrate','refactor'],required:['design','write-tests']},
]
const rows=[]
for(const {version,task} of modes)for(const seed of [7,11])for(const stratum of strata){
 const job=version===2?prepareScenarioJob(task,{seed}):prepareStrictScenarioJob(task,{seed})
 job.policy.maxCostMicrounits=5000000
 const retained=new Set(['implement',...stratum.roles])
 job.skills=Object.fromEntries(Object.entries(job.skills).filter(([id])=>retained.has(id)))
 const model=seed===7?'deepseek-flash':'deepseek-v4-pro'
 const training={requiredLayout:stratum.layout,requiredSkills:stratum.required,
   requiredRoutes:Object.fromEntries([...retained].map(id=>[id,{provider:'deepseek',model}]))}
 const result=await planScenarioJob(job,{training})
 assert.deepEqual(result.plan.tasks.map(t=>t.id).sort(),[...stratum.roles].sort())
 assert.ok(result.plan.tasks.every(t=>t.model.model===model))
 rows.push({version,seed,stratum:stratum.name,model,taskId:task.request.taskId,taskHashes:task.hashes,training,
   route:result.plan.tasks.map(t=>({id:t.id,model:t.model,dependsOn:t.dependsOn})),
   forecastCostMicrounits:result.selection.estimatedCostMicrounits,forecastMakespanSeconds:result.selection.makespanSeconds})
}
for(const row of rows.filter(r=>r.version===2)){
 const paired=rows.find(r=>r.version===3&&r.seed===row.seed&&r.stratum===row.stratum)
 assert.deepEqual(row.route,paired.route)
}
const payload={schemaVersion:1,protocol:'webhook-wire-validation-v1',paidCalls:0,legacyCompatibility:await calibrationCompatibility(),
 strictCompatibility:await strictWireCompatibility(),maximumAttempts:rows.length,maximumCalls:rows.reduce((n,r)=>n+r.route.length,0),
 fixedForecastCostMicrounits:rows.reduce((n,r)=>n+r.forecastCostMicrounits,0),rows}
console.log(JSON.stringify({...payload,artifactHash:hash(payload)},null,2))
