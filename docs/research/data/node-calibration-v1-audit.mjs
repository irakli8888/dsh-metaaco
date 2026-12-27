/** Analysis-only audit. Run from the exact source root with the remote study archive.
 * No provider, no mutation of the study ledger or source decisions.
 */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
const root = resolve(process.argv[2]), output = resolve(process.argv[3])
const { StrategyBank } = await import(pathToFileURL(resolve('src/bank/index.js')))
const { readFeedback } = await import(pathToFileURL(resolve('src/feedback/index.js')))
const { hash } = await import(pathToFileURL(resolve('src/selector/contracts.js')))
const { buildCalibrationArtifact, calibrationIntervention } = await import(pathToFileURL(resolve('src/experiments/node-calibration.js')))
const load = async file => JSON.parse(await readFile(join(root, file), 'utf8'))
const digest = async file => createHash('sha256').update(await readFile(join(root, file))).digest('hex')
const launch = await load('launch.json')
for (const [file, expected] of Object.entries(launch.evidenceSha256)) assert.equal(await digest(file), expected)
const manifest = await load('study/manifest.json'), { configHash, startedAt, ...config } = manifest
assert.equal(hash(config), configHash)
assert.equal(config.id, launch.protocol)
assert.equal(config.provenance.commit, launch.sourceCommit)
assert.equal(config.provenance.archiveSha256, launch.evidenceSha256['source.tar'])
assert.equal(config.budgetMicrounits, launch.authorizedBudgetMicrounits)
const summary = await load('study/summary.json')
const exitStatus = Number((await readFile(join(root, 'exit-status'), 'utf8')).trim())
const bank = new StrategyBank({ dataDir: join(root, 'study/bank') })
const decisions = new Map(), attempts = [], evidence = []
const refs = {}, seenPerSeed = new Map()
function cause(reason) {
  if (/Notes must contain only the assigned note file/.test(reason)) return 'note-file-contract'
  if (/Architecture omits an existing source file/.test(reason)) return 'architecture-missing-source'
  if (/JSON at position|JSON at line|Unexpected token|Bad escaped character/.test(reason)) return 'invalid-json-response'
  if (/timeout/i.test(reason)) return 'provider-operation-timeout'
  if (/GREEN gate/.test(reason)) return 'green-gate'
  if (/REFACTOR gate/.test(reason)) return 'refactor-gate'
  return 'other-see-primary-bank'
}
try {
  const exported = await readFile(join(root, 'study/bank-export.jsonl'), 'utf8')
  assert.equal(bank.exportJsonl(), exported, 'primary export matches Bank')
  const ledger = bank.getBudget('series/node-calibration-v1')
  assert.deepEqual(ledger, summary.budget)
  const seenCalls = new Set()
  for (const row of summary.rows) {
    const decision = await load('study/decisions/' + row.attemptId + '.json')
    decisions.set(row.attemptId, decision)
    assert.equal(decision.protocol, launch.protocol)
    assert.deepEqual(decision.intervention, calibrationIntervention(row.round, row.seed))
    assert.deepEqual(decision.qualityEvidence, [])
    assert.deepEqual(decision.warmStartChoices, [])
    assert.equal(decision.planned.plan.tasks.length, row.round === 0 ? 7 : 9)
    assert.ok(decision.planned.plan.tasks.every(t => t.model.model === (row.seed === 7 ? 'deepseek-flash' : 'deepseek-v4-pro')))
    const attempt = bank.getAttempt(row.attemptId)
    assert.equal(attempt.request.taskId, decision.taskId)
    assert.equal(attempt.state, row.state)
    attempts.push(attempt)
    const before = readFeedback(bank, row.feedbackBefore).snapshot.records
    const after = readFeedback(bank, row.feedbackAfter).snapshot.records
    const prior = seenPerSeed.get(row.seed) ?? []
    assert.deepEqual(before.map(r => r.attemptId).sort(), [...prior].sort())
    assert.deepEqual(after.map(r => r.attemptId).sort(), [...prior, row.attemptId].sort())
    seenPerSeed.set(row.seed, [...prior, row.attemptId]); refs[row.seed] = row.feedbackAfter
    const outcome = attempt.outcome
    assert.equal(outcome.calls.length, row.modelCalls)
    for (const call of outcome.calls) {
      assert.ok(!seenCalls.has(call.callId))
      seenCalls.add(call.callId)
      assert.equal(call.dagNode.attemptId, attempt.attemptId)
      assert.equal(call.dagNode.executionId, outcome.dagNodes.executionId)
      assert.ok(outcome.dagNodes.nodes.some(n => n.nodeId === call.dagNode.nodeId && n.callIds.includes(call.callId)))
      const reservation = ledger.reservations.find(r => r.reservationId === call.callId)
      assert.equal(reservation.attemptId, attempt.attemptId)
      if (call.status === 'completed') assert.equal(reservation.settlement.actualMicrounits, call.calculatedCost.microunits)
      else assert.equal(reservation.settlement.actualMicrounits, null)
    }
    assert.deepEqual(outcome.dagNodes.unattributedCallIds, [])
    const events = bank.getEvents(row.attemptId)
    const phases = events.filter(e => e.kind === 'evaluation-phase').map(e => ({
      phase: e.payload.phase, suites: e.payload.reports.map(r => ({
        id: r.suiteId, status: r.status, exitCode: r.exitCode, snapshotHash: r.snapshotHash, testSuiteHash: r.testSuiteHash,
      })),
    }))
    const failures = outcome.dagNodes.nodes.filter(n => n.state === 'failed').map(n => ({ nodeId: n.nodeId, cause: cause(n.reason ?? '') }))
    evidence.push({ attemptId: row.attemptId, taskId: row.taskId, seed: row.seed, round: row.round,
      state: row.state, correctness: row.correctness, tddCompliance: row.tddCompliance,
      modelCalls: row.modelCalls, costs: row.costs, coverageComplete: outcome.dagNodes.coverageComplete,
      nodeStates: outcome.dagNodes.nodes.map(n => ({ nodeId: n.nodeId, state: n.state, calls: n.callIds.length })),
      failures, phases })
  }
  assert.equal(seenCalls.size, ledger.reservations.length)
  const cutoff = new Date(Math.max(...attempts.map(a => Date.parse(a.finishedAt))) + 1).toISOString()
  const artifact = buildCalibrationArtifact({ attempts, decisions, taskIds: config.splits.train, cutoff,
    compatibility: config.compatibility, expectedAttempts: launch.maximumAttempts,
    feedbackRefs: refs, provenance: config.provenance, budget: ledger })
  const sourceHashes = {}
  for (const file of ['study/manifest.json', 'study/summary.json', 'study/journal.jsonl', 'study/bank-export.jsonl',
    'exit-status', 'calibration-output.log', ...[...decisions.keys()].map(id => 'study/decisions/' + id + '.json')]) {
    sourceHashes[file] = await digest(file)
  }
  const result = { schemaVersion: 1, protocol: launch.protocol, sourceCommit: launch.sourceCommit,
    partial: !summary.finished || exitStatus !== 0, exitStatus, stopReason: summary.stopReason, paidCalls: seenCalls.size,
    spentMicrounits: ledger.spentMicrounits, heldMicrounits: ledger.heldMicrounits,
    unresolvedReservations: ledger.reservations.filter(r => !r.settlement || r.settlement.actualMicrounits === null).length,
    sourceHashes, configHash, attempts: evidence, diagnosticArtifact: artifact }
  await writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ partial: result.partial, exitStatus, stopReason: result.stopReason,
    attempts: evidence.length, paidCalls: result.paidCalls, spentMicrounits: result.spentMicrounits,
    heldMicrounits: result.heldMicrounits, observations: artifact.observations.length,
    coverage: artifact.coverage, failures: evidence.map(e => ({ attemptId: e.attemptId, failures: e.failures })) }, null, 2))
} finally { bank.close() }
