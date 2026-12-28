/* GPL-2.0-or-later. App-private files only; Tizen Filesystem API 5.0+. */
(function(g){
 'use strict';var ROOT='wgt-private/lampa-ota/';
 function folder(s){if(!Number.isSafeInteger(s)||s<1||s>2147483647)throw Error('sequence');return ROOT+'r'+s;}
 function filename(s,n){if(!LampaOTA.safePath(n)&&n!=='_verified_manifest.json')throw Error('path');return folder(s)+'/'+n;}
 function api(){if(!g.tizen||!tizen.filesystem||!tizen.filesystem.openFile)throw Error('Tizen filesystem unavailable');return tizen.filesystem;}
 // The Tizen 5.0+ non-blocking operations keep flash I/O off the UI
 // thread. closeNonBlocking also guarantees persistence of writes.
 function call(h,method,args){return new Promise(function(ok,fail){try{h[method].apply(h,(args||[]).concat([ok,fail]));}catch(e){fail(e);}});}
 function close(h){if(typeof h.closeNonBlocking==='function')return call(h,'closeNonBlocking');h.close();return Promise.resolve();}
 async function write(s,n,b){
  var h=api().openFile(filename(s,n),'w',true);
  try{
   if(typeof h.writeDataNonBlocking==='function')await call(h,'writeDataNonBlocking',[new Uint8Array(b)]);
   else h.writeData(new Uint8Array(b));
  }finally{await close(h);}
 }
 async function read(s,n,max){
  var h=api().openFile(filename(s,n),'r');
  try{
   var a=typeof h.readDataNonBlocking==='function'?await new Promise(function(ok,fail){try{h.readDataNonBlocking(ok,fail,max+1);}catch(e){fail(e);}}):h.readData(max+1);
   if(a.byteLength>max)throw Error('size');
   return a.byteOffset===0&&a.byteLength===a.buffer.byteLength?a.buffer:a.buffer.slice(a.byteOffset,a.byteOffset+a.byteLength);
  }finally{await close(h);}
 }
 function remove(s){return new Promise(function(ok,fail){try{var a=api();if(!a.pathExists(folder(s)))return ok();a.deleteDirectory(folder(s),true,ok,fail);}catch(e){fail(e);}});}
 g.LampaTizenStore={
  begin:remove,
  write:async function(s,n,b){return write(s,n,b);},
  commit:async function(s,e){return write(s,'_verified_manifest.json',new TextEncoder().encode(JSON.stringify(e)).buffer);},
  abort:remove,
  read:async function(s,n,size){return read(s,n,size);},
  envelope:async function(s){return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await read(s,'_verified_manifest.json',2*1024*1024)));},
  uri:function(s){var u=api().toURI(folder(s)+'/');if(!/^file:\/\//.test(u))throw Error('Unexpected storage URI');return u.replace(/\/?$/,'/');},
  cleanup:async function(keep){return new Promise(function(resolve){try{if(!api().pathExists(ROOT))return resolve();api().listDirectory(ROOT,async function(entries){for(var i=0;i<entries.length;i++){var m=String(entries[i]).match(/(?:^|\/)r(\d+)\/?$/);if(m&&!keep.includes(Number(m[1]))){try{await remove(Number(m[1]));}catch(e){}}}resolve();},resolve);}catch(e){resolve();}});}
 };
})(window);
