"""Deterministic 30 fps camera passes in the app's 2D and 3D map views."""
from record import *
# Map center as fractions of the bounds, MapLibre zoom, bearing and pitch.
PASSES={
 'forest':[
 ('ridge',[.48,.61,5.05,-29,52],[.49,.485,5.97,31,61],['cave','bunker']),
 ('delta',[.36,.245,5.3],[.389,.127,7.75],['cave','key','tool','vehicle'])],
 'dive':[
 ('shelf',[.263,.567,6.58,-13,40],[.347,.54,6.57,20,51],['base','wreck','cave','lifepod']),
 ('banks',[.357,.478,5.58],[.247,.555,7.4],['base','cave','lifepod','wreck','oxygen'])],
 'mist':[
 ('peaks',[.655,.6,5.55,-26,54],[.718,.553,6.72,30,55],['spire','fast-travel','night-sanctum','vault']),
 ('fields',[.327,.808,7.65],[.533,.629,5.16],['spire','vault','location','flame-shrine','hollow-halls'])],
 'park':[
 ('park',[.367,.768,5.32],[.279,.853,7.33],['landmark','lab','outpost','teleporter','disk']),
 ('green',[.215,.798,7.28],[.321,.658,6.55],['landmark','lab','disk','science','milk'])],
 'crew':[
 ('coast',[.415,.30,6.72],[.494,.274,8.14],['location','trader','captive','fragment']),
 ('harbor',[.54,.412,6.4],[.422,.209,5.9],['location','ore','trader'])],
 'norse':[
 ('world',[.5,.497,4.18],[.517,.502,6.97],['boss','trader','dungeon']),
 ('south',[.52,.657,5.58],[.458,.876,6.7],['boss','ashlands-site','dungeon','trader'])],
 'raft':[
 ('atoll',[.496,.506,5.26],[.501,.501,8.94],['island','wreck','boat','container']),
 ('sea',[.483,.506,4.16],[.199,.132,6.11],['island','carrier','boss'])]
}
def visibility(f,cats):
    f.ev('s.setAllCategories(false);s.setCategoriesVisible(a,true)',cats)
def hide(f):
    f.ev("window.dispatchEvent(new Event('gm:toggle-sidebar'))")
    f.p.wait_for_timeout(180)
def move(f,start,end,t):
    # Smooth and deliberately slow at both ends, with no discontinuity at the cut.
    u=t*.26+.74*(1-math.cos(t*math.pi))*.5
    v=u if len(start)>3 else (1-2**((start[2]-end[2])*u))/(1-2**(start[2]-end[2]))
    f.cam([a+(b-a)*(v if i<2 else u) for i,(a,b) in enumerate(zip(start,end))])
def film(f,passdef,probe):
    name,a,b,cats=passdef
    path=f.d/name
    path.mkdir(exist_ok=True)
    visibility(f,cats)
    f.ev("settings().setUi({map3d:a})",len(a)>3)
    f.p.wait_for_timeout(680)
    f.cam(a)
    f.settle(600)
    n=180
    if probe:
        for j,t in enumerate([0,.5,1]):
            move(f,a,b,t)
            f.settle(380)
            f.snap('look-'+name+str(j))
    else:
        for i in range(n):
            dest=path/('%04d.jpg'%i)
            if dest.exists():continue
            move(f,a,b,i/(n-1))
            if not f.ev("return map().areTilesLoaded()"):
                try:f.p.wait_for_function("stage.map().areTilesLoaded()",timeout=950)
                except Exception:pass
            f.p.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))")
            f.p.screenshot(path=dest,type='jpeg',quality=95)
            if i%60==0:print(name,i,time.strftime('%H:%M:%S'),flush=True)
def main():
    probe='--probe' in sys.argv
    keys=[k for k in sys.argv[1:] if k in GAMES] or list(PASSES)
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,args=['--enable-webgl','--enable-gpu','--ignore-gpu-blocklist','--use-angle=d3d11'])
        for k in keys:
            f=Film(b,k,True)
            hide(f)
            for shot in PASSES[k]:
                try:film(f,shot,probe)
                except Exception as e:print('FAIL',shot[0],str(e)[:360],flush=True)
            f.close()
        b.close()
if __name__=='__main__':main()


