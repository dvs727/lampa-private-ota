#!/usr/bin/env python3
"""Prepare a single unsigned widget for authorized Tizen Studio signing."""
import argparse,pathlib,shutil,zipfile,json,urllib.parse,re
R=pathlib.Path(__file__).resolve().parent
p=argparse.ArgumentParser();p.add_argument('--build',type=pathlib.Path,required=True);p.add_argument('--feed',required=True);p.add_argument('--key',type=pathlib.Path,required=True);p.add_argument('--output',type=pathlib.Path,required=True);p.add_argument('--shell-version',default='0.3.0');p.add_argument('--factory-sequence',type=int,default=0);a=p.parse_args()
u=urllib.parse.urlsplit(a.feed);assert u.scheme=='https' and u.hostname and not (u.username or u.password or u.query or u.fragment)
key=json.loads(a.key.read_text());assert key['kty']=='EC' and key['crv']=='P-256' and 'd' not in key
b=a.build.resolve();cfg=(b/'config.xml').read_text()
assert re.fullmatch(r'\d+\.\d+\.\d+',a.shell_version)
assert 0<=a.factory_sequence<=2147483647
if a.factory_sequence: assert json.loads((b/'build.json').read_text())['sequence']==a.factory_sequence
cfg,n=re.subn(r'(<widget[^>]*? version=")[^"]+(")',lambda m:m.group(1)+a.shell_version+m.group(2),cfg,count=1);assert n==1
cfg=cfg.replace('<tizen:privilege name="http://tizen.org/privilege/internet"/>','<tizen:privilege name="http://tizen.org/privilege/internet"/>\n  <tizen:privilege name="http://tizen.org/privilege/filesystem.read"/>\n  <tizen:privilege name="http://tizen.org/privilege/filesystem.write"/>')
assert 'filesystem.read' in cfg and 'filesystem.write' in cfg
html='''<html lang="en"><head><meta charset="UTF-8"><meta http-equiv="X-UA-Compatible" content="IE=edge"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Lampa Private</title><meta name="referrer" content="never"><script src="$WEBAPIS/webapis/webapis.js"></script></head><body><div class="welcome"></div><div id="app"></div><script src="ota/config.js"></script><script src="ota/verify.js"></script><script src="ota/tizen-store.js"></script><script src="ota/boot.js"></script></body></html>'''
with zipfile.ZipFile(a.output,'w',zipfile.ZIP_DEFLATED) as z:
 for f in (b/'assets').rglob('*'):
  if f.is_file() and f.relative_to(b/'assets').as_posix()!='index.html':z.write(f,f.relative_to(b/'assets').as_posix())
 z.writestr('index.html',html);z.writestr('config.xml',cfg)
 z.writestr('ota/config.js','window.LampaOTAConfig='+json.dumps({'feed':a.feed,'publicKey':key,'shellAbi':'lp15-v2','factorySequence':a.factory_sequence})+';')
 for f in ['verify.js','tizen-store.js','boot.js']:z.write(R/'ota'/f,'ota/'+f)
print(a.output)
