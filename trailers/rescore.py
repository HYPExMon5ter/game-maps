"""Replace only the soundtrack, retaining the original HD and compact video streams."""
import shutil
import subprocess
import sys

from arrangement import TRACKS
from edits import ADS, MIX, OUT, PREVIOUS, slug


def attach(key):
    title = slug(key)
    subdir = 'ads' if key in ADS else ''
    source = PREVIOUS/subdir
    dest = OUT/subdir
    cue = TRACKS[key]
    credit = f'Music — {cue.title} by {cue.artist} via Mixkit'
    for size in ('', 'compact'):
        folder = dest/size
        folder.mkdir(parents=True,exist_ok=True)
        video = source/size/(title+'.mp4')
        audio = dest/(title+'.mp4') if size else MIX/(key+'.wav')
        tmp = MIX/(title+'.partial.mp4')
        codec = ['-c:a','copy'] if size else ['-c:a','aac','-b:a','320k']
        subprocess.run([
            'ffmpeg','-nostdin','-hide_banner','-v','error','-y',
            '-i',str(video),'-i',str(audio),'-map','0:v:0','-map','1:a:0',
            '-map_metadata','0','-metadata','comment='+credit,'-c:v','copy',
            *codec,'-movflags','+faststart',str(tmp)
        ],check=True)
        tmp.replace(folder/video.name)
    (dest/'posters').mkdir(exist_ok=True)
    # Mark these posters current so finish.py doesn't regenerate the original imagery.
    shutil.copyfile(source/'posters'/(title+'.jpg'),dest/'posters'/(title+'.jpg'))
    print(f'{title} — {cue.title}',flush=True)


if __name__=='__main__':
    for key in sys.argv[1:] or TRACKS:
        attach(key)
