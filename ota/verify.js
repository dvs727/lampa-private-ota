/* GPL-2.0-or-later. Signed full web-asset releases; native widget unchanged. */
(function(g){
 'use strict';
 var MAX_TOTAL=128*1024*1024,MAX_FILE=16*1024*1024,MAX_MANIFEST=1024*1024;
 function binary(s,max){
  if(typeof s!=='string'||s.length>Math.ceil(max/3)*4+4)throw Error('encoded length');
  var b=atob(s),a=new Uint8Array(b.length);if(a.length>max)throw Error('length');
  for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return a;
 }
 function safePath(n){
  if(typeof n!=='string'||n.length>200||!/^[A-Za-z0-9_][A-Za-z0-9_./ -]*$/.test(n)||n.split('/').some(function(x){return !x||x==='.'||x==='..'||x.charAt(0)==='.';}))return false;
  if(n==='_verified_manifest.json')return false;
  return !/^(?:config\.xml|ota\/|author-signature\.xml|signature\d*\.xml)$/i.test(n)&&n.indexOf('ota/')!==0;
 }
 function hex(b){return Array.prototype.map.call(new Uint8Array(b),function(v){return ('0'+v.toString(16)).slice(-2)}).join('');}
 var required=['app.min.js','css/app.css','vender/scrollbar/jquery.scrollbar.css','vender/keypad/style.css','vender/jquery/jquery.js','vender/notify/notify.js','vender/scrollbar/jquery.scrollbar.js','vender/navigator/navigator.js','vender/keypad/keypad.js','private/engine.js','private/integration.js','private/worker-bundle.js','private/vendor/private-ffmpeg.wasm'];
 async function verifyEnvelope(e,pub,abi,floor){
  if(!g.crypto||!crypto.subtle||!e)throw Error('crypto unavailable');
  var p=binary(e.payload,MAX_MANIFEST),s=binary(e.signature,64);
  if(s.length!==64)throw Error('invalid signature');
  var k=await crypto.subtle.importKey('jwk',pub,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},k,s,p))throw Error('signature');
  var m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(p));
  if(m.schema!==2||m.shellAbi!==abi||!Number.isSafeInteger(m.sequence)||m.sequence<=floor||m.sequence<1||m.sequence>2147483647||!m.files||typeof m.files!=='object'||Array.isArray(m.files))throw Error('incompatible/stale update');
  var list=Object.keys(m.files),total=0;if(!list.length||list.length>1200)throw Error('file count');
  for(var i=0;i<list.length;i++){var n=list[i],f=m.files[n];if(!safePath(n)||!f||!Number.isSafeInteger(f.bytes)||f.bytes<0||f.bytes>MAX_FILE||!/^[a-f0-9]{64}$/.test(f.sha256))throw Error('file metadata');total+=f.bytes;}
  if(total>MAX_TOTAL||!required.every(function(n){return Object.prototype.hasOwnProperty.call(m.files,n)}))throw Error('release size/required files');
  return m;
 }
 async function verifyAsset(data,meta){
  if(!(data instanceof ArrayBuffer)||data.byteLength!==meta.bytes||hex(await crypto.subtle.digest('SHA-256',data))!==meta.sha256)throw Error('asset verification');
  return data;
 }
 async function stage(e,pub,abi,floor,store,download,options){
  var m=await verifyEnvelope(e,pub,abi,floor);
  await store.begin(m.sequence);
  try{
   var names=Object.keys(m.files),opts=options||{};
   async function pause(){if(opts.waitIdle)await opts.waitIdle();}
   for(var i=0;i<names.length;i++){
    var n=names[i],meta=m.files[n],data=null;
    await pause();
    if(opts.reuse){try{var cached=await opts.reuse(n,meta);if(cached) data=await verifyAsset(cached,meta);}catch(ignore){data=null;}}
    if(!data){await pause();data=await verifyAsset(await download(m.sequence,n,meta.bytes),meta);}
    await pause();await store.write(m.sequence,n,data);
   }
   await pause();await store.commit(m.sequence,e);return m;
  }catch(err){await store.abort(m.sequence);throw err;}
 }
 async function verifyStored(seq,pub,abi,store){
  var e=await store.envelope(seq),m=await verifyEnvelope(e,pub,abi,seq-1);
  if(m.sequence!==seq)throw Error('cache identity');
  // Keep the entire signed release checked on every boot. Two readers
  // overlap I/O and hashing, with a bounded peak memory footprint.
  var list=Object.keys(m.files),index=0,error=null;
  async function lane(){
   while(!error&&index<list.length){
    var n=list[index++];
    try{await verifyAsset(await store.read(seq,n,m.files[n].bytes),m.files[n]);}
    catch(e){error=e;}
   }
  }
  await Promise.all([lane(),lane()]);
  if(error)throw error;
  return m;
 }
 g.LampaOTA={safePath:safePath,verifyEnvelope:verifyEnvelope,verifyAsset:verifyAsset,stage:stage,verifyStored:verifyStored,required:required};
})(typeof window==='object'?window:globalThis);
