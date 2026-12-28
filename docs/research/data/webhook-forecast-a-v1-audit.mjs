// Run from the root of the pinned execution checkout:
// node docs/research/data/webhook-forecast-a-v1-audit.mjs /path/to/execution
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const fromSource = path => import(pathToFileURL(resolve(path)))
const { hash } = await fromSource('src/selector/contracts.js')
const { canonicalJson } = await fromSource('src/contracts/bank.js')
const { calibrationCompatibility, extractNodeCalibrationObservations } = await fromSource('src/experiments/node-calibration.js')
const { createNodeForecastPolicy } = await fromSource('src/experiments/node-forecast-policy.js')
const { shadowPredictions, scoreWebhookShadowAttempt } = await fromSource('src/experiments/webhook-forecast-shadow.js')
const root = resolve(process.argv[2])
const read = path => readFileSync(join(root, path))
const json = path => JSON.parse(read(path))
const sha = path => createHash('sha256').update(read(path)).digest('hex')
const equal = (a, b, context) => assert.equal(canonicalJson(a), canonicalJson(b), context)
const launch = json('paid-launch.json'), preview = json('preview.json')
const summary = json('study/summary.json'), manifest = json('study/manifest.json')
const histories = json('study/webhook-shadow-history-final.json')
const bank = read('study/bank-export.jsonl').toString().trim().split('\n').map(JSON.parse)
const values = type => bank.filter(row => row.type === type).map(row => row.value)
const attempts = new Map(values('attempt').map(row => [row.attemptId, row]))
const prior = manifest.nodePriorArtifact, frozen = createNodeForecastPolicy(prior)
const compatibility = await calibrationCompatibility()
const { configHash, startedAt, ...config } = manifest
assert.equal(configHash, hash(config))
assert.equal(manifest.provenance.commit, launch.sourceCommit)
assert.equal(manifest.provenance.archiveSha256, sha('source.tar'))
assert.equal(read('paid-exit').toString().trim(), '0')
assert.equal(read('preflight-exit').toString().trim(), '0')
assert.equal(summary.finished, true)
assert.equal(summary.stopReason, null)
assert.equal(attempts.size, launch.maximumAttempts)
equal(manifest.compatibility, compatibility)
for (const [path, digest] of Object.entries(launch.evidenceSha256)) assert.equal(sha(path), digest, path)

const priorAttempts = new Map()
const observations = []
const rows = []
const failureCategory = reason => {
  if (reason === 'Independent GREEN gate did not pass') return 'independent-green-gate'
  if (reason?.includes('Notes must contain only the assigned note file')) return 'note-file-contract'
  if (reason?.includes('Bad escaped character in JSON')) return 'invalid-json'
  throw new Error('Unexpected failure category')
}
function reconstruct(history, seed) {
  const previous = priorAttempts.get(seed) ?? []
  equal(history.attemptIds, previous.map(r => r.attempt.attemptId), 'history attempt IDs')
  assert.equal(history.seed, seed)
  const measured = previous.map(({attempt, decision}) => extractNodeCalibrationObservations(attempt, decision))
  const eligible = measured.flatMap(x => x.observations)
  const exclusions = measured.flatMap(x => x.exclusions)
  equal(history.observations, eligible, 'sealed history observations')
  equal(history.exclusions, exclusions, 'sealed history exclusions')
  return { ...history, observations: eligible, exclusions }
}

