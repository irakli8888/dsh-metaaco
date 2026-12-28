import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { learningTasks } from '../../examples/learning-tasks/index.js'
import { prepareScenarioJob, planScenarioJob } from '../../src/experiments/scenario-study.js'
import * as policy from '../../src/experiments/node-forecast-policy.js'
import { fixture } from '../fixtures/adaptive.js'

const candidate = JSON.parse(await readFile(new URL('../../docs/research/data/node-priors-legacy-v1.json', import.meta.url), 'utf8'))

test('frozen candidate supplies per-node predictions to real solver without changing the base catalog', async () => {
  const [task] = await learningTasks()
  const job = prepareScenarioJob(task, { seed: 7 })
  const fixed = structuredClone(job)
  const forecast = policy.createNodeForecastPolicy(candidate)
  const planned = await planScenarioJob(job, { nodeForecastPolicy: forecast })
  assert.deepEqual(job, fixed)
  assert.equal(planned.nodeForecastPolicy.priorArtifactHash, candidate.artifactHash)
  assert.equal(planned.forecastCatalog.length, Object.values(job.skills).reduce((n, r) => n + r.length, 0))
  assert.equal(planned.forecastCatalog.find(r => r.skillId === 'implement' && r.model.model === 'deepseek-flash').durationSeconds, 5)
  const fallback = planned.forecastCatalog.find(r => r.skillId === 'review' && r.model.model === 'deepseek-flash')
  assert.equal(fallback.durationSeconds, 10)
  assert.equal(fallback.adaptiveObservationCount, 0)
  assert.equal(fallback.forecastReason, 'no-matching-calibration-observations')
  assert.equal(planned.nodeForecasts.nodes.reduce((n, r) => n + r.costMicrounits, 0), planned.selection.estimatedCostMicrounits)
  for (const row of planned.nodeForecasts.nodes) assert.equal(row.durationSeconds, planned.selection.problem.durationEstimatesSeconds[row.nodeId])
  assert.ok(planned.selection.evaluations <= 100)
  assert.equal((await planScenarioJob(job)).nodeForecastPolicy, undefined)
})

test('tampered prior cannot enter planning; different seed or protocol cannot supply history', t => {
  assert.throws(() => policy.createNodeForecastPolicy({ ...candidate, observations: [] }), /artifact hash/)
  const f = fixture(t)
  assert.throws(() => policy.createNodeForecastPolicy(candidate, { mode: 'adaptive', bank: f.bank, feedback: f.feedback,
    decisions: new Map(), seed: 7 }), /lineage/)
})

test('forecast costs cannot admit Pro when its trusted per-call reserve exceeds cap', async () => {
  const [task] = await learningTasks()
  const job = prepareScenarioJob(task, { seed: 7 })
  job.policy.maxCostMicrounits = job.prices['deepseek-v4-pro'].upperBoundMicrounits - 1
  const forecast = policy.createNodeForecastPolicy(candidate)
  const planned = await planScenarioJob(job, { nodeForecastPolicy: forecast })
  assert.deepEqual(planned.catalogFilter.unavailableModels, ['deepseek-v4-pro'])
  assert.ok(planned.forecastCatalog.every(r => r.model.model === 'deepseek-flash'))
  assert.ok(planned.plan.tasks.every(r => r.model.model === 'deepseek-flash'))
  await assert.rejects(planScenarioJob(job, { nodeForecastPolicy: { ...forecast, mode: 'adaptive' } }), /policy hash/)
})

test('incompatible prompt runtime retains fixed estimates with explicit reason', async () => {
  const { summarizeNodeCalibration } = await import('../../src/experiments/node-calibration.js')
  const {hash} = await import('../../src/selector/contracts.js')
  const {artifactHash,...payload}=structuredClone(candidate)
  payload.calibration=summarizeNodeCalibration(payload.observations,{...payload.calibration.compatibility,promptRuntimeHash:'different-runtime'})
  const incompatible={...payload,artifactHash:hash(payload)}
  const [task]=await learningTasks(),job=prepareScenarioJob(task)
  const planned=await planScenarioJob(job,{nodeForecastPolicy:policy.createNodeForecastPolicy(incompatible)})
  assert.ok(planned.forecastCatalog.every(r=>r.durationSeconds===r.fixedDurationSeconds&&r.costMicrounits===r.fixedCostMicrounits&&r.forecastReason==='incompatible-calibration'))
})
