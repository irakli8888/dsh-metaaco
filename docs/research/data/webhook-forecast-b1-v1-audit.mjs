// Run from the pinned B1 source checkout:
// node docs/research/data/webhook-forecast-b1-v1-audit.mjs /path/to/execution
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const fromSource = path => import(pathToFileURL(resolve(path)))
const { hash } = await fromSource('src/selector/contracts.js')
const { canonicalJson } = await fromSource('src/contracts/bank.js')
const { StrategyBank } = await fromSource('src/bank/index.js')
const { readFeedback } = await fromSource('src/feedback/index.js')
const { createWebhookB1ForecastPolicy } = await fromSource('src/experiments/node-forecast-policy.js')
const { calibrationCompatibility, extractNodeCalibrationObservations } = await fromSource('src/experiments/node-calibration.js')
const { buildTrainingEvidence } = await fromSource('src/experiments/scenario-training.js')
const { prepareWebhookB1Round, summarizeWebhookB1 } = await fromSource('src/experiments/webhook-forecast-b1.js')
const { webhookB1Cell, WEBHOOK_B1_ARMS, WEBHOOK_B1_SEEDS } = await fromSource('src/experiments/webhook-forecast-b1-contract.js')
const { planScenarioJob } = await fromSource('src/experiments/scenario-study.js')

const root = resolve(process.argv[2])
const read = path => readFileSync(join(root,path))
const json = path => JSON.parse(read(path))
const sha = path => createHash('sha256').update(read(path)).digest('hex')
const equal = (a,b,label) => assert.equal(canonicalJson(a),canonicalJson(b),label)
const launch = json('paid-launch.json'), preview = json('preview.json')
const summary = json('study/summary.json'), manifest = json('study/manifest.json')
const finalPolicies = json('study/webhook-b1-policy-final.json')
const finalRefs = json('study/frozen-training-refs.json')
const exported = read('study/bank-export.jsonl').toString().trim().split('\n').map(JSON.parse)
const values = type => exported.filter(row=>row.type===type).map(row=>row.value)
const attempts = new Map(values('attempt').map(a=>[a.attemptId,a]))
const decisions = new Map(summary.rows.map(row=>[row.attemptId,json('study/decisions/'+row.attemptId+'.json')]))
const {configHash,startedAt,...config} = manifest
assert.equal(configHash,hash(config))
assert.equal(manifest.provenance.commit,launch.sourceCommit)
assert.equal(manifest.provenance.archiveSha256,sha('source.tar'))
assert.equal(read('paid-exit').toString().trim(),'0')
assert.equal(read('preflight-exit').toString().trim(),'0')
assert.equal(summary.finished,true)
assert.equal(summary.stopReason,null)
assert.equal(attempts.size,launch.maximumAttempts)
assert.equal(summary.rows.length,attempts.size)
equal(await calibrationCompatibility(),manifest.compatibility)
for(const [path,digest] of Object.entries(launch.evidenceSha256))assert.equal(sha(path),digest,path)

