import { readFile } from 'node:fs/promises'
import { canonicalJson } from '../contracts/bank.js'
import { hash } from '../selector/contracts.js'

export const NODE_CALIBRATION_ID = 'node-calibration-v1'
const roles = ['analyze', 'design', 'implement', 'component', 'write-tests', 'integrate', 'review', 'refactor']
const models = ['deepseek-flash', 'deepseek-v4-pro']
const groupFields = ['role', 'provider', 'model', 'modelRevision', 'promptContract', 'tariffHash']
const priorStrength = 3

export function calibrationIntervention(round, seed) {
  if (![0, 1].includes(round) || ![7, 11].includes(seed)) throw new Error('Invalid calibration stratum')
  const model = { provider: 'deepseek', model: models[seed === 7 ? 0 : 1] }
  const active = ['analyze', 'design', 'write-tests', 'integrate', 'review', 'refactor',
    ...(round === 0 ? ['implement'] : ['implement-a', 'implement-b', 'implement-c'])]
  return {
    requiredLayout: round === 0 ? 'monolith' : 'components',
    requiredSkills: ['analyze', 'design', 'write-tests', 'review'],
    requiredRoutes: Object.fromEntries(active.map(id => [id, model])),
  }
}

export async function calibrationCompatibility() {
  const files = ['./scenario-runtime.js', './scenario-response.js', '../../examples/offline-runtime.js']
  const sources = await Promise.all(files.map(async file => [file, await readFile(new URL(file, import.meta.url), 'utf8')]))
  return { scenarioJobVersion: 3, promptRuntimeHash: hash(sources) }
}

function identity(row) {
  const keys = Object.fromEntries(groupFields.map(field => [field, row[field]]))
  if (Object.values(keys).some(value => typeof value !== 'string' || !value)) throw new Error('Invalid calibration identity')
  return keys
}

function measurement(value, time = false) {
  if (value === null) return null
  if (!Number.isFinite(value) || value < 0 || (time && value === 0)) throw new Error('Invalid calibration measurement')
  return value
}

function statistics(values) {
  const sorted = values.filter(v => v !== null).toSorted((a, b) => a - b)
  const n = sorted.length
  return { n, mean: n ? sorted.reduce((a, b) => a + b, 0) / n : null,
    min: sorted[0] ?? null, max: sorted.at(-1) ?? null, p90: sorted[Math.ceil(n * .9) - 1] ?? null }
}

export function summarizeNodeCalibration(rows, compatibility) {
  const groups = new Map()
  for (const row of rows) {
    const dimensions = identity(row), key = canonicalJson(dimensions)
    const group = groups.get(key) ?? { ...dimensions, observations: [] }
    group.observations.push({ timeMs: measurement(row.timeMs, true), costRatio: measurement(row.costRatio) })
    groups.set(key, group)
  }
  const payload = { schemaVersion: 1, compatibility: structuredClone(compatibility), priorStrength,
    observationCount: rows.length, groups: [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => {
      const { observations, ...dimensions } = group
      return { ...dimensions, n: observations.length, timeMs: statistics(observations.map(r => r.timeMs)),
        costRatio: statistics(observations.map(r => r.costRatio)) }
    }) }
  return { ...payload, snapshotHash: hash(payload) }
}

/** Pure predictor. observations must be supplied from an eligible prior train snapshot. */
export function predictNodeForecast(snapshot, fixed, compatibility, observations = []) {
  const { snapshotHash, ...payload } = snapshot
  if (snapshot.schemaVersion !== 1 || snapshot.priorStrength !== priorStrength || hash(payload) !== snapshotHash) {
    throw new Error('Invalid calibration snapshot')
  }
  if (!Number.isFinite(fixed.durationSeconds) || fixed.durationSeconds <= 0
    || !Number.isSafeInteger(fixed.costMicrounits) || fixed.costMicrounits < 0) throw new Error('Invalid fixed forecast')
  const fallback = { durationSeconds: fixed.durationSeconds, costMicrounits: fixed.costMicrounits,
    calibrationCount: 0, adaptiveObservationCount: 0, reason: 'incompatible-calibration' }
  if (canonicalJson(snapshot.compatibility) !== canonicalJson(compatibility)) return fallback
  const key = canonicalJson(identity(fixed))
  const group = snapshot.groups.find(row => canonicalJson(identity(row)) === key)
  const past = observations.filter(row => canonicalJson(identity(row)) === key)
  const time = past.map(row => measurement(row.timeMs, true)).filter(value => value !== null)
  const cost = past.map(row => measurement(row.costRatio)).filter(value => value !== null)
  const update = (prior, values) => (priorStrength * prior + values.reduce((a, b) => a + b, 0)) / (priorStrength + values.length)
  const durationSeconds = Math.max(1, Math.ceil(update(group?.timeMs.mean ?? fixed.durationSeconds * 1000, time) / 1000))
  const costMicrounits = Math.round(fixed.costMicrounits * update(group?.costRatio.mean ?? 1, cost))
  if (!Number.isSafeInteger(durationSeconds) || !Number.isSafeInteger(costMicrounits)) throw new Error('Calibration forecast overflow')
  return {
    durationSeconds, costMicrounits,
    calibrationCount: group?.n ?? 0, adaptiveObservationCount: past.length,
    reason: group ? null : 'no-matching-calibration-observations',
  }
}

