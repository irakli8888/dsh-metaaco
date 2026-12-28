import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {orderedOutboxScenario} from '../../examples/webhook-transfer/ordered-outbox.js'
import {orderedOutboxReference} from '../fixtures/webhook-ordered-outbox-reference.js'
import {strictWireScenario,runStrictScenarioTrial} from '../../src/experiments/scenario-runtime-v3.js'

test('strict wire components execute through real Harness and independent validation oracle',async()=>{
 const task=strictWireScenario(await orderedOutboxScenario())
 const root=await mkdtemp(join(tmpdir(),'strict-wire-'))
 const components=[{id:'a',files:['app.cjs'],contract:'Public API'},
  {id:'b',files:['b.cjs'],contract:'Private helper'},{id:'c',files:['c.cjs'],contract:'Private helper'}]
 const source={'app.cjs':orderedOutboxReference,'b.cjs':'module.exports={};','c.cjs':'module.exports={};'}
 let calls=0
 try{
  const r=await runStrictScenarioTrial({scenario:task,method:'components',out:join(root,'run'),budgetMicrounits:5000000,
   allowLlm:true,key:'synthetic-only',evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,
   fetchImpl:async(_url,options)=>{
    calls++
    const body=JSON.parse(options.body),prompt=body.messages[0].content
    const descriptor=JSON.parse(prompt.match(/Response discriminator: (\{[^\n]+?\})\./)[1])
    assert.match(prompt,/Strict response contract v3/)
    const reply={...descriptor,revision:'fixture'}
    if(descriptor.kind==='architecture'){assert.match(prompt,/"minContains":1/);reply.components=components}
    else if(prompt.includes('Your component is ')){
      const id=prompt.match(/Your component is ([abc])\./)[1],path=components.find(c=>c.id===id).files[0]
      assert.ok(prompt.includes('"required":['+JSON.stringify(path)+']'))
      reply.files={[path]:source[path]}
    }else reply.files=source
    return {ok:true,json:async()=>({model:body.model,usage:{prompt_tokens:10,prompt_cache_miss_tokens:10,prompt_cache_hit_tokens:0,completion_tokens:10,total_tokens:20},choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]})}
   }})
  assert.equal(r.state,'succeeded',JSON.stringify(r.error))
  assert.equal(r.attempt.evaluation.tddCompliance,'passed')
  assert.equal(calls,6)
  assert.equal(r.accounting.heldMicrounits,0)
 }finally{await rm(root,{recursive:true,force:true})}
})

test('strict note roles execute with exact filename schemas through real Harness',async()=>{
 const {prepareStrictScenarioJob,createStrictScenarioRuntime}=await import('../../src/experiments/scenario-runtime-v3.js')
 const {planScenarioJob}=await import('../../src/experiments/scenario-study.js')
 const {StrategyBank}=await import('../../src/bank/index.js')
 const {advanceFeedback}=await import('../../src/feedback/index.js')
 const {armId}=await import('../../src/selector/contracts.js')
 const {runAdaptiveAttempt}=await import('../../src/orchestration/index.js')
 const task=strictWireScenario(await orderedOutboxScenario()),job=prepareStrictScenarioJob(task)
 job.policy.maxCostMicrounits=5000000
 job.skills=Object.fromEntries(Object.entries(job.skills).filter(([id])=>['analyze','implement','write-tests','integrate','review','refactor'].includes(id)))
 const planned=await planScenarioJob(job,{training:{requiredLayout:'monolith',requiredSkills:['analyze','review','write-tests'],
  requiredRoutes:Object.fromEntries(Object.keys(job.skills).map(id=>[id,{provider:'deepseek',model:'deepseek-flash'}]))}})
 const root=await mkdtemp(join(tmpdir(),'strict-wire-notes-'))
 const bank=new StrategyBank({dataDir:join(root,'bank')})
 const notes=new Set()
 try{
  const feedback=advanceFeedback(bank,{manifest:{schemaVersion:1,experimentId:'strict-wire-synthetic',mode:'frozen',
    splits:{train:[],validation:[],test:[task.request.taskId]}},policy:job.policy,cutoff:'2000-01-01T00:00:00.000Z'})
  const strategy=bank.register({schemaVersion:1,strategyId:'strict-notes',version:1,provenance:{source:'synthetic'},
   workflow:{name:'strict-notes',description:'Fixture',stages:[{title:'Code',agents:[{id:'coder',prompt:'Implement'}]}]}})
  const candidate={schemaVersion:1,strategy,route:{models:['deepseek/deepseek-flash'],tools:[],maxConcurrency:2,tdd:true},
    taskTypes:[],estimates:{wallTimeMs:planned.selection.makespanSeconds*1000,costMicrounits:planned.selection.estimatedCostMicrounits,quality:null,currency:'USD',source:'fixed estimate'}}
  const result=await runAdaptiveAttempt({bank,attemptId:'strict-notes',request:task.request,baseSnapshot:task.baseSnapshot,feedback,candidates:[candidate],
   bindings:[{schemaVersion:1,armId:armId(candidate),plan:planned.plan,greenTaskId:'integrate',refactorTaskId:'refactor'}],
   allowLlm:true,guardedCallsOnly:true,evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,
   createRuntime:args=>createStrictScenarioRuntime({...args,bank,scenario:task,componentIds:job.componentIds,limits:job.limits,key:'synthetic-only',
    fetchImpl:async(_url,options)=>{
     const body=JSON.parse(options.body),prompt=body.messages[0].content
     const discriminator=JSON.parse(prompt.match(/Response discriminator: (\{[^\n]+?\})\./)[1])
     const note=['analysis.md','review.md','test-plan.md'].find(file=>prompt.includes('must contain exactly one property named '+JSON.stringify(file)))
     if(note){notes.add(note);assert.ok(prompt.includes('"required":['+JSON.stringify(note)+']'))}
     const files=note?{[note]:'fixture note'}:{'app.cjs':orderedOutboxReference}
     return {ok:true,json:async()=>({model:body.model,usage:{prompt_tokens:10,prompt_cache_miss_tokens:10,prompt_cache_hit_tokens:0,completion_tokens:10,total_tokens:20},
       choices:[{message:{content:JSON.stringify({...discriminator,revision:'fixture',files})},finish_reason:'stop'}]})}
    }})
  })
  assert.equal(result.attempt.state,'succeeded',JSON.stringify(result.attempt.outcome?.dagNodes?.nodes.map(n=>({nodeId:n.nodeId,state:n.state,reason:n.reason}))))
  assert.deepEqual([...notes].sort(),['analysis.md','review.md','test-plan.md'])
  assert.equal(result.attempt.outcome.measured.coverageComplete,true)
  assert.equal(result.attempt.outcome.measured.observedCallCount,6)
 }finally{bank.close();await rm(root,{recursive:true,force:true})}
})
