/** Offline-only, strict legacy completion of an incomplete calibration. */
import assert from 'node:assert/strict'
import { readFile, writeFile, cp, mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { canonicalJson } from '../../../src/contracts/bank.js'
import { hash } from '../../../src/selector/contracts.js'
import { StrategyBank } from '../../../src/bank/index.js'
import { readFeedback } from '../../../src/feedback/index.js'
import { prepareScenarioJob } from '../../../src/experiments/scenario-study.js'
import { routeIdentity } from '../../../src/experiments/skill-search.js'
import { calibrationCompatibility, summarizeNodeCalibration, predictNodeForecast } from '../../../src/experiments/node-calibration.js'
import { calculateCost } from '../../../src/metrics/pricing.js'
import { learningTasks } from '../../../examples/learning-tasks/index.js'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const dataDir = fileURLToPath(new URL('./', import.meta.url))
const oldId = 'multitask-training-v1', newId = 'node-calibration-v1'
const protocol = 'node-priors-legacy-v1'
const legacyReferenceFile = join(dataDir, 'multitask-training-v1-summary.json')
const partialFile = join(dataDir, 'node-calibration-v1-partial-audit.json')
const newLaunchFile = join(dataDir, 'node-calibration-v1-launch.json')
const partialSha256 = '02be9034c68845a6b8920a8480583b1d94f087d4ca8818b529c92c6c34ef25df'
const groupKey = row => JSON.stringify([row.role, row.model])
const digest = data => createHash('sha256').update(data).digest('hex')
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const missingGroups = coverage => new Set(coverage.filter(r => r.timeCount === 0 && r.costCount === 0).map(groupKey))

export function uniqueLegacyNode(call, sequence, intervals) {
  const matches = intervals.filter(i => i.start < sequence && sequence < i.end
    && i.provider === call.provider && i.model === call.model)
  return matches.length === 1 ? matches[0].nodeId : null
}

export function completeMissingGroups(modern, legacy, coverage) {
  const missing = missingGroups(coverage)
  assert.ok(modern.every(r => !missing.has(groupKey(r))), 'modern observations cannot belong to a missing group')
  assert.ok(legacy.every(r => missing.has(groupKey(r))), 'legacy data must fill a missing group only')
  const rows = [...modern.map(r => ({ ...r, sourceStudyId: newId })), ...legacy.map(r => ({ ...r, sourceStudyId: oldId }))]
  const ids = rows.map(r => JSON.stringify([r.sourceStudyId, r.attemptId, r.nodeId]))
  assert.equal(new Set(ids).size, ids.length, 'duplicate node observation within a source')
  return rows
}

const sourceFiles = [
  'src/experiments/scenario-runtime.js', 'src/experiments/scenario-response.js', 'examples/offline-runtime.js',
  'src/adapters/harness/deepseek.js', 'src/experiments/output-budget.js', 'src/metrics/pricing.js',
  'src/evaluation/index.js', 'src/evaluation/runner.js', 'src/evaluation/reporter.js',
  'examples/learning-tasks/index.js', 'examples/learning-tasks/queue.test.cjs',
  'examples/learning-tasks/ledger.test.cjs', 'examples/learning-tasks/cache.test.cjs',
  'package.json', 'pnpm-lock.yaml',
]
const instrumentation = ['src/execution/index.js', 'src/adapters/harness/budget.js']
function gitFile(commit, file) {
  return execFileSync('git', ['-C', root, 'show', commit + ':' + file])
}
async function compareSources(oldCommit, newCommit) {
  const verified = []
  for (const file of sourceFiles) {
    const oldHash = digest(gitFile(oldCommit, file)), newHash = digest(gitFile(newCommit, file))
    assert.equal(oldHash, newHash, 'incompatible source: ' + file)
    assert.equal(digest(await readFile(join(root, file))), newHash, 'current source differs: ' + file)
    verified.push({ file, sha256: oldHash })
  }
  const differences = instrumentation.map(file => ({
    file, legacySha256: digest(gitFile(oldCommit, file)), calibrationSha256: digest(gitFile(newCommit, file)),
  }))
  return { verified, instrumentation: differences }
}

function settleCheck(call, ledger, attemptId) {
  const reservation = ledger.reservations.find(r => r.reservationId === call.callId)
  assert.equal(reservation?.attemptId, attemptId)
  assert.equal(reservation?.settlement?.actualMicrounits, call.calculatedCost.microunits)
}

function nodeIntervals(events, plan, finalNodes) {
  const intervals = [], states = new Map()
  for (const task of plan.tasks) {
    const eventsForNode = events.filter(e => e.kind === 'dag-task-v1' && e.payload.id === task.id)
    const running = eventsForNode.filter(e => e.payload.state === 'running')
    const terminal = eventsForNode.filter(e => e.payload.state !== 'running')
    assert.ok(running.length <= 1 && terminal.length === 1)
    const end = terminal[0]
    const final = finalNodes.find(n => n.id === task.id)
    assert.deepEqual(end.payload, final)
    states.set(task.id, end.payload)
    if (running.length) intervals.push({ nodeId: task.id, start: running[0].sequence, end: end.sequence, ...task.model })
  }
  return { intervals, states }
}

function extractAttempt({ attempt, decision, events, job, missing, series, local }) {
  const savedPlan = decision.planned.plan
  assert.deepEqual(JSON.parse(routeIdentity(savedPlan)), decision.route)
  assert.deepEqual(savedPlan.resources, job.resources)
  assert.ok(attempt.outcome.measured.coverageComplete)
  const totalForecast = savedPlan.tasks.reduce((n, task) => {
    const route = job.skills[task.id].find(r => canonicalJson(r.model) === canonicalJson(task.model) && r.prompt === task.prompt)
    assert.ok(route, 'selected legacy alternative incompatible with current catalog')
    assert.equal(decision.planned.selection.problem.durationEstimatesSeconds[task.id], route.seconds)
    return n + route.costMicrounits
  }, 0)
  assert.equal(totalForecast, decision.costMicrounits)
  assert.equal(totalForecast, decision.planned.selection.estimatedCostMicrounits)
  const finalNodes = events.find(e => e.eventId === 'dag/finish').payload.tasks
  const { intervals, states } = nodeIntervals(events, savedPlan, finalNodes)
  const callEvents = events.filter(e => e.kind === 'metrics-v1' && e.payload.data.type === 'call')
  const calls = attempt.outcome.calls
  assert.equal(callEvents.length, calls.length)
  const assigned = new Map()
  for (const event of callEvents) {
    const call = event.payload.data.record
    assert.deepEqual(calls.find(c => c.callId === call.callId), call)
    assert.equal(call.status, 'completed')
    assert.ok(Number.isSafeInteger(call.calculatedCost.microunits))
    const quote = job.prices[call.model]
    assert.deepEqual(call.pricing, quote.pricing, 'full tariff snapshot mismatch')
    assert.equal(call.modelRevision, quote.pricing.modelRevision)
    assert.deepEqual(calculateCost(call.usage, call.pricing), call.calculatedCost)
    settleCheck(call, series, attempt.attemptId); settleCheck(call, local, attempt.attemptId)
    const id = uniqueLegacyNode(call, event.sequence, intervals)
    if (id) assigned.set(id, [...(assigned.get(id) ?? []), { call, sequence: event.sequence }])
  }
  const observations = [], exclusions = []
  for (const task of savedPlan.tasks) {
    const descriptor = JSON.parse(task.prompt), role = descriptor.skill
    if (!missing.has(groupKey({ role, model: task.model.model }))) continue
    const node = states.get(task.id), matched = assigned.get(task.id) ?? []
    const omit = reason => exclusions.push({ attemptId: attempt.attemptId, nodeId: task.id, role, model: task.model.model, reason })
    if (!['completed', 'failed'].includes(node.state) || !(node.wallTimeMs > 0)) { omit(node.state); continue }
    if (matched.length !== 1) { omit('no-unique-completed-call-for-node'); continue }
    assert.equal(descriptor.kind, 'scenario-skill-v1')
    const { call, sequence } = matched[0], interval = intervals.find(i => i.nodeId === task.id)
    const fixed = job.skills[task.id].find(r => canonicalJson(r.model) === canonicalJson(task.model) && r.prompt === task.prompt).costMicrounits
    assert.ok(fixed > 0)
    observations.push({ attemptId: attempt.attemptId, taskId: decision.logicalTaskId, nodeId: task.id, state: node.state,
      role, ...task.model, modelRevision: call.modelRevision, promptContract: descriptor.kind, tariffHash: hash(call.pricing),
      promptDescriptorSha256: digest(task.prompt), timeMs: node.wallTimeMs, costRatio: call.calculatedCost.microunits / fixed,
      costMicrounits: call.calculatedCost.microunits, plannedCostMicrounits: fixed, callId: call.callId,
      attribution: { kind: 'unique-active-node-sequence', runningSequence: interval.start, callSequence: sequence, terminalSequence: interval.end },
      parentCount: task.dependsOn.length, requestBytes: null,
      requestBytesReason: 'legacy record lacks node-bound request bytes',
    })
  }
  return { observations, exclusions }
}

async function auditLegacy(archive, reference, missing, modern, launch) {
  for (const [file, expected] of Object.entries(reference.evidenceSha256)) {
    assert.equal(digest(await readFile(join(archive, file))), expected, 'legacy evidence hash mismatch: ' + file)
  }
  const manifest = await json(join(archive, 'manifest.json'))
  const { configHash, startedAt, ...config } = manifest
  assert.equal(hash(config), configHash)
  assert.equal(config.id, oldId)
  assert.equal(config.provenance.commit, reference.sourceCommit)
  assert.equal(config.provenance.archiveSha256, reference.archiveSha256)
  assert.deepEqual(config.splits, { train: modern.taskIds, validation: [], test: [] })
  assert.equal(config.evaluationDockerImage, launch.dockerImage)
  for (const field of ['node', 'python', 'packages']) assert.deepEqual(config.provenance[field], modern.provenance[field])
  const currentTasks = await learningTasks()
  assert.deepEqual(config.tasks, currentTasks)
  const jobs = new Map(currentTasks.map(task => [task.request.taskId, prepareScenarioJob(task)]))
  const summary = await json(join(archive, 'summary.json'))
  assert.equal(summary.finished, true)
  assert.equal(summary.stopReason, null)
  assert.deepEqual(summary.rows.map(r => r.attemptId), reference.rows.map(r => r.attemptId))
  const copy = await mkdtemp(join(tmpdir(), 'legacy-bank-audit-'))
  let bank
  try {
    const bankDir = join(copy, 'bank')
    await cp(join(archive, 'bank'), bankDir, { recursive: true })
    bank = new StrategyBank({ dataDir: bankDir })
    assert.equal(bank.exportJsonl(), await readFile(join(archive, 'bank-export.jsonl'), 'utf8'))
    const ledger = bank.getBudget('series/' + oldId)
    assert.deepEqual(ledger, summary.budget)
    assert.equal(ledger.spentMicrounits, reference.spentMicrounits)
    assert.equal(ledger.heldMicrounits, 0)
    const observations = [], exclusions = [], priorBySeed = new Map(), callIds = new Set()
    for (const row of summary.rows) {
      const decision = await json(join(archive, 'decisions', row.attemptId + '.json'))
      const attempt = bank.getAttempt(row.attemptId)
      assert.equal(attempt.request.taskId, decision.taskId)
      assert.equal(row.taskId, decision.logicalTaskId)
      assert.ok(config.splits.train.includes(row.taskId))
      assert.equal(attempt.state, row.state)
      assert.ok(Date.parse(attempt.finishedAt) < Date.parse(launch.startedAt))
      const previous = priorBySeed.get(row.seed) ?? []
      const before = readFeedback(bank, row.feedbackBefore).snapshot.records
      const after = readFeedback(bank, row.feedbackAfter).snapshot.records
      assert.deepEqual(before.map(r => r.attemptId).sort(), [...previous].sort())
      assert.deepEqual(after.map(r => r.attemptId).sort(), [...previous, row.attemptId].sort())
      priorBySeed.set(row.seed, [...previous, row.attemptId])
      const events = bank.getEvents(row.attemptId)
      const planArtifact = events.find(e => e.eventId === 'dag/start').payload.planArtifact
      assert.deepEqual(JSON.parse(bank.getArtifact(planArtifact)), decision.planned.plan)
      assert.equal(jobs.get(row.taskId).schemaVersion, 3)
      assert.equal(attempt.outcome.calls.length, row.modelCalls)
      const local = bank.getBudget('attempt/' + row.attemptId)
      assert.equal(local.heldMicrounits, 0)
      assert.equal(local.spentMicrounits, row.costs[0].microunits)
      for (const call of attempt.outcome.calls) {
        assert.ok(!callIds.has(call.callId))
        callIds.add(call.callId)
      }
      const extracted = extractAttempt({ attempt, decision, events, job: jobs.get(row.taskId), missing, series: ledger, local })
      observations.push(...extracted.observations); exclusions.push(...extracted.exclusions)
    }
    assert.equal(callIds.size, reference.counts.modelCalls)
    assert.equal(ledger.reservations.length, callIds.size)
    return { observations, exclusions, jobs, provenance: config.provenance, configHash,
      bankExportSha256: reference.evidenceSha256['bank-export.jsonl'], initialAcquisitionMicrounits: ledger.spentMicrounits,
      attemptsAudited: summary.rows.length, callsAudited: callIds.size, dockerImage: config.evaluationDockerImage }
  } finally { bank?.close(); await rm(copy, { recursive: true, force: true }) }
}

async function main(archive, out) {
  assert.equal(digest(await readFile(partialFile)), partialSha256)
  const partial = await json(partialFile), modern = partial.diagnosticArtifact
  const { artifactHash, ...artifact } = modern
  assert.equal(hash(artifact), artifactHash)
  const { snapshotHash, ...snapshot } = modern.calibration
  assert.equal(hash(snapshot), snapshotHash)
  assert.equal(partial.partial, true)
  assert.equal(partial.unresolvedReservations, 1)
  const reference = await json(legacyReferenceFile), launch = await json(newLaunchFile)
  assert.equal(partial.sourceCommit, launch.sourceCommit)
  const sources = await compareSources(reference.sourceCommit, launch.sourceCommit)
  const compatibility = await calibrationCompatibility()
  assert.deepEqual(compatibility, modern.calibration.compatibility)
  const legacy = await auditLegacy(archive, reference, missingGroups(modern.coverage), modern, launch)
  const observations = completeMissingGroups(modern.observations, legacy.observations, modern.coverage)
  const calibration = summarizeNodeCalibration(observations, compatibility)
  const coverage = modern.coverage.map(group => {
    const rows = observations.filter(r => groupKey(r) === groupKey(group))
    return { role: group.role, model: group.model, sourceStudyId: rows[0]?.sourceStudyId ?? null,
      timeCount: rows.filter(r => r.timeMs !== null).length, costCount: rows.filter(r => r.costRatio !== null).length,
      meanObservedCostMicrounits: rows.length ? rows.reduce((n, r) => n + r.costMicrounits, 0) / rows.length : null }
  })
  // Demonstrate that the frozen candidate is usable by the existing predictor for all catalog groups.
  const predictions = [...legacy.jobs].map(([taskId, job]) => ({
    taskId, nodes: coverage.map(group => {
      const skill = group.role === 'component' ? 'implement-a' : group.role
      const route = job.skills[skill].find(r => r.model.model === group.model)
      const quote = job.prices[group.model].pricing
      const estimate = predictNodeForecast(calibration, { role: group.role, ...route.model,
        modelRevision: quote.modelRevision, promptContract: 'scenario-skill-v1', tariffHash: hash(quote),
        durationSeconds: route.seconds, costMicrounits: route.costMicrounits }, compatibility)
      return { role: group.role, model: group.model, sourceStudyId: group.sourceStudyId, ...estimate }
    }),
  }))
  const payload = { schemaVersion: 1, protocol, paidCalls: 0, newSpendMicrounits: 0,
    legacySource: { studyId: oldId, sourceCommit: reference.sourceCommit, bankExportSha256: legacy.bankExportSha256,
      referenceSha256: digest(await readFile(legacyReferenceFile)), configHash: legacy.configHash,
      attemptsAudited: legacy.attemptsAudited, callsAudited: legacy.callsAudited, provenance: legacy.provenance, dockerImage: legacy.dockerImage },
    calibrationSource: { studyId: newId, sourceCommit: partial.sourceCommit, partialAuditSha256: partialSha256, artifactHash },
    scope: { trainTaskIds: modern.taskIds, validation: [], test: [], cutoff: modern.cutoff },
    sourceComparison: sources, coverage, observations, legacyExclusions: legacy.exclusions, calibration, predictions,
    acquisition: { legacyKnownMicrounits: legacy.initialAcquisitionMicrounits, calibrationKnownMicrounits: partial.spentMicrounits,
      totalKnownMicrounits: legacy.initialAcquisitionMicrounits + partial.spentMicrounits,
      legacySelectedCostMicrounits: legacy.observations.reduce((n, r) => n + r.costMicrounits, 0),
      unresolvedCalibrationHoldMicrounits: partial.heldMicrounits } }
  await writeFile(out, JSON.stringify({ ...payload, artifactHash: hash(payload) }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ coverage, oldMeasurements: legacy.observations.length, modernMeasurements: modern.observations.length,
    excluded: legacy.exclusions.length, acquisition: payload.acquisition }, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(resolve(process.argv[2]), resolve(process.argv[3]))
}
