import type { Map as MlMap } from 'maplibre-gl'
import { afterEach, expect, it, vi } from 'vitest'
import { mapHandle } from '../map/handle'
import { useStore } from '../state/store'
import { flyToPin } from './actions'
import type { GameMap, Pin } from './game'
import { toWorld, type LngLat } from './projection'

const projection = { east: 'x', north: 'z', up: 'y', minEast: 0, maxEast: 4000, minNorth: -1000, maxNorth: 3000, tileZoom: 3, tileX: 3, tileY: 3 } as const
const lake = { name: 'Mystery Lake', minEast: 0, maxEast: 2000, minNorth: 0, maxNorth: 2000 }
const office = { name: 'Camp Office', parent: 'Mystery Lake', minEast: 0, maxEast: 40, minNorth: -200, maxNorth: -160 }
const door: Pin = { id: 'door', category: 'building', name: 'Camp Office', position: { x: 700, y: 5, z: 900 }, link: 'way-out' }
const wayOut: Pin = { id: 'way-out', category: 'exit', name: 'Mystery Lake', position: { x: 10, y: 0, z: -190 }, link: 'door' }
const bed: Pin = { id: 'bed', category: 'bed', name: 'Bed', position: { x: 30, y: 0, z: -170 } }

afterEach(() => void (mapHandle.current = null))

/** Where the map flies to for the bed, with the land in 3D or flat. */
function flownTo(in3d: boolean) {
  const flyTo = vi.fn<(to: { center: [number, number] }) => void>()
  mapHandle.current = { getTerrain: () => (in3d ? {} : null), getZoom: () => 6, getCenter: () => ({ lng: 0, lat: 0 }), flyTo } as unknown as MlMap
  useStore.setState({ map: { id: 'm', name: 'm', projection, areas: [lake, office], tiles: {} } as unknown as GameMap, gamePins: [door, wayOut, bed] })
  flyToPin(bed)
  const [lng, lat] = flyTo.mock.calls[0][0].center
  const at = toWorld(projection, { lng, lat } as LngLat)
  return [Math.round(at.x), Math.round(at.z)]
}

it('goes to a pin on a floor plan on the flat map, and to its building in the 3D of the land', () => {
  expect(flownTo(false)).toEqual([30, -170])
  expect(flownTo(true)).toEqual([700, 900])
})
