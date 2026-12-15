"""Title design and typography. Coordinates are for a 1920 by 1080 frame."""
import math
from edits import COLORS, NAMES

WHITE='fffdf5'
LILAC='dfbdff'
VIOLET='a855f7'
INK='10131b'
URL='github.com/HYPExMon5ter/game-maps'


def clamp(x,a=0.,b=1.):
    return min(b,max(a,x))


def ease(x):
    return 1-(1-clamp(x))**4


def smooth(x):
    x=clamp(x)
    return x*x*(3-2*x)


# Body language is shared within a film, while each game has its own running title.
STYLES = {
    'all':    ('heavy',.87,False),
    'forest': ('poster',1.,True),
    'norse':  ('serif',.82,True),
    'park':   ('heavy',.93,True),
    'crew':   ('lead',1.04,True),
    'mist':   ('book',.88,False),
    'raft':   ('journal',.89,False),
    'dive':   ('lead',1.03,True),
}


class Graphics:
    def ruler(self,x,y,length,t,col,vertical=False):
        span=ease(t/.79)*length
        for n in range(0,int(span),14):
            h=29 if n%140==0 else 15 if n%70==0 else 7
            if vertical:
                self.box(x-h,y+n,h,2,col,.84)
            else:
                self.box(x+n,y-h,2,h,col,.87)

    def tag(self,x,y,text,k,t,logo=False):
        col=COLORS[k]
        a=ease((t-.04)/.44)
        if logo:
            self.stamp(self.logo,x,y-14+15*(1-a),57,57,WHITE,a)
            x+=75
        elif k=='park':
            length=self.glyph(text,'mono',31,3)[1]+44
            self.box(x-10,y-12,length*a,49,col,a)
            self.words(text,x+10,y,31,INK,'mono',860,3,alpha=a)
            return
        elif k in ('mist','norse','raft'):
            self.box(x,y+12,70*a,3,col,a)
            x+=91
        elif k=='dive':
            self.box(x,y-9,6,42*a,col,a)
            self.box(x+13,y-9,3,42*a,col,.52*a)
            x+=35
        elif k=='crew':
            for j in range(3):
                self.box(x+j*13,y+1,7,28*ease(t/.47-j*.12),col,a)
            x+=57
        else:
            self.box(x,y+1,7,28*a,col,a)
            x+=23
        self.words(text,x+27*(1-a),y,31,col,'mono',860,3,alpha=a,shadow=True)

    def stacked(self,t,x,y,head,body,k,width,size=140):
        font,mult,upper=STYLES[k]
        col=COLORS[k]
        rows=head.split('|')
        step=size*.96
        for j,line in enumerate(rows):
            p=ease((t-.07-j*.095)/(.66 if k=='mist' else .46))
            if upper:
                line=line.upper()
            up=16 if k in ('mist','norse') else 49
            off= -68 if k in ('park','crew') else 58 if k=='dive' else 8
            letter=1.7 if upper else 0
            self.words(line,x+off*(1-p),y+j*step+up*(1-p),round(size*mult),
                       WHITE if j==0 else col,font,width,letter,alpha=p,show=p,shadow=True)
        if body:
            a=ease((t-.29)/.5)
            lines=[body]
            if self.glyph(body,'copy',44)[1]>width:
                chunks=body.split()
                at=min(range(1,len(chunks)),key=lambda n:abs(len(' '.join(chunks[:n]))-len(' '.join(chunks[n:]))))
                lines=[' '.join(chunks[:at]),' '.join(chunks[at:])]
            for j,txt in enumerate(lines):
                self.words(txt,x,y+step*len(rows)+20+57*j+23*(1-a),44,WHITE,'copy',width,alpha=a,shadow=True)

    def title(self,t,s):
        k=s.game
        col=COLORS[k]
        a=ease((t-.03)/.66)
        b=ease((t-.28)/.59)
        c=ease((t-.21)/.87)
        name=s.head.upper()
        sub=s.line
        if k=='forest':
            self.tag(106,571,'GAME MAPS',k,t,True)
            self.words(name,97,656+57*(1-a),164,WHITE,'poster',1690,2.3,alpha=a,show=a,shadow=True)
            self.box(105,828,172*c,6,col,a)
            self.words(sub,105,866+15*(1-b),51,WHITE,'key',1630,alpha=b,shadow=True)
        elif k=='norse':
            # Wide letter spacing and symmetric rules echo a compass rose.
            self.words('GAME MAPS',960,283,35,col,'mono',1060,8,'center',b,b,True)
            self.box(960-182*b,365,364*b,2,col,b)
            self.words(name,960,413+33*(1-a),195,WHITE,'serif',1590,21,'center',a,a,True,1+.046*(1-a))
            self.words(sub,960,652+22*(1-b),57,col,'book',1460,1,'center',b,b,True)
        elif k=='park':
            self.tag(119,508,'GAME MAPS',k,t)
            width=min(1450,self.glyph(name,'heavy',174,1)[1]+106)
            self.box(118,602,width*a,206,INK,.89*a)
            self.box(98,584,width*a,206,col,a)
            self.words(name,139-40*(1-a),615,174,INK,'heavy',width-88,1,alpha=a,show=a)
            self.words(sub,109,858+33*(1-b),56,WHITE,'heavy',1630,alpha=b,shadow=True)
        elif k=='crew':
            # A sliding right-hand title leaves the island on the left visible.
            x=870+96*(1-a)
            self.box(x-38,289,6,477*a,col,a)
            self.tag(x+12,334,'GAME MAPS',k,t,True)
            self.words(name,x,436,161,WHITE,'lead',933,4,alpha=a,show=a,shadow=True)
            self.ruler(x+5,629,849,t,col)
            self.words(sub,x+6,677+18*(1-b),48,col,'key',921,alpha=b,shadow=True)
        elif k=='mist':
            self.words('GAME MAPS',960,523,35,col,'mono',1490,7,'center',a,a,True)
            self.words(name,960,607+37*(1-a),154,WHITE,'book',1630,10,'center',a,a,True)
            self.box(960-540*c,782,1080*c,2,col,c)
            self.words(sub,960,840+15*(1-b),53,col,'journal',1600,0,'center',b,b,True)
        elif k=='raft':
            self.tag(126,263,'GAME MAPS',k,t,True)
            self.words('Stranded',116-58*(1-a),353,153,WHITE,'journal',1010,0,alpha=a,show=a,shadow=True)
            self.words('Deep',258-74*(1-b),526,178,col,'journal',981,0,alpha=b,show=b,shadow=True)
            self.box(123,793,585*c,4,col,c)
            self.words(sub,125,844,48,WHITE,'key',1200,alpha=b,shadow=True)
        elif k=='dive':
            self.ruler(1797,172,723,t,col,True)
            self.words('GAME MAPS',1698,489,40,col,'mono',1200,6,'right',b,b,True)
            self.words(name,1710,565-59*(1-a),181,WHITE,'heavy',1530,1,'right',a,a,True)
            self.box(1704-1000*c,770,1000*c,4,col,c)
            self.words(sub,1700,823+23*(1-b),53,col,'copy',1535,0,'right',b,b,True)


    def caption(self,t,s,key,opening):
        col=COLORS[s.game]
        font,scale,upper=STYLES[key]
        text=s.head
        a=ease(t/.38) if not opening else 1
        # This is a timed text replacement, so never expose both lines at once.
        if s.layout=='isolate':
            if t>=.84:
                text=s.line
                a=ease((t-.82)/.32)
            if t>=s.dur-1.52:
                text={'norse':'Track Fader','crew':'Track a deposit','park':'Track a shard',
                      'mist':'Track a spire','dive':'Track an air fissure'}[s.game]
                a=ease((t-s.dur+1.55)/.38)
        anchor='center' if key in ('mist','norse') and not opening else 'left'
        x=960 if anchor=='center' else 104
        if opening:self.label(t,111,724)
        if s.source=='openmap':
            press=14*math.exp(-((t-1.24)/.088)**2)
            self.box(x,813,122,120,VIOLET,a)
            self.box(x,798+press,122,119,WHITE,a)
            self.words('M',x+61,822+press,82,INK,'heavy',104,0,'center',a,a)
            x+=153
        if upper:text=text.upper()
        color={'@cave-route-2d':'79e2ff','@cave-3d':'ffc37a'}.get(s.source,WHITE)
        if s.layout=='isolate' and t>=.84:color=col
        if key=='dive':self.ruler(1814,665,310,t,col,True)
        size=round((117 if opening else 100)*scale)
        w=1692-(x-104 if anchor=='left' else 0)
        self.words(text,x,813+32*(1-a),size,color,font,w,1.3 if upper else 0,anchor,a,a,True)

    def lockup(self,t,s):
        k=s.game
        col=COLORS[k]
        a=ease(t/.46)
        shift=ease((t-.18)/.69)
        w=191*a*(1+.065*math.sin(shift*math.pi))
        y=417 if s.layout=='cta' else 465
        x=960-504*shift
        self.stamp(self.logo,x-w/2,y-w/2,w,w,WHITE,a)
        self.words('Game Maps',583,y-96,178,WHITE,'heavy',922,0,'left',shift,shift,True)
        c=ease((t-.61)/.48)
        d=ease((t-.86)/.59)
        if s.layout=='cta':
            self.words('FREE DOWNLOAD ON GITHUB',960,198+19*(1-c),38,col,'mono',1500,6,'center',c,c,True)
            self.box(960-544*d,598,1088*d,4,col,d)
            self.words(URL,960,653+30*(1-d),62,WHITE,'key',1570,0,'center',d,d,True)
            platform='WINDOWS 10 / 11' + ('    •    STEAM VERSION' if k in ('dive','park') else '')
            self.words(platform,960,817,32,'e2e1ed','mono',1580,4,'center',d,d)
        else:
            self.words(s.line,960,634+33*(1-c),57,WHITE,'key',1580,0,'center',c,c,True)
            self.box(960-112*d,756,224*d,5,LILAC,d)
