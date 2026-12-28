import { canonicalJson } from '../contracts/bank.js'
import { hash } from '../selector/contracts.js'
import { readFeedback } from '../feedback/index.js'
import { extractNodeCalibrationObservations, predictNodeForecast, summarizeNodeCalibration } from './node-calibration.js'

export const WEBHOOK_FORECAST_A_ID = 'webhook-forecast-a-v1'
const taskId = 'webhook-retry-v3-forecast-train-v1'
const strata = [
  ['implement', 'refactor'],
  ['design', 'implement-a', 'implement-b', 'implement-c', 'integrate', 'refactor'],
  ['implement', 'review', 'refactor'],
  ['design', 'implement-a', 'implement-b', 'implement-c', 'integrate', 'review', 'refactor'],
  ['analyze', 'implement', 'refactor'],
  ['implement', 'write-tests', 'integrate', 'refactor'],
]

export function webhookForecastStratum(job, round, seed) {
  if (!Number.isInteger(round) || !strata[round] || ![7, 11].includes(seed)
    || job.scenario.request.taskId !== taskId || job.scenario.split !== 'train') throw new Error('Invalid Webhook forecast stratum')
  const activeSkills = [...strata[round]]
  const catalogIds = new Set(['implement', ...activeSkills])
  const skills = Object.fromEntries(Object.entries(job.skills).filter(([id]) => catalogIds.has(id)))
  const model = { provider: 'deepseek', model: seed === 7 ? 'deepseek-flash' : 'deepseek-v4-pro' }
  return {
    job: { ...job, skills }, activeSkills,
    training: {
      requiredLayout: activeSkills.includes('implement-a') ? 'components' : 'monolith',
      requiredSkills: activeSkills.filter(id => ['analyze', 'design', 'write-tests', 'review'].includes(id)),
      requiredRoutes: Object.fromEntries([...catalogIds].map(id => [id, model])),
    },
  }
}

export function shadowPredictions(forecast, frozenPolicy, compatibility, history) {
  const { policyHash, ...policyPayload } = frozenPolicy
  if (frozenPolicy.mode !== 'frozen' || policyHash !== hash(policyPayload)
    || canonicalJson(frozenPolicy.prior.compatibility) !== canonicalJson(compatibility)
    || forecast.scenarioJobVersion !== compatibility.scenarioJobVersion) throw new Error('Incompatible Webhook prior')
  const empty = summarizeNodeCalibration([], compatibility)
  const past = history?.observations ?? []
  const nodes = forecast.nodes.map(node => {
    const fixed = { role: node.role, ...node.model, modelRevision: node.modelRevision, promptContract: node.promptContract,
      tariffHash: node.tariffHash, durationSeconds: node.durationSeconds, costMicrounits: node.costMicrounits }
    return { nodeId: node.nodeId, role: node.role, model: node.model, arms: {
      A0: { durationSeconds: fixed.durationSeconds, costMicrounits: fixed.costMicrounits },
      A1: predictNodeForecast(empty, fixed, compatibility, past),
      A2: predictNodeForecast(frozenPolicy.prior, fixed, compatibility),
      A3: predictNodeForecast(frozenPolicy.prior, fixed, compatibility, past),
    } }
  })
  const payload = { schemaVersion: 1, protocol: WEBHOOK_FORECAST_A_ID, priorArtifactHash: frozenPolicy.priorArtifactHash,
    history, nodes }
  return { ...payload, shadowHash: hash(payload) }
}

function validateDecision(decision) {
  const { decisionHash, ...payload } = decision
  const { shadowHash, ...shadow } = decision.shadowForecasts
  if (decision.protocol !== WEBHOOK_FORECAST_A_ID || shadow.protocol !== WEBHOOK_FORECAST_A_ID
    || decisionHash !== hash(payload) || shadowHash !== hash(shadow)) throw new Error('Invalid pinned Webhook decision')
}

