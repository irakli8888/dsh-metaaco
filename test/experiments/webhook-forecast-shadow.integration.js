import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { webhookForecastTrainTask } from '../../examples/webhook-scenario/forecast-train.js'
import { webhookReferenceFiles } from '../fixtures/webhook-reference.js'
import { runScenarioTraining } from '../../src/experiments/scenario-training.js'
import { WEBHOOK_FORECAST_A_ID } from '../../src/experiments/webhook-forecast-shadow.js'

test('Webhook shadow forecasts use the same 50 synthetic calls and prior isolated seed measurements', async () => {
  const task = await webhookForecastTrainTask()
  const nodePriorArtifact = JSON.parse(await readFile(new URL('../../docs/research/data/node-priors-legacy-v1.json', import.meta.url)))
  const root = await mkdtemp(join(tmpdir(), 'webhook-forecast-a-'))
  const out = join(root, 'run')
  const components = [{id:'a',files:['app.cjs'],contract:'Public API; use createStore and runOnce'},
    {id:'b',files:['store.cjs'],contract:'Export createStore'},
    {id:'c',files:['worker.cjs','signature.cjs'],contract:'Export runOnce and signature helper'}]
  let calls = 0
  try {
    const result = await runScenarioTraining({tasks:[task],rounds:6,out,budgetMicrounits:5000000,allowLlm:true,
      key:'synthetic-test-only',evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,protocol:WEBHOOK_FORECAST_A_ID,
      nodePriorArtifact,fetchImpl:async(_url,options)=>{
        calls++
        const body=JSON.parse(options.body),prompt=body.messages[0].content
        const discriminator=JSON.parse(prompt.match(/Response discriminator: (\{[^\n]+?\})\./)[1])
        const reply={...discriminator,revision:'fixture'}
        if(discriminator.kind==='architecture')reply.components=components
        else if(prompt.includes('Your component is ')){
          const id=prompt.match(/Your component is ([abc])\./)[1]
          reply.files=Object.fromEntries(components.find(c=>c.id===id).files.map(path=>[path,webhookReferenceFiles[path]]))
        }else if(prompt.includes('Return analysis.md only.'))reply.files={'analysis.md':'Fixture analysis'}
        else if(prompt.includes('Return review.md only.'))reply.files={'review.md':'Fixture review'}
        else if(prompt.includes('Suggest additional checks in test-plan.md.'))reply.files={'test-plan.md':'Fixture plan'}
        else reply.files={...webhookReferenceFiles}
        return {ok:true,json:async()=>({model:body.model,usage:{prompt_tokens:10,prompt_cache_miss_tokens:10,prompt_cache_hit_tokens:0,completion_tokens:10,total_tokens:20},
          choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]})}
      }})
    assert.equal(result.rows.length,12)
    assert.equal(calls,50)
    assert.ok(result.rows.every(row=>row.state==='succeeded'&&row.evidenceCount===0&&row.memorySeeds===0))
    for(const seed of [7,11]){
      const rows=result.rows.filter(row=>row.seed===seed)
      let previousNodes=0
      for(const row of rows){
        const decision=JSON.parse(await readFile(join(out,'decisions',row.attemptId+'.json'),'utf8'))
        assert.equal(decision.shadowForecasts.history.observations.length,previousNodes)
        assert.ok(decision.shadowForecasts.history.attemptIds.every(id=>id.startsWith('s'+seed+'-')))
        assert.ok(row.shadowMeasurements.every(node=>node.actual.timeMs>0&&node.actual.costMicrounits>=0))
        previousNodes+=row.shadowMeasurements.length
      }
      const first=rows[0].shadowMeasurements.find(node=>node.role==='implement')
      const repeat=rows[2].shadowMeasurements.find(node=>node.role==='implement')
      assert.deepEqual(first.arms.A0,repeat.arms.A0)
      assert.deepEqual(first.arms.A2,repeat.arms.A2)
      assert.equal(first.arms.A1.adaptiveObservationCount,0)
      assert.equal(repeat.arms.A1.adaptiveObservationCount,1)
      assert.equal(repeat.arms.A3.adaptiveObservationCount,1)
    }
    assert.equal(result.shadowMetrics.all.forecastNodes,50)
    assert.equal(result.shadowMetrics.all.timeMs.matchedNodes,50)
    assert.equal(result.shadowMetrics.all.costMicrounits.matchedNodes,50)
    assert.equal(result.budget.heldMicrounits,0)
    assert.equal(result.rows.reduce((sum,row)=>sum+row.costs[0].microunits,0),result.budget.spentMicrounits)
  }finally{await rm(root,{recursive:true,force:true})}
})
