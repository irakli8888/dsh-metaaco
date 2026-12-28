const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createDispatcher}=require('./app.cjs')
const delivery=(tenant,id,payload={x:1})=>({tenant,id,url:'https://receiver.test/'+tenant,payload})
function fixture(windowMs=100){
 let now=0
 const box=createDispatcher({clock:()=>now,windowMs})
 return {box,setTime:t=>{now=t}}
}
function configured(){const f=fixture();assert.equal(f.box.configureTenant('a',2),true);assert.equal(f.box.configureTenant('b',2),true);return f}
function add(box,tenant,id){assert.deepEqual(box.enqueue(delivery(tenant,id)),{status:'created'})}
function take(box,tenant,id){assert.deepEqual(box.claim(),delivery(tenant,id))}
test('tenant namespace isolates duplicate IDs and state',()=>{
 const {box}=configured()
 add(box,'a','same');add(box,'b','same')
 assert.equal(box.enqueue(delivery('a','same')).status,'duplicate')
 assert.equal(box.enqueue(delivery('a','same',{x:2})).status,'conflict')
 assert.equal(box.get('b','same').status,'pending')
 assert.equal(box.enqueue(delivery('missing','same')).status,'unknown')
 assert.equal(box.get('missing','same'),null)
})
test('round robin provides fairness and FIFO within each tenant',()=>{
 const {box}=configured()
 for(const i of ['1','2','3'])add(box,'a',i)
 for(const i of ['1','2'])add(box,'b',i)
 take(box,'a','1');take(box,'b','1');take(box,'a','2');take(box,'b','2')
 assert.equal(box.claim(),null)
})
test('rolling quota expires exactly at boundary',()=>{
 const {box,setTime}=fixture()
 assert.equal(box.configureTenant('a',1),true);add(box,'a','1');add(box,'a','2')
 take(box,'a','1');setTime(99);assert.equal(box.claim(),null)
 setTime(100);take(box,'a','2')
})
test('throttled tenant does not block another lane',()=>{
 const {box}=fixture()
 assert.equal(box.configureTenant('a',1),true);assert.equal(box.configureTenant('b',3),true)
 add(box,'a','1');add(box,'a','2');for(const id of ['1','2','3'])add(box,'b',id)
 take(box,'a','1');take(box,'b','1');take(box,'b','2');take(box,'b','3')
 assert.equal(box.get('a','2').status,'pending')
})
test('cancelled item is terminal and does not consume quota',()=>{
 const {box}=fixture();assert.equal(box.configureTenant('a',1),true)
 add(box,'a','1');add(box,'a','2')
 assert.equal(box.cancel('a','1'),true);assert.equal(box.cancel('a','1'),false)
 assert.equal(box.get('a','1').status,'cancelled');take(box,'a','2')
 assert.equal(box.enqueue(delivery('a','1')).status,'duplicate')
})
test('quota configuration duplicate does not reset limit',()=>{
 const {box}=fixture();assert.equal(box.configureTenant('a',1),true)
 assert.equal(box.configureTenant('a',99),false)
 add(box,'a','1');add(box,'a','2');take(box,'a','1');assert.equal(box.claim(),null)
})
test('payloads and returned snapshots are isolated',()=>{
 const {box}=configured(),input=delivery('a','1')
 assert.equal(box.enqueue(input).status,'created');input.payload.x=2
 const result=box.get('a','1');result.payload.x=3
 const claimed=box.claim();claimed.payload.x=4
 assert.equal(box.get('a','1').payload.x,1)
 assert.equal(box.get('a','1').status,'dispatched')
})
test('invalid input is rejected before queue mutation',()=>{
 const {box}=fixture()
 assert.throws(()=>box.configureTenant('a',0),RangeError)
 assert.throws(()=>box.configureTenant('bad id',1),TypeError)
 assert.throws(()=>box.enqueue(delivery('a','bad id')),TypeError)
 assert.throws(()=>box.get('a','bad id'),TypeError)
 assert.throws(()=>box.cancel('bad id','x'),TypeError)
 assert.throws(()=>createDispatcher({windowMs:0}),RangeError)
})
