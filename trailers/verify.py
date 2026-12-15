"""Check complete A/V decodes, timing, web packaging, sound levels and visually empty intervals."""
import json,re,subprocess,sys,hashlib
from edits import *
from finish import ORDER,STILLS,COMPACT
def probe(path):
    raw=subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(path)])
    return json.loads(raw)
def verify(k,src,small=False):
    print('Verifying',src.name,small,flush=True)
    ref=MIX/(k+('-small' if small else '-hd')+'.json')
    if ref.exists() and ref.stat().st_mtime>src.stat().st_mtime:
        cached=json.loads(ref.read_text(encoding='utf8'))
        with src.open('rb') as f:
            unchanged=hashlib.file_digest(f,'sha256').hexdigest()==cached['sha256']
        if unchanged and cached['seconds']==duration(k):
            return cached
    fmt=probe(src)
    v,a=fmt['streams']
    dims=(1280,720) if small else (1920,1080)
    if k=='vertical':dims=dims[::-1]
    assert (v['width'],v['height'])==dims and v['codec_name']=='h264' and v['pix_fmt']=='yuv420p'
    assert v['avg_frame_rate']=='30/1' and int(v['nb_frames'])==round(duration(k)*FPS)
    assert a['codec_name']=='aac' and a['channels']==2 and a['sample_rate']=='48000'
    assert abs(float(a['duration'])-duration(k))<.05 and abs(float(v['duration'])-duration(k))<.04
    with src.open('rb') as f:head=f.read(1048576)
    assert b'moov' in head and (b'mdat' not in head or head.find(b'moov')<head.find(b'mdat'))
    args=['ffmpeg','-nostdin','-hide_banner','-nostats','-xerror','-threads','5','-i',str(src),'-vf',
          'scale=384:216,blackdetect=d=0.32:pic_th=0.992:pix_th=0.055,freezedetect=n=-60dB:d=2.2',
          '-af','ebur128=peak=true:framelog=verbose','-f','null','-']
    run=subprocess.run(args,capture_output=True,encoding='utf-8',errors='replace')
    if run.returncode:raise ValueError(run.stderr[-1500:])
    report=run.stderr
    loud=float(re.findall(r'I:\s+([-0-9.]+) LUFS',report)[-1])
    peak=float(re.findall(r'Peak:\s+([-0-9.]+) dBFS',report)[-1])
    flags=[x for x in report.splitlines() if 'black_start' in x or 'freeze_start' in x]
    with src.open('rb') as f:sha=hashlib.file_digest(f,'sha256').hexdigest()
    result=dict(video=src.name,small=small,seconds=duration(k),frames=int(v['nb_frames']),MB=round(src.stat().st_size/1e6,2),lufs=loud,truePeak=peak,intervalsToReview=flags,sha256=sha)
    print(result,flush=True)
    assert -18.5<loud<-13 and peak<0, result
    ref.write_text(json.dumps(result,indent=2),encoding='utf8')
    return result
def stream_hash(path,kind):
    return subprocess.check_output(['ffmpeg','-nostdin','-v','error','-i',str(path),
        '-map','0:'+kind+':0','-c','copy','-f','hash','-hash','sha256','-']).strip()


if __name__=='__main__':
    data=[]
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument('--match-v3',action='store_true',help='Compare video and audio streams with the previous picture edit')
    parser.add_argument('edits',nargs='*')
    args=parser.parse_args()
    keys=args.edits or [*ORDER,*ADS]
    unique_audio=set()
    for k in keys:
        root=OUT/'ads' if k in ADS else OUT
        name=slug(k)+'.mp4'
        for folder in (root,root/'compact'):
            src=folder/name
            if not src.is_file():raise FileNotFoundError(src)
            data.append(verify(k,src,folder!=root))
            if args.match_v3:
                old=PREVIOUS/src.relative_to(OUT)
                assert stream_hash(src,'v')==stream_hash(old,'v'), f'Picture changed for {src}'
                assert stream_hash(src,'a')!=stream_hash(old,'a'), f'Audio unchanged for {src}'
        master_audio=stream_hash(root/name,'a')
        assert master_audio==stream_hash(root/'compact'/name,'a')
        assert master_audio not in unique_audio, f'Repeated audio for {k}'
        unique_audio.add(master_audio)
        if args.match_v3:
            poster=root/'posters'/(slug(k)+'.jpg')
            assert poster.read_bytes()==(PREVIOUS/poster.relative_to(OUT)).read_bytes()
            print(k,'both video streams and poster match v3, both audio tracks replaced',flush=True)
        im=probe(root/'posters'/(slug(k)+'.jpg'))['streams'][0]
        expected=(720,1280) if k=='vertical' else (1280,720)
        assert (im['width'],im['height'])==expected
    if set(keys)==set(ORDER+list(ADS)):
        (MIX/'report.json').write_text(json.dumps(data,indent=2),encoding='utf8')
        for r in data:print(r['video'],r['small'],r['seconds'],r['MB'],r['lufs'],r['truePeak'],r['intervalsToReview'])
        print(f'Verified all {len(data)} exports and {len(keys)} poster frames',flush=True)
