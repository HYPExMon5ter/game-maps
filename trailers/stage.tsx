// This file is loaded as the overlay's entry module by build.mjs.
import { createRoot } from 'react-dom/client'
import { FullMap } from './ui/FullMap'
import { backend, events } from './lib/backend'
import { loadGame, loadWorldPins } from './lib/game'
import { useSettings } from './settings/store'
import { useStore, EMPTY_SESSION, EMPTY_USER_DATA } from './state/store'
import { DEFAULT_WORLD_INFO, EMPTY_INDEX } from './state/worlds'
import { useView3D } from './state/view3d'
import { mapHandle } from './map/handle'
import { toLngLat } from './lib/projection'
import './index.css'

const id = new URLSearchParams(location.search).get('game')!
const worldId = 'local'
const state = useStore.getState
const settings = useSettings.getState
async function start() {
  const {game,pins} = await loadGame(id)
  const world = game.worldMaps ? {...DEFAULT_WORLD_INFO,id:worldId,name:'Solo World'} : DEFAULT_WORLD_INFO
  const items = game.worldMaps ? await loadWorldPins(id,worldId,false) : pins
  if (!items?.length) throw Error('No published or cached pin data for '+id)
  const has3D = (await fetch('/games/'+id+'/3d/index.json')).ok
  // Only the local asset inventory is available. No game session is emulated.
  for(const name of Object.keys(events)) events[name]=async()=>()=>{}
  backend.mapPacks=async()=>[{game_id:id,installed:'development',available:null,downloading:null,error:null,
    extras:has3D?{'3d':{installed:'development',downloading:null,error:null}}:{}}]
  settings().setUi({fogOfWar:false,fogHideMap:false,fogHidePins:false,uiScale:1.18,pinSize:1.17,
    units:'metric',onboarding:{welcomed:true,fogTip:true,star:true}})
  state().setGame(game,items,EMPTY_USER_DATA,world,EMPTY_INDEX,EMPTY_SESSION,!!game.worldMaps)
  state().setMode('open')
  const p = game.maps[0].projection
  const ll = (x,y) => toLngLat(p,{[p.east]:p.minEast+(p.maxEast-p.minEast)*x,[p.north]:p.maxNorth-(p.maxNorth-p.minNorth)*y,[p.up]:0})
  const map=()=>mapHandle.current
  function camera([x,y,z,b=0,a=0]) { map().stop().jumpTo({center:ll(x,y),zoom:z,bearing:b,pitch:a}) }
  function point(key) {
    const item=items.find(i=>i.id===key)
    if(!item)throw Error('No such item: '+ key)
    const pos=item.position
    return [(pos[p.east]-p.minEast)/(p.maxEast-p.minEast),(p.maxNorth-pos[p.north])/(p.maxNorth-p.minNorth)]
  }
  Object.assign(window,{stage:{state,map,settings,camera,point,view:useView3D.getState,items}})
  createRoot(document.getElementById('root')!).render(<FullMap/>)
}
start().catch(e=>{document.title=String(e); console.error(e)})
