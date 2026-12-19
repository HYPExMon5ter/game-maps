// Looking outside from a building or cave of the 3D view whose places lie apart from the land
// (The Long Dark's): the land at its door, the one the player last went through where one floor
// plan serves several houses. Without that, the land view opened on the empty spot where the
// floor plan is laid out, off the island.

import { areaAt, interiors } from '../lib/areas'
import type { MapArea, Pin } from '../lib/game'
import { doorOutside, doorsInto, nearestDoor } from '../lib/interiors'
import { undergroundAreas, type AreaInfo, type Map3D } from '../lib/map3d'
import { toLngLat, type Projection } from '../lib/projection'
import type { Vec3 } from '../lib/protocol'
import { areaZoomHandle, mapHandle, OUTSIDE_STEPS } from '../map/handle'
import { useStore } from './store'

/** Where the player last was outside every floor plan. */
let onLand: Vec3 | null = null
/** The floor plans of the map those are from. */
let plans: { areas: MapArea[] | undefined; inside: MapArea[] } = { areas: undefined, inside: [] }

const onPlan = (area: MapArea, p: Projection, at: Vec3) => at[p.east] >= area.minEast && at[p.east] <= area.maxEast && at[p.north] >= area.minNorth && at[p.north] <= area.maxNorth

useStore.subscribe((s, prev) => {
  if (s.world !== prev.world || s.map !== prev.map) onLand = null
  const local = s.snapshot?.local
  if (!local || local === prev.snapshot?.local || !s.map?.areas) return
  if (plans.areas !== s.map.areas) plans = { areas: s.map.areas, inside: interiors(s.map.areas) }
  const p = s.map.projection
  if (plans.inside.length && !plans.inside.some((a) => onPlan(a, p, local.position))) onLand = local.position
})

/** The doors on the land into each floor plan, found once for the pins they're from. */
let doors: { pins: readonly Pin[]; of: Map<MapArea, Pin[]> } = { pins: [], of: new Map() }

/**
 * Where on the land a spot on a floor plan is: the door the player last went in by (the
 * nearest to where they were on the land, where one plan serves several houses). Null for a
 * spot on no plan, or a plan without a door on the land in the map's pins.
 */
export function doorOnLand(at: Vec3): Vec3 | null {
  const { map, gamePins } = useStore.getState()
  if (!map?.areas) return null
  const p = map.projection
  if (plans.areas !== map.areas) plans = { areas: map.areas, inside: interiors(map.areas) }
  const plan = areaAt(plans.inside, p, at)
  if (!plan) return null
  if (doors.pins !== gamePins) doors = { pins: gamePins, of: new Map() }
  let found = doors.of.get(plan)
  if (!found) doors.of.set(plan, (found = doorsInto(plan, gamePins, map.areas, p)))
  return nearestDoor(found, onLand, p)?.position ?? null
}

/** Moves the map to the land at the door of `place`, if the map's pins have one. */
export function lookOutside(data: Map3D, place: AreaInfo) {
  const { map, gamePins, followPlayer, setFollowPlayer } = useStore.getState()
  const apart = new Set(undergroundAreas(data).map((a) => a.id))
  const door = map && doorOutside(place.id, gamePins, apart, onLand, map.projection)
  if (!map || !door) return
  // Following would take the map straight back inside.
  if (followPlayer) setFollowPlayer(false)
  const handle = mapHandle.current
  if (!handle) return
  const at = toLngLat(map.projection, door.position)
  // The floor plan's zoom is far closer than the land is drawn: as close as walking out goes.
  const region = areaAt(map.areas, map.projection, door.position)
  const regionZoom = region && areaZoomHandle.current?.(region)
  const zoom = regionZoom === undefined ? handle.getZoom() : Math.min(handle.getZoom(), regionZoom + OUTSIDE_STEPS)
  handle.jumpTo({ center: [at.lng, at.lat], zoom })
}
