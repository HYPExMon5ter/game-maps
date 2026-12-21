// What's at a point of the full map.

import type { Map as MlMap } from 'maplibre-gl'
import { worldAt } from '../lib/actions'
import { goTo } from '../lib/party/orders'
import { placeOf } from '../lib/party/party'
import { tapPoints } from '../lib/touch'
import { selectHasCard, selectViewLayer, useStore, type Spot } from '../state/store'
import { closeList, stopPlacing, useMapUi } from '../state/mapUi'
import { mapHandle } from './handle'
import { PIN_LAYERS } from './pinLayers'

export interface Point {
  x: number
  y: number
}

/** What the map draws as a pin right at a point: one of the pins, or a marker of the game. */
export function featureAt(map: MlMap, { x, y }: Point) {
  return map.queryRenderedFeatures([x, y], { layers: PIN_LAYERS.filter((id) => map.getLayer(id)) })[0]
}

/** As `featureAt`; with a finger or a controller, the nearest one around it. */
export function tappedAt(map: MlMap, { x, y }: Point) {
  for (const spot of tapPoints(x, y)) {
    const hit = featureAt(map, { x: spot[0], y: spot[1] })
    if (hit) return hit
  }
}

export type MapTarget = { kind: 'pin' | 'live'; id: string } | { kind: 'spot'; spot: Spot }

/** What a click at a point is about. */
export function targetAt(map: MlMap, point: Point): MapTarget | null {
  const hit = tappedAt(map, point)
  const id = hit?.properties?.id as string | undefined
  if (id) return { kind: hit!.source === 'markers' ? 'live' : 'pin', id }
  const s = useStore.getState()
  if (!s.map) return null
  const { lng, lat } = map.unproject([point.x, point.y])
  return { kind: 'spot', spot: { lngLat: { lng, lat }, position: worldAt({ lng, lat }), layer: selectViewLayer(s), exact: false } }
}

/**
 * A click on the map: on a pin it opens its card, elsewhere one for that spot, or it closes
 * the card that's open. `always`: never only closes one, as with the right button. While the
 * player picks a place for people, it's where they go.
 */
export function chooseAt(map: MlMap, point: Point, always: boolean) {
  const target = targetAt(map, point)
  if (target) chooseTarget(target, always)
}

/** `chooseAt` for what's already known to be there, as in the 3D view of the caves. */
export function chooseTarget(target: MapTarget, always: boolean) {
  const { placing } = useMapUi.getState()
  if (placing) {
    stopPlacing()
    const to = placeOf(target)
    return to && goTo(placing, to)
  }
  const s = useStore.getState()
  const open = selectHasCard(s)
  closeList()
  if (target.kind === 'spot') {
    if (open && !always) s.clearSelection()
    else s.selectSpot(target.spot)
  } else if (target.kind === 'pin') s.selectPin(target.id)
  else s.selectLive(target.id)
}

let pointer: Point | null = null

/** Where the mouse is on the map; `null` once it left. */
export const pointAt = (point: Point | null) => void (pointer = point)

/** What's under the mouse, or under the middle of the map without one: what the keys are about. */
export function underPointer(): MapTarget | null {
  const map = mapHandle.current
  if (!map) return null
  const { clientWidth, clientHeight } = map.getContainer()
  return targetAt(map, pointer ?? { x: clientWidth / 2, y: clientHeight / 2 })
}
