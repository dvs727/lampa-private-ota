#!/usr/bin/env python3
"""Build a test-gated Lampa release from the preserved 0.1.5 player."""
import argparse,pathlib,subprocess,shutil,hashlib,json,re,os,datetime
R=pathlib.Path(__file__).resolve().parent
BASE=R/'baseline'
UPSTREAM='https://github.com/yumata/lampa-source.git'
WASM_SHA='fb39bf54709df7b79cf54762b1abcc16895395e045d95c59e2636948c5f1e951'
def sha(p):
 with open(p,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def run(cmd,cwd=None,env=None):
 print('+',' '.join(map(str,cmd)),flush=True);subprocess.run(cmd,cwd=cwd,env={**os.environ,**(env or {})},check=True)
ap=argparse.ArgumentParser()
ap.add_argument('--commit',required=True)
ap.add_argument('--sequence',required=True,type=int)
ap.add_argument('--chromium',required=True,type=pathlib.Path)
ap.add_argument('--out',required=True,type=pathlib.Path)
ap.add_argument('--work',required=True,type=pathlib.Path)
a=ap.parse_args()
assert re.fullmatch('[a-f0-9]{40}',a.commit) and 1<=a.sequence<=2147483647
out=a.out.resolve();work=a.work.resolve();chrome=a.chromium.resolve()
# Private TV configuration must never be embedded as release defaults.
privacy_source=(BASE/'widget/private/integration.js').read_text()
if re.search(r"Storage\.set\(\s*['\"]torrserver_(?:url|login|password)['\"]\s*,", privacy_source, re.I):
 raise RuntimeError('Refusing to build with baked-in TorrServer configuration')

if out.exists() or work.exists():raise RuntimeError('use fresh output and work directories')
shutil.copytree(BASE,work)
deps=work/'lampa-source';deps.rename(work/'lock')
run(['git','clone','--depth','1','--branch','main',UPSTREAM,str(deps)])
run(['git','fetch','--depth','1','origin',a.commit],deps);run(['git','checkout','--detach',a.commit],deps)
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=deps,text=True).strip()==a.commit
if (deps/'package.json').read_bytes()!=(work/'lock/package.json').read_bytes():raise RuntimeError('dependency manifest changed; no release')
shutil.copyfile(work/'lock/package-lock.json',deps/'package-lock.json')
run(['git','apply','--check',str(R/'lampa-player.patch')],deps);run(['git','apply',str(R/'lampa-player.patch')],deps)
run(['git','apply','--check',str(R/'ota-history.patch')],deps);run(['git','apply',str(R/'ota-history.patch')],deps)
version='0.2.'+str(a.sequence)
for rel in ['widget/config.xml','widget/private/engine.js','widget/private/integration.js','build-lampa.cjs']:
 f=work/rel;s=f.read_text();assert '0.1.5' in s;f.write_text(s.replace('0.1.5',version))
f=work/'build-lampa.cjs';f.write_text(f.read_text().replace('2026-12-22 Private',datetime.date.today().isoformat()+' Private'))
# The old test launched before Lampa completed async initialization on both
# old and new builds; this is the same wait as its existing HTTP branch.
f=work/'tests/browser.cjs';s=f.read_text();anchor=" await page.waitForFunction(()=>!!Lampa.Activity.active(),null,{timeout:20000});\n await page.evaluate(async()=>{";assert s.count(anchor)==1
f.write_text(s.replace(anchor," await page.waitForFunction(()=>!!Lampa.Activity.active(),null,{timeout:20000});\n await page.waitForTimeout(1000);\n await page.evaluate(async()=>{"))
run(['npm','ci','--ignore-scripts','--no-audit','--no-fund','--cache',str(work/'npm-cache')],deps)
run(['node','build-lampa.cjs'],work)
widget=work/'widget'
assert sha(widget/'private/vendor/private-ffmpeg.wasm')==WASM_SHA
run(['node','-e',"const fs=require('fs'),p=require('path'),a=require(p.resolve('lampa-source/node_modules/acorn'));for(const n of ['app.min.js','private/engine.js','private/integration.js']){a.parse(fs.readFileSync(p.join('widget',n),'utf8'),{ecmaVersion:2018,sourceType:'script'});}"],work)
reports={'syntax-es2018':'PASS'}
tests=[('engine','engine-result.json',{}),('recovery','recovery-result.json',{}),('range-prefetch','range-prefetch-result.json',{}),('playback','playback-result.json',{}),('network','network-result.json',{}),('browser','browser-result.json',{}),('catalog','catalog-result-1920x1080.json',{'TV_WIDTH':'1920','TV_HEIGHT':'1080'}),('catalog','catalog-result-1280x720.json',{'TV_WIDTH':'1280','TV_HEIGHT':'720'})]
for script,report,extra in tests:
 assert not (work/'tests'/report).exists()
 run(['node',f'tests/{script}.cjs'],work,{'CHROMIUM':str(chrome),**extra})
 data=json.loads((work/'tests'/report).read_text());assert data.get('result')=='PASS';reports[report]=data.get('checks','PASS')
# Web assets only. config.xml remains in separately installed native shell.
out.mkdir(parents=True)
shutil.copytree(widget,out/'assets',ignore=shutil.ignore_patterns('config.xml','author-signature.xml','signature*.xml'))
(out/'build.json').write_text(json.dumps({'upstream_commit':a.commit,'baseline':'0.1.5','version':version,'sequence':a.sequence,'tests':reports,'wasm_sha256':WASM_SHA,'physical_tv_tested':False},indent=2))
shutil.copyfile(widget/'config.xml',out/'config.xml')
print('PASS: '+str(out))
