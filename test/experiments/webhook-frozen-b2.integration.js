import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,readFile,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { webhookFrozenB2Task } from '../../examples/webhook-scenario/frozen-b2.js'
import { webhookReferenceFiles } from '../fixtures/webhook-reference.js'
import { runWebhookFrozenB2 } from '../../src/experiments/webhook-frozen-b2.js'

test('B2 executes each frozen action three times with one ledger including direct controls',async()=>{
  const task=await webhookFrozenB2Task()
  const preview=JSON.parse(await readFile(new URL('../../docs/research/data/webhook-frozen-b2-v1-preview.json',import.meta.url)))
  const root=await mkdtemp(join(tmpdir(),'webhook-b2-'))
  const components=[{id:'a',files:['app.cjs'],contract:'Public API; use createStore and runOnce'},
    {id:'b',files:['store.cjs'],contract:'Export createStore'},
    {id:'c',files:['worker.cjs','signature.cjs'],contract:'Export runOnce and signature helper'}]
  let calls=0
  try{
    const result=await runWebhookFrozenB2({task,preview,out:join(root,'run'),budgetMicrounits:5000000,allowLlm:true,
      evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,key:'synthetic-only',fetchImpl:async(_url,options)=>{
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
    assert.equal(result.rows.length,27)
    assert.equal(calls,135)
    assert.equal(result.rows.filter(r=>r.verifiedSuccess).length,21)
    assert.equal(result.rows.filter(r=>r.direct&&r.acceptancePassed&&r.tddCompliance==='inconclusive').length,6)
    assert.equal(result.budget.heldMicrounits,0)
    assert.equal(result.budget.spentMicrounits,result.rows.reduce((n,r)=>n+r.costMicrounits,0))
    assert.equal(result.metrics.independentExecutions,27)
    assert.ok(result.metrics.groups.every(g=>g.observedAttempts===3&&g.primarySuccesses===3))
    assert.equal(result.metrics.groups.filter(g=>g.members.length===40).length,1)
  }finally{await rm(root,{recursive:true,force:true})}
})
