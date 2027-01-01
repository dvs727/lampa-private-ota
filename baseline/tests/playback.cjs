/* GPL-2.0-or-later. Recovery, device limits and fragment retention regressions. */
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
function nativeHarness(){
 let now=0,mode='auto',opened=true,interval=null;
 const callbacks={},timeouts=[],plays=[],errors=[];
 const video={currentTime:42,duration:100,paused:false,ended:false,error:{code:3}};
 const listen=prefix=>({follow:(name,fn)=>{(callbacks[prefix+name] ||= []).push(fn);},send:(name,e)=>{
  if(prefix==='video:' && name==='error')errors.push(e);
  (callbacks[prefix+name]||[]).forEach(fn=>fn(e));
 }});
 const ctx={console,URL,Date:{now:()=>now},document:{hidden:false},
  setInterval:fn=>{interval=fn;return 1;},clearInterval:()=>{interval=null;},
  setTimeout:fn=>{timeouts.push(fn);return 1;},clearTimeout(){},
  Lampa:{Noty:{show(){}},Storage:{field:()=>mode,get:()=>true},SettingsApi:{addParam(){}},
   Player:{listener:listen('player:'),opened:()=>opened,play:data=>plays.push(data)},
   PlayerVideo:{listener:listen('video:'),video:()=>video,registerTube(){},destroy(){}}
  }};
 ctx.window=ctx;vm.createContext(ctx);
 vm.runInContext(fs.readFileSync(path.join(root,'widget/private/integration.js'),'utf8'),ctx);ctx.LampaPrivateInit();
 return {ctx,video,plays,errors,create:data=>ctx.Lampa.Player.listener.send('create',{data}),
  error:e=>ctx.Lampa.PlayerVideo.listener.send('error',e),
  destroy:()=>ctx.Lampa.Player.listener.send('destroy',{}),
  tick:value=>{now=value;if(interval)interval();},flush:()=>{while(timeouts.length)timeouts.shift()();},
  mode:value=>{mode=value;},opened:value=>{opened=value;}};
}
const raw=()=>({url:'http://source.invalid/stream/demo.mkv?link=0123456789abcdef0123456789abcdef01234567&index=1&play',timeline:{time:12,percent:12},torrent_hash:'0123456789abcdef0123456789abcdef01234567',id:1,length:123});
function nativeTests(){
 let h=nativeHarness(),data=raw();h.create(data);
 const e={fatal:true,error:'DECODE'};h.error(e);h.flush();
 assert.equal(e.fatal,false);assert.equal(h.plays.length,1);
 assert.equal(h.plays[0].private_resume,42);assert.equal(h.plays[0].timeline.time,42);
 assert.equal(h.plays[0].private_recoveries,1);assert.equal(data.timeline.time,12);
 assert(h.plays[0].url.startsWith('lpcodec:'));
 h=nativeHarness();h.create(raw());h.error({fatal:true,error:'NETWORK HTTP 503'});h.flush();assert.equal(h.plays.length,0);
 h=nativeHarness();h.mode('native');h.create(raw());h.error({fatal:true,error:'DECODE'});h.flush();assert.equal(h.plays.length,0);
 h=nativeHarness();h.video.currentTime=0;h.create(raw());h.tick(60000);h.flush();assert.equal(h.plays.length,0,'initial preload is not a stall');
 h.video.currentTime=1;h.tick(61000);h.video.paused=true;h.tick(100000);h.flush();assert.equal(h.plays.length,0,'pause is not a stall');
 h.video.paused=false;h.ctx.document.hidden=true;h.tick(150000);h.flush();assert.equal(h.plays.length,0,'hidden app is not a stall');
 h.ctx.document.hidden=false;h.tick(175001);h.flush();assert.equal(h.plays.length,1);assert(!h.plays[0].private_software);
 const restart=h.plays[0];h.create(restart);h.video.currentTime=2;h.tick(176000);h.tick(201001);h.flush();
 assert.equal(h.plays.length,2);assert(h.plays[1].private_software);
 h=nativeHarness();data=raw();data.private_recoveries=2;h.create(data);h.tick(1);h.tick(26002);h.flush();
 assert.equal(h.plays.length,0);assert(h.errors.some(e=>e.fatal && /двух попыток/.test(e.error)));
 h=nativeHarness();h.create(raw());h.error({fatal:true,error:'DECODE'});h.destroy();h.flush();assert.equal(h.plays.length,0,'close cancels queued fallback');
 console.log('Native recovery: resume, bounded restarts, pause/visibility/preload, cancellation PASS');
}
function timelineTests(){
 const source=fs.readFileSync(path.join(root,'lampa-source/src/interaction/player/timeline.js'),'utf8')
  .replace(/^import .*$/gm,'').replace('export default {','globalThis.timelineAPI = {');
 for(const mode of ['ask','again','continue']){
  const callbacks={},seeks=[];let prompts=0;
  const ctx={Storage:{field:()=>mode},Video:{listener:{follow:(name,fn)=>callbacks[name]=fn},to:time=>seeks.push(time),subsShown:()=>false},
   Player:{listener:{follow:(name,fn)=>callbacks[name]=fn}},Select:{show:()=>prompts++},setInterval:()=>1,clearInterval(){},clearTimeout(){}};
  vm.createContext(ctx);vm.runInContext(source,ctx);ctx.timelineAPI.init();
  const data={private_resume:96,timeline:{time:12,percent:12}};callbacks.start(data);
  ctx.timelineAPI.needToContinue(()=>{});assert.equal(prompts,0);
  callbacks.timeupdate({duration:100,current:.1});assert.deepEqual(seeks,[96]);assert.equal(data.private_resume,undefined);
  callbacks.timeupdate({duration:100,current:96.5});assert.deepEqual(seeks,[96]);assert.equal(data.timeline.time,96.5);
  ctx.timelineAPI.destroy();
 }
 console.log('Timeline recovery: resumes near end once, independent of ask/again settings PASS');
}
(async()=>{
 nativeTests();timelineTests();
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium',headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 try{
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<!doctype html><body>');
  await page.addScriptTag({path:path.join(root,'widget/private/engine.js')});
  const limits=await page.evaluate(()=>{
   const policy=LampaPrivatePlayer.playbackPolicy;
   const info=(width,height,transfer=1)=>({video:{width,height,transfer}});
   window.webapis={productinfo:{isUdPanelSupported:()=>false}};
   const fhd=LampaPrivatePlayer.panelUHD();
   webapis.productinfo.isUdPanelSupported=()=>{throw new Error('unsupported');};
   const unknown=LampaPrivatePlayer.panelUHD();
   return {fhd,unknown,fhd4k:policy(info(3840,2160),true,false),software4k:policy(info(3840,2160),false,null),
    softwareHDR:policy(info(1920,1080,16),false,false),softwareHLG:policy(info(1920,1080,18),false,false),
    hardwareHDR:policy(info(1920,1080,16),true,false),hardware4k:policy(info(3840,2160),true,true),softwareFHD:policy(info(1920,1080),false,false)};
  });
  assert.equal(limits.fhd,false);assert.equal(limits.unknown,null);
  assert(/1080p/.test(limits.fhd4k));assert(/1080p/.test(limits.software4k));assert(/HDR/.test(limits.softwareHDR));assert(/HDR/.test(limits.softwareHLG));
  assert.equal(limits.hardwareHDR,'');assert.equal(limits.hardware4k,'');assert.equal(limits.softwareFHD,'');
  // The actual probe path must refuse UHD before asking the worker to configure decoding.
  const guard=await page.evaluate(()=>{
   webapis.productinfo.isUdPanelSupported=()=>false;
   const p=new LampaPrivatePlayer.Player({});let configured=0,terminated=0;
   p.worker={postMessage:()=>configured++,terminate:()=>terminated++};
   p.message({type:'probe',info:{duration:100,video:{width:3840,height:2160,codec:'h264',extra:'01640029',transfer:1},audio:[]}});
   const result={configured,terminated,message:p.node.error.message,report:LampaPrivateLastReport};p.destroy();return result;
  });
  assert.equal(guard.configured,0);assert.equal(guard.terminated,1);assert(/1080p/.test(guard.message));assert.equal(guard.report.uhdPanel,false);
  const quota=await page.evaluate(()=>{
   const p=new LampaPrivatePlayer.Player({}),fragment=new Uint8Array([1,2,3]);let calls=0,removed=0;
   p.picture.currentTime=12;p.muxQueue=[fragment];
   p.sourceBuffer={updating:false,buffered:{length:1,start:()=>0},remove:()=>removed++,appendBuffer:value=>{
    calls++;if(calls===1){const e=new Error('full');e.name='QuotaExceededError';throw e;}
    if(value!==fragment)throw new Error('fragment lost');
   }};
   p.feedMux();const pending=p.muxQueue.length;p.feedMux();const result={pending,left:p.muxQueue.length,removed,calls};p.destroy();return result;
  });
  assert.equal(quota.pending,1);assert.equal(quota.left,0);assert.equal(quota.removed,1);assert.equal(quota.calls,2);
  // A retry preserves position, pause and selected audio, and respects the session budget.
  await page.evaluate(()=>{
   window.retryPlayer=new LampaPrivatePlayer.Player({});retryPlayer.current=()=>42;retryPlayer.selectedAudio=1;retryPlayer.isPaused=true;
   window.resumes=[];retryPlayer.begin=position=>resumes.push({position,audio:retryPlayer.selectedAudio,paused:retryPlayer.isPaused});retryPlayer.recover('temporary');
  });
  await page.waitForTimeout(600);
  const retry=await page.evaluate(()=>{
   const result={resumes,recoveries:retryPlayer.recoveries};retryPlayer.recoveries=2;retryPlayer.recover('still broken');result.error=retryPlayer.node.error.message;retryPlayer.destroy();return result;
  });
  assert.deepEqual(retry.resumes,[{position:42,audio:1,paused:true}]);assert.equal(retry.recoveries,1);assert(/двух попыток/.test(retry.error));
  // No restart during pause; a genuine stalled pipeline recovers; close cancels the queued restart.
  const watchdog=await page.evaluate(()=>{
   const p=new LampaPrivatePlayer.Player({});let recoveries=0;
   p.worker={terminate(){},postMessage(){}};p.recover=()=>recoveries++;p.ready=true;p.renderedFrames=3;p.watchdogPosition=3;
   p.watchdogAt=Date.now()-30000;p.isPaused=true;p.watchdog();const paused=recoveries;
   p.isPaused=false;p.watchdogAt=Date.now()-30000;p.watchdog();const stalled=recoveries;p.destroy();return {paused,stalled};
  });
  assert.equal(watchdog.paused,0);assert.equal(watchdog.stalled,1);
  await page.evaluate(()=>{window.cancelled=0;const p=new LampaPrivatePlayer.Player({});p.begin=()=>cancelled++;p.recover('temporary');p.destroy();});
  await page.waitForTimeout(600);assert.equal(await page.evaluate(()=>cancelled),0);
  assert.deepEqual(errors,[]);
  const checks=['nativeResumePosition','timelineResumeNearEnd','timelineResumeAskAgain','boundedNativeRecovery','pauseVisibilityAndPreload','fallbackCancellation','deviceResolutionGuard','softwareHDRGuard','probeBeforeDecode','quotaFragmentRetention','privateRetryState','boundedPrivateRecovery','privateWatchdog','destroyCancelsRetry'];
  fs.writeFileSync(path.join(root,'tests/playback-result.json'),JSON.stringify({result:'PASS',checks},null,2));
  console.log('Device limits, MSE quota, private recovery and watchdog PASS');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
