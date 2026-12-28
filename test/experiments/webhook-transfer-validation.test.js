import {test} from 'node:test'
import assert from 'node:assert/strict'
import {orderedOutboxScenario} from '../../examples/webhook-transfer/ordered-outbox.js'
import {orderedOutboxReference} from '../fixtures/webhook-ordered-outbox-reference.js'
import {TDDEvaluator} from '../../src/evaluation/index.js'
import {runSuite} from '../../src/evaluation/runner.js'

test('independent ordered outbox validation fixture establishes assertion RED and oracle full TDD',async()=>{
  const task=await orderedOutboxScenario()
  assert.equal(task.split,'validation-candidate')
  assert.notEqual(task.baseSnapshot.files['app.cjs'],orderedOutboxReference)
  assert.ok(!task.request.description.includes(orderedOutboxReference))
  const evaluator=new TDDEvaluator({spec:task.request.testSpec})
  const baseline=await evaluator.runPhase('baseline',task.baseSnapshot)
  assert.ok(baseline.reports.every(r=>r.status==='passed'))
  const red=await evaluator.runPhase('red',task.baseSnapshot)
  const failures=red.reports.flatMap(r=>r.tests.filter(t=>t.type==='test:fail'))
  assert.deepEqual(failures.map(t=>t.name).sort(),task.request.testSpec.suites[0].expectedRedTests.toSorted())
  assert.ok(failures.every(t=>t.code==='ERR_ASSERTION'))
  const files={...task.baseSnapshot.files,'app.cjs':orderedOutboxReference}
  await evaluator.runPhase('green',{revision:'oracle-green',files})
  await evaluator.runPhase('refactor',{revision:'oracle-refactor',files})
  assert.equal(evaluator.evaluate().status,'success')
})

for(const [name,from,to,expected] of [
 ['FIFO bypass','if(blocked.has(d.subscriptionId))continue;','if(false)continue;','FIFO lanes progress independently while another is leased'],
 ['retry ignores delay','d.nextAttemptAt>now','false','retry delay blocks younger item in its own lane'],
 ['expired settlement accepted','||now>=d.leaseUntil','||false','expired lease fences stale tokens at equality'],
])test('ordered outbox detects '+name,async()=>{
  const task=await orderedOutboxScenario()
  const changed=orderedOutboxReference.replace(from,to)
  assert.notEqual(changed,orderedOutboxReference)
  const report=await runSuite(task.request.testSpec,task.request.testSpec.suites[0],{
    revision:'mutant',files:{...task.baseSnapshot.files,'app.cjs':changed}})
  assert.equal(report.status,'failed')
  assert.ok(report.tests.some(t=>t.name===expected&&t.type==='test:fail'&&t.code==='ERR_ASSERTION'))
})
