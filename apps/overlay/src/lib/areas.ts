// A map's play areas (`GameMap.areas`): separate places laid out side by side on one image,
// such as Grounded 2's park and the Abyss, or The Long Dark's regions and the floor plans of
// their buildings, which name their region as `parent`.

import type { MapArea, Pin } from './game'
import type { Axis, Projection } from './projection'
import type { Vec3 } from './protocol'

type At = Pick<Vec3, Axis>
type Axes = Pick<Projection, 'east' | 'north'>

const holds = (a: MapArea, east: number, north: number) => east >= a.minEast && east <= a.maxEast && north >= a.minNorth && north <= a.maxNorth
const extent = (a: MapArea) => (a.maxEast - a.minEast) * (a.maxNorth - a.minNorth)

/** The area a spot is in: the smallest that holds it, so a floor plan drawn inside its region's
 * rectangle still counts as the building. */
export function areaAt(areas: readonly MapArea[] | undefined, p: Axes, at: At): MapArea | undefined {
  let best: MapArea | undefined
  for (const area of areas ?? []) {
    if (holds(area, at[p.east], at[p.north]) && (!best || extent(area) < extent(best))) best = area
  }
  return best
}

/** The area a spot of the map shows: the one it's in, else the one whose edge is nearest. */
export function areaNear(areas: readonly MapArea[] | undefined, p: Axes, at: At): MapArea | undefined {
  const inside = areaAt(areas, p, at)
  if (inside) return inside
  const [east, north] = [at[p.east], at[p.north]]
  let best: MapArea | undefined
  let least = Infinity
  for (const area of areas ?? []) {
    const far = Math.hypot(Math.max(area.minEast - east, 0, east - area.maxEast), Math.max(area.minNorth - north, 0, north - area.maxNorth))
    if (far < least) [best, least] = [area, far]
  }
  return best
}

/** The area named `name`. */
export const areaNamed = (areas: readonly MapArea[] | undefined, name: string | undefined) => (name === undefined ? undefined : areas?.find((a) => a.name === name))

/** The areas that aren't inside another (regions), in the map's order. */
export const regions = (areas: readonly MapArea[] | undefined): MapArea[] => (areas ?? []).filter((a) => !areaNamed(areas, a.parent))

/** The areas directly inside `area`, by name. */
export function areasInside(areas: readonly MapArea[] | undefined, area: MapArea): MapArea[] {
  return (areas ?? []).filter((a) => a.parent === area.name).sort((a, b) => a.name.localeCompare(b.name))
}

/** From the region down to `area`: what a breadcrumb shows. */
export function areaTrail(areas: readonly MapArea[] | undefined, area: MapArea | undefined): MapArea[] {
  const trail: MapArea[] = []
  // A parent that names itself, or a loop, ends it.
  for (let at = area; at && !trail.includes(at); at = areaNamed(areas, at.parent)) trail.unshift(at)
  return trail
}

/** The region `area` is in, or `area` itself when it is one. */
export const regionOf = (areas: readonly MapArea[] | undefined, area: MapArea | undefined): MapArea | undefined => areaTrail(areas, area)[0]

/** The areas inside others (the floor plans of buildings, caves and mines). */
export const interiors = (areas: readonly MapArea[] | undefined): MapArea[] => (areas ?? []).filter((a) => areaNamed(areas, a.parent))

/** Whether some of the map's areas are inside others. */
export const hasInteriors = (areas: readonly MapArea[] | undefined) => interiors(areas).length > 0

/** Whether two spots are in different areas, where distances between them say nothing. A
 * spot outside all of them could be either's. */
export function apart(areas: readonly MapArea[] | undefined, p: Axes, a: At, b: At): boolean {
  if (!areas?.length) return false
  const [one, other] = [areaAt(areas, p, a), areaAt(areas, p, b)]
  return !!one && !!other && one !== other
}

/**
 * Where a pin that leads somewhere (`Pin.link`) takes the player, named as the pin card
 * says it: the area the other end is in when that's another, or else the other end itself.
 */
export function linkedArea(areas: readonly MapArea[] | undefined, p: Axes, from: Pin, to: Pin): MapArea | undefined {
  const there = areaAt(areas, p, to.position)
  return there && there !== areaAt(areas, p, from.position) ? there : undefined
}

/**
 * Whether the map goes along when the player moves from the area `left` into another one (a
 * building, the next region): when it follows them, or was showing the area they left. Not
 * when it was moved to another area on purpose, nor when it shows where they arrived already.
 */
export function followsIntoArea(following: boolean, shown: MapArea | undefined, left: MapArea | undefined, arrived: MapArea): boolean {
  if (shown === arrived) return false
  return following || (left !== undefined && shown === left)
}
