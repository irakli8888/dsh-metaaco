import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { webhookFrozenB2Task } from '../../examples/webhook-scenario/frozen-b2.js'
import { validateWebhookFrozenB2, summarizeWebhookFrozenB2 } from '../../src/experiments/webhook-frozen-b2.js'
import { hash } from '../../src/selector/contracts.js'

const preview=JSON.parse(await readFile(new URL('../../docs/research/data/webhook-frozen-b2-v1-preview.json',import.meta.url)))
test('B2 freezes all 60 baseline cells into nine independently executed groups',async()=>{
  const task=await webhookFrozenB2Task()
  const {groups}=validateWebhookFrozenB2(task,preview)
  assert.equal(groups.length,9)
  assert.equal(groups.reduce((n,g)=>n+g.members.length,0),60)
  assert.equal(groups.filter(g=>g.direct).length,2)
  assert.equal(groups.reduce((n,g)=>n+g.plan.tasks.length*preview.repeats,0),135)
  const modified=structuredClone(preview)
  modified.executions[0].signature.tasks.reverse()
  const {artifactHash,...payload}=modified
  modified.artifactHash=hash(payload)
  assert.throws(()=>validateWebhookFrozenB2(task,modified),/execution signature/)
})

test('B2 uses direct acceptance separately and does not multiply group outcomes by policy membership',()=>{
  const group=preview.executions.find(g=>g.signature.kind==='direct-acceptance')
  const row={executionHash:group.executionHash,repeat:0,acceptancePassed:true,verifiedSuccess:false,state:'inconclusive',
    totalWallTimeMs:100,costMicrounits:3,knownCostMicrounits:3,modelCalls:1}
  const report=summarizeWebhookFrozenB2(preview,[row])
  const observed=report.groups.find(g=>g.executionHash===group.executionHash)
  assert.equal(observed.primaryMetric,'acceptance')
  assert.equal(observed.observedAttempts,1)
  assert.equal(observed.primarySuccesses,1)
  assert.equal(observed.fullSuccesses,0)
  assert.equal(report.independentExecutions,1)
  assert.equal(observed.members.length,5)
  assert.ok(report.groups.filter(g=>g.executionHash!==group.executionHash).every(g=>g.censored&&g.observedAttempts===0))
})
