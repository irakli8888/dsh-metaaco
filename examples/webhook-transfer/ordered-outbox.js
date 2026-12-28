import {readFile} from 'node:fs/promises'
import {digest} from '../../src/evaluation/runner.js'

export const ORDERED_OUTBOX_ID='webhook-ordered-outbox-validation-v1'
const requirements=[
  'CommonJS, version()=1 and health()={ok:true,version:1} remain synchronous. createOutbox({clock=Date.now,leaseMs=100,retryMs=20,maxAttempts=2}={}) is synchronous; leaseMs,maxAttempts positive integers, retryMs nonnegative integer; invalid options throw RangeError. No network, timers or external dependencies.',
  'subscribe({id,topic,url}) returns true for a new subscription, false for duplicate id. publish({id,topic,payload}) returns {status:"created"|"duplicate"|"conflict",event}; duplicate id with equivalent JSON (including reordered nested object keys) returns its original snapshot; different topic or payload returns conflict with event:null. IDs and topics match /^[a-zA-Z0-9_-]{1,64}$/, url absolute HTTP(S), payload JSON object; invalid input throws TypeError. Capture matching subscriptions exactly once, in subscription insertion order.',
  'getEvent(id) returns null if unknown, otherwise detached {id,topic,payload,deliveries}; deliveries expose deliveryId (eventId+":"+subscriptionId), subscriptionId,url,status,attempts,nextAttemptAt,leaseUntil. Initial queued/0/0/null; inputs, snapshots, and claim payloads are detached.',
  'claim(workerId) returns null or {deliveryId,subscriptionId,url,payload,attempt,token,leaseUntil}. Worker ID nonempty string. At most one live lease per subscription lane; older nonterminal delivery blocks later deliveries in that lane even during retry delay. Independent lanes may progress concurrently. Select earliest eligible delivery by event insertion order then subscription insertion order. A claim increments attempts, issues fresh nonempty token, marks leased until clock()+leaseMs.',
  'At clock()>=leaseUntil, claim invalidates expired leases: if attempts have reached maxAttempts mark dead, otherwise queued and immediately eligible. settle({deliveryId,token,ok}) returns false without mutation for absent, expired, stale or terminal lease; true for current live lease. On success mark delivered; on failure mark dead when attempts>=maxAttempts, otherwise queued with nextAttemptAt=clock()+retryMs. Clear leaseUntil on settlement. Terminal deliveries never claimed; unblock next lane item. Invalid argument (nonboolean ok or invalid worker ID) throws TypeError.',
]
export async function orderedOutboxScenario(){
  const target=await readFile(new URL('./ordered-outbox.test.cjs',import.meta.url),'utf8')
  const regression=await readFile(new URL('./ordered-outbox-regression.cjs',import.meta.url),'utf8')
  const baseSnapshot={revision:ORDERED_OUTBOX_ID+'-base',files:{
    'README.md':requirements.join('\n\n'),
    'app.cjs':"exports.version=()=>1;exports.health=()=>({ok:true,version:1});exports.createOutbox=()=>({subscribe:()=>false,publish:()=>({status:'unimplemented',event:null}),getEvent:()=>null,claim:()=>null,settle:()=>false});\n"
  }}
  const testSpec={schemaVersion:1,id:ORDERED_OUTBOX_ID,acceptanceCriteria:requirements,timeoutMs:10000,maxOutputBytes:100000,suites:[
    {id:'target',kind:'target',expectedRedTests:[...target.matchAll(/^test\('([^']+)'/gm)].map(m=>m[1]),files:{'acceptance.test.cjs':target}},
    {id:'regression',kind:'regression',expectedRedTests:[],files:{'regression.test.cjs':regression}}]}
  const responseContract={schemaVersion:2,readOnlyFiles:['README.md']}
  return {schemaVersion:1,split:'validation-candidate',baseSnapshot,responseContract,
    request:{schemaVersion:1,taskId:ORDERED_OUTBOX_ID,repo:'webhook-ordered-outbox-fixture',baseCommit:baseSnapshot.revision,
      description:'Implement the public specification. Choose the private architecture; preserve existing behavior. Existing project files: '+JSON.stringify(baseSnapshot),
      testSpec,provenance:{source:'webhook-transfer-validation-v1'}},
    hashes:{baseSnapshot:digest(baseSnapshot),testSpec:digest(testSpec),responseContract:digest(responseContract)}}
}
