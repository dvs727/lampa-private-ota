/* GPL-2.0-or-later. Stable local shell. Never executes an unsigned web release. */
(function(){
 'use strict';
 var C=window.LampaOTAConfig||{},S=window.LampaTizenStore,KEY='lampa.private.ota.state.v2',factory=new URL('./',location.href).href;
 var state={good:0,previous:0,candidate:0,booting:0,floor:0};
 try{var disk=JSON.parse(localStorage.getItem(KEY)||'{}');Object.keys(state).forEach(function(k){if(Number.isSafeInteger(disk[k])&&disk[k]>=0)state[k]=disk[k];});}catch(e){}
 function save(){localStorage.setItem(KEY,JSON.stringify(state));}
 function safeSave(){try{save();return true;}catch(e){return false;}}
 function rollback(seq){if(state.candidate===seq)state.candidate=0;if(state.good===seq){state.good=state.previous;state.previous=0;}if(state.previous===seq)state.previous=0;state.booting=0;safeSave();}
 if(state.booting){rollback(state.booting);}
 var selected=0;
 function uri(n){return new URL(n,document.baseURI).href;}
 var css=['vender/scrollbar/jquery.scrollbar.css','vender/keypad/style.css','css/app.css'];
 var js=['vender/jquery/jquery.js','vender/notify/notify.js','vender/scrollbar/jquery.scrollbar.js','vender/navigator/navigator.js','vender/keypad/keypad.js','private/engine.js','private/integration.js','app.min.js'];
 function load(n,type){return new Promise(function(ok,bad){var e=document.createElement(type==='css'?'link':'script');if(type==='css'){e.rel='stylesheet';e.href=uri(n);}else{e.src=uri(n);e.async=false;}var timer=setTimeout(function(){bad(Error('load timed out '+n));},15000);e.onload=function(){clearTimeout(timer);ok();};e.onerror=function(){clearTimeout(timer);bad(Error('cannot load '+n));};document.head.appendChild(e);});}
 function base(url){var b=document.createElement('base');b.href=url;document.head.insertBefore(b,document.head.firstChild);}
 async function start(){
  var order=[state.candidate,state.good,state.previous].filter(function(x,i,a){return x&&a.indexOf(x)===i;});
  for(var i=0;i<order.length;i++){
   try{await LampaOTA.verifyStored(order[i],C.publicKey,C.shellAbi,S);if(!safeSave())break;selected=order[i];break;}catch(e){rollback(order[i]);}
  }
  var url=factory;
  if(selected){try{url=S.uri(selected);state.booting=selected;save();}catch(e){rollback(selected);selected=0;url=factory;}}
  if(selected)base(url); window.youtube_lazy_load=true;
  try{if(!localStorage.getItem('language'))localStorage.setItem('language','ru');}catch(e){}
  try{await Promise.all(css.map(function(n){return load(n,'css')}));for(var j=0;j<js.length;j++)await load(js[j],'js');}
  catch(e){if(selected){rollback(selected);location.reload();return;}console.error(e);return;}
  var n=0,stable=0;var timer=setInterval(function(){
   n++;
   if(window.appready===true&&window.Lampa&&Lampa.Activity&&Lampa.Activity.active()&&window.LampaPrivatePlayer){stable++;}else stable=0;
   if(stable>=2){
     clearInterval(timer);
     if(selected){if(state.good!==selected){state.previous=state.good;state.good=selected;}state.candidate=0;state.booting=0;safeSave();}
     setTimeout(checkUpdate,5000);setInterval(checkUpdate,60000);
   }else if(n>=90){clearInterval(timer);if(selected){rollback(selected);location.reload();}}
  },500);
 }
 function feedBase(){var u=new URL(C.feed);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)throw Error('bad feed');return u.href.replace(/\/?$/,'/');}
 async function fetchBounded(u,limit){
   var c=new AbortController(),t=setTimeout(function(){c.abort();},20000);
   try{var r=await fetch(u,{cache:'no-store',credentials:'omit',redirect:'error',signal:c.signal});if(!r.ok||!r.body||!r.body.getReader)throw Error('network');
       var reader=r.body.getReader(),pieces=[],len=0;for(;;){var v=await reader.read();if(v.done)break;len+=v.value.length;if(len>limit){await reader.cancel();throw Error('response too large');}pieces.push(v.value);}
       var b=new Uint8Array(len),at=0;pieces.forEach(function(p){b.set(p,at);at+=p.length;});return b.buffer;
   }finally{clearTimeout(t);}
 }
 var busy=false,nextCheck=0;
 function playing(){return window.Lampa&&Lampa.Player&&Lampa.Player.opened&&Lampa.Player.opened();}
 async function checkUpdate(){
  if(!C.feed||!C.publicKey||!S||busy||playing()||Date.now()<nextCheck)return;
  busy=true;nextCheck=Date.now()+30*60000;
  try{
   var feed=feedBase(),e=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await fetchBounded(feed+'manifest.json',2*1024*1024)));
   var m=await LampaOTA.stage(e,C.publicKey,C.shellAbi,state.floor,S,function(seq,name,size){
      if(playing()){nextCheck=Date.now()+60000;throw Error('Playback started; retry when idle');} var url=feed+'releases/'+seq+'/'+name.split('/').map(encodeURIComponent).join('/');return fetchBounded(url,size);
   });
   state.candidate=m.sequence;state.floor=m.sequence;save();
   // Only activate on the next launch so playback is never interrupted.
   await S.cleanup([state.good,state.previous,state.candidate]);
  }catch(e){console.log('OTA: current release retained:',String(e.message||e));}finally{busy=false;}
 }
 start().catch(function(e){if(selected){rollback(selected);location.reload();}else console.error(e);});
})();
