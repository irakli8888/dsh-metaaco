import {readFile} from 'node:fs/promises'
import {digest} from '../../src/evaluation/runner.js'

const definitions=[
 {file:'tenant-quota',id:'webhook-tenant-quota-test-v1',
  requirements:[
   'CommonJS. Keep synchronous version()=1 and health()={ok:true,version:1}. createDispatcher({clock=Date.now,windowMs=100}={}) synchronous; windowMs positive integer or RangeError. All methods synchronous, no external dependencies or real network.',
   'configureTenant(id,quota) registers a unique tenant ID with a positive integer quota, returns true on creation and false on duplicate without changing quota. ID strings for tenants/deliveries match /^[A-Za-z0-9_-]{1,64}$/. Invalid IDs raise TypeError, invalid quota raises RangeError. Tenants maintain isolated namespace, queue and quota.',
   'enqueue({tenant,id,url,payload}) accepts a configured tenant only. Absolute HTTP(S) URL, payload JSON object, all fields validated before mutation or TypeError. Return {status:"created"|"duplicate"|"conflict"|"unknown"}. Duplicate ID in the SAME tenant with equivalent URL/payload (reordered nested keys equivalent) returns duplicate without changing state or consuming quota; different content returns conflict. The same ID in different tenants is independent. Unknown tenant returns unknown.',
   'claim() dispatches at most one pending item and returns detached {tenant,id,url,payload}, or null. Per-tenant quota counts dispatch timestamps in rolling interval (now-windowMs,now]; timestamps at equality expire. Choose eligible tenant cyclically in configuration order, beginning after last successfully dispatched tenant; initial start at first tenant. Skip empty and throttled tenants. FIFO within each tenant. Mark dispatched, consume one timestamp only on a successful claim. Failed/empty claim changes no fairness pointer.',
   'cancel(tenant,id) returns true only for pending delivery and marks cancelled without consuming quota. Terminal deliveries cannot be dispatched/reused. get(tenant,id) returns detached {tenant,id,url,payload,status} or null; status pending/dispatched/cancelled. Input, claim and get must not expose mutable shared objects.'
  ],
  stub:'exports.createDispatcher=()=>({configureTenant:()=>false,enqueue:()=>({status:"unimplemented"}),claim:()=>null,cancel:()=>false,get:()=>null});'},
 {file:'signing-replay',id:'webhook-signing-replay-test-v1',
  requirements:[
   'CommonJS. Keep synchronous version()=1 and health()={ok:true,version:1}. Synchronous createReplay({clock=Date.now}={}), no external dependencies or real network. ID strings match /^[A-Za-z0-9_-]{1,64}$/; invalid arguments throw TypeError. URLs absolute HTTP(S), payload JSON object.',
   'registerKey({id,secret}) stores an immutable secret (nonempty string); returns true on new ID, false on duplicate without overwriting. activateKey(id) returns true for an existing key, false for unknown; initially no active key. No secret exposed in get or audit.',
   'submit({id,url,payload}) returns {status:"created"|"duplicate"|"conflict"|"no-key",delivery}. Existing identical id/url/payload (including reordered nested keys) yields the original delivery unchanged even after key rotation; conflict has delivery:null. With no active key, new submit returns no-key and does not reserve ID. New delivery is {id,url,body,keyId,signature,status,parentId}: body exactly JSON.stringify(payload), signature lowercase HMAC-SHA256 of body using active key, status pending, parentId null. Signing key/body/signature are immutable after creation.',
   'markFailed(id) and markDelivered(id) return true only for pending existing deliveries and set dead/delivered respectively. Terminal state never mutates. get(id) returns detached delivery or null.',
   'replay({replayId,deliveryId}) creates a NEW pending delivery from an existing dead delivery, preserving exact old bytes and URL, using currently active signing key, parentId the specified deliveryId. Return {status:"created"|"duplicate"|"conflict"|"invalid",delivery}; invalid if source is absent/nondead or no active key, and does not reserve replayId. Idempotent identical accepted replay returns existing delivery unchanged after rotation; replayId conflict with submit or other parent returns conflict. Original remains dead; delivered parents cannot be replayed.',
   'audit() returns detached append-only array of accepted delivery transitions with {type,id,at}, using injected clock. Append submit/failed/delivered/replay only for newly accepted transitions, no duplicates, conflicts, rejected operations or key operations. Key rotation and external mutation cannot change prior entries.'
  ],
  stub:'exports.createReplay=()=>({registerKey:()=>false,activateKey:()=>false,submit:()=>({status:"unimplemented",delivery:null}),markFailed:()=>false,markDelivered:()=>false,replay:()=>({status:"unimplemented",delivery:null}),get:()=>null,audit:()=>[]});'}
]

async function scenario({file,id,requirements,stub}){
  const target=await readFile(new URL('./'+file+'.test.cjs',import.meta.url),'utf8')
  const regression="const {test}=require('node:test');const assert=require('node:assert/strict');const a=require('./app.cjs');test('version and health preserved',()=>{assert.equal(a.version(),1);assert.deepEqual(a.health(),{ok:true,version:1})});"
  const baseSnapshot={revision:id+'-base',files:{'README.md':requirements.join('\n\n'),'app.cjs':'exports.version=()=>1;exports.health=()=>({ok:true,version:1});'+stub+'\n'}}
  const testSpec={schemaVersion:1,id,acceptanceCriteria:requirements,timeoutMs:10000,maxOutputBytes:100000,suites:[
    {id:'target',kind:'target',expectedRedTests:[...target.matchAll(/^test\('([^']+)'/gm)].map(m=>m[1]),files:{'acceptance.test.cjs':target}},
    {id:'regression',kind:'regression',expectedRedTests:[],files:{'regression.test.cjs':regression}}]}
  const responseContract={schemaVersion:2,readOnlyFiles:['README.md']}
  return {schemaVersion:1,split:'test',baseSnapshot,responseContract,
    request:{schemaVersion:1,taskId:id,repo:id+'-fixture',baseCommit:baseSnapshot.revision,
      description:'Implement the public specification. Choose private architecture yourself. Existing project files: '+JSON.stringify(baseSnapshot),
      testSpec,provenance:{source:'webhook-transfer-heldout-v1'}},
    hashes:{baseSnapshot:digest(baseSnapshot),testSpec:digest(testSpec),responseContract:digest(responseContract)}}
}

export async function webhookHeldoutTasks(){return Promise.all(definitions.map(scenario))}
