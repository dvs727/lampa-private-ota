/* GPL-2.0-or-later. All fixtures are synthetic. */
const assert=require('assert'),fs=require('fs'),path=require('path');
const root=path.resolve(__dirname,'..'),vendor=path.join(root,'widget/private/vendor');
const factory=require(path.join(vendor,'private-ffmpeg.js'));
(async()=>{
 const m=await factory({wasmBinary:fs.readFileSync(path.join(vendor,'private-ffmpeg.wasm')),print(){},printErr(){}});
 function run(name,track=0){
  let frames=0,audio=0,audioEnd=-Infinity;
  m.onFrame=()=>frames++;
  m.onAudio=(s,pts)=>{audio+=s.length/2;assert(s.every(Number.isFinite));assert(pts>=audioEnd-.04,'audio timestamps jump backward');audioEnd=pts+s.length/96000;};
  m.FS.writeFile('/input.media',fs.readFileSync(path.join(root,'fixtures',name)));
  assert.equal(m.ccall('private_open','number',['string'],['/input.media']),0,m.UTF8ToString(m._private_error()));
  const p=JSON.parse(m.UTF8ToString(m._private_probe()));assert.equal(p.video.profile,15);assert.equal(p.audio.length,2);
  assert.equal(m._private_config(0,track),0,m.UTF8ToString(m._private_error()));
  let r,steps=0;do{r=m._private_step(8);assert(++steps<2000,'bounded decode');}while(r>0);
  const out={name,track,frames,audio,audioEnd,result:r,message:m.UTF8ToString(m._private_error()),stats:JSON.parse(m.UTF8ToString(m._private_perf()))};m._private_close();return out;
 }
 const clean=run('xvid-dual-ac3.avi'),second=run('xvid-dual-ac3.avi',1);
 assert.equal(clean.result,0);assert.equal(second.result,0);assert.equal(clean.frames,190);assert.equal(second.frames,190);
 assert.equal(clean.audio,384000);assert.equal(second.audio,384000);
 const damaged=run('xvid-damaged-packet.avi');assert.equal(damaged.result,0);assert(damaged.frames>=180);assert(damaged.stats.videoErrors>0 && damaged.stats.videoErrors<=8);assert.equal(damaged.stats.audioErrors,0);assert.equal(damaged.audio,clean.audio);
 const damagedAudio=run('xvid-damaged-audio.avi');assert.equal(damagedAudio.result,0);assert.equal(damagedAudio.frames,clean.frames);assert(damagedAudio.stats.audioErrors>0 && damagedAudio.stats.audioErrors<=8);assert.equal(damagedAudio.stats.videoErrors,0);assert(damagedAudio.audio>clean.audio-10000);assert(Math.abs(damagedAudio.audioEnd-clean.audioEnd)<.07);
 const persistent=run('xvid-persistent-damage.avi');assert(persistent.result<0);assert(/Video mpeg4 stream 0: persistent invalid packets/.test(persistent.message));assert(persistent.stats.videoErrors>=9);assert(persistent.stats.lastBadOffset>0);
 const result={result:'PASS',checks:['xvidAspPackedBframesDualAc3','secondAudioTrack','singleVideoPacketRecovery','singleAc3PacketRecovery','persistentDamageFails'],results:[clean,second,damaged,damagedAudio,persistent]};
 fs.writeFileSync(path.join(root,'tests/recovery-result.json'),JSON.stringify(result,null,2));
 for(const r of result.results)console.log(r.name,'audio',r.track,'result',r.result,'frames',r.frames,'samples',r.audio,'audio end',r.audioEnd,'errors',r.stats.videoErrors,r.stats.audioErrors,r.message);
})().catch(err=>{console.error(err);process.exit(1)});
