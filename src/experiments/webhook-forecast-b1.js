import { prepareScenarioJob, STRUCTURAL_INIT_ONLY } from './scenario-study.js'
import { seededIndex } from '../selector/index.js'

import { WEBHOOK_B1_ARMS, WEBHOOK_B1_SEEDS, WEBHOOK_B1_ROUNDS, WEBHOOK_B1_TASK_ID, webhookB1Forecast } from './webhook-forecast-b1-contract.js'
export { WEBHOOK_B1_ID, WEBHOOK_B1_ARMS, WEBHOOK_B1_SEEDS, WEBHOOK_B1_ROUNDS } from './webhook-forecast-b1-contract.js'

/** Shared predispatch interventions; no outcome from another arm or seed. */
export function prepareWebhookB1Round(task, { arm, seed, round, budgetMicrounits }) {
  if (task.split !== 'train' || task.request.taskId !== WEBHOOK_B1_TASK_ID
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
    forecast: webhookB1Forecast(arm),
  }
}

function observedSum(rows, value) {
  const values = rows.map(value)
  return values.length && values.every(Number.isFinite) ? values.reduce((sum,n)=>sum+n,0) : null
}

function usdCost(row) {
  return row.costs.find(cost=>cost.currency==='USD')
}

function median(values) {
  const ordered = [...values].sort((a,b)=>a-b)
  if (!ordered.length) return null
  const middle = Math.floor(ordered.length/2)
  return ordered.length%2 ? ordered[middle] : (ordered[middle-1]+ordered[middle])/2
}

/** Include all planned trajectories, including a stopped series with no attempts. */
export function summarizeWebhookB1(rows) {
  const trajectories = WEBHOOK_B1_ARMS.flatMap(arm=>WEBHOOK_B1_SEEDS.map(seed=>{
    const series=rows.filter(row=>row.arm===arm&&row.seed===seed).sort((a,b)=>a.round-b.round)
    const first=series.findIndex(row=>row.verifiedSuccess)
    const until=first<0?series:series.slice(0,first+1)
    return {
      arm,seed,observedAttempts:series.length,plannedAttempts:WEBHOOK_B1_ROUNDS,
      firstSuccessAttempt:first<0?null:series[first].round+1,censored:first<0,
      timeToFirstOrCensorMs:observedSum(until,row=>row.totalWallTimeMs),
      costToFirstOrCensorMicrounits:observedSum(until,row=>usdCost(row)?.microunits),
      knownCostToFirstOrCensorMicrounits:until.reduce((sum,row)=>sum+(usdCost(row)?.knownMicrounits??0),0),
      totalCostMicrounits:observedSum(series,row=>usdCost(row)?.microunits),
      totalKnownCostMicrounits:series.reduce((sum,row)=>sum+(usdCost(row)?.knownMicrounits??0),0),
      totalWallTimeMs:observedSum(series,row=>row.totalWallTimeMs),
      modelCalls:series.reduce((sum,row)=>sum+row.modelCalls,0),
      distinctRoutes:new Set(series.map(row=>row.routeId)).size,
      acceptancePassed:series.filter(row=>row.acceptancePassed).length,
      fullSuccesses:series.filter(row=>row.verifiedSuccess).length,
    }
  }))
  const arms=Object.fromEntries(WEBHOOK_B1_ARMS.map(arm=>{
    const group=trajectories.filter(t=>t.arm===arm)
    return [arm,{plannedSeeds:group.length,startedSeeds:group.filter(t=>t.observedAttempts>0).length,
      completeSeeds:group.filter(t=>t.observedAttempts===t.plannedAttempts).length,
      successfulSeeds:group.filter(t=>!t.censored).length,censoredSeeds:group.filter(t=>t.censored).length,
      observedAttempts:group.reduce((sum,t)=>sum+t.observedAttempts,0),
      fullSuccesses:group.reduce((sum,t)=>sum+t.fullSuccesses,0),acceptancePassed:group.reduce((sum,t)=>sum+t.acceptancePassed,0)}]
  }))
  const comparisons=Object.fromEntries([['A2','A0'],['A1','A0'],['A3','A2'],['A0','S'],['E','A3']].map(([arm,base])=>{
    const pairs=WEBHOOK_B1_SEEDS.map(seed=>{
      const a=trajectories.find(t=>t.arm===arm&&t.seed===seed),b=trajectories.find(t=>t.arm===base&&t.seed===seed)
      const matchedSuccess=!a.censored&&!b.censored
      const costReduction=matchedSuccess&&a.costToFirstOrCensorMicrounits!==null&&b.costToFirstOrCensorMicrounits>0
        ?1-a.costToFirstOrCensorMicrounits/b.costToFirstOrCensorMicrounits:null
      const timeReduction=matchedSuccess&&a.timeToFirstOrCensorMs!==null&&b.timeToFirstOrCensorMs>0
        ?1-a.timeToFirstOrCensorMs/b.timeToFirstOrCensorMs:null
      return {seed,matchedSuccess,costReduction,timeReduction}
    })
    const reductions=pairs.map(p=>p.costReduction).filter(value=>value!==null)
    const medianCostReduction=median(reductions)
    const completeComparison=arms[arm].completeSeeds===arms[arm].plannedSeeds&&arms[base].completeSeeds===arms[base].plannedSeeds
    return [arm+'_vs_'+base,{pairs,matchedSuccessPairs:pairs.filter(p=>p.matchedSuccess).length,
      matchedCostPairs:reductions.length,completeComparison,medianCostReduction,medianTimeReduction:median(pairs.map(p=>p.timeReduction).filter(value=>value!==null)),
      meetsDescriptiveThreshold:!completeComparison||medianCostReduction===null?null:medianCostReduction>=0.1&&arms[arm].successfulSeeds>=arms[base].successfulSeeds}]
  }))
  return {trajectories,arms,comparisons}
}
