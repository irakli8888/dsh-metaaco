export const WEBHOOK_B1_ID = 'webhook-forecast-b1-v1'
export const WEBHOOK_B1_TASK_ID = 'webhook-retry-v3-forecast-b1-train-v1'
export const WEBHOOK_B1_ARMS = Object.freeze(['A0', 'A1', 'A2', 'A3', 'S', 'E'])
export const WEBHOOK_B1_SEEDS = Object.freeze([7, 11])
export const WEBHOOK_B1_ROUNDS = 4
export const WEBHOOK_B1_PRIOR_HASH = '1109c9bb0076be2c6e812f0ff891188ca811152a7e174880b14bd5a497f1e58c'

export function webhookB1Cell(arm, seed) {
  if (!WEBHOOK_B1_ARMS.includes(arm) || !WEBHOOK_B1_SEEDS.includes(seed)) throw Error('Invalid Webhook B1 arm/seed')
  return { key: arm+'/'+seed, taskId: WEBHOOK_B1_TASK_ID+'-'+arm.toLowerCase()+'-seed-'+seed,
    experimentId: WEBHOOK_B1_ID+'/'+arm+'/seed-'+seed }
}

export function webhookB1Forecast(arm) {
  if (!WEBHOOK_B1_ARMS.includes(arm)) throw Error('Invalid Webhook B1 arm')
  return { initial: ['A2','A3','E'].includes(arm) ? 'legacy' : 'fixed',
    adaptive: ['A1','A3','E'].includes(arm) }
}
