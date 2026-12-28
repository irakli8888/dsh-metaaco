import {test} from 'node:test'
import assert from 'node:assert/strict'
import {webhookScenario} from '../../examples/webhook-scenario/index.js'
import {responseSchema} from '../../src/experiments/scenario-response.js'
import {validateScenarioOutput,skillDescriptor} from '../../src/experiments/scenario-runtime.js'

const files=payload=>JSON.stringify({schemaVersion:2,kind:'files',revision:'fixture',files:payload})
for(const [skill,assigned] of [['analyze','analysis.md'],['review','review.md'],['write-tests','test-plan.md']]){
 test('v2 wire schema permits filenames that '+skill+' host rejects',async()=>{
  const task=await webhookScenario({version:3}),envelope={task:skillDescriptor(skill),artifacts:[]}
  const schema=responseSchema(skill,['a','b'])
  assert.deepEqual(schema.properties.files,{type:'object',additionalProperties:{type:'string'}})
  assert.doesNotThrow(()=>validateScenarioOutput(files({[assigned]:'valid note'}),envelope,task,['a','b']))
  assert.throws(()=>validateScenarioOutput(files({[assigned]:'note','extra.md':'extra'}),envelope,task,['a','b']),/Notes must contain only/)
  assert.throws(()=>validateScenarioOutput(files({'wrong.md':'note'}),envelope,task,['a','b']),/Notes must contain only/)
 })
}
test('v2 architecture schema does not enforce disjoint ownership across components',async()=>{
 const task=await webhookScenario({version:3}),envelope={task:skillDescriptor('design'),artifacts:[]}
 const schema=responseSchema('design',['a','b'])
 assert.equal(schema.properties.components.items.properties.files.uniqueItems,true)
 const response={schemaVersion:2,kind:'architecture',revision:'fixture',components:[
  {id:'a',files:['app.cjs'],contract:'API'},{id:'b',files:['app.cjs'],contract:'Worker'}]}
 assert.throws(()=>validateScenarioOutput(JSON.stringify(response),envelope,task,['a','b']),/overlapping architecture/)
})
