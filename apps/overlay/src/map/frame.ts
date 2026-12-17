// Bringing people into view on the full map.

import type { Map as MlMap } from 'maplibre-gl'
import { eachMover } from '../lib/movers'
import { YOU } from '../lib/party/people'
import { toLngLat, type Projection } from '../lib/projection'
import { useStore } from '../state/store'

/** Moves the map so that all of these people are on it. */
export function frame(ids: string[], map: MlMap, projection: Projection) {
  const { snapshot, followPlayer, followId, setFollowPlayer, setFollow } = useStore.getState()
  const at: [number, number][] = []
  eachMover(snapshot, (id, _name, _kind, _color, position) => {
    if (!ids.includes(id)) return
    const { lng, lat } = toLngLat(projection, position)
    at.push([lng, lat])
  })
  const local = snapshot?.local
  if (local && ids.includes(YOU)) {
    const { lng, lat } = toLngLat(projection, local.position)
    at.push([lng, lat])
  }
  if (!at.length) return
  if (followPlayer) setFollowPlayer(false)
  if (followId) setFollow(null)
  if (at.length === 1) return void map.easeTo({ center: at[0], duration: 420 })
  const lngs = at.map((p) => p[0])
  const lats = at.map((p) => p[1])
  const { clientWidth, clientHeight } = map.getContainer()
  map.fitBounds([Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)], { padding: { left: clientWidth * 0.25, right: clientWidth * 0.25, top: clientHeight * 0.25, bottom: clientHeight * 0.3 }, maxZoom: map.getMaxZoom() - 1, bearing: map.getBearing(), duration: 420 })
}
