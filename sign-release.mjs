/* GPL-2.0-or-later. Run in isolated trusted signing job, never in upstream build job. */
import * as fs from 'node:fs'; import path from 'node:path'; import * as crypto from 'node:crypto';
const [buildDir,publicDir,keyFile,mode]=process.argv.slice(2);
if(!buildDir||!publicDir||!keyFile)throw Error('Usage: sign-release.mjs buildDir publicDir public-key.json');
const report=JSON.parse(fs.readFileSync(path.join(buildDir,'build.json'),'utf8'));
const expected=['syntax-es2018','engine-result.json','recovery-result.json','range-prefetch-result.json','network-result.json','browser-result.json','catalog-result-1920x1080.json','catalog-result-1280x720.json'];
if(report.baseline!=='0.1.5'||!expected.every(k=>report.tests[k]==='PASS'||Array.isArray(report.tests[k])&&report.tests[k].length)||!Number.isSafeInteger(report.sequence)||report.sequence<1||report.sequence>2147483647||!/^[a-f0-9]{40}$/.test(report.upstream_commit))throw Error('Unverified build report');
if(mode!=='--test-only' && report.ota_browser!=='PASS')throw Error('OTA integration test missing');
const publicKey=JSON.parse(fs.readFileSync(keyFile,'utf8'));
const secret=process.env.LAMPA_OTA_SIGNING_KEY;if(!secret)throw Error('Missing signing key secret');
const privateKey=crypto.createPrivateKey(secret),actual=crypto.createPublicKey(privateKey).export({format:'jwk'});
if(actual.kty!=='EC'||actual.crv!=='P-256'||actual.x!==publicKey.x||actual.y!==publicKey.y)throw Error('Wrong release-signing key');
const dir=path.join(buildDir,'assets'),files={};let sum=0;
function walk(root,rel=''){for(const ent of fs.readdirSync(root,{withFileTypes:true})){
 const n=rel+ent.name,p=path.join(root,ent.name);if(ent.isDirectory())walk(p,n+'/');else{
 if(!ent.isFile()||n.split('/').some(s=>!s||s.startsWith('.'))||!/^[A-Za-z0-9_][A-Za-z0-9_./ -]*$/.test(n)||/^(config\.xml|_verified_manifest\.json|author-signature\.xml|signature\d*\.xml)$/i.test(n)||n.startsWith('ota/'))throw Error('invalid asset: '+n);
 const b=fs.readFileSync(p);if(b.length>16*1024*1024)throw Error('file too large');
 files[n]={bytes:b.length,sha256:crypto.createHash('sha256').update(b).digest('hex')};sum+=b.length;
 }}}
walk(dir);
if(Object.keys(files).length>1200||sum>128*1024*1024||files['private/vendor/private-ffmpeg.wasm']?.sha256!==report.wasm_sha256||report.wasm_sha256!=='fb39bf54709df7b79cf54762b1abcc16895395e045d95c59e2636948c5f1e951')throw Error('Invalid assets');
const manifest={schema:2,shellAbi:'lp15-v2',sequence:report.sequence,version:report.version,commit:report.upstream_commit,files};
const payload=Buffer.from(JSON.stringify(manifest)),signature=crypto.sign('sha256',payload,{key:privateKey,dsaEncoding:'ieee-p1363'});
fs.mkdirSync(path.join(publicDir,'releases',String(report.sequence)),{recursive:true});
fs.cpSync(dir,path.join(publicDir,'releases',String(report.sequence)),{recursive:true});
fs.writeFileSync(path.join(publicDir,'manifest.json'),JSON.stringify({payload:payload.toString('base64'),signature:signature.toString('base64')}));
fs.writeFileSync(path.join(publicDir,'build.json'),JSON.stringify(report));
fs.writeFileSync(path.join(publicDir,'index.html'),'<!doctype html><meta charset="utf-8"><title>Lampa Private updates</title><p>Verified web update channel.</p>');
