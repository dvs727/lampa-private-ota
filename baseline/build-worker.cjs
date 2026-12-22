/* GPL-2.0-or-later. Build a Tizen-compatible, self-contained worker payload.
 * Loading a packaged script from the document works without file:// XHR or
 * file:// importScripts inside a worker. WASM bytes are passed explicitly.
 */
const fs=require('fs'),path=require('path');
module.exports=function buildWorker(root=__dirname){
 const dir=path.join(root,'widget/private');
 const deps=path.join(root,'lampa-source/node_modules');
 const babel=require(path.join(deps,'@babel/core'));
 const acorn=require(path.join(deps,'acorn'));
 const factory=path.join(dir,'vendor/private-ffmpeg.js');
 const options={babelrc:false,configFile:false,sourceType:'script',
   presets:[[path.join(deps,'@babel/preset-env'),{targets:{chrome:'69'},modules:false}]]};
 const translated=babel.transformSync(fs.readFileSync(factory,'utf8'),options).code;
 acorn.parse(translated,{ecmaVersion:2018,sourceType:'script'});
 fs.writeFileSync(factory,translated+'\n');
 const worker=[fs.readFileSync(path.join(dir,'range-reader.js'),'utf8'),translated,fs.readFileSync(path.join(dir,'decoder-worker.js'),'utf8')].join('\n;\n');
 acorn.parse(worker,{ecmaVersion:2018,sourceType:'script'});
 const data={source:worker,wasm:fs.readFileSync(path.join(dir,'vendor/private-ffmpeg.wasm')).toString('base64'),demo:fs.readFileSync(path.join(dir,'demo.avi')).toString('base64')};
 fs.writeFileSync(path.join(dir,'worker-bundle.js'),'window.LampaPrivateWorkerBundle='+JSON.stringify(data).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029')+';\n');
 console.log('Worker: ES2018 syntax validated; local WASM and demo embedded in lazy payload.');
};
if(require.main===module)module.exports();
