import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {orderedOutboxScenario} from '../../examples/webhook-transfer/ordered-outbox.js'
import {orderedOutboxReference} from '../fixtures/webhook-ordered-outbox-reference.js'
import {createScenarioRuntime} from '../../src/experiments/scenario-runtime.js'
import {createStrictScenarioRuntime} from '../../src/experiments/scenario-runtime-v3.js'
import {runWireValidation} from '../../src/experiments/webhook-wire-validation.js'

test('paired wire experiment uses one ledger, preserves intentional note failure and separates compatibility',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wire-validation-'))
 const preview=JSON.parse(await readFile(new URL('../../docs/research/data/webhook-wire-validation-v1-preview.json',import.meta.url)))
 const components=[{id:'a',files:['app.cjs'],contract:'API'},{id:'b',files:['b.cjs'],contract:'Helper'},{id:'c',files:['c.cjs'],contract:'Helper'}]
 const source={'app.cjs':orderedOutboxReference,'b.cjs':'module.exports={};','c.cjs':'module.exports={};'}
 let calls=0
 try{
 const result=await runWireValidation({task:await orderedOutboxScenario(),preview,out:join(root,'run'),
  budgetMicrounits:5000000,allowLlm:true,evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,
  createRuntime:args=>(args.cell.version===3?createStrictScenarioRuntime:createScenarioRuntime)({...args,key:'synthetic-only',
   scenario:args.cell.task,componentIds:args.cell.job.componentIds,limits:args.cell.job.limits,
   fetchImpl:async(_url,options)=>{
    calls++
    const body=JSON.parse(options.body),prompt=body.messages[0].content
    const d=JSON.parse(prompt.match(/Response discriminator: (\{[^\n]+?\})\./)[1])
    const reply={...d,revision:'fixture'}
    if(d.kind==='architecture')reply.components=components
    else if(prompt.includes('Your component is ')){
     const id=prompt.match(/Your component is ([abc])\./)[1],path=components.find(c=>c.id===id).files[0]
     reply.files={[path]:source[path]}
    }else if(prompt.includes('Return analysis.md only.'))reply.files=args.cell.version===2&&args.cell.seed===7?{'extra.md':'intentional contract failure'}:{'analysis.md':'note'}
    else if(prompt.includes('Return review.md only.'))reply.files={'review.md':'note'}
    else if(prompt.includes('Suggest additional checks in test-plan.md.'))reply.files={'test-plan.md':'note'}
    else reply.files=args.cell.stratum==='components-tests'?source:{'app.cjs':orderedOutboxReference}
    return {ok:true,json:async()=>({model:body.model,usage:{prompt_tokens:10,prompt_cache_miss_tokens:10,prompt_cache_hit_tokens:0,completion_tokens:10,total_tokens:20},
      choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]})}
   }})
 })
 assert.equal(result.rows.length,12)
 assert.equal(calls,50)
 assert.equal(result.rows.filter(r=>r.verifiedSuccess).length,11)
 assert.equal(result.rows.find(r=>r.version===2&&r.seed===7&&r.stratum==='analysis').state,'failed')
 assert.equal(result.metrics.byVersion['2'].eligibleRejected,1)
 assert.equal(result.metrics.byVersion['3'].eligibleRejected,0)
 assert.equal(result.metrics.byVersion['2'].eligibleUnknown,0)
 assert.equal(result.metrics.byVersion['3'].eligibleUnknown,0)
 assert.equal(result.budget.heldMicrounits,0)
 assert.equal(result.budget.spentMicrounits,result.rows.reduce((n,r)=>n+r.costMicrounits,0))
 const evidence=JSON.parse(await readFile(join(root,'run','node-observations.json'),'utf8'))
 assert.notEqual(evidence.versions['2'].compatibility.promptRuntimeHash,evidence.versions['3'].compatibility.promptRuntimeHash)
 assert.equal(evidence.versions['2'].observations.length+evidence.versions['3'].observations.length,calls)
 }finally{await rm(root,{recursive:true,force:true})}
})
