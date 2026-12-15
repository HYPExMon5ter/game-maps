"""Film the actual offline overlay against the installed local maps. No network or save writes."""
import json, os, time, sys, mimetypes, math
from pathlib import Path
from urllib.parse import unquote, urlparse
from playwright.sync_api import sync_playwright
HERE=Path(__file__).resolve().parent
ROOT=HERE.parent
WORK=HERE/'work'
WORLDS=Path(os.environ['LOCALAPPDATA'])/'com.gamemaps.overlay'/'worlds'
GAMES={'forest':'sons-of-the-forest','raft':'stranded-deep','park':'grounded-2','norse':'valheim','dive':'subnautica-2','mist':'enshrouded','crew':'sunkenland'}
def world_folder(game):
    return max((p.parent for p in (WORLDS/game).glob('*/pins.json')),key=lambda p:p.stat().st_mtime)
def respond(route):
    u=urlparse(route.request.url)
    if u.hostname!='gamemaps.localhost':
        route.abort(); return
    path=unquote(u.path).strip('/') or 'index.html'
    parts=path.split('/')
    base=WORK/'stage'
    if parts[0]=='games':
        base=ROOT/'games'
        path='/'.join(parts[1:])
    elif parts[0]=='worlds' and parts[1] in ('valheim','stranded-deep'):
        base=world_folder(parts[1])
        path='/'.join(parts[3:])
    f=(base/path).resolve()
    if not f.is_relative_to(base.resolve()) or not f.is_file():
        route.fulfill(status=404,body='');return
    typ={'.js':'application/javascript','.mjs':'application/javascript','.webp':'image/webp','.pbf':'application/octet-stream','.css':'text/css'}.get(f.suffix) or mimetypes.guess_type(str(f))[0] or 'application/octet-stream'
    route.fulfill(path=f,content_type=typ)
class Film:
    def __init__(self,browser,key,small=False):
        self.k=key
        self.d=WORK/key
        self.d.mkdir(exist_ok=True)
        self.p=p=browser.new_page(viewport={'width':1600,'height':900},device_scale_factor=1.2 if small else 1.6)
        p.route('**/*',respond)
        p.on('pageerror',lambda e: print('page error',str(e)[:180],flush=True))
        p.on('console',lambda m: print('console',m.text[:170],flush=True) if m.type in ('error','warning') and 'Failed to load resource' not in m.text and 'ReadPixels' not in m.text else None)
        p.goto('http://gamemaps.localhost/?view=window&game='+GAMES[key])
        p.wait_for_function('window.stage?.map()?.isStyleLoaded()',timeout=25000)
        p.wait_for_timeout(640)
        print(key,p.evaluate('[document.title,stage.items.length,stage.map().getZoom(),document.body.innerText.slice(0,140)]'),flush=True)
    def ev(self,code,arg=None):
        return self.p.evaluate('async a => { const {state,map,settings,camera,point,view,items}=stage; const s=state(); '+code+' }',arg)
    def cam(self,cam):
        self.ev('camera(a)',cam)
    def settle(self,n=370):
        self.p.wait_for_timeout(n)
        self.p.wait_for_function('stage.map().areTilesLoaded()',timeout=12000)
        self.p.wait_for_timeout(165)
    def snap(self,name,wait=0):
        if wait:self.p.wait_for_timeout(wait)
        self.p.screenshot(path=self.d/(name+'.jpg'),type='jpeg',quality=97,timeout=15000)
    def close(self):
        self.p.close()
def run(keys):
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,args=['--enable-webgl','--enable-gpu','--ignore-gpu-blocklist','--use-angle=d3d11','--disable-background-timer-throttling'])
        for key in keys:
            f=Film(browser,key)
            f.cam([.5,.5,4.85])
            f.settle()
            f.snap('test')
            print(f.ev("const gl=document.querySelector('canvas.maplibregl-canvas').getContext('webgl2');return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)"))
            f.close()
        browser.close()
if __name__=='__main__':run(sys.argv[1:] or ['park'])
