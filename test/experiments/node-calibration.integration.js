import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {learningTasks} from '../../examples/learning-tasks/index.js'
import {learningReferenceFiles} from '../fixtures/learning-reference.js'
import {runScenarioTraining} from '../../src/experiments/scenario-training.js'
import {NODE_CALIBRATION_ID} from '../../src/experiments/node-calibration.js'

test('calibration records all strata with real Harness and builds priors from sealed train outcomes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'node-calibration-'))
 const fixtures=await learningTasks(),tasks=process.env.NODE_CALIBRATION_ALL_TASKS==='1'?fixtures:fixtures.slice(0,1)
 let calls=0
 try{
  const result=await runScenarioTraining({tasks,seeds:[7,11],rounds:2,out:join(root,'run'),
   protocol:NODE_CALIBRATION_ID,budgetMicrounits:5000000,allowLlm:true,key:'synthetic-test-only',
   evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,fetchImpl:async(_url,options)=>{
    calls++
    const body=JSON.parse(options.body),prompt=body.messages[0].content
    const task=tasks.find(t=>prompt.includes(t.request.taskId))
    assert.ok(task,'Synthetic prompt identifies its public fixture')
    const code=learningReferenceFiles[task.request.taskId]
    const d=JSON.parse(prompt.match(/Response discriminator: (\{[^\n]+?\})\./)[1])
    const reply={...d,revision:'fixture'}
    if(d.kind==='architecture')reply.components=[{id:'a',files:['app.cjs'],contract:'Implement public factory'},{id:'b',files:['b.cjs'],contract:'Optional helpers'},{id:'c',files:['c.cjs'],contract:'Optional helpers'}]
    else if(prompt.includes('Your component is ')){
     const id=prompt.match(/Your component is ([abc])\./)[1];reply.files=id==='a'?{'app.cjs':code}:{[id+'.cjs']:'module.exports={};'}
    }else if(prompt.includes('Return analysis.md only.'))reply.files={'analysis.md':'Fixture analysis'}
    else if(prompt.includes('Return review.md only.'))reply.files={'review.md':'Fixture review'}
    else if(prompt.includes('Suggest additional checks in test-plan.md.'))reply.files={'test-plan.md':'Fixture test plan'}
    else reply.files={'app.cjs':code}
    return {ok:true,json:async()=>({model:body.model,usage:{prompt_tokens:10,prompt_cache_miss_tokens:10,prompt_cache_hit_tokens:0,completion_tokens:10,total_tokens:20},choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]})}
   }})
  assert.equal(result.rows.length,tasks.length*4)
  assert.ok(result.rows.every(r=>r.state==='succeeded'&&r.evidenceCount===0&&r.memorySeeds===0))
  assert.equal(calls,tasks.length*32)
  assert.equal(result.budget.heldMicrounits,0)
  const artifact=JSON.parse(await readFile(join(root,'run','node-calibration.json'),'utf8'))
  assert.equal(artifact.observations.length,tasks.length*32)
  assert.equal(artifact.calibration.groups.length,16)
  assert.ok(artifact.coverage.every(g=>g.timeCount>0&&g.costCount>0))
  assert.equal(artifact.observations.reduce((n,r)=>n+r.costMicrounits,0),result.budget.spentMicrounits)
  assert.equal(artifact.exclusions.length,0)
  assert.equal(artifact.budget.spentMicrounits,result.budget.spentMicrounits)
  assert.equal(Object.keys(artifact.feedbackRefs).length,2)
  assert.equal(artifact.calibration.observationCount,tasks.length*32)
 }finally{await rm(root,{recursive:true,force:true})}
})
