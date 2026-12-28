// Test-only independent oracles. Do not include in LLM prompts or learned artifacts.
export const tenantQuotaReference=`
exports.version=()=>1;exports.health=()=>({ok:true,version:1});
exports.createDispatcher=({clock=Date.now,windowMs=100}={})=>{
 if(!Number.isInteger(windowMs)||windowMs<=0)throw RangeError('window');
 const tenants=new Map(),order=[];let pointer=0;
 const copy=structuredClone,id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(x);
 const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
 const snapshot=r=>r?copy({tenant:r.tenant,id:r.id,url:r.url,payload:r.payload,status:r.status}):null;
 return {
  configureTenant(tenant,quota){
   if(!id(tenant))throw TypeError('tenant');if(!Number.isInteger(quota)||quota<=0)throw RangeError('quota');
   if(tenants.has(tenant))return false;
   tenants.set(tenant,{quota,records:new Map(),times:[]});order.push(tenant);return true;
  },
  enqueue(input){
   if(!input||!id(input.tenant)||!id(input.id)||typeof input.url!=='string'||!input.payload||typeof input.payload!=='object'||Array.isArray(input.payload))throw TypeError('delivery');
   try{if(!['http:','https:'].includes(new URL(input.url).protocol))throw Error()}catch{throw TypeError('url')}
   const {tenant,id:deliveryId,url,payload}=input,group=tenants.get(tenant);
   if(!group)return{status:'unknown'};
   const fingerprint=JSON.stringify(canonical({url,payload}));
   if(group.records.has(deliveryId))return{status:group.records.get(deliveryId).fingerprint===fingerprint?'duplicate':'conflict'};
   group.records.set(deliveryId,{tenant,id:deliveryId,url,payload:copy(payload),fingerprint,status:'pending'});return{status:'created'};
  },
  claim(){
   const now=clock();
   for(let offset=0;offset<order.length;offset++){
    const index=(pointer+offset)%order.length,tenant=order[index],state=tenants.get(tenant);
    state.times=state.times.filter(t=>t>now-windowMs);
    if(state.times.length>=state.quota)continue;
    const record=[...state.records.values()].find(r=>r.status==='pending');
    if(!record)continue;
    record.status='dispatched';state.times.push(now);pointer=(index+1)%order.length;
    return copy({tenant:record.tenant,id:record.id,url:record.url,payload:record.payload});
   }
   return null;
  },
  cancel(tenant,deliveryId){if(!id(tenant)||!id(deliveryId))throw TypeError('id');const d=tenants.get(tenant)?.records.get(deliveryId);if(!d||d.status!=='pending')return false;d.status='cancelled';return true},
  get(tenant,deliveryId){if(!id(tenant)||!id(deliveryId))throw TypeError('id');return snapshot(tenants.get(tenant)?.records.get(deliveryId))}
 };
};
`

export const signingReplayReference=`
const {createHmac}=require('node:crypto');
exports.version=()=>1;exports.health=()=>({ok:true,version:1});
exports.createReplay=({clock=Date.now}={})=>{
 const keys=new Map(),deliveries=new Map(),journal=[];let active=null;
 const copy=structuredClone,id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(x);
 const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
 const result=(status,delivery=null)=>({status,delivery:delivery?copy(delivery):null});
 const append=(type,id)=>journal.push({type,id,at:clock()});
 function create(id,url,body,parentId,fingerprint,type){
  const delivery={id,url,body,keyId:active,signature:createHmac('sha256',keys.get(active)).update(body).digest('hex'),status:'pending',parentId};
  deliveries.set(id,{delivery,fingerprint,type});append(type,id);return result('created',delivery);
 }
 function transition(deliveryId,status,type){
  if(!id(deliveryId))throw TypeError('id');const d=deliveries.get(deliveryId)?.delivery;
  if(!d||d.status!=='pending')return false;d.status=status;append(type,deliveryId);return true;
 }
 return {
  registerKey(key){if(!key||!id(key.id)||typeof key.secret!=='string'||!key.secret.length)throw TypeError('key');if(keys.has(key.id))return false;keys.set(key.id,key.secret);return true},
  activateKey(keyId){if(!id(keyId))throw TypeError('key id');if(!keys.has(keyId))return false;active=keyId;return true},
  submit(input){
   if(!input||!id(input.id)||typeof input.url!=='string'||!input.payload||typeof input.payload!=='object'||Array.isArray(input.payload))throw TypeError('delivery');
   try{if(!['http:','https:'].includes(new URL(input.url).protocol))throw Error()}catch{throw TypeError('url')}
   const fingerprint=JSON.stringify(canonical({url:input.url,payload:input.payload})),old=deliveries.get(input.id);
   if(old)return old.type==='submit'&&old.fingerprint===fingerprint?result('duplicate',old.delivery):result('conflict');
   if(active===null)return result('no-key');
   return create(input.id,input.url,JSON.stringify(input.payload),null,fingerprint,'submit');
  },
  markFailed(id){return transition(id,'dead','failed')},markDelivered(id){return transition(id,'delivered','delivered')},
  replay({replayId,deliveryId}){
   if(!id(replayId)||!id(deliveryId))throw TypeError('replay');
   const old=deliveries.get(replayId);
   if(old)return old.type==='replay'&&old.delivery.parentId===deliveryId?result('duplicate',old.delivery):result('conflict');
   const parent=deliveries.get(deliveryId)?.delivery;
   if(!parent||parent.status!=='dead'||active===null)return result('invalid');
   return create(replayId,parent.url,parent.body,deliveryId,deliveryId,'replay');
  },
  get(deliveryId){if(!id(deliveryId))throw TypeError('id');return copy(deliveries.get(deliveryId)?.delivery??null)},audit(){return copy(journal)}
 };
};
`
