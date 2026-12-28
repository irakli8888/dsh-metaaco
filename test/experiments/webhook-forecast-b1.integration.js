import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { webhookForecastB1Task } from '../../examples/webhook-scenario/forecast-train.js'
import { webhookReferenceFiles } from '../fixtures/webhook-reference.js'
import { runScenarioTraining } from '../../src/experiments/scenario-training.js'
import { createScenarioRuntime } from '../../src/experiments/scenario-runtime.js'
import { createWebhookB1ForecastPolicy } from '../../src/experiments/node-forecast-policy.js'
import { WEBHOOK_B1_ID, WEBHOOK_B1_ARMS, WEBHOOK_B1_SEEDS } from '../../src/experiments/webhook-forecast-b1.js'
import { StrategyBank } from '../../src/bank/index.js'

test('B1 six arms share one budget and learn only from their own completed seed history',async()=>{
  const task=await webhookForecastB1Task()
  const candidate=JSON.parse(await readFile(new URL('../../docs/research/data/node-priors-legacy-v1.json',import.meta.url)))
  const root=await mkdtemp(join(tmpdir(),'webhook-b1-'))
  const out=join(root,'run')
  const components=[{id:'a',files:['app.cjs'],contract:'Public API; use createStore and runOnce'},
    {id:'b',files:['store.cjs'],contract:'Export createStore'},
    {id:'c',files:['worker.cjs','signature.cjs'],contract:'Export runOnce and signature helper'}]
  let calls=0
  try{
    const result=await runScenarioTraining({tasks:[task],protocol:WEBHOOK_B1_ID,rounds:4,out,
      budgetMicrounits:5000000,nodePriorArtifact:candidate,allowLlm:true,evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,
      createRuntime: args=>createScenarioRuntime({...args,scenario:args.task,componentIds:args.job.componentIds,limits:args.job.limits,
        key:'synthetic-only',fetchImpl:async(_url,options)=>{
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
          else if(args.arm==='A1'&&args.seed===7&&args.round===0)reply.files=Object.fromEntries(Object.entries(task.baseSnapshot.files).filter(([name])=>name!=='README.md'))
          else reply.files={...webhookReferenceFiles}
          return {ok:true,json:async()=>({model:body.model,usage:{prompt_tokens:10,prompt_cache_miss_tokens:10,prompt_cache_hit_tokens:0,completion_tokens:10,total_tokens:20},
            choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]})}
        }})
    })
    assert.equal(result.rows.length,48)
    assert.equal(result.rows.find(r=>r.arm==='A1'&&r.seed===7&&r.round===0).state,'failed')
    assert.ok(result.rows.filter(r=>!(r.arm==='A1'&&r.seed===7&&r.round===0)).every(r=>r.state==='succeeded'))
    assert.equal(calls,result.rows.reduce((n,r)=>n+r.modelCalls,0))
    assert.equal(result.budget.heldMicrounits,0)
    assert.equal(result.rows.reduce((sum,r)=>sum+r.costs[0].microunits,0),result.budget.spentMicrounits)
    assert.equal(result.b1Metrics.trajectories.length,12)
    assert.equal(result.b1Metrics.trajectories.find(t=>t.arm==='A1'&&t.seed===7).firstSuccessAttempt,2)
    const decisions=new Map()
    for(const row of result.rows)decisions.set(row.attemptId,JSON.parse(await readFile(join(out,'decisions',row.attemptId+'.json'),'utf8')))
    for(const arm of WEBHOOK_B1_ARMS)for(const seed of WEBHOOK_B1_SEEDS){
      const rows=result.rows.filter(r=>r.arm===arm&&r.seed===seed)
      assert.deepEqual(rows.map(r=>r.round),[0,1,2,3])
      let priorRows=[]
      for(const row of rows){
        const d=decisions.get(row.attemptId),policy=d.planned.nodeForecastPolicy
        assert.equal(d.arm,arm)
        assert.equal(d.seed,seed)
        assert.deepEqual(d.observedAttemptIds,priorRows.map(r=>r.attemptId))
        assert.equal(d.qualityEvidence.reduce((n,r)=>n+r.attempts,0),row.round)
        assert.deepEqual(d.warmStartChoices,[])
        assert.equal(d.planned.selection.evaluations,arm==='S'?1:100)
        assert.equal(Boolean(d.planned.selection.exploration),arm==='E'&&row.round===2)
        if(['A1','A3','E'].includes(arm)){
          assert.equal(policy.mode,'adaptive')
          assert.equal(policy.arm,arm)
          assert.equal(policy.seed,seed)
          assert.equal(policy.priorArtifactHash,arm==='A1'?null:candidate.artifactHash)
          assert.equal(policy.prior.observationCount,arm==='A1'?0:52)
          assert.deepEqual(policy.history.attemptIds,priorRows.map(r=>r.attemptId))
          assert.ok(policy.history.observations.every(o=>priorRows.some(r=>r.attemptId===o.attemptId)))
          if(row.round>0)assert.ok(policy.history.observations.length>0)
          if(row.round===2)assert.equal(new Set(policy.history.observations.map(o=>o.model)).size,2)
        }else if(arm==='A2'){
          assert.equal(policy.mode,'frozen')
          assert.equal(policy.history,null)
          assert.equal(policy.priorArtifactHash,candidate.artifactHash)
        }else assert.equal(policy,undefined)
        assert.equal(d.costMicrounits,d.planned.selection.estimatedCostMicrounits)
        priorRows.push(row)
      }
    }
    const histories=JSON.parse(await readFile(join(out,'webhook-b1-policy-final.json'),'utf8'))
    const bank=new StrategyBank({dataDir:join(out,'bank')})
    try{
      const feedback=histories['A3/7'].history.feedback
      assert.deepEqual(createWebhookB1ForecastPolicy(candidate,{arm:'A3',seed:7,bank,feedback,decisions}),histories['A3/7'])
      assert.throws(()=>createWebhookB1ForecastPolicy(candidate,{arm:'E',seed:7,bank,feedback,decisions}),/lineage/)
      assert.throws(()=>createWebhookB1ForecastPolicy(candidate,{arm:'A3',seed:11,bank,feedback,decisions}),/lineage/)
      const modified=new Map(decisions),first=structuredClone(modified.get(histories['A3/7'].history.attemptIds[0]))
      first.planned.nodeForecasts.nodes[0].fixedCostMicrounits++
      modified.set(first.attemptId,first)
      assert.throws(()=>createWebhookB1ForecastPolicy(candidate,{arm:'A3',seed:7,bank,feedback,decisions:modified}),/decision hash/)
    }finally{bank.close()}
  }finally{await rm(root,{recursive:true,force:true})}
})
