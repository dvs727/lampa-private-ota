/* GPL-2.0-or-later. Deterministic read-ahead/seek tests with synthetic bytes. */
const assert=require('assert'),fs=require('fs'),path=require('path');
const RangeReader=require('../widget/private/range-reader.js');
const block=65536,size=2**33+2*block+123;
const calls=[],pending=[];
const bytes=(s,e)=>Uint8Array.from({length:e-s+1},(_,i)=>(s+i)%251);
const r=new RangeReader(size,(s,e)=>{calls.push([s,e]);return bytes(s,e);},{
 blockSize:block,maxBlocks:12,aheadBlocks:8,batchBlocks:4,
 asyncFetch(s,e,done){const job={s,e,done,aborted:false};pending.push(job);return ()=>{job.aborted=true;};}
});
function read(pos,len){
 const out=new Uint8Array(len);assert.equal(r.read(out,0,len,pos),len);
 for(let i=0;i<len;i++)assert.equal(out[i],(pos+i)%251,'byte '+i);
}
function complete(job,error=null){job.done(error,error?null:bytes(job.s,job.e));}
read(0,100);assert.equal(calls.length,1);r.pump();assert.equal(pending.length,0);
r.prefetchEnabled=true;r.pump();assert.equal(pending.length,1);assert.equal(pending[0].s,block);
complete(pending[0]);r.pump();assert.equal(pending.length,2);assert.equal(pending[1].e-pending[1].s+1,4*block);
complete(pending[1]);r.pump();assert.equal(pending.length,3);complete(pending[2]);
assert(r.aheadBytes()>=7*block && r.aheadBytes()<=9*block);
read(block+17,200000);assert.equal(calls.length,1);assert(r.prefetchRequests>=2);
r.pump();const old=pending[pending.length-1];assert(r.pending);
const seek=2**32+123;read(seek,100);assert(old.aborted);const transferred=r.bytesRead;complete(old);assert.equal(r.bytesRead,transferred);
r.pump();const failed=pending[pending.length-1];complete(failed,new Error('simulated timeout'));assert(r.prefetchErrors===1);
const syncBefore=r.syncRequests;read(seek+block,100);assert.equal(r.syncRequests,syncBefore+1);assert(r.pending===null);
r.retryAfter=0;r.pump();if(r.pending){const p=pending[pending.length-1];r.cancelPrefetch();assert(p.aborted);complete(p);assert(r.pending===null);}
read(size-123,123);assert.equal(r.read(new Uint8Array(8),0,8,size),0);assert(r.cachedBytes<=r.maxBlocks*block);assert(r.peakCachedBytes<=r.maxBlocks*block);
const result={result:'PASS',checks:['contiguousReadAhead','batchedRanges','syncFallback','seekAbove4GiB','lateCompletionIgnored','cancel','boundedCache','eof'],requests:r.requests,sync:r.syncRequests,prefetch:r.prefetchRequests,aborted:r.prefetchAborts,failed:r.prefetchErrors,peakCachedBytes:r.peakCachedBytes};
console.log(JSON.stringify(result,null,2));fs.writeFileSync(path.join(__dirname,'range-prefetch-result.json'),JSON.stringify(result,null,2));
