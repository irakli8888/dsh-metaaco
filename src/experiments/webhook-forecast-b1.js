import { prepareScenarioJob, STRUCTURAL_INIT_ONLY } from './scenario-study.js'
import { seededIndex } from '../selector/index.js'

export const WEBHOOK_B1_ID = 'webhook-forecast-b1-v1'
export const WEBHOOK_B1_ARMS = Object.freeze(['A0', 'A1', 'A2', 'A3', 'S', 'E'])
export const WEBHOOK_B1_SEEDS = Object.freeze([7, 11])
export const WEBHOOK_B1_ROUNDS = 4

/** Shared predispatch interventions; no outcome from another arm or seed. */
export function prepareWebhookB1Round(task, { arm, seed, round, budgetMicrounits }) {
  if (task.split !== 'train' || task.request.taskId !== 'webhook-retry-v3-forecast-b1-train-v1'
    || !WEBHOOK_B1_ARMS.includes(arm) || !WEBHOOK_B1_SEEDS.includes(seed)
    || !Number.isInteger(round) || round < 0 || round >= WEBHOOK_B1_ROUNDS
    || !Number.isSafeInteger(budgetMicrounits) || budgetMicrounits <= 0) {
    throw Error('Invalid Webhook B1 round')
  }
  const job = prepareScenarioJob(task, { seed: seededIndex(seed, task.request.taskId+'/'+round, 0xffffffff) })
  job.policy.maxCostMicrounits = budgetMicrounits
  const training = { warmStartChoices: [], exploreTraining: arm === 'E' && round === 2 }
  if (round < 2) {
    const components = round === 1
    const active = components
      ? ['design', 'implement-a', 'implement-b', 'implement-c', 'integrate', 'refactor']
      : ['implement', 'refactor']
    const retained = new Set(['implement', ...active])
    job.skills = Object.fromEntries(Object.entries(job.skills).filter(([id]) => retained.has(id)))
    const model = (seed === 7) === (round === 0) ? 'deepseek-flash' : 'deepseek-v4-pro'
    training.requiredLayout = components ? 'components' : 'monolith'
    training.requiredSkills = components ? ['design'] : []
    training.requiredRoutes = Object.fromEntries([...retained].map(id => [id, { provider:'deepseek', model }]))
  }
  return {
    job, training, searchMode: arm === 'S' ? STRUCTURAL_INIT_ONLY : null,
    forecast: { initial: ['A2','A3','E'].includes(arm) ? 'legacy' : 'fixed',
      adaptive: ['A1','A3','E'].includes(arm) },
  }
}
