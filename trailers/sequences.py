"""Capture pin fly-ins, checklist expansions, and a 3D cave orbit."""
from features import *
def sequence(f,name,n,step):
    path=f.d/name
    path.mkdir(exist_ok=True)
    for i in range(n):
        step(i,i/(n-1))
        f.p.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))")
        if not f.ev('return map().areTilesLoaded()'):
            try:f.p.wait_for_function("stage.map().areTilesLoaded()",timeout=720)
            except Exception:pass
        f.p.screenshot(path=path/('%04d.jpg'%i),type='jpeg',quality=95)
    print(f.k,name,n,flush=True)
def orbit(f):
    hide(f);visibility(f,['cave','key','tool','collectible'])
    f.ev("s.setViewLayer('caves');settings().setUi({map3d:true})")
    f.p.wait_for_timeout(2300)
    f.ev("view().setClip({mode:'off'});view().focusMesh('cave-a');view().tiltTo('angled')")
    f.p.wait_for_timeout(1550)
    f.p.mouse.move(550,490);f.p.mouse.down()
    def step(i,u):
        f.p.mouse.move(550+round(422*u),490+round(45*math.sin(math.pi*u)))
    sequence(f,'orbit',180,step)
    f.p.mouse.up()
    f.ev("settings().setUi({map3d:false});s.setViewLayer('surface')")
    hide(f)
def record_extras(f):
    if f.k=='forest':orbit(f)
    overview,query,name,z,fil,more,note=SHOTS[f.k]
    item=locate(f,name,z)
    f.ev("s.selectPin(null);s.setQuery(a)",query)
    a,b=item[3:]
    start=[a-.015,b+.009,6.19] if f.k=='forest' else overview
    f.cam(start);f.settle(550)
    def move_pin(i,u):
        if i==4:f.ev('s.selectPin(a)',item[0])
        if i==71:f.ev("s.setTracked({kind:'pin',id:a})",item[0])
        move(f,start,[a,b,z],min(u*1.35,1))
    sequence(f,'seek',120,move_pin)
    f.ev('s.toggleFound(a);s.setTracked(null);s.selectPin(null);s.setQuery("");s.setViewLayer("surface")',item[0])
    f.cam(overview)
    f.p.get_by_text('Progress',exact=True).first.click()
    f.p.wait_for_timeout(380)
    title={'forest':'Key items','norse':'Bosses','raft':'Story','mist':'Spires & vaults','dive':'Blueprint Fragments','park':'Optical Disks','crew':'Locations'}[f.k]
    buttons=f.p.locator('button[aria-expanded]').filter(has_text=title)
    if buttons.count():buttons.first.click(timeout=2600)
    else: print('no button',f.k,f.p.locator('button[aria-expanded]').all_inner_texts()[:9])
    f.p.mouse.move(840,4)
    f.snap('check',480)
def main():
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,args=['--enable-webgl','--enable-gpu','--ignore-gpu-blocklist','--use-angle=d3d11'])
        for key in (sys.argv[1:] or list(SHOTS)):
            try:
                f=Film(b,key,True);record_extras(f);f.close()
            except Exception:print_exc()
        b.close()
if __name__=='__main__':main()
