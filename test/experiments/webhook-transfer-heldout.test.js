import {test} from 'node:test'
import assert from 'node:assert/strict'
import {webhookHeldoutTasks} from '../../examples/webhook-transfer/heldout.js'
import {orderedOutboxScenario} from '../../examples/webhook-transfer/ordered-outbox.js'
import {tenantQuotaReference,signingReplayReference} from '../fixtures/webhook-transfer-heldout-reference.js'
import {TDDEvaluator} from '../../src/evaluation/index.js'
import {runSuite} from '../../src/evaluation/runner.js'

const tasks=await webhookHeldoutTasks()
const references=[tenantQuotaReference,signingReplayReference]
for(const [index,task] of tasks.entries()){
 test(task.request.taskId+' assertion RED and independent oracle GREEN/REFACTOR',async()=>{
  assert.equal(task.split,'test')
  const oracle=references[index]
  assert.ok(!task.request.description.includes(oracle))
  const evaluator=new TDDEvaluator({spec:task.request.testSpec})
  const baseline=await evaluator.runPhase('baseline',task.baseSnapshot)
  assert.ok(baseline.reports.every(r=>r.status==='passed'))
  const red=await evaluator.runPhase('red',task.baseSnapshot)
  const failures=red.reports.flatMap(r=>r.tests.filter(t=>t.type==='test:fail'))
  assert.deepEqual(failures.map(t=>t.name).sort(),task.request.testSpec.suites[0].expectedRedTests.toSorted())
  assert.ok(failures.every(t=>t.code==='ERR_ASSERTION'))
  const files={...task.baseSnapshot.files,'app.cjs':oracle}
  await evaluator.runPhase('green',{revision:'oracle-green',files})
  await evaluator.runPhase('refactor',{revision:'oracle-refactor',files})
  assert.equal(evaluator.evaluate().status,'success')
 })
}

for(const [index,name,from,to,expected] of [
 [0,'no fairness rotation','pointer=(index+1)%order.length','pointer=0','round robin provides fairness and FIFO within each tenant'],
 [0,'early quota expiry','t>now-windowMs','false','rolling quota expires exactly at boundary'],
 [0,'duplicate quota resets limit','if(tenants.has(tenant))return false;','if(tenants.has(tenant)){tenants.get(tenant).quota=quota;return false}','quota configuration duplicate does not reset limit'],
 [1,'duplicate key overwrites secret','if(keys.has(key.id))return false;','if(keys.has(key.id)){keys.set(key.id,key.secret);return false}','duplicate key registration cannot replace material'],
 [1,'replay signs changed bytes','parent.url,parent.body,deliveryId','parent.url,JSON.stringify({wrong:true}),deliveryId','dead replay signs exact old bytes with current key'],
 [1,'replay mutates parent','return create(replayId,parent.url','parent.status="pending";return create(replayId,parent.url','dead replay signs exact old bytes with current key']
])test('held-out fixture detects '+name,async()=>{
 const task=tasks[index],changed=references[index].replace(from,to)
 assert.notEqual(changed,references[index])
 const report=await runSuite(task.request.testSpec,task.request.testSpec.suites[0],
  {revision:'mutant',files:{...task.baseSnapshot.files,'app.cjs':changed}})
 assert.equal(report.status,'failed')
 assert.ok(report.tests.some(t=>t.name===expected&&t.type==='test:fail'&&t.code==='ERR_ASSERTION'))
})
test('validation and held-out task identities and requirements are distinct',async()=>{
 const all=[await orderedOutboxScenario(),...tasks]
 assert.deepEqual(all.map(t=>t.split),['validation-candidate','test','test'])
 for(const field of ['baseSnapshot','testSpec'])assert.equal(new Set(all.map(t=>t.hashes[field])).size,3)
 assert.equal(new Set(all.map(t=>t.request.taskId)).size,3)
})

test('held-out tasks cannot be passed to the online training runner',async()=>{
 const {runScenarioTraining}=await import('../../src/experiments/scenario-training.js')
 const {mkdtemp,rm}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const root=await mkdtemp(join(tmpdir(),'heldout-train-denied-'))
 try{
  for(const t of tasks)await assert.rejects(runScenarioTraining({tasks:[t],out:join(root,t.request.taskId),
   budgetMicrounits:5000000,allowLlm:true,createRuntime:()=>{throw Error('Must not dispatch held-out tasks')}}),/Invalid training series/)
 }finally{await rm(root,{recursive:true,force:true})}
})
