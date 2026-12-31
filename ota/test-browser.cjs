/* Integration test on Chrome file: shell and real Lampa assets.
 * Storage transport is simulated; physical Tizen is not tested. */
const {chromium}=require('playwright'),fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),assert=require('assert/strict'),{pathToFileURL}=require('url'),{execFileSync}=require('child_process');
const build=path.resolve(process.argv[2]||'../ci-release'),repo=path.resolve(__dirname,'..');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'lampa-ota-test-'));
(async()=>{
 const k=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),pub=k.publicKey.export({format:'jwk'});
 const keyFile=path.join(temp,'public.json');fs.writeFileSync(keyFile,JSON.stringify(pub));
 const factory=path.join(temp,'factory');fs.mkdirSync(factory);
 const testWidget=path.join(temp,'shell.wgt');execFileSync('python3',[path.join(repo,'shell.py'),'--build',build,'--feed','https://updates.fixture.invalid/','--key',keyFile,'--output',testWidget]);
 execFileSync('unzip',['-q',testWidget,'-d',factory]);
 const updateBuild=path.join(temp,'updatebuild');fs.cpSync(build,updateBuild,{recursive:true});
 // A marker only in the candidate app proves an actual different JS asset ran.
 fs.appendFileSync(path.join(updateBuild,'assets','app.min.js'),'\nwindow.OTA_CANDIDATE_MARKER=true;\n');
 const report=JSON.parse(fs.readFileSync(path.join(updateBuild,'build.json')));report.sequence=1;fs.writeFileSync(path.join(updateBuild,'build.json'),JSON.stringify(report));
 const published=path.join(temp,'published');
 execFileSync('node',[path.join(repo,'sign-release.mjs'),updateBuild,published,keyFile,'--test-only'],{env:{...process.env,LAMPA_OTA_SIGNING_KEY:k.privateKey.export({format:'pem',type:'pkcs8'})}});
 // Simulate app-private storage with separate IDB. Preloaded file:// tree is
 // identical to the downloaded, hash-verified assets; only activated after commit.
 fs.writeFileSync(path.join(factory,'ota','tizen-store.js'),`(function(){
 var base=${JSON.stringify(pathToFileURL(path.join(published,'releases')+'/').href)};
 function db(){return new Promise(function(ok,bad){var q=indexedDB.open('fake-tizen-fs',1);q.onupgradeneeded=function(){q.result.createObjectStore('files');};q.onsuccess=function(){ok(q.result);};q.onerror=function(){bad(q.error);};});}
 async function op(key, val, mode){var d=await db();try{return await new Promise(function(ok,bad){var t=d.transaction('files',mode==='get'?'readonly':'readwrite'),s=t.objectStore('files'),r=mode==='get'?s.get(key):s.put(val,key);t.oncomplete=function(){ok(r.result);};t.onerror=function(){bad(t.error);};});}finally{d.close();}}
 window.LampaTizenStore={begin:async function(){},write:function(s,n,b){return op(s+'/'+n,b,'put');},commit:function(s,e){return op(s+'/_manifest',e,'put');},abort:async function(){},read:function(s,n){return op(s+'/'+n,null,'get');},envelope:function(s){return op(s+'/_manifest',null,'get');},uri:function(s){return base+s+'/';},cleanup:async function(){},corrupt:async function(s,n){var b=await op(s+'/'+n,null,'get');new Uint8Array(b)[0]^=1;await op(s+'/'+n,b,'put');}};
 })();`);
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM,headless:true,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--autoplay-policy=no-user-gesture-required']});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:720},userAgent:'Mozilla/5.0 (SMART-TV; Linux; Tizen 5.5) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/2.2 Chrome/69.0.3497.106 TV Safari/537.36'});
  await page.addInitScript(()=>{window.tizen={tvinputdevice:{registerKey(){}},application:{getCurrentApplication(){return{appInfo:{id:'LampaPriv1.LampaPrivate'},getRequestedAppControl(){return null},exit(){}}},launchAppControl(){}},ApplicationControl:function(){},ApplicationControlData:function(){}};window.webapis={avplay:{}};window.lampa_settings={mirrors:false,geo:false,socket_use:false,account_use:false,plugins_use:false,plugins_store:false};localStorage.setItem('source','tmdb');localStorage.setItem('language','ru');});
  let manifestRequests=0,assetRequests=0;
  const icon=fs.readFileSync(path.join(factory,'icon.png'));
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url()),headers={'Access-Control-Allow-Origin':'*'};
    if(u.protocol==='file:')return r.continue();
    if(u.hostname==='updates.fixture.invalid'){
      if(u.pathname==='/manifest.json')manifestRequests++;
      if(u.pathname.indexOf('/releases/')===0){assetRequests++;if(assetRequests===1)await new Promise(r=>setTimeout(r,700));}
      const f=path.resolve(published,'.'+decodeURIComponent(u.pathname));
      if(!f.startsWith(published+path.sep)||!fs.existsSync(f))return r.fulfill({status:404,headers});
      return r.fulfill({status:200,headers,body:fs.readFileSync(f)});
    }
    if(u.hostname==='api.themoviedb.org')return r.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify({results:Array.from({length:18},(_,i)=>({id:900+i,title:'Fixture '+i,original_title:'Fixture '+i,media_type:'movie',poster_path:'/test.png',backdrop_path:'/test.png',release_date:'2025-01-01',vote_average:7.5,genre_ids:[28]})),page:1,total_pages:4,total_results:72})});
    if(u.hostname==='image.tmdb.org')return r.fulfill({status:200,headers,contentType:'image/png',body:icon});
    return r.abort();
  });
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.log('OTA page error:',e.message);});page.on('console',m=>{if(/OTA:|OTA DEBUG:/.test(m.text()))console.log(m.text());});
   page.on('requestfailed',r=>{if(r.url().startsWith('file:'))console.log('OTA file request failed:',new URL(r.url()).pathname.split('/').slice(-2).join('/'),r.failure()?.errorText);});
  const root=pathToFileURL(path.join(factory,'index.html')).href;
  await page.goto(root);await page.waitForFunction(()=>window.appready===true&&document.querySelectorAll('.card').length>5,null,{timeout:35000});
  assert.equal(await page.evaluate(()=>!!window.OTA_CANDIDATE_MARKER),false);
  // Navigation must postpone the initial update even beyond the old 5s delay.
  for(let i=0;i<4;i++){await page.waitForTimeout(8000);await page.keyboard.press('ArrowRight');}
  assert.equal(manifestRequests,0,'update started during repeated navigation');
  await page.waitForRequest(r=>r.url().includes('updates.fixture.invalid/releases/'),{timeout:50000});
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1700);
  assert.equal(assetRequests,1,'new asset fetched after user resumed navigating');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('lampa.private.ota.state.v2')||'{}').candidate||0),0,'partially staged candidate must never activate');
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('lampa.private.ota.state.v2')||'{}').candidate===1,null,{timeout:90000});
  // Diagnostic only. Observe candidate activation without changing any required check or timeout.
   console.log('OTA DEBUG: before reload',await page.evaluate(()=>localStorage.getItem('lampa.private.ota.state.v2')));
   await page.addInitScript(()=>{
    const begin=performance.now();
    function snapshot(){
     let state=null,active=null;
     try{state=JSON.parse(localStorage.getItem('lampa.private.ota.state.v2')||'{}');}catch(e){}
     try{active=window.Lampa&&Lampa.Activity&&Lampa.Activity.active()&&Lampa.Activity.active().component||null;}catch(e){}
     console.log('OTA DEBUG: '+JSON.stringify({elapsedMs:Math.round(performance.now()-begin),state,ready:window.appready===true,candidateMarker:!!window.OTA_CANDIDATE_MARKER,active,player:!!window.LampaPrivatePlayer,cards:document.querySelectorAll('.card').length,base:document.baseURI.includes('/published/releases/')?'candidate':'factory',scripts:Array.from(document.scripts).map(s=>s.src.split('/').pop())}));
    }
    snapshot();
    let count=0;const timer=setInterval(()=>{snapshot();if(++count>=25)clearInterval(timer);},2000);
   });
   await page.reload();await page.waitForFunction(()=>window.appready===true&&window.OTA_CANDIDATE_MARKER&&JSON.parse(localStorage.getItem('lampa.private.ota.state.v2')).good===1,null,{timeout:45000});
  await page.waitForFunction(()=>document.querySelectorAll('.card').length>5,null,{timeout:35000});
  await page.waitForTimeout(1000);
  await page.evaluate(async()=>{const bytes=await LampaPrivatePlayer.demoBytes();Lampa.Player.play({url:'lpcodec:http://fixture.invalid/demo',private_fixture:bytes,private_software:true,transcoding:true,launch_player:'inner',card:{title:'OTA fixture',type:'movie'},title:'OTA fixture'});});
  await page.waitForFunction(()=>{var n=Lampa.PlayerVideo.video();return n&&n.privatePlayer&&n.currentTime>1;},null,{timeout:20000});
  await page.evaluate(()=>Lampa.PlayerVideo.destroy());
  await page.evaluate(()=>LampaTizenStore.corrupt(1,'app.min.js'));await page.reload();
  await page.waitForFunction(()=>window.appready===true&&document.querySelectorAll('.card').length>5,null,{timeout:45000});
  assert.equal(await page.evaluate(()=>!!window.OTA_CANDIDATE_MARKER),false);
  assert.deepEqual(errors,[]);const verified=JSON.parse(fs.readFileSync(path.join(build,'build.json')));verified.ota_browser='PASS';fs.writeFileSync(path.join(build,'build.json'),JSON.stringify(verified,null,2));console.log('PASS: factory startup, update suppressed during navigation and paused on input, automatic idle candidate download, next-launch activation, real WASM playback, corruption rollback');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(temp,{recursive:true,force:true}));