for (const recorded of summary.rows) {
  const id = recorded.attemptId, attempt = attempts.get(id)
  const decision = json('study/decisions/' + id + '.json')
  const { decisionHash, ...payload } = decision
  assert.equal(decisionHash, hash(payload))
  assert.equal(decision.attemptId, id)
  assert.equal(attempt.request.taskId, decision.taskId)
  assert.equal(recorded.state, attempt.state)
  assert.equal(recorded.seed, decision.seed)
  assert.equal(recorded.round, decision.round)
  assert.equal(attempt.outcome.measured.coverageComplete, true)
  assert.equal(attempt.outcome.dagNodes.coverageComplete, true)
  assert.equal(attempt.outcome.measured.observedCallCount, recorded.modelCalls)
  assert.ok(['succeeded','failed'].includes(attempt.state))
  const history = reconstruct(decision.shadowForecasts.history, decision.seed)
  equal(history.feedback, decision.history)
  assert.ok(Date.parse(history.cutoff) <= Date.parse(attempt.startedAt))
  for (const previous of priorAttempts.get(decision.seed) ?? []) {
    assert.ok(Date.parse(previous.attempt.finishedAt) <= Date.parse(attempt.startedAt))
  }
  const predicted = shadowPredictions(decision.planned.nodeForecasts, frozen, compatibility, history)
  equal(predicted, decision.shadowForecasts, 'recomputed predispatch forecasts')
  const score = scoreWebhookShadowAttempt(attempt, decision)
  equal(score, recorded.shadowMeasurements, 'actual and forecast pairs')
  const measurement = extractNodeCalibrationObservations(attempt, decision)
  observations.push(...measurement.observations)
  const cost = attempt.outcome.calculated.costs[0].microunits
  assert.equal(score.reduce((sum, node) => sum + (node.actual.costMicrounits ?? 0), 0), cost)
  const failed = attempt.outcome.dagNodes.nodes.filter(node => node.state === 'failed')
  const failure = failed.length ? { nodeId: failed[0].nodeId, category: failureCategory(failed[0].reason) } : null
  if (attempt.state === 'succeeded') assert.equal(attempt.evaluation.status, 'success')
  else assert.ok(failure)
  rows.push({ attemptId: id, seed: recorded.seed, round: recorded.round, state: attempt.state,
    evaluationStatus: attempt.evaluation.status, correctness: attempt.evaluation.correctness ?? null,
    tddCompliance: attempt.evaluation.tddCompliance ?? null, failure,
    modelCalls: recorded.modelCalls, costMicrounits: cost, totalWallTimeMs: recorded.totalWallTimeMs,
    route: decision.route,
    decisionHash, shadowHash: predicted.shadowHash,
    decisionFileSha256: sha('study/decisions/' + id + '.json'), historyAttemptIds: history.attemptIds,
    measuredHistoryCount: history.observations.length, nodes: score })
  const previous = priorAttempts.get(decision.seed) ?? []
  priorAttempts.set(decision.seed, [...previous, {attempt, decision}])
}
for (const [seed, history] of Object.entries(histories)) {
  reconstruct(history, Number(seed))
  equal(history.feedback, summary.rows.filter(r=>r.seed===Number(seed)).at(-1).feedbackAfter)
}
const series = summary.budget.budgetId
const reservations = values('budgetReservation').filter(row=>row.budgetId===series)
const settlements = values('budgetSettlement').filter(row=>row.budgetId===series)
const reservedIds = new Set(reservations.map(r=>r.reservationId))
const settledIds = new Set(settlements.map(r=>r.reservationId))
assert.equal(reservedIds.size, reservations.length)
assert.equal(settledIds.size, settlements.length)
equal([...settledIds].sort(), [...reservedIds].sort())
const callCount = rows.reduce((n,row)=>n+row.modelCalls,0)
assert.equal(callCount, reservations.length)
const spent = settlements.reduce((n,row)=>n+row.actualMicrounits,0)
assert.equal(spent, rows.reduce((n,row)=>n+row.costMicrounits,0))
assert.equal(spent, summary.budget.spentMicrounits)
assert.equal(summary.budget.heldMicrounits, 0)
assert.equal(summary.budget.violated, false)
assert.equal(summary.budget.remainingMicrounits, launch.authorizedBudgetMicrounits-spent)

const nodes = rows.flatMap(r=>r.nodes)
assert.equal(nodes.length, launch.maximumCalls)
function recompute(nodes, stored) {
  for (const [actual, estimate, unit] of [['timeMs','durationSeconds',1000],['costMicrounits','costMicrounits',1]]) {
    const matched = nodes.filter(n=>n.actual[actual]!==null)
    assert.equal(stored[actual].matchedNodes, matched.length)
    for (const arm of ['A0','A1','A2','A3']) {
      const errors = matched.map(n=>n.arms[arm][estimate]*unit-n.actual[actual])
      const mae = errors.length ? errors.reduce((n,e)=>n+Math.abs(e),0)/errors.length : null
      const bias = errors.length ? errors.reduce((n,e)=>n+e,0)/errors.length : null
      assert.equal(stored[actual].arms[arm].mae,mae)
      assert.equal(stored[actual].arms[arm].bias,bias)
    }
  }
}
recompute(nodes,summary.shadowMetrics.all)
for (const [seed, metrics] of Object.entries(summary.shadowMetrics.bySeed)) recompute(nodes.filter(n=>n.seed===Number(seed)),metrics)
for (const [group, metrics] of Object.entries(summary.shadowMetrics.byRoleModel)) recompute(nodes.filter(n=>n.role+'/'+n.model.model===group),metrics)
const evidenceFiles = ['paid-launch.json','paid-exit','paid-ended','study/manifest.json','study/summary.json',
  'study/bank-export.jsonl','study/journal.jsonl','study/webhook-shadow-history-final.json','study/frozen-training-refs.json']
const data = { schemaVersion:1, protocol:launch.protocol, launch, endedAt:read('paid-ended').toString().trim(),
  preview:{maximumAttempts:preview.maximumAttempts,maximumCalls:preview.maximumCalls,forecastCostMicrounits:preview.forecastCostMicrounits},
  evidenceSha256:Object.fromEntries(evidenceFiles.map(f=>[f,sha(f)])),
  outcome:{attempts:rows.length,successful:rows.filter(r=>r.state==='succeeded').length,modelCalls:callCount,
    missingNodes:nodes.filter(n=>n.actual.timeMs===null).length,spentMicrounits:spent,
    remainingMicrounits:summary.budget.remainingMicrounits,heldMicrounits:summary.budget.heldMicrounits,
    budgetViolated:summary.budget.violated},
  priorArtifactHash:prior.artifactHash,compatibility,metrics:summary.shadowMetrics,rows,observations }
console.log(JSON.stringify(data,null,2))
