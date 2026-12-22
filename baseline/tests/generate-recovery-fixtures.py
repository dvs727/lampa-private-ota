"""Generate controlled damaged packets in synthetic AVI; preserve headers and indexes."""
import json,subprocess,pathlib
root=pathlib.Path(__file__).resolve().parents[1]
fixture=root/'fixtures/xvid-dual-ac3.avi'
subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','testsrc2=size=720x304:rate=24','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-f','lavfi','-i','sine=frequency=880:sample_rate=48000','-map','0:v','-map','1:a','-map','2:a','-t','8','-c:v','libxvid','-bf','2','-q:v','5','-threads','1','-c:a','ac3','-ac','2','-b:a','192k','-y',str(fixture)],check=True)
def packets(selector):
    return json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams',selector,'-show_packets','-show_entries','packet=pos,size','-of','json',str(fixture)]))['packets']
def damage(name,selected):
    data=bytearray(fixture.read_bytes())
    for pkt in selected:
        start=int(pkt['pos']);size=int(pkt['size'])
        data[start:start+size]=b'\xff'*size
    (fixture.parent/name).write_bytes(data)
video=packets('v:0')
assert int(video[13]['size'])>100
damage('xvid-damaged-packet.avi',[video[13]])
damage('xvid-persistent-damage.avi',[p for p in video[13:60] if int(p['size'])>100])
damage('xvid-damaged-audio.avi',[packets('a:0')[15]])