/** One attempt's measured time and relative cost, using the pinned fixed baseline. */
export function extractNodeCalibrationObservations(attempt, d) {
  const observations = [], exclusions = []
  const forecast = d.planned.nodeForecasts
  const outcome = attempt.outcome
  for (const planned of forecast.nodes) {
    const omit = reason => exclusions.push({ attemptId: attempt.attemptId, nodeId: planned.nodeId, reason })
    const node = outcome?.dagNodes?.nodes.find(row => row.nodeId === planned.nodeId)
    if (!node || !['completed', 'failed'].includes(node.state) || !(node.wallTimeMs > 0) || !node.callIds.length) {
      omit(node?.state ?? 'no-node-measurement'); continue
    }
    const calls = node.callIds.map(id => outcome.calls.find(call => call.callId === id))
    if (node.promptDescriptorSha256 !== planned.promptDescriptorSha256 || canonicalJson(node.model) !== canonicalJson(planned.model)
      || calls.some(call => !call || call.status !== 'completed' || call.dagNode?.attemptId !== attempt.attemptId
        || call.dagNode.nodeId !== node.nodeId || call.dagNode.executionId !== outcome.dagNodes.executionId
        || call.provider !== planned.model.provider || call.model !== planned.model.model
        || call.modelRevision !== planned.modelRevision || !call.pricing)) {
      omit('incompatible-or-incomplete-call'); continue
    }
    const prices = new Set(calls.map(call => hash(call.pricing)))
    if (prices.size !== 1 || !prices.has(planned.tariffHash) || !planned.promptContract) { omit('incompatible-pricing-or-prompt'); continue }
    const fullCost = outcome.dagNodes.coverageComplete && outcome.measured.coverageComplete
      && node.costs.length === 1 && node.costs[0].currency === 'USD' ? node.costs[0].microunits : null
    const fixedCost = planned.fixedCostMicrounits ?? planned.costMicrounits
    const costRatio = fullCost !== null && fixedCost > 0 ? fullCost / fixedCost : null
    observations.push({
      attemptId: attempt.attemptId, taskId: d.logicalTaskId, nodeId: node.nodeId, state: node.state,
      role: planned.role, provider: planned.model.provider, model: planned.model.model, modelRevision: planned.modelRevision,
      promptContract: planned.promptContract, tariffHash: [...prices][0],
      timeMs: node.wallTimeMs, costRatio, costMicrounits: fullCost,
      plannedCostMicrounits: fixedCost, requestBytes: calls.map(call => call.dagNode.requestBytes),
      taskContext: forecast.taskContext, parentCount: node.dependsOn.length,
    })
    if (costRatio === null) omit('no-complete-node-cost')
  }
  return { observations, exclusions }
}

/** Extract the new durable node accounting; missing evidence is never guessed. */
export function buildCalibrationArtifact({ attempts, decisions, taskIds, cutoff, compatibility, expectedAttempts,
  feedbackRefs, provenance, budget }) {
  if (!Number.isFinite(Date.parse(cutoff)) || !Array.isArray(taskIds) || new Set(taskIds).size !== taskIds.length
    || !Number.isSafeInteger(expectedAttempts) || expectedAttempts < attempts.length) throw new Error('Invalid calibration scope')
  const allowed = new Set(taskIds), observations = [], exclusions = [], attemptIds = []
  for (const attempt of attempts) {
    const d = decisions.get(attempt.attemptId)
    if (!d || d.attemptId !== attempt.attemptId || d.protocol !== NODE_CALIBRATION_ID || !allowed.has(d.logicalTaskId)
      || attempt.request.taskId !== d.taskId || attempt.state === 'running' || !attempt.finishedAt
      || Date.parse(attempt.finishedAt) >= Date.parse(cutoff) || attemptIds.includes(attempt.attemptId)) {
      throw new Error('Calibration attempt is outside the sealed train set')
    }
    attemptIds.push(attempt.attemptId)
    if (d.planned.nodeForecasts.scenarioJobVersion !== compatibility.scenarioJobVersion) throw new Error('Incompatible scenario version')
    const measured = extractNodeCalibrationObservations(attempt, d)
    observations.push(...measured.observations)
    exclusions.push(...measured.exclusions)
  }
  const calibration = summarizeNodeCalibration(observations, compatibility)
  const coverage = roles.flatMap(role => models.map(model => {
    const matching = observations.filter(row => row.role === role && row.model === model)
    return { role, model, timeCount: matching.length, costCount: matching.filter(row => row.costRatio !== null).length }
  }))
  const payload = { schemaVersion: 1, protocol: NODE_CALIBRATION_ID, taskIds, cutoff, expectedAttempts, attemptIds,
    feedbackRefs, provenance, budget, observations, exclusions, coverage, calibration }
  return { ...payload, artifactHash: hash(payload) }
}
