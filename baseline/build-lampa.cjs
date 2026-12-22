/* GPL-2.0-or-later. Deterministic one-shot bundle, without the upstream network loader. */
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=__dirname,src=path.join(root,'lampa-source'),out=path.join(root,'widget');
const dep=name=>require(path.join(src,'node_modules',name));
(async()=>{
 fs.cpSync(path.join(src,'public'),out,{recursive:true});
 const bundle=await dep('rollup').rollup({input:path.join(src,'src/app.js'),plugins:[
   dep('@rollup/plugin-babel').babel({babelHelpers:'bundled',presets:[[path.join(src,'node_modules/@babel/preset-env'),{targets:{chrome:'69'}}]],exclude:'node_modules/**'}),
   dep('@rollup/plugin-commonjs')(),dep('@rollup/plugin-node-resolve').nodeResolve(),dep('rollup-plugin-web-worker-loader')()
 ],onwarn(w){if(!['CIRCULAR_DEPENDENCY','THIS_IS_UNDEFINED','EVAL'].includes(w.code))console.warn(w.message);}});
 const result=await bundle.generate({format:'iife'});
 for(const item of result.output){if(item.type==='asset')fs.writeFileSync(path.join(out,item.fileName),item.source);}
 let code=result.output.find(x=>x.type==='chunk').code;
 const hash=crypto.createHash('sha256').update(code).digest('hex').slice(0,16);
 code=code.replace(/\{__APP_HASH__\}/g,hash).replace(/\{__APP_BUILD__\}/g,'2026-12-22 Private 0.1.5').replace(/return kIsNodeJS/g,'return false');
 fs.writeFileSync(path.join(out,'app.min.js'),code);
 const css=dep('sass').compile(path.join(src,'src/sass/app.scss'),{style:'compressed',silenceDeprecations:['import','global-builtin','color-functions','legacy-js-api'],logger:{warn(){},debug(){}}});
 const processed=await dep('postcss')([dep('autoprefixer')({overrideBrowserslist:['Chrome 69']})]).process(css.css,{from:undefined});
 fs.mkdirSync(path.join(out,'css'),{recursive:true});fs.writeFileSync(path.join(out,'css/app.css'),processed.css);
 // Replace only our entry point after upstream assets were copied.
 fs.copyFileSync(path.join(root,'private-src/index.html'),path.join(out,'index.html'));
 fs.cpSync(path.join(src,'src/lang'),path.join(out,'lang'),{recursive:true});
 require('./build-worker.cjs')(root);
 await bundle.close();console.log('Lampa Private client built; app SHA prefix '+hash);
})().catch(e=>{console.error(e);process.exit(1);});
