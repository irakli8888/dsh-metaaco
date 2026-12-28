import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {orderedOutboxScenario} from '../../examples/webhook-transfer/ordered-outbox.js'
import {skillDescriptor,scenarioPrompt} from '../../src/experiments/scenario-runtime.js'
import {planScenarioJob} from '../../src/experiments/scenario-study.js'
import {createNodeForecastPolicy} from '../../src/experiments/node-forecast-policy.js'
import {calibrationCompatibility} from '../../src/experiments/node-calibration.js'
import {strictWireScenario,strictWireCompatibility,strictResponseSchema,strictScenarioPrompt,validateStrictScenarioOutput,prepareStrictScenarioJob} from '../../src/experiments/scenario-runtime-v3.js'
const ids=['a','b','c']
const envelope=skill=>({task:skillDescriptor(skill),artifacts:[]})
const reply=files=>JSON.stringify({schemaVersion:2,kind:'files',revision:'fixture',files})
test('strict wire contract is versioned and legacy compatibility remains pinned',async()=>{
 const original=await orderedOutboxScenario(),strict=strictWireScenario(original)
 const candidate=JSON.parse(await readFile(new URL('../../docs/research/data/node-priors-legacy-v1.json',import.meta.url)))
 assert.equal(original.responseContract.schemaVersion,2)
 assert.equal(strict.responseContract.schemaVersion,3)
 assert.notEqual(strict.request.taskId,original.request.taskId)
 assert.deepEqual(strict.baseSnapshot,original.baseSnapshot)
 assert.deepEqual(strict.request.testSpec,original.request.testSpec)
 assert.deepEqual(await calibrationCompatibility(),candidate.calibration.compatibility)
 assert.notEqual((await strictWireCompatibility()).promptRuntimeHash,candidate.calibration.compatibility.promptRuntimeHash)
 assert.equal(prepareStrictScenarioJob(strict).schemaVersion,3)
 await assert.rejects(planScenarioJob(prepareStrictScenarioJob(strict),{nodeForecastPolicy:createNodeForecastPolicy(candidate)}),/separate compatible calibration/)
})
for(const [skill,file] of [['analyze','analysis.md'],['review','review.md'],['write-tests','test-plan.md']]){
 test('strict '+skill+' schema and host require the same one filename',async()=>{
  const original=await orderedOutboxScenario(),strict=strictWireScenario(original),env=envelope(skill)
  const schema=strictResponseSchema(env,strict,ids)
  assert.deepEqual(schema.properties.files,{type:'object',properties:{[file]:{type:'string'}},required:[file],additionalProperties:false})
  assert.ok(strictScenarioPrompt(env,strict,ids).split('\n').includes(JSON.stringify(schema)))
  assert.match(scenarioPrompt(env,original,ids),/"files":\{"type":"object","additionalProperties":\{"type":"string"\}\}/)
  assert.doesNotThrow(()=>validateStrictScenarioOutput(reply({[file]:'note'}),env,strict,ids))
  assert.throws(()=>validateStrictScenarioOutput(reply({[file]:'note','extra.md':'other'}),env,strict,ids),/assigned note/)
  assert.throws(()=>validateStrictScenarioOutput(reply({'wrong.md':'note'}),env,strict,ids),/assigned note/)
 })
}
test('strict architecture requires each component id and component response lists its exact owned files',async()=>{
 const strict=strictWireScenario(await orderedOutboxScenario()),design=envelope('design')
 const schema=strictResponseSchema(design,strict,ids)
 assert.deepEqual(schema.properties.components.allOf.map(x=>x.contains.properties.id.const),ids)
 const components=[{id:'a',files:['app.cjs'],contract:'API'},{id:'b',files:['b.cjs'],contract:'State'},{id:'c',files:['c.cjs'],contract:'Dispatch'}]
 const normalized=validateStrictScenarioOutput(JSON.stringify({schemaVersion:2,kind:'architecture',revision:'fixture',components}),design,strict,ids)
 const child={task:skillDescriptor('component','a'),artifacts:[{producer:'design',content:normalized}]}
 const files=strictResponseSchema(child,strict,ids).properties.files
 assert.deepEqual(files.required,['app.cjs'])
 assert.equal(files.additionalProperties,false)
 assert.throws(()=>validateStrictScenarioOutput(reply({'b.cjs':'wrong'}),child,strict,ids),/ownership/)
})
