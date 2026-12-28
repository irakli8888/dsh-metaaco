import { canonicalJson, fields } from '../contracts/bank.js'
import { hash } from '../selector/contracts.js'
import { readFeedback } from '../feedback/index.js'
import { WEBHOOK_B1_ID, WEBHOOK_B1_TASK_ID, webhookB1Cell, webhookB1Forecast } from './webhook-forecast-b1-contract.js'
import { calibrationCompatibility, extractNodeCalibrationObservations, predictNodeForecast, summarizeNodeCalibration } from './node-calibration.js'

export const ADAPTIVE_NODE_FORECAST_ID = 'adaptive-node-forecasts-v1'

function priorCandidate(candidate) {
  const { artifactHash, ...payload } = candidate ?? {}
  if (candidate?.schemaVersion !== 1 || candidate.protocol !== 'node-priors-legacy-v1'
    || artifactHash !== hash(payload)) throw new Error('Invalid node prior artifact hash or version')
  const scope = candidate.scope
  if (!Array.isArray(scope?.trainTaskIds) || !scope.trainTaskIds.length || new Set(scope.trainTaskIds).size !== scope.trainTaskIds.length
    || !Array.isArray(candidate.observations) || scope.validation?.length !== 0
    || scope.test?.length !== 0 || !Number.isFinite(Date.parse(scope.cutoff))
    || candidate.observations.some(row => !scope.trainTaskIds.includes(row.taskId) || typeof row.sourceStudyId !== 'string' || !row.sourceStudyId)) {
    throw new Error('Node prior must be derived only from train observations')
  }
  if (canonicalJson(summarizeNodeCalibration(candidate.observations, candidate.calibration.compatibility)) !== canonicalJson(candidate.calibration)) {
    throw new Error('Node prior snapshot does not match observations')
  }
  return candidate
}

function historyFor({ bank, feedback, decisions, seed, priorArtifactHash, priorCutoff, b1 = null }) {
  if (!bank || !feedback || !(decisions instanceof Map) || !Number.isInteger(seed)) throw new Error('Adaptive forecasts require sealed training lineage')
  const { revision, snapshot } = readFeedback(bank, feedback)
  const protocol = b1 ? WEBHOOK_B1_ID : ADAPTIVE_NODE_FORECAST_ID
  const cell = b1 ? webhookB1Cell(b1.arm, seed) : null
  if (revision.manifest.mode !== 'online-train' || revision.manifest.experimentId !== (cell?.experimentId ?? `${protocol}/seed-${seed}`)
    || revision.policy.revision !== protocol
    || (cell ? canonicalJson(snapshot.trainingTaskIds) !== canonicalJson([cell.taskId])
      : snapshot.trainingTaskIds.some(id => !id.endsWith('-seed-' + seed)))) {
    throw new Error('Adaptive forecast training lineage differs from seed/protocol')
  }
  const observations = [], exclusions = []
  for (const record of snapshot.records) {
    const decision = decisions.get(record.attemptId)
    if (!decision || decision.attemptId !== record.attemptId || decision.taskId !== record.taskId
      || (cell ? decision.taskId !== cell.taskId || decision.arm !== b1.arm || decision.logicalTaskId !== WEBHOOK_B1_TASK_ID
        : decision.taskId !== `${decision.logicalTaskId}-seed-${seed}`)
      || decision.seed !== seed || decision.protocol !== protocol
      || decision.planned.nodeForecastPolicy?.priorArtifactHash !== priorArtifactHash
      || !snapshot.trainingTaskIds.includes(record.taskId)) throw new Error('Adaptive forecast history differs from pinned train decision')
    const { decisionHash, ...decisionPayload } = decision
    if (decisionHash !== hash(decisionPayload)) throw new Error('Invalid pinned adaptive decision hash')
    validateNodeForecastPolicy(decision.planned.nodeForecastPolicy)
    const previous = decision.planned.nodeForecastPolicy
    if (previous.mode !== 'adaptive' || previous.protocol !== protocol || previous.history.seed !== seed
      || (b1 && (previous.arm !== b1.arm || previous.seed !== seed || previous.history.arm !== b1.arm
        || canonicalJson(previous.prior) !== canonicalJson(b1.prior)))
      || canonicalJson(previous.history.feedback) !== canonicalJson(decision.history)
      || Date.parse(previous.history.cutoff) > Date.parse(record.finishedAt)
      || Date.parse(record.finishedAt) < Date.parse(priorCutoff)) {
      throw new Error('Adaptive forecast history contains incompatible prior selection')
    }
    if (!['succeeded', 'failed'].includes(record.state)) {
      exclusions.push({ attemptId: record.attemptId, nodeId: null, reason: record.state })
      continue
    }
    const measured = extractNodeCalibrationObservations(record, decision)
    observations.push(...measured.observations)
    exclusions.push(...measured.exclusions)
  }
  return { schemaVersion: 1, seed, ...(b1 ? { arm: b1.arm } : {}), feedback, snapshotId: snapshot.snapshotId, cutoff: snapshot.cutoff,
    attemptIds: snapshot.records.map(r => r.attemptId), observations, exclusions }
}

function uniquePriorSources(prior) {
  const sourceRows = prior.observations.map(({ role, provider, model, modelRevision, promptContract, tariffHash, sourceStudyId }) =>
    ({ role, provider, model, modelRevision, promptContract, tariffHash, sourceStudyId }))
  return [...new Map(sourceRows.map(row => [canonicalJson(row), row])).values()]
}

