import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webhookForecastB1Task } from '../../examples/webhook-scenario/forecast-train.js'
import { webhookScenario } from '../../examples/webhook-scenario/index.js'
import { WEBHOOK_B1_ARMS, prepareWebhookB1Round } from '../../src/experiments/webhook-forecast-b1.js'
import { planScenarioJob } from '../../src/experiments/scenario-study.js'

test('B1 task preserves v3 evaluator and uses a distinct train identity', async () => {
  const task=await webhookForecastB1Task(), original=await webhookScenario({version:3})
  assert.equal(task.split,'train')
  assert.equal(task.request.taskId,'webhook-retry-v3-forecast-b1-train-v1')
  assert.deepEqual(task.hashes,original.hashes)
  assert.deepEqual(task.request.testSpec,original.request.testSpec)
  assert.deepEqual(task.responseContract,original.responseContract)
  assert.deepEqual(task.baseSnapshot,original.baseSnapshot)
})

test('B1 crosses models across calibration rounds and holds the route constant across arms', async () => {
  const task=await webhookForecastB1Task()
  for(const seed of [7,11]) for(const round of [0,1]){
    let expectedSeed
    for(const arm of WEBHOOK_B1_ARMS){
      const {job,training,searchMode}=prepareWebhookB1Round(task,{arm,seed,round,budgetMicrounits:5000000})
      expectedSeed??=job.seed
      assert.equal(job.seed,expectedSeed)
      const result=await planScenarioJob(job,{training,searchMode})
      assert.equal(result.plan.tasks.length,round===0?2:6)
      assert.ok(result.plan.tasks.every(t=>t.model.model===((seed===7)===(round===0)?'deepseek-flash':'deepseek-v4-pro')))
      assert.equal(result.selection.evaluations,arm==='S'?1:100)
    }
  }
})

test('B1 compares forecast initialization and updates and isolates exploration in E round two',async()=>{
  const task=await webhookForecastB1Task()
  for(const arm of WEBHOOK_B1_ARMS) for(const round of [2,3]){
    const {job,training,searchMode,forecast}=prepareWebhookB1Round(task,{arm,seed:7,round,budgetMicrounits:5000000})
    assert.equal(Object.keys(job.skills).length,10)
    assert.equal(training.exploreTraining,arm==='E'&&round===2)
    assert.deepEqual(training.warmStartChoices,[])
    assert.equal(searchMode,arm==='S'?'structural-init-only-v1':null)
    assert.equal(forecast.initial,['A2','A3','E'].includes(arm)?'legacy':'fixed')
    assert.equal(forecast.adaptive,['A1','A3','E'].includes(arm))
  }
})
