import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, price } from '../fixtures/adaptive.js'
import { runDag } from '../../src/execution/index.js'
import { MetricsCollector, BudgetController } from '../../src/metrics/index.js'
import { createBudgetedAdapter } from '../../src/adapters/harness/budget.js'

const consume = async stream => { for await (const _ of stream) {} }
const usage = inputTokens => ({
  type: 'usage', usage: { inputTokens, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: inputTokens + 1 },
})
function setup(t, stream, operation, tasks, timeoutMs = 5000) {
  const f = fixture(t)
  f.bank.beginAttempt({ attemptId: 'a', request: f.request, strategy: f.candidate.strategy, selection: {} })
  const collector = new MetricsCollector({ bank: f.bank, attemptId: 'a' })
  const budget = new BudgetController({ bank: f.bank, budgetId: 'b', currency: 'USD', limitMicrounits: 100 })
  const adapter = createBudgetedAdapter({ stream }, {
    collector, budget, attemptId: 'a', allowLlm: true, models: ['offline/m'],
    quote: () => ({ pricing: price, upperBoundMicrounits: 10 }),
  })
  const plan = {
    ...f.plan, resources: { ...f.plan.resources, agentSlots: 2, timeoutMs },
    tasks: tasks.map(([id, dependsOn]) => ({
      id, prompt: id, slots: 1, model: { provider: 'offline', model: 'm' }, dependsOn,
      inputs: dependsOn.map(taskId => ({ name: taskId, taskId })),
    })),
  }
  const call = (system, signal) => consume(adapter.stream({ provider: 'offline', model: 'm', system, messages: [], signal }))
  const ctx = { workflowEngine: { start(req) {
    const result = (async () => {
      await operation(req.args.taskId, system => call(system, req.signal), adapter)
      return { stopReason: 'completed', value: req.args.taskId }
    })()
    return { id: req.args.taskId, result, cancel() {}, async dispose() { await result.catch(() => {}) } }
  } } }
  return { ...f, collector, budget, adapter, call,
    run: signal => runDag(ctx, {}, plan, { bank: f.bank, attemptId: 'a', allowLlm: true, signal }) }
}

