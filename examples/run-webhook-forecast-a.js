import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { release } from 'node:os'
import { webhookForecastTrainTask } from './webhook-scenario/forecast-train.js'
import { prepareScenarioJob, planScenarioJob } from '../src/experiments/scenario-study.js'
import { runScenarioTraining } from '../src/experiments/scenario-training.js'
import { calibrationCompatibility } from '../src/experiments/node-calibration.js'
import { WEBHOOK_FORECAST_A_ID, webhookForecastStratum, shadowPredictions } from '../src/experiments/webhook-forecast-shadow.js'
import { createNodeForecastPolicy } from '../src/experiments/node-forecast-policy.js'
import { seededIndex } from '../src/selector/index.js'

const { values } = parseArgs({ options: {
  execute: { type: 'boolean', default: false }, out: { type: 'string' }, 'budget-microunits': { type: 'string' },
  'docker-image': { type: 'string' }, 'key-file': { type: 'string' }, 'source-commit': { type: 'string' },
  'source-archive': { type: 'string' },
} })
const tasks = [await webhookForecastTrainTask()], seeds = [7, 11], rounds = 6
const nodePriorArtifact = JSON.parse(await readFile(new URL('../docs/research/data/node-priors-legacy-v1.json', import.meta.url), 'utf8'))
const frozen = createNodeForecastPolicy(nodePriorArtifact)
const budget = Number(values['budget-microunits'] ?? 5000000)
if (!Number.isSafeInteger(budget) || budget <= 0 || budget > 5000000) throw new Error('Webhook forecast cap must be at most 5000000 microunits')
const compatibility = await calibrationCompatibility()
if (!values.execute) {
  const strata = []
  for (const task of tasks) for (const seed of seeds) for (let round = 0; round < rounds; round++) {
    const job = prepareScenarioJob(task, { seed: seededIndex(seed, `${task.request.taskId}/${round}`, 0xffffffff) })
    job.policy.maxCostMicrounits = budget
    const stratum = webhookForecastStratum(job, round, seed)
    const intervention = stratum.training
    const planned = await planScenarioJob(stratum.job, { training: intervention })
    strata.push({ taskId: task.request.taskId, seed, round, intervention, nodeForecasts: planned.nodeForecasts, shadowForecasts: shadowPredictions(planned.nodeForecasts, frozen, compatibility, null),
      estimatedCostMicrounits: planned.selection.estimatedCostMicrounits,
      reservationUpperSumMicrounits: planned.plan.tasks.reduce((sum, task) => sum + job.prices[task.model.model].upperBoundMicrounits, 0),
      reserveFloor: 2 * job.prices['deepseek-v4-pro'].upperBoundMicrounits })
  }
  console.log(JSON.stringify({ schemaVersion: 1, study: WEBHOOK_FORECAST_A_ID, paidCalls: 0, seeds, rounds,
    maximumAttempts: strata.length, maximumCalls: strata.reduce((n, c) => n + c.nodeForecasts.nodes.length, 0),
    proposedBudgetMicrounits: budget, conservativeReserveFloor: strata[0].reserveFloor,
    forecastCostMicrounits: strata.reduce((n, c) => n + c.estimatedCostMicrounits, 0),
    reservationUpperSumMicrounits: strata.reduce((n, c) => n + c.reservationUpperSumMicrounits, 0),
    split: { train: tasks.map(t => ({ id: t.request.taskId, hashes: t.hashes })), validation: [], test: [] },
    compatibility, strata }, null, 2))
} else {
  if (process.platform !== 'linux' || !/microsoft/i.test(release())) throw new Error('Paid Webhook forecast is reserved for the remote Lenovo WSL2 environment')
  if (!values.out || !values['budget-microunits'] || !/^sha256:[a-f0-9]{64}$/.test(values['docker-image'] ?? '')) {
    throw new Error('Execute requires fresh --out, explicitly authorized budget and pinned Docker image')
  }
  const root = fileURLToPath(new URL('../', import.meta.url))
  const sourceCommit = values['source-commit'] ?? execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error('Full source commit required')
  if (!values['source-archive'] && execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).trim()) {
    throw new Error('Execute requires a clean committed checkout or a pinned source archive')
  }
  const archiveSha256 = values['source-archive']
    ? createHash('sha256').update(await readFile(values['source-archive'])).digest('hex') : null
  const provenance = { commit: sourceCommit, archiveSha256, compatibility, node: process.version,
    python: execFileSync('python3', ['--version'], { encoding: 'utf8' }).trim(),
    packages: Object.fromEntries(await Promise.all(['@deepseek-ai/cordis', '@deepseek-ai/dsh-workflow-ptc', '@deepseek-ai/dsh-agent'].map(async name =>
      [name, JSON.parse(await readFile(new URL('../node_modules/' + name + '/package.json', import.meta.url), 'utf8')).version]))) }
  const key = process.env.DEEPSEEK_API_KEY ?? (values['key-file'] ? (await readFile(values['key-file'], 'utf8')).trim() : null)
  if (!key) throw new Error('API key required')
  const controller = new AbortController(), stop = () => controller.abort(new Error('Interrupted by operator'))
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  try {
    const result = await runScenarioTraining({ tasks, seeds, rounds, out: resolve(values.out), budgetMicrounits: budget,
      evaluationDockerImage: values['docker-image'], key, allowLlm: true, signal: controller.signal, provenance, protocol: WEBHOOK_FORECAST_A_ID, nodePriorArtifact })
    console.log(JSON.stringify(result, null, 2))
  } finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop) }
}
