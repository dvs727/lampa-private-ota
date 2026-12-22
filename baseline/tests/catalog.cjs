/* GPL-2.0-or-later. Catalogue regression with simulated Tizen APIs and deterministic fixture data. */
const { chromium }=require('playwright');
const assert=require('assert'),path=require('path'),fs=require('fs');
const {pathToFileURL}=require('url');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM || path.join(root,'browser-test/chrome-headless-shell-linux64/chrome-headless-shell'),headless:true,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try{
  const page=await browser.newPage({viewport:{width:Number(process.env.TV_WIDTH || 1920),height:Number(process.env.TV_HEIGHT || 1080)},userAgent:'Mozilla/5.0 (SMART-TV; Linux; Tizen 5.5) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/2.2 Chrome/69.0.3497.106 TV Safari/537.36'});
  let errors=[],warn=[],apiCalls=0;
  page.on('pageerror',e=>{errors.push(e.message);console.log('ERROR',e.stack);});
  page.on('console',m=>{if(m.type()==='warning'||m.type()==='error'){warn.push(m.text()); if(/onCreateAndAppend|task error|TypeError|ReferenceError/.test(m.text()))console.log(m.text().slice(0,600));}});
  await page.addInitScript(()=>{
   // APIs that appeared after Chromium M69: test absent, not a full M69 browser emulation.
   delete Object.fromEntries; delete Object.hasOwn; delete Array.prototype.flat;delete Array.prototype.flatMap;delete Array.prototype.at;delete String.prototype.replaceAll;delete String.prototype.matchAll;
   window.tizen={tvinputdevice:{registerKey:function(){}},application:{getCurrentApplication:function(){return{appInfo:{id:'LampaPriv1.LampaPrivate'},getRequestedAppControl:function(){return null;},exit:function(){}};},launchAppControl:function(a,b,c,d){if(d)d({name:'NotFoundError'});}},ApplicationControl:function(){},ApplicationControlData:function(){}};
   window.webapis={avplay:{}};
   window.lampa_settings={mirrors:false,geo:false,socket_use:false,account_use:false,plugins_use:false,plugins_store:false};
   localStorage.setItem('source','tmdb');
   localStorage.setItem('language','ru');
  });
  const image=fs.readFileSync(path.join(root,'widget/icon.png'));
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url());
    if(url.protocol==='file:')return r.continue();
    if(url.hostname==='api.themoviedb.org'){
      apiCalls++;
      const results=Array.from({length:18},(_,i)=>({id:1000+apiCalls*100+i,title:'Тестовый фильм '+(i+1),original_title:'Fixture '+(i+1),name:undefined,media_type:'movie',poster_path:'/test.png',backdrop_path:'/test.png',release_date:'2025-01-01',vote_average:7.5,vote_count:105,genre_ids:[28],overview:'Synthetic test data'}));
      return r.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify({results,page:1,total_pages:4,total_results:72})});
    }
    if(url.hostname==='image.tmdb.org')return r.fulfill({status:200,contentType:'image/png',body:image});
    return r.abort();
  });
  await page.goto(pathToFileURL(path.join(root,'widget','index.html')).href,{waitUntil:'domcontentloaded'});
  await page.waitForTimeout(14000);
  const state=()=>page.evaluate(()=>({compatMode:document.compatMode,layout:[...document.querySelectorAll('.wrap,.wrap__content')].map(e=>({w:e.clientWidth,h:e.clientHeight})),screenCardCount:Array.from(document.querySelectorAll('.card')).filter(e=>{let r=e.getBoundingClientRect(), l=Math.max(0,r.left),t=Math.max(0,r.top),rt=Math.min(innerWidth,r.right),b=Math.min(innerHeight,r.bottom);for(let n=e;n;n=n.parentElement){let s=getComputedStyle(n),a=n.getBoundingClientRect();if(s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return false;if(/hidden|auto|scroll|clip/.test(s.overflowX)){l=Math.max(l,a.left);rt=Math.min(rt,a.right);}if(/hidden|auto|scroll|clip/.test(s.overflowY)){t=Math.max(t,a.top);b=Math.min(b,a.bottom);}}return rt-l>30&&b-t>30;}).length,ready:!!window.appready,platform:window.Lampa&&Lampa.Platform.get(),activity:window.Lampa&&Lampa.Activity.active()&&Lampa.Activity.active().component,cards:document.querySelectorAll('.card').length,visibleCards:Array.from(document.querySelectorAll('.card')).filter(e=>{let b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.top<innerHeight&&b.bottom>0&&b.left<innerWidth&&b.right>0;}).length,focus:document.querySelector('.focus')&&document.querySelector('.focus').textContent.trim().slice(0,70),body:document.body.innerText.slice(0,1000),script:document.querySelector('link[href="css/app.css"]')&&document.querySelector('link[href="css/app.css"]').sheet!=null,focusRow:(document.querySelector('.card.focus')&&document.querySelector('.card.focus').closest('.items-line')&&document.querySelector('.card.focus').closest('.items-line').textContent.trim().slice(0,40))||'',scrolls:Array.from(document.querySelectorAll('.scroll')).slice(0,5).map(e=>({h:e.clientHeight,w:e.clientWidth,inner:e.querySelector('.scroll__body')&&e.querySelector('.scroll__body').scrollHeight,transform:e.querySelector('.scroll__body')&&getComputedStyle(e.querySelector('.scroll__body')).transform})),viewport:[innerWidth,innerHeight],bodyClass:document.body.className}));
  const before=await state();
  await page.screenshot({path:path.join(root,'tests/catalog-before-'+before.viewport.join('x')+'.png')});
  console.log('Before',JSON.stringify(before,null,2),'API',apiCalls);
  for(let i=0;i<6;i++){await page.keyboard.press('ArrowDown');await page.waitForTimeout(700);}
  const after=await state();console.log('After',JSON.stringify(after,null,2));
  await page.screenshot({path:path.join(root,'tests/catalog-'+before.viewport.join('x')+'.png')});
  console.log('Warnings',warn.filter(x=>!/ERR_|Failed to load|file:|NotFoundError/.test(x)).slice(0,20));
  assert.equal(errors.length,0);assert(before.ready);assert.equal(before.platform,'tizen');assert(before.cards>10);assert(before.visibleCards>0);assert(before.screenCardCount>0,'Cards are clipped or covered');assert(before.layout.every(e=>e.w>0 && e.h>0),'Zero-sized catalogue layout');assert(after.screenCardCount>0);assert(after.scrolls.some(e=>e.transform!=='none' && e.transform!=='matrix(1, 0, 0, 1, 0, 0)'), 'No scroll transform applied');assert(after.cards>=before.cards);console.log('PASS');
  fs.writeFileSync(path.join(root,'tests/catalog-result-'+before.viewport.join('x')+'.json'),JSON.stringify({result:'PASS',before,after,apiCalls,errors},null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
