/* GPL-2.0-or-later. Browser HTTP read-ahead benchmark with synthetic video.
 * Optional BASELINE_WIDGET points to extracted old widget; no external source.
 */
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),old=process.env.BASELINE_WIDGET;
const fixture=fs.readFileSync(path.join(root,'fixtures/network-long.mkv'));
const logs={baseline:[],optimized:[]},mime={'.js':'text/javascript','.html':'text/html'};
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost'),name=url.pathname;
 const mode=url.searchParams.get('mode')||'optimized';
 if(name==='/source.mkv'){
   if(req.headers.authorization!=='Basic '+Buffer.from('test:fixture-only').toString('base64')){res.writeHead(401);return res.end();}
   const m=/bytes=(\d+)-(\d*)/.exec(req.headers.range||'');if(!m){res.writeHead(416);return res.end();}
   const start=+m[1],end=Math.min(fixture.length-1,m[2]?+m[2]:fixture.length-1);
   const item={start,end,length:end-start+1,begin:Date.now(),sent:0,finish:null,cancelled:false};
   logs[mode].push(item);
   res.writeHead(206,{'Content-Type':'video/x-matroska','Content-Range':`bytes ${start}-${end}/${fixture.length}`,'Content-Length':item.length,'Accept-Ranges':'bytes'});
   let timer=null;let pos=start;
   res.on('close',()=>{clearTimeout(timer);item.finish=Date.now();item.cancelled=pos<=end;});
   function send(){
     if(res.destroyed)return;
     // Identical 60-ms request latency and ~4 MiB/s max transfer pace for both players.
     const next=Math.min(end+1,pos+131072);
     const ok=res.write(fixture.subarray(pos,next));item.sent+=next-pos;pos=next;
     if(pos>end){res.end();return;}
     if(ok)timer=setTimeout(send,32);else res.once('drain',()=>{timer=setTimeout(send,32);});
   }
   timer=setTimeout(send,60);return;
 }
 if(name.endsWith('/test.html')){
   res.setHeader('Content-Type','text/html; charset=utf-8');
   return res.end('<!doctype html><body><script src="private/engine.js"></script></body>');
 }
 const base=name.startsWith('/old/')?old:path.join(root,'widget');
 if(!base){res.writeHead(404);return res.end();}
 const relative=name.replace(/^\/(?:old|new)\//,'');
 const file=path.resolve(base,relative);
 if(!file.startsWith(path.resolve(base)+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
 res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');fs.createReadStream(file).pipe(res);
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=server.address().port;
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium',headless:true,args:['--autoplay-policy=no-user-gesture-required','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const results={};
 try{
  for(const mode of (old?['baseline','optimized']:['optimized'])){
   const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(`http://127.0.0.1:${port}/${mode==='baseline'?'old':'new'}/test.html`);
   const begin=Date.now();
   await page.evaluate(({port,mode})=>{
    window.player=new LampaPrivatePlayer.Player({headers:{Authorization:'Basic '+btoa('test:fixture-only')}});
    document.body.appendChild(player.node);player.node.src='http://127.0.0.1:'+port+'/source.mkv?mode='+mode;
    player.node.load();player.node.play();
   },{port,mode});
   try{await page.waitForFunction(()=>player.current()>1 || player.node.error,null,{timeout:35000});}
   catch(e){console.log(mode,'startup snapshot',await page.evaluate(()=>({report:LampaPrivateLastReport,time:player.current(),buffer:player.bufferEnd(),ready:player.ready,clock:player.clockStarted})));throw e;}
   assert.equal(await page.evaluate(()=>player.node.error),undefined);
   const startupMs=Date.now()-begin;
   await page.waitForTimeout(4500);
   const stats=await page.evaluate(()=>({time:player.current(),bufferEnd:player.bufferEnd(),report:LampaPrivateLastReport,hybrid:player.hybrid,error:player.node.error}));
   assert.equal(stats.error,undefined);assert(stats.time>4);assert(stats.hybrid);
   const loaded=logs[mode].reduce((n,r)=>n+r.sent,0);
   const before=logs[mode].length;
   const snapshot={startupMs,time:stats.time,bufferEnd:stats.bufferEnd,receivedBytes:loaded,requests:before,maxRange:Math.max(...logs[mode].map(r=>r.length)),stats:stats.report.stats};
   if(mode==='optimized'){
    assert(snapshot.stats.prefetchRequests>0,JSON.stringify(snapshot));
    assert(snapshot.stats.aheadBytes>2*1024*1024,JSON.stringify(snapshot));
    assert(snapshot.stats.peakCachedBytes<=16*1024*1024);
    assert(snapshot.maxRange>524288);
    // Pause cancels speculative traffic and must not start more range requests.
    await page.evaluate(()=>player.node.pause());
    await page.waitForTimeout(500);
    const pausedAt=logs[mode].length;await page.waitForTimeout(600);assert.equal(logs[mode].length,pausedAt);
    // User seek opens a fresh worker; old pending data must not corrupt it.
    await page.evaluate(()=>{player.node.currentTime=20;player.node.play();});
    await page.waitForFunction(()=>player.current()>21 || player.node.error,null,{timeout:35000});
    assert.equal(await page.evaluate(()=>player.node.error),undefined);
    assert(await page.evaluate(()=>player.current()>21));
    snapshot.pauseStopsRequests=true;snapshot.seekPass=true;
   }
   await page.evaluate(()=>player.destroy());await page.close();assert.deepEqual(errors,[]);
   results[mode]=snapshot;console.log(mode,JSON.stringify(snapshot,null,2));
  }
  if(results.baseline)assert(results.optimized.receivedBytes>results.baseline.receivedBytes+2*1024*1024);
  const result={result:'PASS',fixtureBytes:fixture.length,checks:['asyncReadAheadDuringPlayback','batchedRangeRequests','boundedCache','pause','seek'],results};
  fs.writeFileSync(path.join(root,'tests/network-result.json'),JSON.stringify(result,null,2));
 }finally{await browser.close();server.close();}
})().catch(err=>{console.error(err);server.close();process.exit(1);});
