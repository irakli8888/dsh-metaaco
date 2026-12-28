import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {orderedOutboxScenario} from '../../examples/webhook-transfer/ordered-outbox.js'
import {buildWireValidationMatrix,classifyWireNode,runWireValidation} from '../../src/experiments/webhook-wire-validation.js'

const preview=JSON.parse(await readFile(new URL('../../docs/research/data/webhook-wire-validation-v1-preview.json',import.meta.url)))
test('wire validation rebuilds the exact paired preview',async()=>{
 const {artifact,cells}=await buildWireValidationMatrix(await orderedOutboxScenario())
 assert.deepEqual(artifact,preview)
 assert.equal(cells.length,12)
 assert.equal(artifact.maximumCalls,52)
})
test('wire verdict distinguishes evaluator failure and missing provider evidence',()=>{
 assert.equal(classifyWireNode({state:'failed',reason:'Independent GREEN gate did not pass',callIds:['x']},[ {status:'completed'} ]).wire,'accepted')
 assert.equal(classifyWireNode({state:'failed',reason:'Notes must contain only the assigned note file',callIds:['x']},[{status:'completed'}]).category,'note-file-contract')
 assert.equal(classifyWireNode({state:'blocked',callIds:[]},[]).wire,'not-dispatched')
 assert.equal(classifyWireNode({state:'failed',reason:'aborted due to timeout',callIds:['x']},[{status:'failed'}]).wire,'unknown')
})
test('wire validation series stops before dispatch below reserve floor',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wire-validation-reserve-'))
 try{
  const result=await runWireValidation({task:await orderedOutboxScenario(),preview,out:join(root,'run'),budgetMicrounits:1000000,
    allowLlm:true,createRuntime:()=>{throw Error('Must not dispatch')}})
  assert.equal(result.rows.length,0)
  assert.equal(result.budget.spentMicrounits,0)
  assert.match(result.stopReason,/reserve/)
  assert.equal(result.metrics.byVersion['2'].plannedAttempts,6)
  assert.equal(result.metrics.byVersion['2'].observedAttempts,0)
  assert.equal(result.metrics.byVersion['2'].eligibleAcceptanceRate,null)
 }finally{await rm(root,{recursive:true,force:true})}
})