/** Frozen mode has no online data. Adaptive mode derives its history only from a sealed seed's Feedback. */
export function createNodeForecastPolicy(candidate, { mode = 'frozen', bank, feedback, decisions, seed } = {}) {
  const prior = priorCandidate(candidate)
  if (!['frozen', 'adaptive'].includes(mode)) throw new Error('Unsupported node forecast mode')
  const history = mode === 'adaptive' ? historyFor({ bank, feedback, decisions, seed, priorArtifactHash: prior.artifactHash, priorCutoff: prior.scope.cutoff }) : null
  const sources = uniquePriorSources(prior)
  const payload = {
    schemaVersion: 1, protocol: ADAPTIVE_NODE_FORECAST_ID, mode, priorArtifactHash: prior.artifactHash,
    prior: structuredClone(prior.calibration),
    sources,
    history,
  }
  return { ...payload, policyHash: hash(payload) }
}

/** B1 preserves the fixed heuristic in A1; the legacy artifact only supplies compatibility there. */
export function createWebhookB1ForecastPolicy(candidate, { arm, seed, bank, feedback, decisions } = {}) {
  webhookB1Cell(arm, seed)
  const forecast = webhookB1Forecast(arm)
  if (!forecast.adaptive && forecast.initial === 'fixed') return null
  const legacy = priorCandidate(candidate)
  const prior = forecast.initial === 'legacy' ? structuredClone(legacy.calibration) : summarizeNodeCalibration([], legacy.calibration.compatibility)
  const priorArtifactHash = forecast.initial === 'legacy' ? legacy.artifactHash : null
  const history = forecast.adaptive ? historyFor({ bank, feedback, decisions, seed, priorArtifactHash,
    priorCutoff: priorArtifactHash ? legacy.scope.cutoff : '2000-01-01T00:00:00.000Z', b1: { arm, prior } }) : null
  const payload = { schemaVersion: 1, protocol: WEBHOOK_B1_ID, arm, seed,
    mode: forecast.adaptive ? 'adaptive' : 'frozen', priorArtifactHash, prior,
    sources: priorArtifactHash ? uniquePriorSources(legacy) : [], history }
  return { ...payload, policyHash: hash(payload) }
}

function validateNodeForecastPolicy(policy) {
  const b1 = policy?.protocol === WEBHOOK_B1_ID
  fields(policy, ['schemaVersion', 'protocol', 'mode', 'priorArtifactHash', 'prior', 'sources', 'history', 'policyHash',
    ...(b1 ? ['arm', 'seed'] : [])], 'Node forecast policy')
  const { policyHash, ...payload } = policy ?? {}
  if (policy?.schemaVersion !== 1 || (!b1 && policy.protocol !== ADAPTIVE_NODE_FORECAST_ID)
    || !['frozen', 'adaptive'].includes(policy.mode) || policyHash !== hash(payload)
    || (policy.mode === 'adaptive' ? policy.history?.schemaVersion !== 1 : policy.history !== null)) {
    throw new Error('Invalid node forecast policy hash or mode')
  }
  if (b1) {
    webhookB1Cell(policy.arm, policy.seed)
    const expected = webhookB1Forecast(policy.arm)
    if ((!expected.adaptive && expected.initial === 'fixed') || policy.mode !== (expected.adaptive ? 'adaptive' : 'frozen')
      || (expected.initial === 'fixed' ? policy.priorArtifactHash !== null || policy.prior.observationCount !== 0
        || policy.sources.length !== 0 || canonicalJson(policy.prior) !== canonicalJson(summarizeNodeCalibration([], policy.prior.compatibility))
        : typeof policy.priorArtifactHash !== 'string')
      || (policy.history && (policy.history.arm !== policy.arm || policy.history.seed !== policy.seed))) {
      throw new Error('Invalid B1 forecast policy scope')
    }
  }
}

export async function applyNodeForecastPolicy(job, skills, policy) {
  validateNodeForecastPolicy(policy)
  if (job.method !== 'metaaco' || job.schemaVersion !== 3) throw new Error('Adaptive node forecasts require a typed MetaACO scenario')
  const compatibility = await calibrationCompatibility()
  if (policy.protocol === WEBHOOK_B1_ID && (job.scenario.request.taskId !== WEBHOOK_B1_TASK_ID
    || canonicalJson(policy.prior.compatibility) !== canonicalJson(compatibility))) {
    throw new Error('Incompatible Webhook B1 forecast policy')
  }
  const past = policy.history?.observations ?? []
  const forecasts = {}, adjusted = {}
  for (const [skillId, routes] of Object.entries(skills)) {
    forecasts[skillId] = []
    adjusted[skillId] = routes.map(route => {
      const descriptor = JSON.parse(route.prompt), pricing = job.prices[route.model.model].pricing
      const fixed = {
        role: descriptor.skill, ...route.model, modelRevision: pricing.modelRevision, promptContract: descriptor.kind,
        tariffHash: hash(pricing), durationSeconds: route.seconds, costMicrounits: route.costMicrounits,
      }
      const prediction = predictNodeForecast(policy.prior, fixed, compatibility, past)
      const priorSources = prediction.calibrationCount ? [...new Set(policy.sources.filter(source =>
        Object.entries(source).every(([key, value]) => key === 'sourceStudyId' || value === fixed[key])).map(s => s.sourceStudyId))].sort() : []
      forecasts[skillId].push({ skillId, model: route.model, fixedDurationSeconds: fixed.durationSeconds,
        fixedCostMicrounits: fixed.costMicrounits, durationSeconds: prediction.durationSeconds,
        costMicrounits: prediction.costMicrounits, calibrationCount: prediction.calibrationCount,
        adaptiveObservationCount: prediction.adaptiveObservationCount, priorSources, forecastReason: prediction.reason })
      return { ...route, seconds: prediction.durationSeconds, costMicrounits: prediction.costMicrounits }
    })
  }
  return { skills: adjusted, forecasts, catalog: Object.values(forecasts).flat() }
}
