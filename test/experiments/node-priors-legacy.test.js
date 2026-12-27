import { test } from 'node:test'
import assert from 'node:assert/strict'
import { uniqueLegacyNode, completeMissingGroups } from '../../docs/research/data/node-priors-legacy-v1.mjs'

const model = { provider: 'deepseek', model: 'deepseek-flash' }
const call = { ...model }
test('legacy attribution requires a unique active node on this provider/model', () => {
  const interval = (nodeId, start, end, route = model) => ({ nodeId, start, end, ...route })
  assert.equal(uniqueLegacyNode(call, 5, [interval('integrate', 1, 10), interval('refactor', 11, 20)]), 'integrate')
  assert.equal(uniqueLegacyNode(call, 5, [interval('one', 1, 10), interval('two', 1, 9)]), null)
  assert.equal(uniqueLegacyNode(call, 10, [interval('one', 1, 10)]), null)
  assert.equal(uniqueLegacyNode(call, 5, [interval('one', 1, 10, { ...model, model: 'deepseek-v4-pro' })]), null)
})

test('completion retains modern groups and uses only missing target groups, with distinct series IDs', () => {
  const modern = [{ attemptId: 'a', nodeId: 'implement', role: 'implement', ...model, timeMs: 100 }]
  const legacy = [{ attemptId: 'a', nodeId: 'refactor', role: 'refactor', ...model, timeMs: 200 }]
  const coverage = [{ role: 'implement', model: model.model, timeCount: 1, costCount: 1 },
    { role: 'refactor', model: model.model, timeCount: 0, costCount: 0 }]
  const combined = completeMissingGroups(modern, legacy, coverage)
  assert.deepEqual(combined.map(row => row.sourceStudyId), ['node-calibration-v1', 'multitask-training-v1'])
  assert.equal(combined[0].timeMs, 100)
  assert.equal(modern[0].sourceStudyId, undefined)
  assert.throws(() => completeMissingGroups(modern, [{ ...legacy[0], role: 'implement' }], coverage), /missing group/)
  assert.throws(() => completeMissingGroups(modern, [...legacy, ...legacy], coverage), /duplicate/)
})
