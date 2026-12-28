import { webhookScenario } from './index.js'

export const WEBHOOK_FORECAST_TASK_ID = 'webhook-retry-v3-forecast-train-v1'

export async function webhookForecastTrainTask() {
  const original = await webhookScenario({ version: 3 })
  return { ...original, split: 'train', request: { ...original.request, taskId: WEBHOOK_FORECAST_TASK_ID,
    provenance: { ...original.request.provenance, study: 'webhook-forecast-a-v1' } } }
}

export async function webhookForecastB1Task() {
  const original = await webhookScenario({ version: 3 })
  return { ...original, split: 'train', request: { ...original.request, taskId: 'webhook-retry-v3-forecast-b1-train-v1',
    provenance: { ...original.request.provenance, study: 'webhook-forecast-b1-v1' } } }
}
