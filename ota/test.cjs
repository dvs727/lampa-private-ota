/* Local verification/cache/rollback tests, no network or production key. */
const assert=require('node:assert/strict'), crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
require('./verify.js');
(async()=>{
 const A=globalThis.LampaOTA,k=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),pub=k.publicKey.export({format:'jwk'});
 const files=Object.fromEntries(A.required.map(n=>[n,Buffer.from('fixture:'+n)]));
 const entries=Object.fromEntries(Object.entries(files).map(([n,b])=>[n,{bytes:b.length,sha256:crypto.createHash('sha256').update(b).digest('hex')}]));
 const env=(seq,abi='lp15-v2',f=entries)=>{const p=Buffer.from(JSON.stringify({schema:2,shellAbi:abi,sequence:seq,files:f}));return {payload:p.toString('base64'),signature:crypto.sign('sha256',p,{key:k.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')}};
 const d=new Map(),e=new Map(),store={begin:async n=>d.set(n,new Map()),write:async(s,n,b)=>d.get(s).set(n,b),commit:async(s,m)=>e.set(s,m),abort:async s=>{d.delete(s);e.delete(s);},read:async(s,n)=>d.get(s).get(n),envelope:async s=>e.get(s)};
 const load=async(_,n)=>Uint8Array.from(files[n]).buffer;
 await A.stage(env(1),pub,'lp15-v2',0,store,load);assert.equal((await A.verifyStored(1,pub,'lp15-v2',store)).sequence,1);
 await assert.rejects(A.stage(env(1),pub,'lp15-v2',1,store,load));
 await assert.rejects(A.stage(env(2,'other'),pub,'lp15-v2',1,store,load));
 await assert.rejects(A.stage(env(2,'lp15-v2',{...entries,'../evil.js':entries['app.min.js']}),pub,'lp15-v2',1,store,load));
 const tamper=env(2);tamper.payload=env(3).payload;await assert.rejects(A.stage(tamper,pub,'lp15-v2',1,store,load));
 await assert.rejects(A.stage(env(2),pub,'lp15-v2',1,store,async(s,n)=>{let b=await load(s,n);if(n==='app.min.js')new Uint8Array(b)[0]^=1;return b;}));
 await assert.rejects(A.stage(env(2),pub,'lp15-v2',1,store,async(s,n)=>{if(n==='css/app.css')throw Error('offline');return load(s,n);}));
 assert(!d.has(2));assert.equal((await A.verifyStored(1,pub,'lp15-v2',store)).sequence,1);
 await A.stage(env(2),pub,'lp15-v2',1,store,load);await A.verifyStored(2,pub,'lp15-v2',store);
 new Uint8Array(d.get(2).get('app.min.js'))[0]^=1;await assert.rejects(A.verifyStored(2,pub,'lp15-v2',store));await A.verifyStored(1,pub,'lp15-v2',store);
 // Cache reuse is never trusted without digest verification. A damaged
 // reused file must be fetched anew; already verified bytes are not fetched.
 let downloads=0,waits=0;
 await A.stage(env(3),pub,'lp15-v2',2,store,async(s,n)=>{downloads++;return load(s,n);},{waitIdle:async()=>{waits++;},reuse:async(n)=>{let b=await load(0,n);if(n==='app.min.js')new Uint8Array(b)[0]^=1;return b;}});
 assert.equal(downloads,1);assert(waits>=2*A.required.length);await A.verifyStored(3,pub,'lp15-v2',store);
 let simultaneous=0,peak=0,totalReads=0;
 await A.verifyStored(3,pub,'lp15-v2',{...store,read:async(s,n)=>{simultaneous++;peak=Math.max(peak,simultaneous);await new Promise(r=>setTimeout(r,5));simultaneous--;totalReads++;return store.read(s,n);}});
 assert.equal(peak,2);assert.equal(totalReads,A.required.length);
 console.log('PASS: valid full release, replay/ABI/path/signature/tamper rejection, interrupted update preserves previous, stored corruption detected');
})().catch(err=>{console.error(err);process.exit(1)});
