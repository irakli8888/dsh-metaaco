// Offline preview only. Adaptive arms have no prior B1 measurements yet.
import { readFile } from 'node:fs/promises'
import { webhookForecastB1Task } from './webhook-scenario/forecast-train.js'
import { WEBHOOK_B1_ID, WEBHOOK_B1_ARMS, WEBHOOK_B1_SEEDS, WEBHOOK_B1_ROUNDS, prepareWebhookB1Round } from '../src/experiments/webhook-forecast-b1.js'
import { planScenarioJob } from '../src/experiments/scenario-study.js'
import { createNodeForecastPolicy } from '../src/experiments/node-forecast-policy.js'

const task = await webhookForecastB1Task()
const artifact = JSON.parse(await readFile(new URL('../docs/research/data/node-priors-legacy-v1.json',import.meta.url)))
const frozen = createNodeForecastPolicy(artifact)
const proposedBudgetMicrounits = 5000000
const rows = []
for (const round of Array.from({length:WEBHOOK_B1_ROUNDS},(_,index)=>index)) {
  for (const seed of WEBHOOK_B1_SEEDS) for (const arm of WEBHOOK_B1_ARMS) {
    const {job,training,searchMode,forecast} = prepareWebhookB1Round(task,{arm,seed,round,budgetMicrounits:proposedBudgetMicrounits})
    const policy = forecast.initial === 'legacy' ? frozen : null
    const planned = await planScenarioJob(job,{training,searchMode,nodeForecastPolicy:policy})
    rows.push({round,seed,arm,forecast,searchMode,solverSeed:job.seed,training,
      proposedRoute:planned.plan.tasks.map(t=>({nodeId:t.id,model:t.model,dependsOn:t.dependsOn})),
      coldStartCostMicrounits:planned.selection.estimatedCostMicrounits,
      coldStartMakespanSeconds:planned.selection.makespanSeconds,evaluations:planned.selection.evaluations,
      conservativeReserveFloor:2*job.prices['deepseek-v4-pro'].upperBoundMicrounits})
  }
}
console.log(JSON.stringify({schemaVersion:1,protocol:WEBHOOK_B1_ID,paidCalls:0,
  state:'offline matrix preview; adaptive B1 runner and separate authorization pending',
  taskId:task.request.taskId,taskHashes:task.hashes,priorArtifactHash:artifact.artifactHash,
  proposedBudgetMicrounits,conservativeReserveFloor:rows[0].conservativeReserveFloor,
  maximumAttempts:rows.length,maximumPotentialCalls:rows.reduce((n,r)=>n+(r.round===0?2:r.round===1?6:9),0),
  coldStartPlannedCalls:rows.reduce((n,r)=>n+r.proposedRoute.length,0),
  coldStartForecastCostMicrounits:rows.reduce((n,r)=>n+r.coldStartCostMicrounits,0),rows},null,2))
