import { webhookScenario } from './index.js'
import { WEBHOOK_B1_TASK_ID, WEBHOOK_B1_ID } from '../../src/experiments/webhook-forecast-b1-contract.js'

export const WEBHOOK_FORECAST_TASK_ID = 'webhook-retry-v3-forecast-train-v1'

export async function webhookForecastTrainTask() {
  const original = await webhookScenario({ version: 3 })
  return { ...original, split: 'train', request: { ...original.request, taskId: WEBHOOK_FORECAST_TASK_ID,
    provenance: { ...original.request.provenance, study: 'webhook-forecast-a-v1' } } }
}

export async function webhookForecastB1Task() {
  const original = await webhookScenario({ version: 3 })
  return { ...original, split: 'train', request: { ...original.request, taskId: WEBHOOK_B1_TASK_ID,
    provenance: { ...original.request.provenance, study: WEBHOOK_B1_ID } } }
}
