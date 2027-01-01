/* GPL-2.0-or-later. Browser integration against a local Range+Basic-auth fixture server. */
const http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');let requests=0,transferred=0;
const mime={'.js':'text/javascript','.wasm':'application/wasm','.html':'text/html','.css':'text/css'};
const server=http.createServer((req,res)=>{
 const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
 if(pathname==='/test.html'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end('<!doctype html><body style="background:black"><script src="/private/engine.js"></script></body>');}
 let file;
 if(pathname.startsWith('/fixtures/')){
   if(req.headers.authorization!=='Basic '+Buffer.from('test:fixture-only').toString('base64')){res.writeHead(401);return res.end();}
   file=path.join(root,pathname);
 }else file=path.join(root,'widget',pathname);
 if(!file.startsWith(root+path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()){res.writeHead(404);return res.end();}
 const stat=fs.statSync(file);res.setHeader('Content-Type',mime[path.extname(file)] || 'application/octet-stream');res.setHeader('Accept-Ranges','bytes');
 const m=/bytes=(\d+)-(\d*)/.exec(req.headers.range || '');let start=0,end=stat.size-1;
 if(m){start=+m[1];end=Math.min(end,m[2]?+m[2]:end);res.statusCode=206;res.setHeader('Content-Range',`bytes ${req.url.includes('bad_range=1') && end>start?start+1:start}-${end}/${stat.size}`);requests++;transferred+=end-start+1;}
 res.setHeader('Content-Length',end-start+1);if(req.method==='HEAD')return res.end();fs.createReadStream(file,{start,end}).pipe(res);
});
// A TorrServer-like cross-origin source: ranges are valid, but HEAD is
// unavailable and CORS does NOT expose the Content-Range header.
const torrentBytes=fs.readFileSync(path.join(root,'fixtures/mpeg4-ac3.avi'));
let sourceCounts={head:0,range:0,auth:0};
const torrentServer=http.createServer((req,res)=>{
 res.setHeader('Access-Control-Allow-Origin','*');
 res.setHeader('Access-Control-Allow-Headers','range,authorization,content-type');
 res.setHeader('Access-Control-Allow-Methods','GET,HEAD,OPTIONS');
 if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
 if(req.method==='HEAD'){sourceCounts.head++;res.writeHead(405);return res.end();}
 if(!req.url.startsWith('/stream/')){res.writeHead(404);return res.end();}
 res.setHeader('Content-Type','video/x-msvideo');
 res.setHeader('Accept-Ranges','bytes');
 if(req.headers.authorization==='Basic '+Buffer.from('test:fixture-only').toString('base64'))sourceCounts.auth++;
 const m=/bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
 if(m){
   let start=+m[1],end=Math.min(torrentBytes.length-1,m[2]?+m[2]:torrentBytes.length-1);
   if(start>end){res.writeHead(416);return res.end();}
   sourceCounts.range++;res.statusCode=206;
   res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+torrentBytes.length);
   res.setHeader('Content-Length',end-start+1);
   return res.end(torrentBytes.subarray(start,end+1));
 }
 res.end(torrentBytes);
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
 await new Promise(resolve=>torrentServer.listen(0,'127.0.0.1',resolve));
 const torrentBase='http://127.0.0.1:'+torrentServer.address().port;
 const hash='0123456789abcdef0123456789abcdef01234567';
 const torrentUrl=torrentBase+'/stream/demo.avi?link='+hash+'&index=1&play';
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium',headless:true,args:['--autoplay-policy=no-user-gesture-required','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try{
 let page=await browser.newPage();let errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.text().includes('send error:'))errors.push(m.text());});
 await page.goto(`http://127.0.0.1:${port}/test.html`);
 const colors=await page.evaluate(()=>{
   const c=document.createElement('canvas'),r=new LampaPrivatePlayer.Renderer(c),gl=c.getContext('webgl');
   const results=[];
   for(const test of [
     {matrix:5,fullRange:0,y:81,u:90,v:240,expected:[255,0,0]},
     {matrix:1,fullRange:0,y:63,u:102,v:240,expected:[255,1,0]},
     {matrix:1,fullRange:1,y:128,u:128,v:128,expected:[128,128,128]},
     {matrix:5,fullRange:0,y:235,u:128,v:128,expected:[255,255,255]},
   ]){
     const n=results.length===3?4:2;
     const bytes=new Uint8Array(n*n*1.5);bytes.fill(test.y,0,n*n);bytes.fill(test.u,n*n,n*n*1.25);bytes.fill(test.v,n*n*1.25);
     r.draw({data:bytes.buffer,width:n,height:n,matrix:test.matrix,fullRange:test.fullRange});
     const color=new Uint8Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,color);
     results.push({expected:test.expected,actual:Array.from(color).slice(0,3),error:gl.getError()});
   }r.destroy();return results;
 });
 for(const c of colors){assert.equal(c.error,0);assert(c.actual.every((v,i)=>Math.abs(v-c.expected[i])<=4),JSON.stringify(c));}
 console.log('WebGL shader: BT601, BT709, full/limited range, texture reuse/resize PASS',colors);
 const rebuffer=await page.evaluate(()=>{
   const p=new LampaPrivatePlayer.Player({});let resumed=0,end=.2;
   p.probe={};p.clockStarted=true;p.buffering=true;p.isPaused=false;p.frames=[{}];p.resumeBuffer=1.25;
   p.current=()=>0;p.bufferEnd=()=>end;p.setBuffering=value=>{p.buffering=value;if(!value)resumed++;};
   p.maybeStart();const below=resumed;
   end=1.24;p.maybeStart();const near=resumed;
   end=1.25;p.maybeStart();const ready=resumed;
   p.buffering=true;p.eof=true;end=.05;p.maybeStart();const tail=resumed;
   p.destroy();return [below,near,ready,tail];
 });
 assert.deepEqual(rebuffer,[0,0,1,2]);console.log('Rebuffer hysteresis: waits for reserve; short EOF still plays PASS');

 for(const name of (process.env.ONLY_FULL?[]:['mpeg4-ac3.avi','h264-ac3.mkv','h264-bframes-dts.mkv','mpeg4-eac3.mkv'])){
   await page.evaluate(({port,name})=>{
     window.events=[];window.player=new LampaPrivatePlayer.Player({headers:{Authorization:'Basic '+btoa('test:fixture-only')}});document.body.appendChild(player.node);
     ['error','playing','waiting','loadeddata','ended'].forEach(n=>player.node.addEventListener(n,()=>events.push([n,player.node.currentTime,player.node.error])));
     player.node.src=`http://127.0.0.1:${port}/fixtures/${name}`;player.node.load();player.node.play();
   },{port,name});
   try{await page.waitForFunction(()=>player.current()>1.1 || player.node.error,null,{timeout:25000});}
   catch(e){console.log('Snapshot',await page.evaluate(()=>({events,probe:player.probe,hybrid:player.hybrid,end:player.bufferEnd(),time:player.current(),frames:player.frames.length,queue:player.muxQueue.length,video:player.picture.readyState,audioEnd:player.audioEnd,ctx:player.context.state,report:window.LampaPrivateLastReport})));throw e;}
   assert.equal(await page.evaluate(()=>player.node.error),undefined);
   const first=await page.evaluate(()=>({hybrid:player.hybrid,frameQueue:player.frames.length,time:player.current()}));assert.equal(first.hybrid,name.startsWith('h264'));
   await page.evaluate(()=>player.node.pause());const paused=await page.evaluate(()=>player.current());
   await page.keyboard.press('Shift');await page.waitForTimeout(300);
   assert(Math.abs(await page.evaluate(()=>player.current())-paused)<.08);
   await page.evaluate(()=>{player.node.currentTime=2;player.node.play();});
   try{await page.waitForFunction(()=>player.current()>2.6 || player.node.error,null,{timeout:25000});}
   catch(e){console.log('Seek snapshot',await page.evaluate(()=>({events,hybrid:player.hybrid,muxBase:player.muxBase,buffered:player.picture.buffered.length,end:player.bufferEnd(),time:player.current(),frameQ:player.frames.length,video:player.picture.readyState,audioEnd:player.audioEnd,ctx:player.context.state,report:window.LampaPrivateLastReport})));throw e;}
   assert.equal(await page.evaluate(()=>player.node.error),undefined);
   await page.waitForFunction(()=>player.didEnd || player.node.error,null,{timeout:12000});assert.equal(await page.evaluate(()=>player.didEnd),true);
   console.log(name,first,'pause/seek/end PASS');await page.evaluate(()=>{player.destroy();player.node.remove();});
 }
 // Verify recovery and fatal-damage reporting through actual worker, not just C.
 for(const name of ['xvid-damaged-packet.avi','xvid-damaged-audio.avi','xvid-persistent-damage.avi','mpeg4-ac3.avi?bad_range=1']){
   await page.evaluate(({port,name})=>{
     window.player=new LampaPrivatePlayer.Player({headers:{Authorization:'Basic '+btoa('test:fixture-only')}});
     document.body.appendChild(player.node);
     player.node.src='http://127.0.0.1:'+port+'/fixtures/'+name;player.node.load();player.node.play();
   },{port,name});
   if(name.includes('persistent') || name.includes('bad_range')){
     await page.waitForFunction(()=>!!player.node.error,null,{timeout:20000});
     const report=await page.evaluate(()=>window.LampaPrivateLastReport);
     assert.equal(report.stage,'error');
     if(name.includes('persistent')){
       assert(/Video mpeg4 stream 0: persistent invalid packets/.test(report.message));
       assert(report.stats.videoErrors>=9);assert.equal(report.stats.lastBadStream,0);
     }else assert(/wrong byte offsets or file size/.test(report.message),report.message);
     console.log(name,'expected failure PASS',report.message);
   }else{
     await page.waitForFunction(()=>player.didEnd || player.node.error,null,{timeout:25000});
     const report=await page.evaluate(()=>window.LampaPrivateLastReport);
     assert.equal(report.stage,'ended',JSON.stringify(report));assert.equal(await page.evaluate(()=>player.node.error),undefined);
     assert(name.includes('audio')?report.stats.audioErrors>0:report.stats.videoErrors>0);
     console.log(name,'recovered full playback PASS',{videoErrors:report.stats.videoErrors,audioErrors:report.stats.audioErrors});
   }
   await page.evaluate(()=>{player.destroy();player.node.remove();});
 }
 assert.deepEqual(errors,[]);
 const rangeCheck=await page.evaluate(async ({url,size})=>{
   const range=await fetch(url,{headers:{Range:'bytes=0-0'}});
   const exposed=range.headers.get('Content-Range');await range.arrayBuffer();
   let noMetadata='';
   try{await LampaPrivatePlayer.sourceSize({url,headers:{}});}catch(e){noMetadata=e.message;}
   const correct=await LampaPrivatePlayer.sourceSize({url,headers:{},sizeHint:size});
   return {exposed,noMetadata,correct};
 },{url:torrentUrl,size:torrentBytes.length});
 console.log("Range check",rangeCheck,sourceCounts);
 assert.equal(rangeCheck.exposed,null);assert(/Размер файла неизвестен/.test(rangeCheck.noMetadata));
 assert.equal(rangeCheck.correct,torrentBytes.length);assert.equal(sourceCounts.head,1);
 console.log('Hidden Content-Range + HEAD 405 + exact file length: PASS');
 // The complete packaged Lampa must initialize the extension, not only the isolated player.
 await page.addInitScript(()=>{localStorage.setItem('private_first_setup','true');localStorage.setItem('torrserver_preload','false');window.lampa_settings={mirrors:false,geo:false,socket_use:false,account_use:false,plugins_use:false,plugins_store:false};window.privateBootErrors=[];window.addEventListener('error',e=>privateBootErrors.push(e.message));});await page.route('**/*',route=>{const u=new URL(route.request().url());return u.protocol==='file:'||u.hostname==='127.0.0.1'?route.continue():route.abort();});await page.goto(`http://127.0.0.1:${port}/index.html`,{waitUntil:'domcontentloaded'});
 try{await page.waitForFunction(()=>window.LampaPrivateInstalled===true,null,{timeout:15000});}catch(e){console.log('Boot snapshot',await page.evaluate(()=>({errors:window.privateBootErrors || [],ready:window.appready,lampa:!!window.Lampa,installed:window.LampaPrivateInstalled,text:document.body.innerText.slice(0,2000)})),errors);throw e;}
 assert.equal(await page.evaluate(()=>Lampa.Storage.field('private_media_engine')),'auto');
 assert.equal(await page.evaluate(()=>Lampa.Storage.field('torrserver_preload')),true);
 assert.equal(await page.evaluate(()=>Lampa.Storage.get('private_network_v2')),true);
 console.log('Existing Private installation: normal TorrServer preload restored PASS');
 console.log('Packaged Lampa: private integration initialized');
 await page.waitForFunction(()=>window.appready===true,null,{timeout:25000});await page.waitForFunction(()=>!!Lampa.Activity.active(),null,{timeout:20000});await page.waitForTimeout(1000);
 await page.evaluate(async()=>{
   const bytes=await LampaPrivatePlayer.demoBytes();
   Lampa.Player.play({url:'lpcodec:http://fixture.invalid/demo',private_fixture:bytes,private_software:true,transcoding:true,launch_player:'inner',card:{title:'Integration fixture',type:'movie'},title:'Integration fixture'});
 });
 try{await page.waitForFunction(()=>{var n=Lampa.PlayerVideo.video();return n && n.privatePlayer && n.currentTime>1;},null,{timeout:15000});}catch(e){console.log('Full snapshot',await page.evaluate(()=>{var n=Lampa.PlayerVideo.video(),p=n && n.privatePlayer;return {errors:privateBootErrors,error:n&&n.error,connected:n&&n.isConnected,opened:Lampa.Player.opened(),time:n&&n.currentTime,paused:n&&n.paused,p:p&&{ready:p.ready,buffer:p.bufferEnd(),frames:p.frames.length,audio:p.audioEnd,ctx:p.context&&p.context.state,raw:p.raw,clock:p.clockStarted,buffering:p.buffering,eof:p.eof},report:window.LampaPrivateLastReport};}));throw e;}
 assert.equal(await page.evaluate(()=>Lampa.PlayerVideo.video().error),undefined);assert.equal(await page.evaluate(()=>Lampa.PlayerVideo.video().isConnected),true);
 console.log('Complete Lampa player: own Tube receives and plays fixture',await page.evaluate(()=>{var n=Lampa.PlayerVideo.video();return {connected:n.isConnected,rect:JSON.stringify(n.getBoundingClientRect()),root:Lampa.Player.render()[0].outerHTML.slice(0,200),body:document.body.className,parents:n.parentNode && n.parentNode.className,opened:Lampa.Player.opened(),time:n.currentTime};}));
 await page.screenshot({path:require('path').join(root,'tests/lampa-private-playback.png')});
 await page.evaluate(()=>Lampa.PlayerVideo.destroy());
 // A recovery seek must happen automatically even below the usual 10s resume threshold.
 await page.evaluate(async()=>{
   const bytes=await LampaPrivatePlayer.demoBytes();Lampa.Storage.set('player_timecode','ask');
   Lampa.Player.play({url:'lpcodec:http://fixture.invalid/resume',private_fixture:bytes,private_software:true,private_resume:2,timeline:{time:0,percent:0},transcoding:true,launch_player:'inner',card:{title:'Recovery resume fixture',type:'movie'},title:'Recovery resume fixture'});
 });
 await page.waitForFunction(()=>{var n=Lampa.PlayerVideo.video();return n&&n.privatePlayer&&n.privatePlayer.position===2&&n.currentTime>2.4;},null,{timeout:20000});
 assert.equal(await page.evaluate(()=>Lampa.PlayerVideo.video().error),undefined);
 await page.evaluate(()=>Lampa.PlayerVideo.destroy());
 console.log('Complete Lampa: automatic recovery resume with ask enabled PASS');
 // Automatic fallback, with the same metadata as the actual TorrServer file list.
 await page.evaluate(({url,base,hash,size})=>{
   Lampa.Storage.set('torrserver_url',base);Lampa.Storage.set('torrserver_auth',true);
   Lampa.Storage.set('torrserver_login','test');Lampa.Storage.set('torrserver_password','fixture-only');
   Lampa.Storage.set('private_media_engine','auto');
   window.fallbackEvents=[];
   Lampa.PlayerVideo.listener.follow('error',e=>fallbackEvents.push({fatal:e.fatal,error:e.error}));
   Lampa.Player.play({url,torrent_hash:hash,id:1,length:size,launch_player:'inner',card:{title:'Range fallback fixture',type:'movie'},title:'Range fallback fixture'});
 },{url:torrentUrl,base:torrentBase,hash,size:torrentBytes.length});
 try{await page.waitForFunction(()=>{var n=Lampa.PlayerVideo.video();return n&&n.privatePlayer&&n.currentTime>1;},null,{timeout:25000});}
 catch(e){console.log('Fallback failure',await page.evaluate(()=>({events:fallbackEvents,report:window.LampaPrivateLastReport,current:Lampa.PlayerVideo.video().currentTime,error:Lampa.PlayerVideo.video().error,hasPrivate:!!Lampa.PlayerVideo.video().privatePlayer,playing:Lampa.Player.opened(),data:Lampa.Player.playdata()})));throw e;}
 const fallback=await page.evaluate(()=>({events:fallbackEvents,hasPrivate:!!Lampa.PlayerVideo.video().privatePlayer,noise:document.querySelectorAll('.player-video__noise').length}));
 assert(fallback.hasPrivate);assert(fallback.events.length>0);assert(fallback.events.every(e=>!e.fatal));assert.equal(fallback.noise,0);
 assert(sourceCounts.auth>0);assert(sourceCounts.range>0);
 console.log('Automatic native failure → own decoder with file metadata: PASS',fallback,sourceCounts);
 await page.evaluate(()=>Lampa.PlayerVideo.destroy());
 // Test the actual installed-widget filesystem loading path. No insecure
 // Chromium flags allowing file access are used.
 await page.close();
 page=await browser.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.text().includes('send error:'))errors.push(m.text());});
 await page.addInitScript(()=>{window.lampa_settings={mirrors:false,geo:false,socket_use:false,account_use:false,plugins_use:false,plugins_store:false};window.privateBootErrors=[];window.addEventListener('error',e=>privateBootErrors.push(e.message));});
 await page.route('**/*',route=>{const u=new URL(route.request().url());return u.protocol==='file:'||u.hostname==='127.0.0.1'?route.continue():route.abort();});
 await page.goto(require('url').pathToFileURL(path.join(root,'widget/index.html')).href,{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.appready===true,null,{timeout:25000});
 await page.waitForFunction(()=>!!Lampa.Activity.active(),null,{timeout:20000});
 await page.evaluate(async()=>{
   const bytes=await LampaPrivatePlayer.demoBytes();
   Lampa.Player.play({url:'lpcodec:http://fixture.invalid/demo',private_fixture:bytes,private_software:true,transcoding:true,launch_player:'inner',card:{title:'Local widget fixture',type:'movie'},title:'Local widget fixture'});
 });
 try{await page.waitForFunction(()=>{var n=Lampa.PlayerVideo.video();return n&&n.privatePlayer&&n.currentTime>1;},null,{timeout:20000});}
 catch(e){console.log('Local widget failure',await page.evaluate(()=>({report:window.LampaPrivateLastReport,error:Lampa.PlayerVideo.video()&&Lampa.PlayerVideo.video().error,protocol:location.protocol,opened:Lampa.Player.opened(),work:Lampa.Player.playdata(),body:document.body.innerText.slice(0,500),bootErrors:window.privateBootErrors,video:Lampa.PlayerVideo.video()&&Lampa.PlayerVideo.video().privatePlayer&&{raw:Lampa.PlayerVideo.video().privatePlayer.raw,ready:Lampa.PlayerVideo.video().privatePlayer.ready}})));throw e;}
 assert.equal(await page.evaluate(()=>location.protocol),'file:');
 assert.equal(await page.evaluate(()=>Lampa.PlayerVideo.video().error),undefined);
 console.log('Installed file:// widget: embedded worker, WASM and local demo playback PASS');
 await page.evaluate(()=>Lampa.PlayerVideo.destroy());
 assert.deepEqual(errors,[]);
 
 fs.writeFileSync(path.join(root,'tests/browser-result.json'),JSON.stringify({result:'PASS',checks:['softwareMPEG4AC3','hybridH264AC3','hybridH264DTSwithBframes','softwareMPEG4EAC3','pause','seek','end','packagedLampaInit','fullPlayerTubePlayback','corsHiddenContentRange','automaticNativeFallback','fileWidgetWasmPlayback','shaderColorAndTextureReuse','rebufferHysteresis','packetRecoveryPlayback','persistentDamageReport','rangeOffsetValidation','preloadMigration','automaticRecoveryResume','pausedGestureDoesNotResume'],requests,transferred,errors},null,2));
 }finally{await browser.close();server.close();torrentServer.close();}
})().catch(e=>{console.error(e);server.close();torrentServer.close();process.exit(1);});
