"""Keep only picture from the local 44-second showcase. No audio from that edit is imported."""
from pathlib import Path
import cv2
source=Path.home()/'Videos/Game Maps/game-maps-showcase-44s.mp4'
out=Path(__file__).resolve().parent/'work/forest'
cap=cv2.VideoCapture(str(source))
assert cap.isOpened() and abs(cap.get(cv2.CAP_PROP_FPS)-30)<.01
for i in range(905):
    if not cap.grab():break
    if i<122 or 498<=i<641 or 702<=i<900:
        ok,frame=cap.retrieve()
        assert ok
        (out/'game').mkdir(parents=True,exist_ok=True)
        cv2.imwrite(str(out/'game'/('%04d.jpg'%i)),frame,[1,98])
cap.release()
