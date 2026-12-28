/* Exercise the real Tizen storage adapter with asynchronous callbacks, fault injection and timers. */
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{performance}=require('node:perf_hooks');
const files=new Map(),events=[];let delay=15,failWrite=false,failClose=false,legacy=false,opens=0,closes=0;
function asyncResult(fn,ok,bad){setTimeout(()=>{try{ok(fn());}catch(e){bad(e);}},delay);}
function openFile(n,mode){
 opens++;let pending=null,closed=false;
 function read(max){if(!files.has(n))throw Error('missing');return files.get(n).slice(0,max);}
 function write(b){if(failWrite)throw Error('write');pending=Uint8Array.from(b);}
 function close(){if(closed)throw Error('double close');closed=true;closes++;if(failClose)throw Error('close');if(mode==='w'&&pending)files.set(n,pending);}
 const h={readData:read,writeData:write,close,sync(){throw Error('redundant synchronous sync');}};
 if(!legacy)Object.assign(h,{readDataNonBlocking(ok,bad,max){events.push('read-async');asyncResult(()=>read(max),ok,bad)},
 writeDataNonBlocking(b,ok,bad){events.push('write-async');asyncResult(()=>write(b),ok,bad)},
 closeNonBlocking(ok,bad){events.push('close-async');asyncResult(close,ok,bad)}});
 return h;
}
const ctx=vm.createContext({window:null,tizen:{filesystem:{openFile,pathExists:n=>[...files.keys()].some(k=>k.startsWith(n)),deleteDirectory(n,recursive,ok){for(const k of files.keys())if(k.startsWith(n+'/'))files.delete(k);ok()},toURI:n=>'file:///'+n}},LampaOTA:{safePath:n=>n==='a.js'},Number,Uint8Array,TextEncoder,TextDecoder,Promise,Error,console});
ctx.window=ctx;vm.runInContext(fs.readFileSync(__dirname+'/tizen-store.js','utf8'),ctx);
(async()=>{
 const S=ctx.LampaTizenStore,b=new Uint8Array([1,2,3]).buffer;
 let ticks=0,interval=setInterval(()=>ticks++,2);
 try{
  await S.write(1,'a.js',b);assert(ticks>5,'write/close must yield to UI timers');
  assert.deepEqual([...new Uint8Array(await S.read(1,'a.js',3))],[1,2,3]);
  await assert.rejects(S.read(1,'a.js',2),/size/);
  const e={payload:'p',signature:'s'};await S.commit(1,e);assert.deepEqual(JSON.parse(JSON.stringify(await S.envelope(1))),e);
  assert(events.includes('read-async')&&events.includes('write-async')&&events.includes('close-async'));
  failWrite=true;await assert.rejects(S.write(2,'a.js',b),/write/);failWrite=false;
  failClose=true;await assert.rejects(S.write(2,'a.js',b),/close/);failClose=false;
  await S.abort(2);assert.equal(opens,closes);
  legacy=true;await S.write(3,'a.js',b);assert.deepEqual([...new Uint8Array(await S.read(3,'a.js',3))],[1,2,3]);
  assert.equal(opens,closes);assert.equal(S.uri(1),'file:///wgt-private/lampa-ota/r1/');
  console.log('PASS: asynchronous read/write/durable close, UI timer runs, length limit, error paths, legacy fallback');
 }finally{clearInterval(interval)}
})().catch(e=>{console.error(e);process.exit(1)});
