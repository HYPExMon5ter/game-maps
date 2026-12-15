"""Pull clean action ranges out of the user's existing game recording."""
from pathlib import Path
import sys
import cv2
from edits import CAPTURES

RANGES = {'openmap': (91,167), 'clouds': (185,289), 'trail': (532,586),
          'warp': (665,701), 'peak': (707,746), 'order': (773,815), 'haul': (826,871)}


def extract(path):
    v=cv2.VideoCapture(str(path))
    assert v.isOpened() and abs(v.get(cv2.CAP_PROP_FPS)-30)<.1
    for name,(first,last) in RANGES.items():
        out=CAPTURES/'broll'/name
        out.mkdir(parents=True,exist_ok=True)
        v.set(cv2.CAP_PROP_POS_FRAMES,first)
        for i in range(last-first):
            ok,frame=v.read()
            if not ok:raise ValueError('Missing frame %s'%i)
            assert cv2.imwrite(str(out/f'{i:04d}.jpg'),frame,[1,97])
    v.release()


if __name__=='__main__':
    extract(Path(sys.argv[1]) if len(sys.argv)>1 else Path.home()/'Videos/Game Maps/game-maps-showcase-44s.mp4')
