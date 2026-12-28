const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createHmac}=require('node:crypto')
const {createReplay}=require('./app.cjs')
function fixture(){let now=0;const box=createReplay({clock:()=>now});return {box,setTime:t=>{now=t}}}
function setup(){const f=fixture();assert.equal(f.box.registerKey({id:'k1',secret:'first'}),true);assert.equal(f.box.activateKey('k1'),true);return f}
const input=id=>({id,url:'https://receiver.test/hook',payload:{x:1,nested:{x:2,y:3}}})
const sign=(secret,body)=>createHmac('sha256',secret).update(body).digest('hex')
function submit(box,id){const r=box.submit(input(id));assert.equal(r.status,'created');return r.delivery}
function rotate(box){assert.equal(box.registerKey({id:'k2',secret:'second'}),true);assert.equal(box.activateKey('k2'),true)}
test('submission without key does not consume ID',()=>{
 const {box}=fixture()
 assert.deepEqual(box.submit(input('d1')),{status:'no-key',delivery:null})
 assert.equal(box.registerKey({id:'k1',secret:'first'}),true);assert.equal(box.activateKey('k1'),true);submit(box,'d1')
})
test('rotation does not alter old exact bytes or signature',()=>{
 const {box}=setup(),old=submit(box,'d1')
 assert.equal(old.body,JSON.stringify(input('d1').payload))
 assert.equal(old.signature,sign('first',old.body))
 rotate(box)
 const newer=submit(box,'d2');assert.equal(newer.signature,sign('second',newer.body))
 assert.deepEqual(box.get('d1'),old)
})
test('duplicate key registration cannot replace material',()=>{
 const {box}=setup()
 assert.equal(box.registerKey({id:'k1',secret:'replacement'}),false)
 const d=submit(box,'d1');assert.equal(d.signature,sign('first',d.body))
 assert.ok(!Object.hasOwn(d,'secret'));assert.ok(!Object.hasOwn(box.audit()[0],'secret'))
})
test('idempotent submit returns original after rotation',()=>{
 const {box}=setup(),old=submit(box,'d1');rotate(box)
 const repeated=box.submit({...input('d1'),payload:{nested:{y:3,x:2},x:1}})
 assert.deepEqual(repeated,{status:'duplicate',delivery:old})
 assert.deepEqual(box.submit({...input('d1'),payload:{x:9}}),{status:'conflict',delivery:null})
})
test('dead replay signs exact old bytes with current key',()=>{
 const {box}=setup(),old=submit(box,'d1')
 assert.equal(box.markFailed('d1'),true);rotate(box)
 const retry=box.replay({replayId:'r1',deliveryId:'d1'})
 assert.equal(retry.status,'created');assert.equal(retry.delivery.body,old.body)
 assert.equal(retry.delivery.signature,sign('second',old.body));assert.equal(retry.delivery.parentId,'d1')
 assert.equal(retry.delivery.status,'pending');assert.equal(box.get('d1').status,'dead')
 assert.equal(box.get('d1').signature,old.signature)
})
test('invalid replay does not reserve ID and delivered parent stays terminal',()=>{
 const {box}=setup();submit(box,'d1')
 assert.deepEqual(box.replay({replayId:'r1',deliveryId:'d1'}),{status:'invalid',delivery:null})
 assert.equal(box.markDelivered('d1'),true);assert.equal(box.markFailed('d1'),false)
 submit(box,'d2');assert.equal(box.markFailed('d2'),true)
 assert.equal(box.replay({replayId:'r1',deliveryId:'d2'}).status,'created')
})
test('replay idempotency survives rotation and rejects conflicts',()=>{
 const {box}=setup();submit(box,'d1');assert.equal(box.markFailed('d1'),true)
 const original=box.replay({replayId:'r1',deliveryId:'d1'});assert.equal(original.status,'created')
 rotate(box)
 assert.deepEqual(box.replay({replayId:'r1',deliveryId:'d1'}),{status:'duplicate',delivery:original.delivery})
 submit(box,'d2');assert.equal(box.markFailed('d2'),true)
 assert.deepEqual(box.replay({replayId:'r1',deliveryId:'d2'}),{status:'conflict',delivery:null})
})
test('audit and delivery snapshots are append-only and detached',()=>{
 const {box,setTime}=setup(),old=submit(box,'d1');old.status='corrupt'
 setTime(10);assert.equal(box.markFailed('d1'),true)
 setTime(20);assert.equal(box.replay({replayId:'r1',deliveryId:'d1'}).status,'created')
 const audit=box.audit();audit[0].type='corrupt';audit.pop()
 assert.deepEqual(box.audit(),[{type:'submit',id:'d1',at:0},{type:'failed',id:'d1',at:10},{type:'replay',id:'r1',at:20}])
 assert.equal(box.get('d1').status,'dead')
})

test('invalid public identifiers and secret are rejected',()=>{
 const {box}=fixture()
 assert.throws(()=>box.registerKey({id:'k1',secret:''}),TypeError)
 assert.throws(()=>box.activateKey('bad id'),TypeError)
 assert.throws(()=>box.submit(input('bad id')),TypeError)
 assert.throws(()=>box.markFailed('bad id'),TypeError)
 assert.throws(()=>box.get('bad id'),TypeError)
 assert.throws(()=>box.replay({replayId:'bad id',deliveryId:'d1'}),TypeError)
})
