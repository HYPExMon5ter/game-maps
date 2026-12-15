"""Export a complete edit or a timed review section. Render first, then move the finished file into exports."""
from studio import *
import argparse
def render(k,stage,limit=None):
    folder=OUT/'ads' if k in ADS else OUT
    folder.mkdir(parents=True,exist_ok=True)
    dest=folder/(slug(k)+'.mp4') if not limit else MIX/(k+'-review.mp4')
    temp=MIX/(dest.stem+'.partial.mp4')
    score=MIX/(k+'.wav')
    total=duration(k) if not limit else min(limit,duration(k))
    shots=timeline(k)
    count=round(total*FPS)
    title='Game Maps | '+(NAMES[k] if k in HERO else 'In-game overlay for PC')
    bitrate='320k'
    args=['ffmpeg','-y','-hide_banner','-loglevel','error','-f','rawvideo','-pix_fmt','rgba','-s',f'{stage.W}x{stage.H}','-framerate',str(FPS),'-i','pipe:0',
          '-i',str(score),'-t',str(total),'-map','0:v','-map','1:a','-metadata','title='+title,'-metadata','artist=Game Maps',
          '-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709',
          '-c:v','h264_nvenc','-profile:v','high','-preset','p5','-rc','vbr','-cq','17','-b:v','14M','-maxrate','24M','-bufsize','36M',
          '-spatial-aq','1','-g','60','-bf','3','-c:a','aac','-ar','48000','-b:a',bitrate,'-movflags','+faststart',str(temp)]
    start=time.perf_counter()
    print('START',dest.name,count,time.strftime('%H:%M:%S'),flush=True)
    done=0
    with subprocess.Popen(args,stdin=subprocess.PIPE,bufsize=8*1024*1024) as proc:
        for idx,s in enumerate(shots):
            if done>=count:break
            for j in range(min(round(FPS*s.dur),count-done)):
                t=j/FPS
                fade=smooth((count-done)/(FPS*.55))
                proc.stdin.write(stage.render(shots,idx,t,fade))
                done+=1
            if idx%4==0:print(k,idx,done,'of',count,round(done/(time.perf_counter()-start),1),'fps',flush=True)
        proc.stdin.close()
        if proc.wait():raise RuntimeError('FFmpeg export failed')
    if done!=count:raise RuntimeError(f'Incomplete sequence {done}/{count}')
    temp.replace(dest)
    print('FINISH',dest.name,round(dest.stat().st_size/1e6,1),'MB',round(time.perf_counter()-start,2),'seconds',flush=True)
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('edits',nargs='*')
    p.add_argument('--limit',type=float)
    a=p.parse_args()
    stage=None
    for k in (a.edits or ['all',*HERO,*ADS]):
        if stage is None or stage.portrait!=(k=='vertical'):
            stage=Stage(k=='vertical')
        render(k,stage,a.limit)
