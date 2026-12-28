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

test('B1 budget reserve censors every unstarted arm without invoking the runtime',async()=>{
  const {mkdtemp,rm,readFile}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {runScenarioTraining}=await import('../../src/experiments/scenario-training.js')
  const root=await mkdtemp(join(tmpdir(),'webhook-b1-budget-'))
  try{
    const task=await webhookForecastB1Task()
    const candidate=JSON.parse(await readFile(new URL('../../docs/research/data/node-priors-legacy-v1.json',import.meta.url)))
    const result=await runScenarioTraining({tasks:[task],protocol:'webhook-forecast-b1-v1',rounds:4,out:join(root,'run'),
      budgetMicrounits:1000000,nodePriorArtifact:candidate,allowLlm:true,createRuntime:()=>{throw Error('Must not invoke runtime')}})
    assert.equal(result.rows.length,0)
    assert.match(result.stopReason,/reserve/)
    assert.equal(result.budget.spentMicrounits,0)
    assert.equal(result.b1Metrics.trajectories.length,12)
    assert.ok(result.b1Metrics.trajectories.every(t=>t.censored&&t.observedAttempts===0&&t.costToFirstOrCensorMicrounits===null))
    assert.equal(result.b1Metrics.comparisons.A3_vs_A2.matchedSuccessPairs,0)
    const policies=JSON.parse(await readFile(join(root,'run','webhook-b1-policy-final.json'),'utf8'))
    assert.equal(policies['A0/7'],null)
    assert.equal(policies['S/11'],null)
    assert.equal(policies['A1/7'].priorArtifactHash,null)
    assert.equal(policies['A1/7'].prior.observationCount,0)
    assert.deepEqual(policies['A1/7'].history.attemptIds,[])
    assert.equal(policies['A3/7'].priorArtifactHash,candidate.artifactHash)
    assert.equal(policies['A2/7'].history,null)
    assert.notEqual(policies['A1/7'].history.snapshotId,policies['A1/11'].history.snapshotId)
    assert.notEqual(policies['A3/7'].history.snapshotId,policies['E/7'].history.snapshotId)
  }finally{await rm(root,{recursive:true,force:true})}
})

test('B1 paired comparison preserves censored and unknown expenditure',async()=>{
  const {summarizeWebhookB1}=await import('../../src/experiments/webhook-forecast-b1.js')
  const row=(arm,seed,round,success,cost)=>({arm,seed,round,verifiedSuccess:success,acceptancePassed:success,
    costs:[{currency:'USD',microunits:cost,knownMicrounits:cost??0}],totalWallTimeMs:100,modelCalls:1,routeId:'route'})
  const summary=summarizeWebhookB1([
    row('A0',7,0,false,10),row('A0',7,1,true,10),row('A0',11,0,true,null),
    row('A1',7,0,true,15),row('A1',11,0,false,5)
  ])
  const comparison=summary.comparisons.A1_vs_A0
  assert.equal(comparison.matchedSuccessPairs,1)
  assert.equal(comparison.matchedCostPairs,1)
  assert.equal(comparison.medianCostReduction,0.25)
  assert.equal(comparison.completeComparison,false)
  assert.equal(comparison.meetsDescriptiveThreshold,null)
  assert.equal(summary.trajectories.find(t=>t.arm==='A0'&&t.seed===11).costToFirstOrCensorMicrounits,null)
  assert.equal(summary.trajectories.find(t=>t.arm==='A1'&&t.seed===11).censored,true)
  assert.equal(summary.trajectories.find(t=>t.arm==='A1'&&t.seed===11).costToFirstOrCensorMicrounits,5)
})
