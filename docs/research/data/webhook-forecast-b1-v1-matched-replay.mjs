/** Post-B1 matched-history route replay; no LLM dispatch. */
import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { hash } from '../../../src/selector/contracts.js'
import { canonicalJson } from '../../../src/contracts/bank.js'
import { webhookForecastB1Task } from '../../../examples/webhook-scenario/forecast-train.js'
import { prepareWebhookB1Round } from '../../../src/experiments/webhook-forecast-b1.js'
import { planScenarioJob } from '../../../src/experiments/scenario-study.js'
import { routeIdentity } from '../../../src/experiments/skill-search.js'
import { createNodeForecastPolicy } from '../../../src/experiments/node-forecast-policy.js'
import { calibrationCompatibility,predictNodeForecast,summarizeNodeCalibration } from '../../../src/experiments/node-calibration.js'

const load=async path=>JSON.parse(await readFile(new URL(path,import.meta.url),'utf8'))
const audit=await load('./webhook-forecast-b1-v1-results.json')
const candidate=await load('./node-priors-legacy-v1.json')
const frozen=createNodeForecastPolicy(candidate)
const compatibility=await calibrationCompatibility()
assert.equal(audit.priorArtifactHash,candidate.artifactHash)
assert.equal(canonicalJson(audit.compatibility),canonicalJson(compatibility))
const empty=summarizeNodeCalibration([],compatibility)
const task=await webhookForecastB1Task()
const comparisons=[]
for(const observed of audit.rows.filter(row=>row.round>=2)){
  const ids=new Set(observed.historyAttemptIds)
  const past=audit.observations.filter(o=>ids.has(o.attemptId))
  const modes=['A0','A1','A2','A3','S',...(observed.round===2?['E']:[])]
  const results=[]
  for(const mode of modes){
    const {job,training,searchMode,forecast}=prepareWebhookB1Round(task,{arm:mode,seed:observed.seed,round:observed.round,budgetMicrounits:audit.launch.authorizedBudgetMicrounits})
    if(mode!=='A0'&&mode!=='S'){
      const prior=forecast.initial==='legacy'?frozen.prior:empty
      job.skills=Object.fromEntries(Object.entries(job.skills).map(([id,routes])=>[id,routes.map(route=>{
        const descriptor=JSON.parse(route.prompt),pricing=job.prices[route.model.model].pricing
        const fixed={role:descriptor.skill,...route.model,modelRevision:pricing.modelRevision,promptContract:descriptor.kind,
          tariffHash:hash(pricing),durationSeconds:route.seconds,costMicrounits:route.costMicrounits}
        const predicted=predictNodeForecast(prior,fixed,compatibility,forecast.adaptive?past:[])
        return {...route,seconds:predicted.durationSeconds,costMicrounits:predicted.costMicrounits}
      })]))
    }
    const planned=await planScenarioJob(job,{searchMode,training:{...training,qualityEvidence:observed.qualityEvidence}})
    results.push({mode,route:JSON.parse(routeIdentity(planned.plan)),score:planned.selection.score,initialScore:planned.selection.trace.evaluations[0].objective,
      makespanSeconds:planned.selection.makespanSeconds,costMicrounits:planned.selection.estimatedCostMicrounits,
      evaluations:planned.selection.evaluations,exploration:planned.selection.exploration??null})
  }
  const actual=results.find(r=>r.mode===(observed.arm==='E'&&observed.round===3?'A3':observed.arm))
  assert.equal(canonicalJson(actual.route),canonicalJson(observed.route))
  assert.equal(actual.score,observed.score)
  assert.equal(actual.costMicrounits,observed.forecastCostMicrounits)
  const route=mode=>canonicalJson(results.find(r=>r.mode===mode).route)
  const changes=Object.fromEntries([['A1','A0'],['A2','A0'],['A3','A2'],['A3','A0'],['A0','S'],...(observed.round===2?[['E','A3']]:[])]
    .map(([mode,base])=>[mode+'_vs_'+base,route(mode)!==route(base)]))
  comparisons.push({attemptId:observed.attemptId,arm:observed.arm,seed:observed.seed,round:observed.round,historyAttemptIds:observed.historyAttemptIds,historyObservations:past.length,
    qualityEvidenceHash:hash(observed.qualityEvidence),changes,results})
}
const counts={}
for(const row of comparisons)for(const [comparison,changed] of Object.entries(row.changes)){
  counts[comparison]??={cells:0,changed:0};counts[comparison].cells++;counts[comparison].changed+=Number(changed)
}
const payload={schemaVersion:1,protocol:'webhook-forecast-b1m-v1',paidCalls:0,auditHash:hash(audit),comparisons,counts}
await writeFile(resolve(process.argv[2]),JSON.stringify({...payload,artifactHash:hash(payload)},null,2)+'\n',{flag:'wx'})
console.log(JSON.stringify(counts))