test('parallel nodes on one model retain their own calls, tokens, costs and wall time after replay', async t => {
  let arrived = 0, release
  const bothStarted = new Promise(resolve => { release = resolve })
  const f = setup(t, async function* ({ system }) {
    if (system !== 'a2') {
      if (++arrived === 2) release()
      await bothStarted
    }
    yield usage({ a1: 2, a2: 3, b1: 5 }[system])
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, async (id, call) => {
    await call(id + '1')
    if (id === 'a') await call('a2')
  }, [['a', []], ['b', []]])
  await f.run()
  f.collector.finish('completed', { coverageComplete: true })
  const result = f.collector.snapshot(), [a, b] = result.dagNodes.nodes
  assert.equal(arrived, 2)
  assert.equal(a.nodeId, 'a')
  assert.equal(a.callIds.length, 2)
  assert.equal(a.usage.inputTokens, 5)
  assert.equal(a.costs[0].microunits, 7)
  assert.equal(b.nodeId, 'b')
  assert.equal(b.callIds.length, 1)
  assert.equal(b.costs[0].microunits, 6)
  assert.equal(a.costs[0].microunits + b.costs[0].microunits, f.budget.snapshot().spentMicrounits)
  assert.ok(result.calls.every(call => call.dagNode.requestBytes > 0))
  assert.ok(result.dagNodes.nodes.every(node => node.wallTimeMs >= node.runtimeWallTimeMs && node.inputEnvelopeBytes > 0))
  assert.deepEqual(new MetricsCollector({ bank: f.bank, attemptId: 'a' }).snapshot(), result)
})

test('partial failure retains observed costs, unknown total, ledger holds and blocked node', async t => {
  const f = setup(t, async function* () {
    yield usage(2)
    throw new Error('synthetic wire failure')
  }, (id, call) => call(id), [['a', []], ['blocked', ['a']]])
  await assert.rejects(f.run(), /DAG execution failed/)
  f.collector.finish('failed')
  const result = f.collector.snapshot(), [failed, blocked] = result.dagNodes.nodes
  assert.equal(result.calls[0].dagNode.nodeId, 'a')
  assert.equal(result.calls[0].status, 'failed')
  assert.equal(failed.state, 'failed')
  assert.equal(failed.knownUsage.inputTokens, 2)
  assert.equal(failed.usage.inputTokens, null)
  assert.equal(failed.costs[0].knownMicrounits, 3)
  assert.equal(failed.costs[0].microunits, null)
  assert.equal(f.budget.snapshot().heldMicrounits, 10)
  assert.equal(blocked.wallTimeMs, null)
  assert.equal(blocked.inputEnvelopeBytes, null)
  assert.equal(blocked.knownUsage.inputTokens, null)
  assert.equal(blocked.costReason, 'no-observed-calls')
})

test('unattributed dispatch is retained separately and cannot complete node cost coverage', async t => {
  const f = setup(t, async function* () {
    yield usage(2)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, (id, call) => call(id), [['a', []]])
  await f.call('outside')
  await f.run()
  f.collector.finish('completed', { coverageComplete: true })
  const result = f.collector.snapshot()
  assert.equal(result.calculated.costs[0].microunits, 6)
  assert.equal(result.dagNodes.coverageComplete, false)
  assert.deepEqual(result.dagNodes.unattributedCallIds, [result.calls[0].callId])
  assert.equal(result.dagNodes.nodes[0].costs[0].knownMicrounits, 3)
  assert.equal(result.dagNodes.nodes[0].costs[0].microunits, null)
  assert.equal(f.budget.snapshot().spentMicrounits, 6)
})

test('legacy DAG without accounting marker does not gain inferred ownership on replay', async t => {
  const f = setup(t, async function* () {
    yield usage(2)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, (id, call) => call(id), [['a', []]])
  const planArtifact = f.bank.putArtifact(Buffer.from(JSON.stringify(f.plan)))
  f.bank.appendEvent('a', 'dag/start', { kind: 'dag-start-v1', payload: { executionId: 'legacy', planArtifact } })
  await f.call('legacy')
  f.collector.finish('completed', { coverageComplete: true })
  assert.equal(f.collector.snapshot().dagNodes, undefined)
  assert.equal(f.collector.snapshot().calls[0].dagNode, undefined)
})

test('an iterator cannot be consumed by a different parallel DAG node', async t => {
  let publish
  const published = new Promise(resolve => { publish = resolve })
  let dispatches = 0
  const f = setup(t, async function* () {
    dispatches++
    yield usage(2)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, async (id, call, adapter) => {
    if (id === 'a') publish(adapter.stream({ provider: 'offline', model: 'm' }))
    else await consume(await published)
  }, [['a', []], ['b', []]])
  await assert.rejects(f.run(), /DAG execution failed/)
  f.collector.finish('failed')
  assert.equal(dispatches, 0)
  assert.equal(f.budget.snapshot().reservations.length, 0)
  const failed = f.collector.snapshot().dagNodes.nodes.find(node => node.nodeId === 'b')
  assert.match(failed.reason, /different DAG node/)
})

test('cancelled call keeps its node attribution and partial reservation', async t => {
  const controller = new AbortController()
  const f = setup(t, async function* () {
    yield usage(2)
    controller.abort(new Error('synthetic cancellation'))
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, (id, call) => call(id), [['a', []], ['later', ['a']]])
  await assert.rejects(f.run(controller.signal), /DAG execution cancelled/)
  f.collector.finish('cancelled')
  const result = f.collector.snapshot(), [cancelled, later] = result.dagNodes.nodes
  assert.equal(result.calls[0].dagNode.nodeId, 'a')
  assert.equal(result.calls[0].status, 'cancelled')
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelled.costs[0].knownMicrounits, 3)
  assert.equal(cancelled.costs[0].microunits, null)
  assert.equal(later.wallTimeMs, null)
  assert.equal(f.budget.snapshot().heldMicrounits, 10)
})

test('DAG timeout preserves observed usage and marks dependent node unstarted', async t => {
  const f = setup(t, async function* ({ signal }) {
    yield usage(2)
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, (id, call) => call(id), [['a', []], ['later', ['a']]], 30)
  await assert.rejects(f.run(), /DAG execution timeout/)
  f.collector.finish('timeout')
  const result = f.collector.snapshot(), [timedOut, later] = result.dagNodes.nodes
  assert.equal(result.calls[0].dagNode.nodeId, 'a')
  assert.equal(timedOut.state, 'timeout')
  assert.equal(timedOut.costs[0].knownMicrounits, 3)
  assert.equal(timedOut.costs[0].microunits, null)
  assert.equal(later.state, 'timeout')
  assert.equal(later.wallTimeMs, null)
  assert.equal(f.budget.snapshot().heldMicrounits, 10)
})
