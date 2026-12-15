"""GPU compositor for Game Maps. Coordinates are design pixels on a 1920 x 1080 stage."""
import math,sys,os,subprocess,time,functools
from collections import OrderedDict
from pathlib import Path
import moderngl as gl
import cv2
from PIL import ImageFont,ImageDraw,Image
import numpy as np
from edits import *
W,H=1920,1080
cv2.setNumThreads(2)
from graphics import Graphics, WHITE, LILAC, INK, VIOLET, ease, clamp, smooth
FILES={k:NAMES[k].lower().replace(' ','-') for k in HERO}
# Shader number and total length in frames. Cuts land at the middle of a transition.
TRANSITIONS = {
    'cut':(0,0), 'fold':(1,14), 'contour':(2,21), 'compass':(3,20),
    'tile':(4,16), 'wave':(5,22), 'tide':(6,25), 'mist':(7,28),
    'iris':(8,16), 'dissolve':(9,12), 'focus':(10,14), 'open':(11,13),
    'slide':(12,11), 'punch':(13,9), 'hit':(14,6)
}
def rgb(v):return tuple(int(v[i:i+2],16)/255. for i in (0,2,4))
def lerp(a,b,x):return a+(b-a)*x
def timecode(t):return '%02d:%02d'%(int(t//60),int(t%60))
VERT="""#version 330
uniform vec4 rect;
out vec2 uv;
void main(){
  uv=vec2(float(gl_VertexID&1),float(gl_VertexID>>1));
  gl_Position=vec4((rect.xy+uv*rect.zw)*2.-1.,0.,1.);
}"""
@functools.lru_cache(180)
def font(which,px):
    file={'lead':'bahnschrift.ttf','copy':'seguisb.ttf','heavy':'seguibl.ttf','mono':'consolab.ttf','poster':'impact.ttf','key':'segoeuib.ttf','serif':'georgiab.ttf','book':'georgia.ttf','journal':'georgiai.ttf'}[which]
    f=ImageFont.truetype(str(Path(os.environ['WINDIR'])/'Fonts'/file),px)
    if which=='lead':f.set_variation_by_name('Bold Condensed')
    return f
def type_bitmap(t,which,size,ls):
    r=1.4 if size>68 else 2.
    f=font(which,round(size*r))
    # Keep genuine font metrics, including descenders and kerning.
    pos=[(t,0)] if not ls else [(c,round(f.getlength(t[:i])+i*ls*r)) for i,c in enumerate(t)]
    bounds=[(x+q[0],q[1],x+q[2],q[3]) for c,x in pos for q in [f.getbbox(c,anchor='ls')]]
    l,top,w,h=[fn(col) for col,fn in zip(zip(*bounds),(min,min,max,max))]
    im=Image.new('L',(w-l+8,h-top+8))
    dr=ImageDraw.Draw(im)
    for c,x in pos:dr.text((x-l+4,4-top),c,font=f,fill=255,anchor='ls')
    return im,r
@functools.lru_cache(None)
def steps(k,prefix):
    return sorted((CAPTURES/'takes'/k).glob(prefix+'*.jpg'))


class Stage(Graphics):
    def __init__(self,portrait=False):
        self.portrait=portrait
        self.W,self.H=(1080,1920) if portrait else (1920,1080)
        self.ctx=c=gl.create_standalone_context()
        print(c.info['GL_RENDERER'],flush=True)
        c.blend_func=gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA
        self.cache=OrderedDict()
        self.glyphs=OrderedDict()
        self.streams={}
        self.setup={}
        for name in ('scene','type','cut'):
            p=c.program(vertex_shader=VERT,fragment_shader=(HERE/(name+'.frag')).read_text(encoding='utf8'))
            self.setup[name]=p,c.vertex_array(p,[])
        self.bufs=[c.simple_framebuffer((self.W,self.H),components=4) for _ in range(2)]
        self.targets=[c.texture((self.W,self.H),4) for _ in range(2)]
        self.buffers=[c.framebuffer(color_attachments=[a]) for a in self.targets]
        self.out=self.bufs[0]
        self.white=c.texture((1,1),4,bytes([255]*4))
        self.logo=self.photo(ROOT/'apps/overlay/src-tauri/icons/icon.png',True)
    def draw(self,name,rect,**args):
        pg,va=self.setup[name]
        x,y,w,h=rect;pg['rect'].value=x/self.W,y/self.H,w/self.W,h/self.H
        for k,v in args.items():
            if k in pg:pg[k].value=v
        va.render(mode=gl.TRIANGLE_STRIP,vertices=4)
    def bitmap(self,arr):
        h,w=arr.shape[:2]
        t=self.ctx.texture((w,h),arr.shape[2],arr.tobytes())
        t.swizzle='BGRA' if arr.shape[2]==4 else 'BGR1'
        t.repeat_x=False;t.repeat_y=False
        t.filter=(gl.LINEAR,gl.LINEAR)
        return t
    def photo(self,path,alpha=False):
        key=str(path)
        if key not in self.cache:
            a=cv2.imread(key,cv2.IMREAD_UNCHANGED if alpha else cv2.IMREAD_COLOR)
            if a is None: raise FileNotFoundError(key)
            self.cache[key]=self.bitmap(a)
            self.cache[key].build_mipmaps()
            if len(self.cache)>28:
                old=self.cache.popitem(last=False)
                if old[1]!=getattr(self,'logo',None):old[1].release()
        self.cache.move_to_end(key)
        return self.cache[key]
    def motion(self,seq,i,slot):
        path=str(seq/('%04d.jpg'%i))
        if slot in self.streams and self.streams[slot][0]==path:return self.streams[slot][1]
        im=cv2.imread(path)
        if im is None:raise FileNotFoundError(path)
        if slot in self.streams and self.streams[slot][1].size==(im.shape[1],im.shape[0]):
            tex=self.streams[slot][1]
            tex.write(im)
        else:
            if slot in self.streams:self.streams[slot][1].release()
            tex=self.bitmap(im)
        self.streams[slot]=(path,tex)
        return tex
    def glyph(self,word,style='lead',px=100,ls=0):
        key=(word,style,px,ls)
        if key not in self.glyphs:
            im,r=type_bitmap(*key)
            g=self.ctx.texture(im.size,1,im.tobytes())
            g.swizzle='111R';g.repeat_x=False;g.repeat_y=False
            g.build_mipmaps()
            self.glyphs[key]=(g,im.width/r,im.height/r)
            if len(self.glyphs)>130:self.glyphs.popitem(last=False)[1][0].release()
        self.glyphs.move_to_end(key)
        return self.glyphs[key]
    def stamp(self,g,x,y,w,h,col=WHITE,opacity=1.,clip=(0.,0.,1.,1.),src=(0.,0.,1.,1.),slant=0.):
        if w<.01 or h<.01 or opacity<=.001 or clip[2]<=clip[0] or clip[3]<=clip[1]:return
        g.use(0)
        self.draw('type',(x,y,w,h),ink=0,region=src,color=(*rgb(col),opacity),reveal=clip,slope=(slant,0.))
    def box(self,x,y,w,h,col,opacity=1.):self.stamp(self.white,x,y,w,h,col,opacity)
    def words(self,t,x,y,px=100,col=WHITE,style='lead',width=1800,ls=0,anchor='left',alpha=1.,show=1.,shadow=False,scale=1.):
        if not t:return 0
        g,w,h=self.glyph(t,style,px,ls)
        sc=min(1.,width/w)*scale
        w*=sc;h*=sc
        if anchor=='center':x-=w/2
        if anchor=='right':x-=w
        clip=(0.,0.,1.,show)
        if shadow:self.stamp(g,x+2,y+4,w,h,'050808',alpha*.56,clip)
        self.stamp(g,x,y,w,h,col,alpha,clip)
        return w
    def art(self,k,name):
        if name.startswith('@'):
            file=name[1:]
            return self.photo(ROOT/'docs'/'images'/FILES[k]/(file if '.' in file else file+'.png'))
        return self.photo(WORK/k/(name+'.jpg'))
    def strip(self,x,y,w,h,g,zoom=1.,fx=.5,fy=.5,opa=1,slant=0.):
        ar=w/h*g.height/g.width
        u,v=min(1.,ar)/zoom,min(1.,1./ar)/zoom
        self.stamp(g,x,y,w,h,WHITE,opa,src=(fx*(1-u),fy*(1-v),u,v),slant=slant)
    def plate(self,i,t,s):
        k=s.game;name=s.source;u=clamp(t/s.dur);mode=s.layout
        if mode in ('brand','cta'):
            game=k if k!='all' else {'brand':'forest','cta':'dive'}[mode]
            source=HERO[game] if mode!='cta' or k=='all' else SECOND[game]
            return self.motion(WORK/game/source,round(3+u*172),i)
        if name=='look-atoll1':return self.photo(WORK/'raft/atoll/0090.jpg')
        take=CAPTURES/'takes'/k
        if mode=='action':
            # Skip baked-in transitions at the edges of the archived gameplay.
            first,last={'openmap':(0,75),'clouds':(2,101),'trail':(8,50),'order':(6,35),
                        'haul':(0,34),'warp':(6,35),'peak':(6,36)}[name]
            if self.portrait and name=='openmap' and t>=1.27:
                # The middle of the wide map is just fog. Follow the eastern island.
                return self.motion(CAPTURES/'broll'/'clouds',round(lerp(14,101,(t-1.27)/(s.dur-1.27))),i)
            return self.motion(CAPTURES/'broll'/name,round(lerp(first,last,u)),i)
        if name=='isolate':
            if t<.84:return self.photo(take/'crowded.jpg')
            if t<1.5:return self.photo(take/'solo.jpg')
            return self.motion(take/'flight',round(88*clamp((t-1.5)/(s.dur-1.98))),i)
        if name in ('search','writing'):
            if name=='writing' and t>=2.58:return self.photo(take/'reminder.jpg')
            clips=steps(k,'type' if name=='search' else 'note')
            j=round((len(clips)-1)*clamp((t-.28)/(1.15 if name=='search' else 1.62)))
            return self.photo(clips[j])
        if name=='found':return self.art(k,'note' if t<1.53 else 'found')
        path=WORK/k/name
        if path.is_dir():
            n=120 if name=='seek' else 180
            begin=int(s.start*n)
            end=min(n-1,begin+round(s.dur*FPS)-1)
            if mode=='title' and begin==0:end=min(n-1,round(s.dur*FPS))
            ix=round(lerp(begin,end,u))
            return self.motion(path,ix,i)
        return self.art(k,name)
    def back(self,i,t,s,g):
        self.buffers[i].use()
        self.ctx.disable(gl.BLEND)
        k=s.game;m=s.layout;name=s.source;u=clamp(t/s.dur)
        a=ease(t/.82);b=smooth((t-.75)/(s.dur-.75))
        z=1.04+.055*b;fx=.5;fy=.5
        shade=0;focus=(-1.,-1.);alt=g;blend=-1.
        # fx,fy give the focal point in source coordinates. Avoid stretching ultrawide material.
        if m=='isolate':
            # Keep the same framing across the filter change, then follow the pin.
            z=1.418-.095*smooth((t-1.5)/(s.dur-2))
            fx=.237+.5/z;fy=.5/z+.079
            if t>s.dur-1.03:
                focus=(.5+(.5-fx)*z,.5+(.5-fy)*z)
        elif m=='action':
            z=1.54+.035*b;fx=.52;fy=.425
            if name=='openmap':
                z=1.575+.03*u;fy=.426;fx=.50
            elif name=='clouds':
                # Follow the clearing so the new coastline stays above the caption.
                z=1.61+.31*smooth(u)
                fy=.429+.129*smooth(u);fx=.503+.052*smooth(u)
            elif name=='trail':fx=.529+.125*smooth(u);fy=.367;z=1.45
            elif name=='order':z=1.62+.11*b;fy=.435;fx=.979-.5/z;shade=1
            elif name=='haul':z=1.43;fy=.389;fx=.56;shade=8
            elif name=='warp':fx=.621;fy=.553;z=2.40+.23*b
            elif name=='peak':z=1.52-.053*b;fy=.408;fx=.372;shade=8
        elif m in ('brand','cta'):
            z=(1.46 if k in ('all','dive') else 1.23)+.052*u
            if k=='all' and m=='cta':fx=.588;fy=.56
            shade=3
        elif m=='title':
            z=1.26-.052*a+.024*u
            shade={'norse':7,'raft':10,'crew':9,'dive':4}.get(k,4)
            if k=='crew':fx=.545
            if name=='shelf':z=1.46-.048*a;fx=.583;fy=.56
        elif m in ('search','side','check'):
            z=1.78+.27*a+.085*b;fx=.5/z+.005;fy=.5/z+.069;shade=2
            if m=='check':
                z=1.55+.24*a+.06*b;fx=.5/z+.006;fy=.5/z+.158+(.11 if k in ('park','mist','forest','dive') else .042)*b
            if m=='side':
                z=1.89+.23*a+.05*b;fx=.5/z+.004;fy=.515+.02*b
                focus=((.041-.004)*z+.002,(.561-fy)*z+.5)
        elif m in ('detail','note'):
            z=1.63+.235*a+.052*b;fx=1.-.5/z-.003;fy=.5/z+.069;shade=1
            if name in ('port','isle','iron','solar') or (k=='crew' and name=='note'):
                z=1.58+.14*a+.052*b;fx=1.-.5/z-.004;fy=.5/z+.068
        elif m=='target':
            z=1.86+.28*a+.13*b;fx=.5;fy=.472;shade=0
            focus=(.5,.5+(.5-fy)*z)
        elif m=='insert':
            g=self.art(k,'overview');alt=g;z=1.68+.18*b;fx=.60;shade=5
        elif m=='wide':
            if name in ('overview','seek'):
                z=1.34-.018*smooth(u)
                fx=.237+.5/z;fy=.5/z+.079
                shade=6
            elif name=='look-atoll1':z=1.29+.13*b;fy=.552;shade=0
            else:z=1.235+.02*u;shade=0
            if name=='shelf':z=1.45;fx=.57;fy=.567
            if name=='banks':z=1.82;fx=.526;fy=.549
            if name=='orbit':z=1.19;fy=.511
        elif m=='play':
            z=1.02+.078*b;shade=0
            if name=='@kelvin':fx=.965;fy=1.;shade=1;z=1.012+.07*b
            elif name=='@pin-details':fx=.96;fy=.48;shade=1;z=1.13+.11*b
            elif name=='@companion':fx=.94;fy=.47;shade=1;z=1.02+.036*b
            elif name=='@bag':fx=.389;fy=.71;shade=1;z=1.51+.09*b
            elif name=='@nearest-biome':z=2.96+.23*a+.09*b;fx=0;fy=.478;shade=2
            elif name=='@fog-of-war':fx=.508;fy=.5
            elif name=='@danger-alert.jpg':fx=.57;fy=.49
            elif name=='@waypoint.jpg':fx=.412;fy=.98;z=1.035+.052*b;shade=1;focus=(.5+(.497-fx)*1.488*z,1.-.113*z)
            elif name=='@waypoint':fx=.54;fy=.0;shade=0;z=1.+.017*b
            elif name=='@hud' and k=='forest':
                z=1.008+.042*b;fx=.99;fy=.025
                focus=(1.-.496*z,.508*z)
            elif name=='@hud' and k=='dive':fx=.49;z=1.026+.023*b;fy=.033+.438/z
            elif name=='@rope-hint':fx=.991;fy=.0;z=1.11+.58*b;shade=1
            elif name=='@map':z=2.01+.26*a+.05*b;fx=0.;fy=.49;shade=2;focus=(.015*z*1.345,.5+(.47-fy)*z)
            elif name=='@teleport':fx=.498;fy=.997;z=1.10+.48*b;shade=1
            elif name=='@cave-route-2d':fx=.56;z=1.22+.13*b
            elif name=='@cave-3d':fx=.54;z=1.12+.08*b
        if self.portrait:
            if m=='isolate':
                z=1.34-.16*ease(u);fx=.50;fy=.52
                if focus[0]>=0:
                    focus=(.5,.5-.02*z)
            elif m=='action':
                if t<1.27:fx=.517
                else:
                    fx=.734-.059*smooth((t-1.27)/1.73)
                    fy=.417+.05*smooth((t-1.27)/1.73)
                    z=1.46
            elif name=='orbit':
                z=1.26;fx=.50
            if m!='cta':shade=11
        ar=self.W/self.H*g.height/g.width
        xspan=min(1.,ar)/z;yspan=min(1.,1/ar)/z
        x0=clamp(fx-xspan/2,0.,1.-xspan);y0=clamp(fy-yspan/2,0.,1.-yspan)
        g.use(0);alt.use(1)
        self.draw('scene',(0,0,self.W,self.H),plate=0,alt=1,ratio=(self.W/self.H,1.),frame=(x0,y0,xspan,yspan),accent=rgb(COLORS[k]),time=t,mode=shade,beacon=focus,blend=blend,deck=0.,shake=0.)
        self.ctx.enable(gl.BLEND)
        return shade

    def label(self,t,x,y,width=500):
        # One small lockup on the opening image. No repeated category tags.
        self.stamp(self.logo,x,y,64,64)
        self.words('Game Maps',x+77,y+8,48,WHITE,'heavy',width,shadow=True)

    def mobile(self,t,s,g):
        a=ease(t/.42)
        if s.layout=='cta':
            self.stamp(self.logo,428,439+26*(1-a),198,198,WHITE,a)
            self.words('Game Maps',525,690+34*(1-a),146,WHITE,'heavy',873,0,'center',a,a,True)
            self.words('Free on GitHub',525,907,72,LILAC,'key',880,0,'center',a,a,True)
            self.box(525-285*a,1056,570*a,4,LILAC)
            self.words('github.com/HYPExMon5ter',525,1148,53,WHITE,'key',877,0,'center',a,a,True)
            self.words('/game-maps',525,1223,56,WHITE,'key',873,0,'center',a,a,True)
            return
        self.label(t,94,247)
        if s.layout=='isolate':
            top,bottom=('Need','mint?') if t<.84 else ('Show only','mint shards')
            a=ease((t-.83)/.28) if t>=.84 else 1
        elif s.layout=='action':
            top,bottom='Press M','in-game'
        else:
            top,bottom='Explore caves','in 3D'
        self.words(top,86,1192+25*(1-a),124,WHITE,'heavy',815,0,'left',a,a,True)
        self.words(bottom,86,1336+38*(1-a),128,COLORS[s.game],'heavy',826,0,'left',a,a,True)

    def scene(self,i,s,t):
        t=clamp(t,0.,s.dur-1/FPS)
        m=s.layout;k=s.game;key='all' if s.topic else k
        col=COLORS[key]
        g=self.plate(i,t,s)
        shade=self.back(i,t,s,g)
        if self.portrait:
            self.mobile(t,s,g)
            return
        if m in ('brand','cta'):
            self.lockup(t,s);return
        if m=='title':
            self.title(t,s);return
        if not s.head:return
        opening=s is self.first
        if m=='insert':
            z=ease((t-.09)/.64);anim=smooth(t/s.dur)
            area=(0.,0.,1.,1.)
            if s.source=='@progress':area=(0.,.196,1.,.804)
            if s.source=='@boss-progress':area=(0.,.191,1.,.734)
            h=(854 if s.source!='@progress' else 763)-9*anim;w=h*g.width/(g.height*area[3])
            x=1415-w*.5+92*(1-z);y=540-h/2+30*(1-z)
            self.box(x-4,y-4,w+8,h+8,col,.85*z)
            self.stamp(g,x,y,w,h,WHITE,z,src=area)
            shade=1
        if m=='play' and s.source=='@nearest-biome':
            v=ease((t-1.35)/.5)
            self.stamp(g,1060,790+34*(1-v),487,212,WHITE,v,src=(.894,.884,.104,.113))
        if shade in (1,2,5):
            x=106 if shade!=2 else 1023
            yy=405 if opening else 391
            if s.source in ('@teleport','@waypoint.jpg','@nearest-biome','@bag'):yy=334
            if opening:self.label(t,x,yy-116)
            self.stacked(t+.32*opening,x,yy,s.head,'',key,779,125 if m!='play' else 114)
            return
        self.caption(t,s,key,opening)

    def render(self,timeline,index,local,fade=1.):
        # Start the outgoing move before the musical downbeat, finish on the incoming clip.
        self.first=timeline[0]
        shot=timeline[index]
        fx,frames=TRANSITIONS[shot.transition]
        half=frames/(2*FPS)
        if index and local<half:
            prev=timeline[index-1]
            self.scene(1,prev,prev.dur-1/FPS)
            self.scene(0,shot,local)
            mix=.5+local/(2*half)
        else:
            remaining=shot.dur-local
            nxt=timeline[index+1] if index+1<len(timeline) else None
            fx,frames=TRANSITIONS[nxt.transition] if nxt else (0,0)
            half=frames/(2*FPS)
            if remaining<half:
                self.scene(1,shot,local)
                self.scene(0,nxt,0.)
                mix=.5-remaining/(2*half)
                shot=nxt
            else:
                self.scene(0,shot,local)
                fx=0;mix=1.
        self.ctx.disable(gl.BLEND)
        self.out.use()
        self.targets[1].use(0);self.targets[0].use(1)
        self.draw('cut',(0,0,self.W,self.H),prior=0,next=1,amount=mix,effect=fx,
                  accent=rgb(COLORS[shot.game]),fade=fade)
        return self.out.read(components=4,alignment=1)
    def still(self,k,index,stamp=None,path=None):
        shots=timeline(k);s=shots[index]
        data=self.render(shots,index,min(s.dur*.7,2.65) if stamp is None else stamp)
        pixels=cv2.cvtColor(np.frombuffer(data,dtype='u1').reshape((self.H,self.W,4)),cv2.COLOR_RGBA2BGR)
        out=path or MIX/'review'/k/(f'{index:02d}-{s.source}.jpg')
        out.parent.mkdir(exist_ok=True,parents=True)
        cv2.imwrite(str(out),pixels,[1,95])
def review(args):
    stage=None
    for key in args:
        if stage is None or stage.portrait!=(key=='vertical'):
            stage=Stage(key=='vertical')
        for j in range(len(timeline(key))):stage.still(key,j)
        print(key,'proofs ready',flush=True)
if __name__=='__main__':review(sys.argv[1:] or ['all'])

