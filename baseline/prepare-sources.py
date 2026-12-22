"""Extract exact upstream archives supplied with this source package."""
from pathlib import Path
import zipfile, shutil, os
root=Path(__file__).resolve().parent
for filename,folder in [('ffmpeg-source.zip','ffmpeg'),('emsdk-source.zip','emsdk')]:
    dest=root/folder
    if dest.exists():
        print(folder,'already exists; left unchanged')
        continue
    with zipfile.ZipFile(root/filename) as z:
        prefix=z.namelist()[0].split('/')[0]+'/'
        for entry in z.infolist():
            name=entry.filename[len(prefix):]
            if not name or '..' in Path(name).parts:continue
            target=dest/name
            if entry.is_dir():target.mkdir(parents=True,exist_ok=True)
            else:
                target.parent.mkdir(parents=True,exist_ok=True)
                with z.open(entry) as source,target.open('wb') as out:shutil.copyfileobj(source,out)
                mode=entry.external_attr>>16
                if mode&0o111:os.chmod(target,0o755)
    print('Extracted',folder)
