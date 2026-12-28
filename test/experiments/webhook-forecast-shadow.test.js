import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { webhookScenario } from '../../examples/webhook-scenario/index.js'
import { webhookForecastTrainTask } from '../../examples/webhook-scenario/forecast-train.js'
import { prepareScenarioJob, planScenarioJob } from '../../src/experiments/scenario-study.js'
import { webhookForecastStratum, shadowPredictions, scoreWebhookShadowAttempt, summarizeWebhookShadow } from '../../src/experiments/webhook-forecast-shadow.js'
import { calibrationCompatibility } from '../../src/experiments/node-calibration.js'
import { hash } from '../../src/selector/contracts.js'
import { createNodeForecastPolicy } from '../../src/experiments/node-forecast-policy.js'

const candidate = JSON.parse(await readFile(new URL('../../docs/research/data/node-priors-legacy-v1.json', import.meta.url)))
test('Webhook v3 train wrapper preserves public requirements and evaluator hashes', async () => {
  const original = await webhookScenario({ version: 3 }), train = await webhookForecastTrainTask()
  assert.equal(original.split, 'validation-candidate')
  assert.equal(train.split, 'train')
  assert.notEqual(train.request.taskId, original.request.taskId)
  assert.deepEqual(train.baseSnapshot, original.baseSnapshot)
  assert.deepEqual(train.request.testSpec, original.request.testSpec)
  assert.equal(train.request.description, original.request.description)
  assert.deepEqual(train.hashes, original.hashes)
})

test('each fixed Webhook stratum has exactly its declared DAG and model', async () => {
  const task = await webhookForecastTrainTask()
  for (const seed of [7, 11]) for (let round = 0; round < 6; round++) {
    const job = prepareScenarioJob(task, { seed }); job.policy.maxCostMicrounits = 5000000
    const stratum = webhookForecastStratum(job, round, seed)
    const planned = await planScenarioJob(stratum.job, { training: stratum.training })
    assert.deepEqual(planned.plan.tasks.map(t => t.id).sort(), [...stratum.activeSkills].sort())
    assert.ok(planned.plan.tasks.every(t => t.model.model === (seed === 7 ? 'deepseek-flash' : 'deepseek-v4-pro')))
  }
})

test('four forecasts share the same planned node; empty history leaves A1/A3 equal to their frozen counterparts', async () => {
  const task = await webhookForecastTrainTask(), job = prepareScenarioJob(task)
  job.policy.maxCostMicrounits = 5000000
  const stratum = webhookForecastStratum(job, 0, 7)
  const planned = await planScenarioJob(stratum.job, { training: stratum.training })
  const frozen = createNodeForecastPolicy(candidate)
  const compatibility = await calibrationCompatibility()
  const shadow = shadowPredictions(planned.nodeForecasts, frozen, compatibility, null)
  assert.equal(shadow.nodes.length, 2)
  for (const row of shadow.nodes) {
    assert.deepEqual(row.arms.A0, {durationSeconds:10,costMicrounits:row.arms.A1.costMicrounits})
    assert.equal(row.arms.A1.durationSeconds, row.arms.A0.durationSeconds)
    assert.equal(row.arms.A2.durationSeconds, row.arms.A3.durationSeconds)
    assert.equal(row.arms.A2.costMicrounits, row.arms.A3.costMicrounits)
  }
})

test('unmeasured nodes remain unknown and are excluded from the shared error denominator', async () => {
  const task = await webhookForecastTrainTask(), job = prepareScenarioJob(task)
  job.policy.maxCostMicrounits = 5000000
  const stratum = webhookForecastStratum(job, 0, 7)
  const planned = await planScenarioJob(stratum.job, { training: stratum.training })
  const shadowForecasts = shadowPredictions(planned.nodeForecasts, createNodeForecastPolicy(candidate), await calibrationCompatibility(), null)
  const payload = { protocol: 'webhook-forecast-a-v1', attemptId: 'failed', seed: 7, round: 0,
    logicalTaskId: task.request.taskId, planned, shadowForecasts }
  const decision = { ...payload, decisionHash: hash(payload) }
  const shadowMeasurements = scoreWebhookShadowAttempt({ attemptId: 'failed', state: 'failed' }, decision)
  assert.equal(shadowMeasurements.length, 2)
  assert.ok(shadowMeasurements.every(node => node.actual.timeMs === null && node.actual.costMicrounits === null && node.exclusion))
  const summary = summarizeWebhookShadow([{ shadowMeasurements }])
  assert.equal(summary.all.forecastNodes, 2)
  assert.equal(summary.all.timeMs.matchedNodes, 0)
  assert.equal(summary.all.costMicrounits.arms.A0.mae, null)
  assert.equal(summary.all.costMicrounits.comparisons.A2_vs_A0.relativeMaeReduction, null)
})