const observations=[],rows=[],priorRows=new Map()
const bank=new StrategyBank({dataDir:join(root,'study','bank')})
try {
  for (const row of summary.rows) {
    const d=decisions.get(row.attemptId),a=attempts.get(row.attemptId)
    const cell=webhookB1Cell(row.arm,row.seed)
    const {decisionHash,...payload}=d
    assert.equal(decisionHash,hash(payload))
    assert.equal(d.protocol,manifest.id)
    assert.equal(d.arm,row.arm)
    assert.equal(d.seed,row.seed)
    assert.equal(d.round,row.round)
    assert.equal(a.request.taskId,cell.taskId)
    assert.equal(d.taskId,cell.taskId)
    equal(row.feedbackBefore,d.history)
    const {revision,snapshot}=readFeedback(bank,d.history)
    assert.equal(revision.manifest.experimentId,cell.experimentId)
    equal(snapshot.trainingTaskIds,[cell.taskId])
    const previous=priorRows.get(cell.key)??[]
    equal(snapshot.records.map(r=>r.attemptId),previous.map(r=>r.attemptId),'sealed arm/seed lineage')
    assert.equal(previous.length,row.round)
    assert.ok(Date.parse(snapshot.cutoff)<=Date.parse(a.startedAt))
    assert.ok(previous.every(r=>Date.parse(attempts.get(r.attemptId).finishedAt)<=Date.parse(a.startedAt)))
    const evidence=buildTrainingEvidence(snapshot.records,decisions,cell.taskId)
    equal(evidence.observedAttemptIds,d.observedAttemptIds)
    equal(evidence.qualityEvidence,d.qualityEvidence)
    equal(d.warmStartChoices,[])
    const policy=createWebhookB1ForecastPolicy(manifest.nodePriorArtifact,{arm:row.arm,seed:row.seed,bank,feedback:d.history,decisions})
    equal(policy,d.planned.nodeForecastPolicy??null,'recreated forecast policy')
    const {job,training,searchMode,forecast}=prepareWebhookB1Round(manifest.tasks[0],
      {arm:row.arm,seed:row.seed,round:row.round,budgetMicrounits:manifest.budgetMicrounits})
    job.policy=revision.policy
    equal(training,d.intervention)
    equal(forecast,d.forecast)
    const replanned=await planScenarioJob(job,{searchMode,nodeForecastPolicy:policy,training:{...evidence,...training}})
    equal(replanned,d.planned,'recreated deterministic solver output')
    assert.equal(a.state,row.state)
    assert.equal(a.outcome.measured.coverageComplete,true)
    assert.equal(a.outcome.dagNodes.coverageComplete,true)
    assert.equal(a.outcome.measured.observedCallCount,row.modelCalls)
    assert.equal(a.outcome.estimates.costMicrounits,d.costMicrounits)
    assert.equal(a.outcome.estimates.wallTimeMs,d.planned.selection.makespanSeconds*1000)
    const measurement=extractNodeCalibrationObservations(a,d)
    observations.push(...measurement.observations)
    const cost=a.outcome.calculated.costs[0].microunits
    assert.equal(cost,row.costs[0].microunits)
    assert.equal(cost,measurement.observations.reduce((n,o)=>n+(o.costMicrounits??0),0))
    assert.equal(measurement.observations.length,row.modelCalls)
    const failure=a.outcome.dagNodes.nodes.filter(n=>n.state==='failed').map(n=>{
      assert.equal(n.reason,'Independent GREEN gate did not pass')
      return {nodeId:n.nodeId,category:'independent-green-gate'}
    })
    const verifiedSuccess=a.state==='succeeded'&&a.evaluation?.provenance?.source==='independent-node-evaluator'
      &&a.evaluation.status==='success'&&a.evaluation.correctness==='passed'&&a.evaluation.tddCompliance==='passed'
    assert.equal(verifiedSuccess,row.verifiedSuccess)
    if(!verifiedSuccess)assert.ok(failure.length)
    const route=d.route
    const sanitized={attemptId:row.attemptId,arm:row.arm,seed:row.seed,round:row.round,state:row.state,
      verifiedSuccess,acceptancePassed:row.acceptancePassed,correctness:row.correctness,tddCompliance:row.tddCompliance,
      routeId:row.routeId,route,historyAttemptIds:d.observedAttemptIds,qualityEvidence:d.qualityEvidence,
      forecastPolicyHash:policy?.policyHash??null,adaptiveObservations:policy?.history?.observations.length??0,
      decisionHash,decisionFileSha256:sha('study/decisions/'+row.attemptId+'.json'),
      forecastCostMicrounits:d.costMicrounits,forecastMakespanSeconds:d.planned.selection.makespanSeconds,
      score:d.planned.selection.score,initialScore:d.planned.selection.trace.evaluations[0].objective,
      solverEvaluations:d.planned.selection.evaluations,selectionWallTimeMs:row.selectionWallTimeMs,
      modelCalls:row.modelCalls,costs:row.costs,totalWallTimeMs:row.totalWallTimeMs,
      exploration:d.planned.selection.exploration??null,failures:failure,
      nodes:d.planned.nodeForecasts.nodes.map(n=>{
        const actual=measurement.observations.find(o=>o.nodeId===n.nodeId)
        return {nodeId:n.nodeId,role:n.role,model:n.model.model,
          fixedCostMicrounits:n.fixedCostMicrounits??n.costMicrounits,fixedDurationSeconds:n.fixedDurationSeconds??n.durationSeconds,
          forecastCostMicrounits:n.costMicrounits,forecastDurationSeconds:n.durationSeconds,
          adaptiveObservationCount:n.adaptiveObservationCount??0,
          actualTimeMs:actual?.timeMs??null,actualCostMicrounits:actual?.costMicrounits??null,
          exclusion:measurement.exclusions.find(x=>x.nodeId===n.nodeId)?.reason??null}
      })}
    rows.push(sanitized)
    priorRows.set(cell.key,[...previous,sanitized])
  }
  for(const arm of WEBHOOK_B1_ARMS)for(const seed of WEBHOOK_B1_SEEDS){
    const cell=webhookB1Cell(arm,seed),feedback=finalRefs[cell.key].feedback
    equal(readFeedback(bank,feedback).snapshot.records.map(r=>r.attemptId),priorRows.get(cell.key).map(r=>r.attemptId))
    equal(createWebhookB1ForecastPolicy(manifest.nodePriorArtifact,{arm,seed,bank,feedback,decisions}),finalPolicies[cell.key])
  }
}finally{bank.close()}
const series=summary.budget.budgetId
const reservations=values('budgetReservation').filter(r=>r.budgetId===series)
const settlements=values('budgetSettlement').filter(r=>r.budgetId===series)
const callCount=rows.reduce((n,r)=>n+r.modelCalls,0)
assert.equal(callCount,reservations.length)
assert.equal(callCount,settlements.length)
assert.equal(new Set(reservations.map(r=>r.reservationId)).size,callCount)
equal(settlements.map(r=>r.reservationId).sort(),reservations.map(r=>r.reservationId).sort())
const spent=settlements.reduce((sum,r)=>sum+r.actualMicrounits,0)
assert.equal(spent,rows.reduce((n,r)=>n+r.costs[0].microunits,0))
assert.equal(spent,summary.budget.spentMicrounits)
assert.equal(summary.budget.heldMicrounits,0)
assert.equal(summary.budget.violated,false)
assert.equal(summary.budget.remainingMicrounits,launch.authorizedBudgetMicrounits-spent)
equal(summarizeWebhookB1(rows),summary.b1Metrics,'recomputed endpoints')
const evidenceFiles=['paid-launch.json','paid-exit','paid-ended','study/manifest.json','study/summary.json',
  'study/bank-export.jsonl','study/journal.jsonl','study/webhook-b1-policy-final.json','study/frozen-training-refs.json']
console.log(JSON.stringify({schemaVersion:1,protocol:manifest.id,launch,endedAt:read('paid-ended').toString().trim(),
  evidenceSha256:Object.fromEntries(evidenceFiles.map(f=>[f,sha(f)])),priorArtifactHash:manifest.nodePriorArtifact.artifactHash,
  compatibility:manifest.compatibility,taskId:manifest.tasks[0].request.taskId,
  outcome:{attempts:rows.length,successful:rows.filter(r=>r.verifiedSuccess).length,modelCalls:callCount,
    missingNodes:rows.flatMap(r=>r.nodes).filter(n=>n.actualTimeMs===null).length,spentMicrounits:spent,
    remainingMicrounits:summary.budget.remainingMicrounits,heldMicrounits:summary.budget.heldMicrounits,budgetViolated:summary.budget.violated},
  metrics:summary.b1Metrics,rows,observations},null,2))
