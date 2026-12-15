"""Capture real feature states and a continuous 'Only' to Track pass per map."""
from pathlib import Path
import json
import math
import sys

from playwright.sync_api import sync_playwright

from features import SHOTS
from flights import move
from record import Film
from edits import CAPTURES

# Opening view, category, arrival and zoom are tied to the installed map pack.
TARGETS = {
    'park': ('Mint Shard', 7.55),
    'norse': ('Fader', 6.86),
    'forest': ('Bunker Entertainment', 7.88),
    'crew': ('Iron ore', 8.12),
    'raft': ('Shipwreck', 9.6),
    'mist': ('Albaneve Summits', 7.21),
    'dive': ('Air Fissure', 7.46),
}
OUT = CAPTURES / 'takes'


def sample(f, out, name):
    f.p.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
    if not f.ev("return map().areTilesLoaded()"):
        f.p.wait_for_function("stage.map().areTilesLoaded()", timeout=7000)
        f.p.wait_for_timeout(55)
    f.p.screenshot(path=out / (name+'.jpg'),type='jpeg',quality=96)


def shoot(f):
    out = OUT / f.k
    out.mkdir(parents=True, exist_ok=True)
    overview, query, _, _, (kind, label, cam, group), _, note = SHOTS[f.k]
    name, zoom = TARGETS[f.k]
    f.cam(overview)
    f.settle()
    search = f.p.locator('#pin-search')
    for j in range(len(query)+1):
        search.fill(query[:j])
        f.p.wait_for_timeout(90)
        sample(f, out, 'type%02d'%j)
    search.fill('')
    search.blur()
    info = f.ev("""const [name, x, y] = a
        const str=items.filter(p => p.name===name && (!p.layer||p.layer==='surface'))
        const dist=p=>{const [i,j]=point(p.id);return (i-x)**2+(j-y)**2}
        const hit=str.sort((a,b)=>dist(a)-dist(b))[0] || items.find(p=>p.name===name)
        if(!hit) throw Error('Unknown selection '+name)
        return [hit.id,hit.category,...point(hit.id),hit.layer || 'surface']""",[name,*cam[:2]])
    ident, category, x, y, layer = info
    print(f.k, name, kind, info, flush=True)
    f.ev("""s.setQuery('');s.setViewLayer(a[0]);s.setAllCategories(true);
        s.toggleGroupOpen(a[1]);s.selectPin(null)""", [layer,group])
    origin = list(cam)
    if f.k in ('raft','crew','dive','forest'):
        origin[0],origin[1] = x,y
    if f.k=='raft':
        origin[2] = 8.36
    if f.k=='crew':
        origin[2] = 5.5
    f.cam(origin)
    f.settle(555)
    # Use actual category solo, pin details and tracking state. All transient.
    sample(f,out,'crowded')
    f.ev("s.showOnly({key:a[0],label:a[1]})", [kind,label])
    f.settle(350)
    sample(f,out,'solo')
    (out/'source.json').write_text(json.dumps(dict(query=query,target=name,category=category,from_view=origin,to_view=[x,y,zoom])), encoding='utf8')
    frames=out/'flight'
    frames.mkdir(exist_ok=True)
    if abs(zoom-origin[2])<.01:
        zoom+=.3
    for j in range(89):
        if j==54:
            f.ev("s.selectPin(a)",ident)
            f.p.wait_for_timeout(90)
        if j==77:
            f.ev("s.setTracked({kind:'pin',id:a})",ident)
            f.p.wait_for_timeout(145)
        z=min(1,j/79)
        u=z*z*(3-2*z)
        move(f,origin,[x,y,zoom],u)
        sample(f,frames,'%04d'%j)
    f.settle()
    sample(f,out,'tracked')
    # Type the note in the actual UI so the final pin remains in place as the text appears.
    text = {'park':'Return when the mint respawns.', 'forest':'Bring the maintenance keycard.',
            'crew':'Come back for more iron.', 'raft':'Check the lower deck.', 'mist':'Meet here at dusk.',
            'dive':'Refill here before the wreck.', 'norse':'Meet everyone at the altar.'}[f.k]
    field=f.p.get_by_label('Your note on this pin')
    for j in range(0,len(text)+3,3):
        field.fill(text[:j])
        sample(f,out,'note%02d'%(j//3))
    field.blur()
    f.ev("s.setPinTimer(a, Date.now()+900000)",ident)
    f.p.wait_for_timeout(420)
    sample(f,out,'reminder')
    print('CAPTURED',f.k,flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,args=['--enable-webgl','--enable-gpu','--ignore-gpu-blocklist','--use-angle=d3d11'])
        missing=[]
        for key in (sys.argv[1:] or TARGETS):
            if not sys.argv[1:] and (OUT/key/'reminder.jpg').is_file():
                continue
            f=Film(b,key,True)
            try:
                shoot(f)
            except Exception as exc:
                missing.append(key)
                print('MISSING',key,str(exc)[:550],flush=True)
            finally:
                f.close()
        b.close()
        if missing:raise SystemExit("Capture failed for "+", ".join(missing))
