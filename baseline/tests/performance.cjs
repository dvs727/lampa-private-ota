/* GPL-2.0-or-later. Compare decoder work on the same fixtures, not a TV benchmark. */
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert'),{performance}=require('perf_hooks');
const root=path.resolve(__dirname,'..');
const base=process.argv[2]||path.join(root,'widget/private/vendor');
const file=process.argv[3]||'mpeg4-ac3.avi';
const fixture=fs.readFileSync(path.join(root,'fixtures',file));
const factory=require(path.resolve(base,'private-ffmpeg.js'));
(async()=>{
 const m=await factory({wasmBinary:fs.readFileSync(path.join(base,'private-ffmpeg.wasm')),print(){},printErr(){}});
 const runs=[];let result;
 for(let trial=0;trial<8;trial++){
  let frames=0,audio=0,copyMs=0,hash=crypto.createHash('sha256');
  m.onFrame=(y,u,v,ys,us,vs,w,h,pts,matrix,fullRange)=>{
   const start=performance.now();const buffer=new Uint8Array(w*h*1.5), heap=m.HEAPU8;
   for(let row=0;row<h;row++)buffer.set(heap.subarray(y+row*ys,y+row*ys+w),row*w);
   for(let row=0;row<h/2;row++){buffer.set(heap.subarray(u+row*us,u+row*us+w/2),w*h+row*w/2);buffer.set(heap.subarray(v+row*vs,v+row*vs+w/2),w*h*1.25+row*w/2);}
   frames++;copyMs+=performance.now()-start;
   if(trial===7){hash.update(buffer);}
  };
  m.onAudio=s=>{const b=new Float32Array(s);audio+=b.length/2;};
  m.FS.writeFile('/input.media',fixture);
  assert.equal(m.ccall('private_open','number',['string'],['/input.media']),0,m.UTF8ToString(m._private_error()));
  const p=JSON.parse(m.UTF8ToString(m._private_probe()));assert.equal(m._private_config(0,0),0);
  const t=performance.now();let r;do{r=m._private_step(16);assert(r>=0,m.UTF8ToString(m._private_error()));}while(r);
  const ms=performance.now()-t;m._private_close();
  runs.push({ms,copyMs});result={frames,audio,duration:p.duration,checksum:hash.digest('hex')};
 }
 const times=runs.slice(2,7).map(r=>r.ms).sort((a,b)=>a-b);
 console.log(JSON.stringify({fixture:file,result,runs,medianMs:times[2]},null,2));
})().catch(e=>{console.error(e);process.exit(1);});
