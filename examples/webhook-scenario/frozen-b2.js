import { webhookScenario } from './index.js'

export async function webhookFrozenB2Task() {
  const original=await webhookScenario({version:3})
  return {...original,request:{...original.request,taskId:'webhook-retry-v3-frozen-b2-eval-v1'}}
}
