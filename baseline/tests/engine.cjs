/* GPL-2.0-or-later. Generated fixtures only; no downloaded media. */
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process');
const root=path.resolve(__dirname,'..'),RangeReader=require('../widget/private/range-reader.js');
const coreDir=process.env.CORE_DIR?path.resolve(process.env.CORE_DIR):path.join(root,'widget/private/vendor');
const factory=require(path.join(coreDir,'private-ffmpeg.js'));
async function core(){return factory({wasmBinary:fs.readFileSync(path.join(coreDir,'private-ffmpeg.wasm')),print(){},printErr(){}});}
function open(m,filename){m.FS.writeFile('/input.media',fs.readFileSync(path.join(root,'fixtures',filename)));assert.equal(m.ccall('private_open','number',['string'],['/input.media']),0,m.UTF8ToString(m._private_error()));return JSON.parse(m.UTF8ToString(m._private_probe()));}
function check(m,r){assert(r>=0,m.UTF8ToString(m._private_error()));return r;}
(async()=>{
 let calls=[];const size=2**33+27;
 const reader=new RangeReader(size,(s,e)=>{calls.push([s,e]);return Uint8Array.from({length:e-s+1},(_,i)=>(s+i)%251);},{blockSize:16,maxBlocks:2});
 let b=new Uint8Array(30);assert.equal(reader.read(b,0,30,2**32+7),30);assert.equal(b[0],(2**32+7)%251);assert.equal(b[29],(2**32+36)%251);
 assert(reader.order.length<=2);let n=calls.length;reader.read(b,0,3,2**32+20);assert.equal(calls.length,n);reader.read(b,0,3,0);assert.equal(reader.order.length,2);
 assert.equal(reader.read(b,0,30,size-3),3);assert.equal(reader.read(b,0,30,size+1),0);
 const m=await core();let frames=0,audio=0,minPts=Infinity,last=-Infinity;
 m.onFrame=(y,u,v,ys,us,vs,w,h,pts)=>{frames++;minPts=Math.min(minPts,pts);assert(pts>=last-.001);last=pts;assert.equal(w%2,0);};m.onAudio=(s,pts)=>{audio+=s.length/2;assert(s.every(Number.isFinite));};
 for(const filename of ['mpeg4-ac3.avi','h264-ac3.mkv']){
   frames=audio=0;last=-Infinity;const p=open(m,filename);assert.equal(p.audio[0].codec,'ac3');check(m,m._private_config(0,0));while(check(m,m._private_step(16))){};
   assert.equal(frames,96);assert(Math.abs(audio-192000)<1000);m._private_close();console.log(filename+': 96 decoded frames and stereo PCM');
 }
 frames=audio=0;last=-Infinity;minPts=Infinity;open(m,'mpeg4-ac3.avi');check(m,m._private_seek(2));check(m,m._private_config(0,0));while(check(m,m._private_step(16))){};
 assert.equal(frames,48);assert(minPts>=2);assert(Math.abs(audio-96000)<1000);m._private_close();console.log('Seek: video/audio start at requested 2 seconds');
 const chunks=[];m.onMux=b=>chunks.push(Buffer.from(b));m.onMuxBase=()=>{};audio=0;
 open(m,'h264-ac3.mkv');check(m,m._private_config(1,0));while(check(m,m._private_step(16))){};m._private_close();
 const result=path.join(root,'fixtures/remuxed.mp4');fs.writeFileSync(result,Buffer.concat(chunks));
 const p=JSON.parse(cp.execFileSync('ffprobe',['-v','error','-count_frames','-show_entries','stream=codec_name,codec_type,nb_read_frames','-of','json',result]));
 assert.equal(p.streams.length,1);assert.equal(p.streams[0].codec_name,'h264');assert.equal(p.streams[0].nb_read_frames,'96');assert(audio>190000);console.log('Hybrid: original H.264 frames remuxed, audio decoded separately');
 // Verify the exact unscaled MPEG-4 YUV planes, not just frame counts.
 const crypto=require('crypto'), hash=crypto.createHash('sha256');let direct=0,scaled=0;
 m.onFrame=(y,u,v,ys,us,vs,w,h,pts,matrix,range)=>{
   assert.equal(matrix,5);assert.equal(range,0);
   for(const [ptr,stride,pw,ph] of [[y,ys,w,h],[u,us,w/2,h/2],[v,vs,w/2,h/2]])
     for(let row=0;row<ph;row++)hash.update(m.HEAPU8.subarray(ptr+row*stride,ptr+row*stride+pw));
 };
 open(m,'mpeg4-ac3.avi');check(m,m._private_config(0,0));while(check(m,m._private_step(16))){};
 let perf=JSON.parse(m.UTF8ToString(m._private_perf()));assert.equal(perf.directFrames,96);assert.equal(perf.scaledFrames,0);
 const reference=cp.execFileSync('ffmpeg',['-v','error','-cpuflags','0','-i',path.join(root,'fixtures/mpeg4-ac3.avi'),'-map','0:v:0','-pix_fmt','yuv420p','-f','rawvideo','-'],{maxBuffer:40*1024*1024});
 assert.equal(hash.digest('hex'),crypto.createHash('sha256').update(reference).digest('hex'));
 m._private_close();console.log('Native YUV420 path: exact plane bytes match reference FFmpeg, 96 direct frames, no CPU color conversion');
 m.onFrame=(y,u,v,ys,us,vs,w,h,pts,matrix,range)=>{assert.equal(w,1920);assert.equal(h,750);assert.equal(range,0);scaled++;};
 open(m,'mpeg4-large.avi');check(m,m._private_config(0,0));while(check(m,m._private_step(16))){};
 perf=JSON.parse(m.UTF8ToString(m._private_perf()));assert.equal(perf.scaledFrames,12);assert.equal(perf.directFrames,0);assert.equal(scaled,12);m._private_close();
 console.log('Oversized SDR frames: actual downscale, 12 frames, no upscaling');
 m.onFrame=(y,u,v,ys,us,vs,w,h,pts,matrix,range)=>{assert.equal(matrix,1);assert.equal(range,1);direct++;};
 open(m,'h264-full-range.mkv');check(m,m._private_config(0,0));while(check(m,m._private_step(16))){};
 assert.equal(direct,12);m._private_close();console.log('Full-range BT709: correct matrix and range metadata delivered');
 const m2=await core();const raw=fs.readFileSync(path.join(root,'fixtures/mpeg4-ac3.avi'));const range=new RangeReader(raw.length,(s,e)=>raw.subarray(s,e+1));range.install(m2.FS,'/range.media');
 assert.equal(m2.ccall('private_open','number',['string'],['/range.media']),0);check(m2,m2._private_config(0,0));while(check(m2,m2._private_step(16))){};assert(range.order.length<=16);m2._private_close();
 m2.FS.writeFile('/bad.media',new Uint8Array([0,1,2]));assert(m2.ccall('private_open','number',['string'],['/bad.media'])<0);m2._private_close();
 console.log('Range FS and invalid input handling: PASS');
 fs.writeFileSync(path.join(root,'tests/engine-result.json'),JSON.stringify({result:'PASS',checks:['MPEG4+AC3','H264+AC3','seek2sec','hybridH264remux','boundedRangeFS','offsetsAbove4GiB','invalidInput','directYuvExact','scaledYuv','fullRangeMatrix']},null,2));
})().catch(e=>{console.error(e);process.exit(1);});
