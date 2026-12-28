const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createOutbox}=require('./app.cjs')
const sub=(id,topic='orders')=>({id,topic,url:'https://receiver.test/'+id})
const event=(id,payload={a:{x:1,y:2}})=>({id,topic:'orders',payload})
function fixture(options={}){
  let now=0
  const box=createOutbox({clock:()=>now,...options})
  return {box,setTime:value=>{now=value}}
}
function setup(options={}){
  const f=fixture(options)
  assert.equal(f.box.subscribe(sub('a')),true)
  return f
}
function publish(box,id){
  const result=box.publish(event(id))
  assert.equal(result.status,'created')
  return result.event
}
function claim(box,worker,id){
  const job=box.claim(worker)
  assert.ok(job)
  assert.equal(job.deliveryId,id)
  return job
}
function settle(box,job,ok){
  assert.equal(box.settle({deliveryId:job.deliveryId,token:job.token,ok}),true)
}
test('fanout is captured and duplicate publish is idempotent',()=>{
  const {box}=setup()
  assert.equal(box.subscribe(sub('b')),true)
  assert.equal(box.subscribe(sub('x','other')),true)
  assert.equal(box.subscribe(sub('a')),false)
  const initial=publish(box,'e1')
  assert.deepEqual(initial.deliveries.map(d=>d.deliveryId),['e1:a','e1:b'])
  assert.ok(initial.deliveries.every(d=>d.status==='queued'&&d.attempts===0&&d.nextAttemptAt===0&&d.leaseUntil===null))
  assert.equal(box.subscribe(sub('late')),true)
  const duplicate=box.publish(event('e1',{a:{y:2,x:1}}))
  assert.equal(duplicate.status,'duplicate')
  assert.deepEqual(duplicate.event,initial)
  assert.deepEqual(box.publish(event('e1',{a:3})),{status:'conflict',event:null})
})
test('FIFO lanes progress independently while another is leased',()=>{
  const {box}=setup()
  assert.equal(box.subscribe(sub('b')),true)
  publish(box,'e1');publish(box,'e2')
  const a=claim(box,'w1','e1:a'),b=claim(box,'w2','e1:b')
  assert.equal(box.claim('w3'),null)
  settle(box,a,true)
  const next=claim(box,'w3','e2:a')
  assert.equal(box.claim('w4'),null)
  settle(box,b,true);settle(box,next,true)
  claim(box,'w4','e2:b')
})
test('retry delay blocks younger item in its own lane',()=>{
  const {box,setTime}=setup()
  assert.equal(box.subscribe(sub('b')),true)
  publish(box,'e1');publish(box,'e2')
  settle(box,claim(box,'w','e1:a'),false)
  settle(box,claim(box,'w','e1:b'),true)
  settle(box,claim(box,'w','e2:b'),true)
  setTime(19)
  assert.equal(box.claim('w'),null)
  setTime(20)
  const retry=claim(box,'w','e1:a')
  assert.equal(retry.attempt,2)
  settle(box,retry,true)
  claim(box,'w','e2:a')
})
test('expired lease fences stale tokens at equality',()=>{
  const {box,setTime}=setup()
  publish(box,'e1')
  const first=claim(box,'old','e1:a')
  assert.equal(first.leaseUntil,100)
  setTime(99);assert.equal(box.claim('new'),null)
  setTime(100)
  assert.equal(box.settle({deliveryId:first.deliveryId,token:first.token,ok:true}),false)
  const second=claim(box,'new','e1:a')
  assert.notEqual(second.token,first.token)
  assert.equal(second.attempt,2)
  assert.equal(box.settle({deliveryId:first.deliveryId,token:first.token,ok:true}),false)
  settle(box,second,true)
})
test('expired final attempt marks dead and advances lane',()=>{
  const {box,setTime}=setup({maxAttempts:1})
  publish(box,'e1');publish(box,'e2')
  const first=claim(box,'w','e1:a')
  setTime(100)
  const next=claim(box,'w','e2:a')
  assert.equal(box.getEvent('e1').deliveries[0].status,'dead')
  assert.equal(box.settle({deliveryId:first.deliveryId,token:first.token,ok:true}),false)
  settle(box,next,true)
  assert.equal(box.claim('w'),null)
})
test('failed final attempt is dead and cannot be retried',()=>{
  const {box}=setup({maxAttempts:1})
  publish(box,'e1');publish(box,'e2')
  const first=claim(box,'w','e1:a')
  settle(box,first,false)
  assert.equal(box.getEvent('e1').deliveries[0].status,'dead')
  assert.equal(box.settle({deliveryId:first.deliveryId,token:first.token,ok:false}),false)
  claim(box,'w','e2:a')
})
test('payload and delivery snapshots are isolated',()=>{
  const {box}=setup(),input=event('e1')
  const created=box.publish(input)
  assert.equal(created.status,'created')
  input.payload.a.x=3;created.event.payload.a.x=4
  const job=claim(box,'w','e1:a');job.payload.a.x=5
  const read=box.getEvent('e1');read.deliveries[0].status='corrupt'
  assert.equal(box.getEvent('e1').payload.a.x,1)
  assert.equal(box.getEvent('e1').deliveries[0].status,'leased')
})
test('invalid inputs cannot enter the queue',()=>{
  const {box}=fixture()
  assert.throws(()=>box.subscribe(sub('bad id')),TypeError)
  assert.throws(()=>box.publish(event('bad id')),TypeError)
  assert.throws(()=>box.claim(''),TypeError)
  assert.throws(()=>box.settle({deliveryId:'x',token:'t',ok:'yes'}),TypeError)
  assert.throws(()=>createOutbox({leaseMs:0}),RangeError)
})
