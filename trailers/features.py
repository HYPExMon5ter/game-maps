"""Record successive, real UI states for the search, filter, notes and progress edits."""
from flights import *
from traceback import print_exc

# overview, search, filter and featured destination (no game state is written)
SHOTS={
 'forest':([.421,.5,3.95],'Rebreather','Rebreather',7.73,
    ('bunker','Bunkers',[.5,.465,4.55],'places'),
    [('artifact','Artifact Piece A',8.1),('vault','Bunker Entertainment',7.72)],'Bring an air tank.'),
 'park':([.317,.77,4.98],'Frostbitten Key','Frostbitten Key',7.85,
    ('resource/Mint Shard','Mint Shard',[.321,.79,5.57],'resources'),
    [('disk','Greenhouse TURBO Optical Disk',7.4),('abyss','Dagon',6.42),('egg','Ladybug Egg',7.75),('mint','Mint Shard',7.66)],'Check the frozen area.'),
 'dive':([.406,.48,4.66],'Tadpole','Tadpole Fragment',7.37,
    ('oxygen','Oxygen Sources',[.27,.553,6.06],'survival'),
    [('base','Research Outpost',7.13),('air','Air Fissure',7.6),('wreck','Cicada Wreck',7.6),('ruins','Alien Ruins',7.63)],'Come back with a scanner.'),
 'crew':([.444,.30,5.15],'Metal Mine','Metal Mine',7.74,
    ('ore/Iron ore','Iron ore',[.453,.265,5.75],'ores'),
    [('port','Bridge Trading Post',8.37),('solar','Solar Panel',7.71),('isle','Dreadville',8.22),('iron','Iron ore',8.34)],'Bring diving gear.'),
 'norse':([.419,.49,3.98],'Haldor','Haldor (possible spot)',7.15,
    ('boss','Bosses',[.463,.503,4.09],'world'),
    [('queen','The Queen',6.65),('mine','Infested Mine',7.54),('crop','Raspberries',8.48),('fader','Fader',6.79)],'Check this shore first.'),
 'mist':([.453,.526,3.98],'Blacksmith','Ancient Vault — Blacksmith',7.57,
    ('spire','Ancient Spires',[.468,.627,4.94],'travel'),
    [('summit','Albaneve Summits',7.12),('gold','Golden Chest',7.87),('halls','Hollow Halls',7.8),('shrine','Springlands',7.45)],'Meet at the vault entrance.'),
 'raft':([.423,.487,3.9],'Shipwreck','Shipwreck',9.74,
    ('wreck/Shipwreck','Shipwreck',[.498,.501,8.65],'world'),
    [('lusca','Lusca the Great',5.77),('carrier','Aircraft carrier',5.46),('island','Western Bottom Crest',9.14),('loot','Crate',9.7)],'Check the lower deck.')
}
def locate(f,name,z,caves=False):
    return f.ev("""const [n,z,caves]=a;
    const candidates=items.filter(i=>i.name===n&&(!caves||i.layer==='caves'))
    if(!candidates.length)throw Error('Missing mark '+n);
    const weight=i=>{const [x,y]=point(i.id);return (x-.45)**2+(y-.51)**2}
    const pin=candidates.sort((a,b)=>weight(a)-weight(b))[0]
    s.setViewLayer(pin.layer||'surface');s.selectPin(pin.id)
    const [x,y]=point(pin.id);camera([x,y,z])
    return [pin.id,pin.name,pin.description||'',x,y]""",[name,z,caves])
def record(f):
    overview,query,name,z,(kind,label,cam,group),more,note=SHOTS[f.k]
    f.cam(overview);f.settle(720);f.snap('overview')
    # Type into the product's search. Keep a clean first frame, then show matching results.
    inp=f.p.locator('#pin-search')
    for j,stop in enumerate([1,2,4,len(query)]):
        inp.fill(query[:stop]);f.snap('search'+str(j),195)
    inp.fill('');inp.blur()
    f.ev('s.setQuery("")')
    item=locate(f,name,z)
    print('featured',item,flush=True)
    f.settle(600);f.snap('pin')
    f.ev("s.setTracked({kind:'pin',id:a})",item[0]);f.snap('tracking',365)
    ta=f.p.get_by_label('Your note on this pin')
    ta.fill(note);ta.blur()
    f.ev('s.setPinTimer(a,Date.now()+900000)',item[0]);f.snap('note',650)
    f.ev('s.toggleFound(a)',item[0]);f.snap('found',330)
    f.ev("s.selectPin(null);s.setTracked(null);s.setViewLayer('surface');s.toggleGroupOpen(a)",group)
    f.cam(cam);f.settle();f.snap('before')
    f.ev("s.showOnly({key:a[0],label:a[1]})",[kind,label]);f.settle(580);f.snap('only')
    f.ev("s.showAllAgain();s.toggleGroupOpen(a)",group)
    for slug,n,z in more:
        try:
            f.ev("s.selectPin(null);s.setAllCategories(false)")
            info=locate(f,n,z,slug=='gold')
            f.ev("s.setCategoriesVisible([items.find(i=>i.id===a).category],true)",info[0])
            f.settle(530);f.snap(slug)
        except Exception as e:print('missed',slug,str(e)[:220])
    f.ev("s.selectPin(null);s.setViewLayer('surface');s.setAllCategories(false);s.setCategoriesVisible(a,true)",{
        'norse':['boss','trader'],'forest':['cave','bunker'],'dive':['wreck','cave','base'],'raft':['boss','island','carrier'],'park':['outpost','lab','disk'],'mist':['vault','spire'],'crew':['location','trader']}[f.k])
    f.cam(overview)
    f.p.get_by_text('Progress',exact=True).first.click(timeout=3000)
    f.p.mouse.move(877,4)
    f.settle(770);f.snap('progress')
    if f.k=='forest':
        f.ev("s.setViewLayer('caves');settings().setUi({map3d:true})");f.p.wait_for_timeout(1100)
        for name in ['cave-d','cave-a','bunker-entertainment']:
            f.ev("view().focusMesh(a);view().tiltTo('angled')",name);f.snap(name,1150)
def main():
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,args=['--enable-webgl','--enable-gpu','--ignore-gpu-blocklist','--use-angle=d3d11'])
        for key in (sys.argv[1:] or list(SHOTS)):
            try:
                f=Film(b,key);f.p.set_default_timeout(5500)
                record(f);f.close()
            except Exception:print_exc()
        b.close()
if __name__=='__main__':main()
