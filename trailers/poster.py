"""The showcase thumbnail uses the two real states in the first second."""
import cv2
import moderngl as gl
import numpy as np

from studio import Stage, rgb, MIX, CAPTURES, WHITE, LILAC


def cover(path):
    stage=Stage()
    stage.out.use()
    stage.ctx.disable(gl.BLEND)
    take=CAPTURES/'takes'/'park'
    stage.photo(take/'solo.jpg').use(0)
    stage.photo(take/'crowded.jpg').use(1)
    stage.draw('scene',(0,0,1920,1080),plate=0,alt=1,ratio=(16/9,1.),
               frame=(.256,.092,.713,.713),accent=rgb('cefa63'),
               time=1.91,mode=0,beacon=(-1.,-1.),blend=.495,deck=0.,shake=0.)
    stage.ctx.enable(gl.BLEND)
    stage.stamp(stage.logo,104,647,189,189)
    stage.words('Game Maps',327,636,206,WHITE,'heavy',1470,shadow=True)
    stage.words('Find what you need in-game',116,895,81,LILAC,'key',1630,shadow=True)
    data=stage.out.read(components=3,alignment=1)
    pixels=np.frombuffer(data,dtype='u1').reshape((1080,1920,3))
    frame=cv2.resize(pixels,(1280,720),interpolation=cv2.INTER_AREA)
    assert cv2.imwrite(str(path),cv2.cvtColor(frame,cv2.COLOR_RGB2BGR),[1,97])


if __name__=='__main__':
    cover(MIX/'cover.jpg')