export function buildWebhookShadowHistory({ bank, feedback, decisions, seed, priorArtifactHash, priorCutoff }) {
  const { revision, snapshot } = readFeedback(bank, feedback)
  const alias = taskId + '-seed-' + seed
  if (revision.manifest.mode !== 'online-train' || revision.manifest.experimentId !== WEBHOOK_FORECAST_A_ID + '/seed-' + seed
    || revision.policy.revision !== WEBHOOK_FORECAST_A_ID || canonicalJson(snapshot.trainingTaskIds) !== canonicalJson([alias])) {
    throw new Error('Invalid Webhook feedback lineage')
  }
  const observations = [], exclusions = []
  for (const record of snapshot.records) {
    const decision = decisions.get(record.attemptId)
    if (!decision || decision.attemptId !== record.attemptId || decision.taskId !== alias || record.taskId !== alias
      || decision.logicalTaskId !== taskId || decision.seed !== seed) throw new Error('Invalid Webhook history attempt')
    validateDecision(decision)
    const shadow = decision.shadowForecasts
    if (shadow.priorArtifactHash !== priorArtifactHash || shadow.history?.seed !== seed
      || canonicalJson(shadow.history.feedback) !== canonicalJson(decision.history)
      || Date.parse(shadow.history.cutoff) > Date.parse(record.finishedAt)
      || Date.parse(record.finishedAt) < Date.parse(priorCutoff)) throw new Error('Incompatible Webhook history')
    if (!['succeeded', 'failed'].includes(record.state)) {
      exclusions.push({ attemptId: record.attemptId, nodeId: null, reason: record.state })
      continue
    }
    const measured = extractNodeCalibrationObservations(record, decision)
    observations.push(...measured.observations)
    exclusions.push(...measured.exclusions)
  }
  return { schemaVersion: 1, seed, feedback, snapshotId: snapshot.snapshotId, cutoff: snapshot.cutoff,
    attemptIds: snapshot.records.map(r => r.attemptId), observations, exclusions }
}

export function scoreWebhookShadowAttempt(attempt, decision) {
  validateDecision(decision)
  const { observations, exclusions } = extractNodeCalibrationObservations(attempt, decision)
  return decision.shadowForecasts.nodes.map(node => {
    const observation = observations.find(row => row.nodeId === node.nodeId)
    return { attemptId: attempt.attemptId, seed: decision.seed, round: decision.round, ...node,
      actual: { timeMs: observation?.timeMs ?? null, costMicrounits: observation?.costMicrounits ?? null },
      exclusion: exclusions.find(row => row.nodeId === node.nodeId)?.reason ?? null }
  })
}

export function summarizeWebhookShadow(rows) {
  const measurements = rows.flatMap(row => row.shadowMeasurements)
  function group(nodes) {
    const result = { forecastNodes: nodes.length, matchedAttempts: new Set(nodes.filter(n =>
      n.actual.timeMs !== null || n.actual.costMicrounits !== null).map(n => n.attemptId)).size }
    for (const [metric, prediction, scale] of [['timeMs', 'durationSeconds', 1000], ['costMicrounits', 'costMicrounits', 1]]) {
      const matched = nodes.filter(node => node.actual[metric] !== null)
      const arms = Object.fromEntries(['A0', 'A1', 'A2', 'A3'].map(arm => {
        const errors = matched.map(node => node.arms[arm][prediction] * scale - node.actual[metric])
        return [arm, { mae: errors.length ? errors.reduce((n, value) => n + Math.abs(value), 0) / errors.length : null,
          bias: errors.length ? errors.reduce((n, value) => n + value, 0) / errors.length : null }]
      }))
      const comparisons = Object.fromEntries([['A2', 'A0'], ['A1', 'A0'], ['A3', 'A2']].map(([arm, base]) => {
        const reduction = arms[base].mae > 0 ? 1 - arms[arm].mae / arms[base].mae : null
        return [arm + '_vs_' + base, { relativeMaeReduction: reduction, meetsDescriptiveThreshold: reduction === null ? null : reduction >= .1 }]
      }))
      result[metric] = { matchedNodes: matched.length, arms, comparisons }
    }
    return result
  }
  const grouped = key => Object.fromEntries([...new Set(measurements.map(key))].sort().map(value =>
    [value, group(measurements.filter(node => key(node) === value))]))
  return { all: group(measurements), bySeed: grouped(node => String(node.seed)),
    byRoleModel: grouped(node => node.role + '/' + node.model.model) }
}
