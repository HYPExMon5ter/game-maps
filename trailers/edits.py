"""Edit decisions in seconds, with distinct chapter timings and visual accents."""
from dataclasses import dataclass
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parent
WORK=HERE/'work'
CAPTURES=WORK/'v3'
PREVIOUS=HERE/'exports'/'v3'
MIX=WORK/'v4'
OUT=HERE/'exports'/'v4'
FPS=30
NAMES={'forest':'Sons of the Forest','norse':'Valheim','park':'Grounded 2','crew':'Sunkenland','mist':'Enshrouded','raft':'Stranded Deep','dive':'Subnautica 2','all':'Game Maps'}
COLORS={'forest':'ffd36c','norse':'ffb273','park':'cefa63','crew':'61f4d1','mist':'ffc37c','raft':'73e8ff','dive':'55ecff','all':'e1b5ff'}
HERO={'forest':'ridge','norse':'world','park':'park','crew':'coast','mist':'peaks','raft':'atoll','dive':'shelf'}
SECOND={'forest':'delta','norse':'south','park':'green','crew':'harbor','mist':'fields','raft':'sea','dive':'banks'}
@dataclass(frozen=True)
class Shot:
    game:str
    dur:float
    layout:str
    source:str
    head:str=''
    line:str=''
    transition:str='cut'
    start:float=0
    topic:str=""
def make(k):
    def shot(*args, **kw):
        return Shot(k,*args,**kw)
    return shot


def product_tour():
    shots=[]
    def take(k,*args,**kw):
        shots.append(Shot(k,*args,topic=topic,**kw))

    topic='Filter the map and save a reminder'
    take('park',5,'isolate','isolate','Need mint?','Show only mint shards')
    take('park',4.5,'detail','writing','Leave a note|for later')
    take('forest',3,'action','openmap','Open the map in-game',transition='punch')
    take('forest',3.5,'action','clouds','Reveal the map as you go')
    topic='Search and follow a waypoint'
    take('forest',3,'search','search','Find a|rebreather')
    take('forest',4,'wide','seek','Track the pin')
    take('forest',2.5,'action','trail','Follow it in the world')
    take('forest',3.5,'play','@hud','Keep your bearings')
    topic='Read the terrain in 3D'
    take('forest',5,'wide','orbit','Turn the cave in 3D',transition='contour')
    take('forest',3,'play','@cave-route-2d','Blue means dive')
    take('forest',3,'play','@cave-3d','Orange means climb',transition='dissolve')
    take('mist',4,'wide','peaks','Scout the next ridge',transition='mist',start=.15)
    topic='Track progress and get help'
    take('forest',3.5,'detail','found','Got it?|Mark it found',transition='focus')
    take('forest',3.5,'check','check','See what’s|still missing')
    take('forest',3,'play','@bag','Recover your|dropped gear')
    take('forest',3,'action','order','Send Kelvin|for logs')
    take('forest',2,'action','haul')
    take('all',5,'cta','overview',transition='open')
    return shots


