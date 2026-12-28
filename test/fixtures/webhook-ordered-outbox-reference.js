// Independent validation oracle; never included in the scenario prompt or train bank.
export const orderedOutboxReference=`
exports.version=()=>1;
exports.health=()=>({ok:true,version:1});
exports.createOutbox=({clock=Date.now,leaseMs=100,retryMs=20,maxAttempts=2}={})=>{
 if(!Number.isInteger(leaseMs)||leaseMs<=0||!Number.isInteger(retryMs)||retryMs<0||!Number.isInteger(maxAttempts)||maxAttempts<=0)throw RangeError('options');
 const subs=new Map(),events=new Map(),deliveries=[],byId=new Map();
 let serial=0;
 const copy=structuredClone;
 const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(x);
 const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
 const terminal=d=>d.status==='delivered'||d.status==='dead';
 const snapshot=e=>({id:e.id,topic:e.topic,payload:copy(e.payload),deliveries:e.deliveries.map(({token,...d})=>copy(d))});
 return {
   subscribe(input){
     if(!input||!id(input.id)||!id(input.topic)||typeof input.url!=='string')throw TypeError('subscription');
     try{if(!['http:','https:'].includes(new URL(input.url).protocol))throw Error()}catch{throw TypeError('url')}
     if(subs.has(input.id))return false;
     subs.set(input.id,copy(input));return true;
   },
   publish(input){
     if(!input||!id(input.id)||!id(input.topic)||!input.payload||typeof input.payload!=='object'||Array.isArray(input.payload))throw TypeError('event');
     const {id:eventId,topic,payload}=input;
     const fingerprint=JSON.stringify(canonical({topic,payload}));
     if(events.has(eventId)){const e=events.get(eventId);return e.fingerprint===fingerprint?{status:'duplicate',event:snapshot(e)}:{status:'conflict',event:null}}
     const event={id:eventId,topic,payload:copy(payload),fingerprint,deliveries:[]};
     for(const sub of subs.values())if(sub.topic===topic){
       const d={deliveryId:eventId+':'+sub.id,subscriptionId:sub.id,url:sub.url,status:'queued',attempts:0,nextAttemptAt:0,leaseUntil:null,token:null};
       event.deliveries.push(d);deliveries.push({event,d});byId.set(d.deliveryId,d);
     }
     events.set(eventId,event);return {status:'created',event:snapshot(event)};
   },
   getEvent(id){return events.has(id)?snapshot(events.get(id)):null},
   claim(workerId){
     if(typeof workerId!=='string'||!workerId.trim())throw TypeError('worker');
     const now=clock();
     for(const {d} of deliveries)if(d.status==='leased'&&now>=d.leaseUntil){
       d.status=d.attempts>=maxAttempts?'dead':'queued';d.leaseUntil=null;d.token=null;d.nextAttemptAt=now;
     }
     const blocked=new Set();
     for(const {event,d} of deliveries){
       if(terminal(d))continue;
       if(blocked.has(d.subscriptionId))continue;
       blocked.add(d.subscriptionId);
       if(d.status!=='queued'||d.nextAttemptAt>now)continue;
       d.status='leased';d.attempts++;d.leaseUntil=now+leaseMs;d.token='lease-'+(++serial);
       return {deliveryId:d.deliveryId,subscriptionId:d.subscriptionId,url:d.url,payload:copy(event.payload),attempt:d.attempts,token:d.token,leaseUntil:d.leaseUntil};
     }
     return null;
   },
   settle({deliveryId,token,ok}){
     if(typeof ok!=='boolean')throw TypeError('result');
     const d=byId.get(deliveryId),now=clock();
     if(!d||d.status!=='leased'||d.token!==token||now>=d.leaseUntil)return false;
     d.status=ok?'delivered':d.attempts>=maxAttempts?'dead':'queued';
     if(d.status==='queued')d.nextAttemptAt=now+retryMs;
     d.leaseUntil=null;d.token=null;return true;
   }
 }
};
`
