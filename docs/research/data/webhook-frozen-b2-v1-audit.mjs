// Run from the pinned execution checkout with the original series directory.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'

const fromSource=path=>import(pathToFileURL(resolve(path)))
const {hash}=await fromSource('src/selector/contracts.js')
const {canonicalJson}=await fromSource('src/contracts/bank.js')
const {StrategyBank}=await fromSource('src/bank/index.js')
const {readFeedback}=await fromSource('src/feedback/index.js')
const {validateWebhookFrozenB2,summarizeWebhookFrozenB2}=await fromSource('src/experiments/webhook-frozen-b2.js')
const root=resolve(process.argv[2])
const read=path=>readFileSync(join(root,path))
const json=path=>JSON.parse(read(path))
const sha=path=>createHash('sha256').update(read(path)).digest('hex')
const same=(a,b,label)=>assert.equal(canonicalJson(a),canonicalJson(b),label)
const launch=json('paid-launch.json'),summary=json('study/summary.json'),manifest=json('study/manifest.json')
const {configHash,startedAt,...config}=manifest
assert.equal(hash(config),configHash)
assert.equal(manifest.provenance.commit,launch.sourceCommit)
assert.equal(manifest.provenance.archiveSha256,sha('source.tar'))
assert.equal(manifest.preview.artifactHash,launch.previewHash)
assert.equal(read('preflight-exit').toString().trim(),'0')
for(const [path,digest] of Object.entries(launch.evidenceSha256))assert.equal(sha(path),digest,path)
const exitStatus=Number(read('paid-exit').toString().trim())
const {groups}=validateWebhookFrozenB2(manifest.task,manifest.preview)
const byHash=new Map(groups.map(g=>[g.executionHash,g]))
const records=read('study/bank-export.jsonl').toString().trim().split('\n').map(JSON.parse)
const values=type=>records.filter(r=>r.type===type).map(r=>r.value)
const attempts=new Map(values('attempt').map(r=>[r.attemptId,r]))
const journal=read('study/journal.jsonl').toString().trim().split('\n').map(JSON.parse)
const refs=journal.filter(r=>r.type==='frozen-group')
assert.equal(refs.length,groups.length)
assert.equal(attempts.size,summary.rows.length)
assert.equal(summary.finished,summary.rows.length===launch.maximumAttempts)
const bank=new StrategyBank({dataDir:join(root,'study','bank')})
try{
  for(const ref of refs){
    const group=byHash.get(ref.executionHash)
    same(ref.members,group.members)
    const {revision,snapshot}=readFeedback(bank,ref.feedback)
    assert.equal(revision.manifest.mode,'frozen')
    same(revision.manifest.splits.train,[])
    same(revision.manifest.splits.test,[manifest.task.request.taskId+'-'+group.routeId])
    assert.equal(snapshot.records.length,0)
  }
}finally{bank.close()}
function reasonCategory(reason){
  if(reason==='Independent GREEN gate did not pass')return 'independent-green-gate'
  if(reason?.includes('Notes must contain only the assigned note file'))return 'note-file-contract'
  if(reason?.includes('Invalid or overlapping architecture file ownership'))return 'architecture-ownership'
  if(reason?.includes('Bad control character in string literal in JSON'))return 'invalid-json'
  if(reason?.includes('aborted due to timeout'))return 'provider-timeout'
  throw Error('Unexpected failure reason')
}
const rows=[]
for(const row of summary.rows){
  const attempt=attempts.get(row.attemptId),group=byHash.get(row.executionHash)
  assert.equal(attempt.request.taskId,manifest.task.request.taskId+'-'+group.routeId)
  assert.equal(attempt.state,row.state)
  assert.equal(row.direct,group.direct)
  assert.equal(attempt.outcome.measured.observedCallCount,row.modelCalls)
  const cost=attempt.outcome.calculated.costs.find(c=>c.currency==='USD')
  assert.equal(cost.microunits,row.costMicrounits)
  assert.equal(cost.knownMicrounits,row.knownCostMicrounits)
  const evaluation=attempt.evaluation
  const acceptance=['succeeded','inconclusive'].includes(attempt.state)&&evaluation?.provenance?.source==='independent-node-evaluator'&&evaluation.correctness==='passed'
  const verified=acceptance&&attempt.state==='succeeded'&&evaluation.status==='success'&&evaluation.tddCompliance==='passed'
  assert.equal(acceptance,row.acceptancePassed)
  assert.equal(verified,row.verifiedSuccess)
  const calls=attempt.outcome.calls.map(c=>({model:c.model,status:c.status,costMicrounits:c.calculatedCost.microunits,latencyMs:c.latencyMs}))
  const failures=(attempt.outcome.dagNodes?.nodes??[]).filter(n=>n.state==='failed').map(n=>({nodeId:n.nodeId,category:reasonCategory(n.reason)}))
  rows.push({...row,route:JSON.parse(JSON.stringify(manifest.preview.executions.find(g=>g.executionHash===row.executionHash).route)),
    models:calls,failures,coverageComplete:attempt.outcome.measured.coverageComplete})
}
const series=summary.budget.budgetId
const reservations=values('budgetReservation').filter(r=>r.budgetId===series)
const settlements=values('budgetSettlement').filter(r=>r.budgetId===series)
assert.equal(reservations.length,rows.reduce((n,r)=>n+r.modelCalls,0))
same(reservations.map(r=>r.reservationId).sort(),settlements.map(r=>r.reservationId).sort())
assert.equal(reservations.length,new Set(reservations.map(r=>r.reservationId)).size)
const known=settlements.filter(r=>r.actualMicrounits!==null).reduce((n,r)=>n+r.actualMicrounits,0)
const unresolved=settlements.filter(r=>r.actualMicrounits===null).map(r=>{
  const reserve=reservations.find(x=>x.reservationId===r.reservationId)
  return {attemptId:reserve.attemptId,heldMicrounits:reserve.upperBoundMicrounits,reason:'incomplete-stream-unknown-cost'}
})
assert.equal(known,rows.reduce((n,r)=>n+r.knownCostMicrounits,0))
assert.equal(known,summary.budget.spentMicrounits)
assert.equal(unresolved.reduce((n,r)=>n+r.heldMicrounits,0),summary.budget.heldMicrounits)
assert.equal(summary.budget.remainingMicrounits,launch.authorizedBudgetMicrounits-known-summary.budget.heldMicrounits)
assert.equal(summary.budget.violated,false)
same(summarizeWebhookFrozenB2(manifest.preview,rows),summary.metrics)
const evidenceFiles=['paid-launch.json','paid-exit','paid-ended','study/manifest.json','study/summary.json','study/bank-export.jsonl','study/journal.jsonl']
console.log(JSON.stringify({schemaVersion:1,protocol:launch.protocol,launch,endedAt:read('paid-ended').toString().trim(),exitStatus,
  evidenceSha256:Object.fromEntries(evidenceFiles.map(f=>[f,sha(f)])),outcome:{finished:summary.finished,stopReason:summary.stopReason,
    attempts:rows.length,fullSuccesses:rows.filter(r=>r.verifiedSuccess).length,directAcceptance:rows.filter(r=>r.direct&&r.acceptancePassed).length,
    calls:reservations.length,knownCostMicrounits:known,heldMicrounits:summary.budget.heldMicrounits,remainingMicrounits:summary.budget.remainingMicrounits,
    unresolved,violated:summary.budget.violated},metrics:summary.metrics,rows},null,2))