def game_cut(k):
    s=make(k)
    if k=='forest':return [
        s(4.5,'wide','orbit','See where the tunnels cross'),
        s(2.5,'title','ridge',NAMES[k],'Your map above and below ground','contour'),
        s(3,'search','search','Need a|rebreather?'),
        s(4,'wide','seek','Pin it underground'),
        s(2,'action','trail'),
        s(3.5,'play','@hud','Keep the waypoint in sight'),
        s(3,'play','@cave-route-2d','Dive on blue','', 'iris'),
        s(3,'play','@cave-3d','Climb on orange'),
        s(3,'play','@rope-hint','Look for|the rope'),
        s(3.5,'play','@bag','Get your|bag back',transition='hit'),
        s(3,'action','order','Ask Kelvin|for logs'),
        s(2,'action','haul'),
        s(2,'action','warp','Teleport to a pin',transition='focus'),
        s(2,'action','peak'),
        s(5,'cta','overview',transition='dissolve')]
    if k=='norse':return [
        s(5.5,'isolate','isolate','Where’s Fader?','Show boss altars'),
        s(3,'title','world',NAMES[k],'A map of your own world','compass'),
        s(4,'insert','@boss-progress','Which boss|is next?'),
        s(3.5,'play','@waypoint.jpg','Follow the|waypoint'),
        s(3,'search','search','Looking for|Haldor?',transition='slide'),
        s(4,'wide','seek','Scout his possible locations'),
        s(3.5,'wide','south','Chart a course south',transition='open'),
        s(4,'insert','@mini-map','Read the wind|as you sail'),
        s(4,'play','@nearest-biome','Head for the|nearest swamp'),
        s(3.5,'play','@game-map.jpg','Share a pin with your crew'),
        s(4,'play','@fog-of-war','Leave the rest undiscovered',transition='mist'),
        s(5,'cta','overview',transition='open')]
    if k=='park':return [
        s(3,'search','search','Lost a|key?'),
        s(4,'wide','seek','Track the Frostbitten Key'),
        s(2.5,'title','park',NAMES[k],'Explore Brookhollow Park','tile'),
        s(4,'detail','disk','Hunt for|TURBO disks'),
        s(3.5,'check','check','See which|ones are left'),
        s(5,'isolate','isolate','Out of mint?','Just the mint shards',transition='open'),
        s(4.5,'detail','writing','Set a|return timer'),
        s(3,'wide','green','Plan a collecting run',transition='punch',start=.27),
        s(3,'play','@map','Find your|dropped gear'),
        s(3,'target','abyss','Enter the Abyss',transition='iris'),
        s(3,'detail','abyss','Track down|Dagon'),
        s(5,'cta','overview',transition='tile')]
    if k=='crew':return [
        s(4,'insert','@island','Anything|left to loot?'),
        s(2.5,'title','coast',NAMES[k],'Plan a scavenging run','wave'),
        s(3,'search','search','Find|Metal Mine'),
        s(4,'wide','seek','Check the depth before you dive'),
        s(5,'isolate','isolate','Need metal?','Isolate iron deposits',transition='slide'),
        s(4,'detail','writing','Mark a|return trip'),
        s(3.5,'wide','harbor','Chart a trading run',transition='tide'),
        s(3.5,'detail','port','Visit a|trading post'),
        s(3.5,'detail','solar','Research|solar power',transition='focus'),
        s(4,'play','@companion','Give your|crew orders'),
        s(5,'cta','overview',transition='slide')]
    if k=='mist':return [
        s(4,'wide','peaks','How steep is the climb?',start=.12),
        s(3,'title','fields',NAMES[k],'A relief map of Embervale','mist'),
        s(3,'search','search','Find the|Blacksmith'),
        s(4,'wide','seek','Track the vault entrance'),
        s(3.5,'play','@waypoint','Follow the in-game compass'),
        s(5,'isolate','isolate','Need fast travel?','Show Ancient Spires',transition='contour'),
        s(4,'detail','writing','Set a|meeting point'),
        s(3.5,'check','check','Count spires|and vaults',transition='dissolve'),
        s(3.5,'target','halls','Locate the Hollow Halls'),
        s(4,'detail','gold','Find treasure|underground',transition='fold'),
        s(3.5,'play','@teleport','Travel from|the map'),
        s(5,'cta','overview',transition='focus')]
    if k=='raft':return [
        s(3,'wide','sea','Which way to land?'),
        s(3.5,'side','overview','Set a course|for shore'),
        s(3,'title','atoll',NAMES[k],'Your islands, mapped from your save','iris'),
        s(3,'wide','look-atoll1','Pale water marks the shallows'),
        s(3,'search','search','Search for|shipwrecks',transition='wave'),
        s(4,'wide','seek','Track a wreck'),
        s(4,'detail','writing','Remember|where to dive'),
        s(3.5,'detail','loot','Check off|the loot'),
        s(4,'insert','@progress','Count your|landings',transition='dissolve'),
        s(3.5,'detail','lusca','Locate Lusca’s|arena'),
        s(4,'detail','carrier','Plot your|escape',transition='open'),
        s(5,'cta','overview',transition='wave')]
    if k=='dive':return [
        s(3.5,'detail','wreck','64 meters|down'),
        s(3,'wide','banks','Plan your air stops'),
        s(5,'isolate','isolate','Need oxygen?','Reveal oxygen sources'),
        s(2.5,'title','shelf',NAMES[k],'Plan the dive before you descend','tide'),
        s(3,'search','search','Building a|Tadpole?'),
        s(4,'wide','seek','Pin a blueprint fragment'),
        s(3.5,'detail','tracking','Three scans|to unlock'),
        s(3.5,'play','@hud','Follow the depth marker',transition='iris'),
        s(3.5,'check','check','What’s left|to scan?'),
        s(3.5,'target','ruins','Find the alien ruins',transition='focus'),
        s(4,'wide','shelf','Tilt the seabed in 3D',start=.31),
        s(5,'cta','overview',transition='tide')]
    raise KeyError(k)

ADS=('spot','vertical')


def advertisement():
    return [
        Shot('park',5,'isolate','isolate','Need mint?','Show only mint shards',topic='Filter'),
        Shot('forest',3,'action','openmap','Open the map in-game',topic='Overlay'),
        Shot('forest',3.5,'wide','orbit','Explore caves in 3D',topic='Caves'),
        Shot('all',3.5,'cta','overview',transition='hit',topic='Download')]


def chapters():
    result=[]
    for start,shot in timed('all'):
        if not result or result[-1][1]!=shot.topic:
            result.append((start,shot.topic))
    return result


def timeline(k):
    if k=='all':
        return product_tour()
    if k in ADS:
        return advertisement()
    return game_cut(k)


def slug(k):
    if k in ADS:return 'Game-Maps-15s-'+('Vertical' if k=='vertical' else 'Landscape')
    return 'Game-Maps-'+('Showcase' if k=='all' else NAMES[k].replace(' ','-'))
def duration(k):
    return sum(s.dur for s in timeline(k))
def timed(k):
    start=0
    for s in timeline(k):
        yield start,s
        start+=s.dur
def stamp(t):
    return f'{int(t//60)}:{int(t%60):02}'+('.5' if t%1 else '')
if __name__=='__main__':
    print({k:duration(k) for k in NAMES})
    print(chapters())
