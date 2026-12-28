// Offline-only preview; no provider dispatch or credential access.
import { readFile } from 'node:fs/promises'
import { learningTasks } from './learning-tasks/index.js'
import { prepareScenarioJob, planScenarioJob } from '../src/experiments/scenario-study.js'
import { createNodeForecastPolicy } from '../src/experiments/node-forecast-policy.js'

const candidate = JSON.parse(await readFile(new URL('../docs/research/data/node-priors-legacy-v1.json', import.meta.url), 'utf8'))
const policy = createNodeForecastPolicy(candidate)
const rows = []
for (const task of await learningTasks()) {
  const job = prepareScenarioJob(task, { seed: 7 })
  job.policy.maxCostMicrounits = 5000000
  for (const mode of ['fixed', 'frozen']) {
    const planned = await planScenarioJob(job, { nodeForecastPolicy: mode === 'frozen' ? policy : null })
    rows.push({ taskId: task.request.taskId, mode, seed: job.seed, budgetMicrounits: job.policy.maxCostMicrounits,
      resources: job.resources, forecastPolicyHash: planned.nodeForecastPolicy?.policyHash ?? null,
      forecastCatalog: planned.forecastCatalog ?? null, nodes: planned.nodeForecasts.nodes,
      makespanSeconds: planned.selection.makespanSeconds, estimatedCostMicrounits: planned.selection.estimatedCostMicrounits,
      localEvaluations: planned.selection.evaluations, trace: planned.selection.trace })
  }
}
console.log(JSON.stringify({ schemaVersion: 1, study: 'adaptive-node-forecasts-v1-preview', paidCalls: 0,
  priorArtifactHash: candidate.artifactHash, rows }, null, 2))
