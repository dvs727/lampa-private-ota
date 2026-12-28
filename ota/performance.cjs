/* Local benchmark with the signed release and modeled storage latency; not a television benchmark. */
const {performance}=require('node:perf_hooks'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto'),path=require('node:path'),{execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]),pub=JSON.parse(fs.readFileSync(path.join(__dirname,'../key.public.json'))),env=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))),m=JSON.parse(Buffer.from(env.payload,'base64'));
function impl(code){let c=vm.createContext({crypto:crypto.webcrypto,atob,TextDecoder,Uint8Array,ArrayBuffer,Number,Object,Array,JSON,Error});vm.runInContext(code,c);return c.LampaOTA;}
const previous=impl(execFileSync('git',['show',(process.argv[3]||'a90f972a0576b78be3f26b1ff781dfe32639ab9d')+':ota/verify.js'],{cwd:path.join(__dirname,'..'),encoding:'utf8'})),current=impl(fs.readFileSync(path.join(__dirname,'verify.js'),'utf8'));
const wait=ms=>new Promise(r=>setTimeout(r,ms)),syncWait=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
function bytes(n){let a=fs.readFileSync(path.join(root,'assets',n));return a.buffer.slice(a.byteOffset,a.byteOffset+a.byteLength);}
async function trial(api,asyncIO,delay){
 let start=performance.now(),count=0,peak=0,active=0,maxGap=0,prev=start;
 const timer=setInterval(()=>{let now=performance.now();maxGap=Math.max(maxGap,now-prev);prev=now;},5);
 try{
  await api.verifyStored(m.sequence,pub,m.shellAbi,{envelope:async()=>env,read:async(seq,n)=>{count++;active++;peak=Math.max(peak,active);if(asyncIO)await wait(delay);else syncWait(delay);let data=bytes(n);active--;return data;}});
  let elapsed=performance.now()-start;
  await wait(10);assert.equal(count,Object.keys(m.files).length);
  return {asyncIO,delayMs:delay,count,peak,verifyMs:Math.round(elapsed),maxTimerGapMs:+maxGap.toFixed(1)};
 }finally{clearInterval(timer)}
}
(async()=>{
 for(const delay of [5,20,50]){
  const old=await trial(previous,false,delay),now=await trial(current,true,delay);
  console.log(JSON.stringify({old,now}));assert.equal(now.peak,2);assert(now.verifyMs<old.verifyMs,'modeled reads must overlap');
 }
})().catch(e=>{console.error(e);process.exit(1)});
