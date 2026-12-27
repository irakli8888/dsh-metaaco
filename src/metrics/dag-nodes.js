import { createHash } from 'node:crypto'
import { tokenFields } from './pricing.js'

function sumIntegers(values) {
  const total = values.reduce((n, value) => n + value, 0)
  if (!Number.isSafeInteger(total)) throw new Error('Node metrics total exceeds safe integer range')
  return total
}

function knownSum(values, sum) {
  const known = values.filter(value => value !== null)
  return known.length ? sum(known) : null
}

function summarizeCalls(calls, coverageComplete) {
  const complete = coverageComplete && calls.length > 0
  const knownUsage = {}, usage = {}
  for (const key of tokenFields) {
    const values = calls.map(call => call.usage[key])
    knownUsage[key] = knownSum(values, sumIntegers)
    usage[key] = complete && values.every(value => value !== null) ? knownUsage[key] : null
  }
  const costKnown = complete && calls.every(call => call.status === 'completed' && call.calculatedCost.microunits !== null)
  const currencies = [...new Set(calls.map(call => call.calculatedCost.currency).filter(Boolean))].sort()
  const costs = currencies.map(currency => {
    const values = calls.filter(call => call.calculatedCost.currency === currency).map(call => call.calculatedCost.microunits)
    const knownMicrounits = knownSum(values, sumIntegers)
    return { currency, knownMicrounits, microunits: costKnown ? knownMicrounits : null }
  })
  const latencies = calls.map(call => call.latencyMs)
  const observedApiLatencyMs = knownSum(latencies, values => values.reduce((sum, value) => sum + value, 0))
  return {
    callIds: calls.map(call => call.callId), knownUsage, usage, costs,
    observedApiLatencyMs,
    apiLatencyMs: complete && latencies.every(value => value !== null) ? observedApiLatencyMs : null,
    costReason: costKnown ? null : !calls.length ? 'no-observed-calls'
      : !coverageComplete ? 'incomplete-attempt-or-attribution-coverage' : 'incomplete-call-cost',
  }
}

/** A durable projection of the existing DAG events and its versioned call ownership.
 * Legacy DAGs do not gain inferred ownership or a new snapshot shape on replay.
 */
export function projectDagNodes(bank, attemptId, events, calls, attemptCoverageComplete) {
  const start = events.find(event => event.eventId === 'dag/start')
  if (start?.payload.nodeAccountingVersion !== 1) return null
  const { executionId, planArtifact } = start.payload
  const plan = JSON.parse(bank.getArtifact(planArtifact))
  const assigned = new Map(plan.tasks.map(task => [task.id, []]))
  const unattributedCallIds = []
  for (const call of calls) {
    const owner = call.dagNode
    if (owner?.schemaVersion === 1 && owner.attemptId === attemptId
      && owner.executionId === executionId && assigned.has(owner.nodeId)) {
      assigned.get(owner.nodeId).push(call)
    } else unattributedCallIds.push(call.callId)
  }
  const coverageComplete = attemptCoverageComplete && unattributedCallIds.length === 0
  const latest = new Map()
  for (const event of events) {
    if (event.kind === 'dag-task-v1') latest.set(event.payload.id, event.payload)
  }
  const final = new Map((events.find(event => event.eventId === 'dag/finish')?.payload.tasks ?? []).map(task => [task.id, task]))
  const nodes = plan.tasks.map(task => {
    const observed = latest.get(task.id)
    const state = final.get(task.id) ?? observed
    return {
      nodeId: task.id, model: task.model, dependsOn: task.dependsOn,
      promptDescriptorSha256: createHash('sha256').update(task.prompt).digest('hex'),
      state: state?.state ?? 'pending', wallTimeMs: state?.wallTimeMs ?? null,
      reason: state?.reason ?? null,
      inputEnvelopeBytes: observed?.measurement?.inputEnvelopeBytes ?? null,
      runtimeWallTimeMs: observed?.measurement?.runtimeWallTimeMs ?? null,
      verificationWallTimeMs: observed?.measurement?.verificationWallTimeMs ?? null,
      ...summarizeCalls(assigned.get(task.id), coverageComplete),
    }
  })
  return { schemaVersion: 1, attemptId, executionId, coverageComplete, unattributedCallIds, nodes }
}
