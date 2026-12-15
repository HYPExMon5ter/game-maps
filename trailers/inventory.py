import statistics
from record import *
for key,g in GAMES.items():
 d=ROOT/'games'/g;gg=json.loads((d/'game.json').read_bytes());p=gg['maps'][0]['projection']
 if gg.get('worldMaps'):d=world_folder(g)
 pins=json.loads((d/'pins.json').read_bytes())['pins']
 if (d/'resources.json').exists():
  for batch in json.loads((d/'resources.json').read_bytes())['zones'].values():pins+=batch
 def xy(it):
  v=it['position'];return [(v[p['east']]-p['minEast'])/(p['maxEast']-p['minEast']),(p['maxNorth']-v[p['north']])/(p['maxNorth']-p['minNorth'])]
 print(key, len(pins),'native',gg['maps'][0]['tiles']['maxNativeZoom'],[[round(fn(sub),3) for fn in (min,statistics.median,max)] for sub in zip(*map(xy,pins))])
 print(' '.join(c['id']+'='+c['name'] for c in gg['groups']))
 for cat in {'dive':'fragment oxygen cave base wreck blight signal deposit','forest':'key tool cave bunker','norse':'boss trader dungeon ashlands-site raspberry copper','mist':'spire vault cave hollow-halls gold-chest','raft':'island boss carrier wreck container','park':'landmark lab disk key upgrade egg boss resource','crew':'location ore research trader fish'}[key].split():
  items=[it for it in pins if it['category']==cat]
  if not items:continue
  vals={it['name']:it for it in items}
  print(cat,', '.join(n+' (%.3f %.3f)'%tuple(xy(v)) for n,v in list(vals.items())[:(10 if cat in ['lab','key','boss','location','spire','fragment','tool'] else 4)]))
 print('categories',list(dict.fromkeys(it['category'] for it in pins)))
