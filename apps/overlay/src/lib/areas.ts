// A map's play areas (`GameMap.areas`): separate places laid out side by side on one image,
// such as Grounded 2's park and the Abyss, or The Long Dark's regions and the floor plans of
// their buildings, which name their region as `parent`. The Long Dark's regions make one
// island between them: each has the `outline` of its part.

import type { MapArea, Pin } from './game'
import type { Axis, Projection, WorldBounds } from './projection'
import type { LocalPlayer, Vec3 } from './protocol'

type At = Pick<Vec3, Axis>
type Axes = Pick<Projection, 'east' | 'north'>

const inBounds = (a: WorldBounds, east: number, north: number) => east >= a.minEast && east <= a.maxEast && north >= a.minNorth && north <= a.maxNorth
const holds = (a: MapArea, east: number, north: number) => inBounds(a, east, north) && (!a.outline || inside(a.outline, east, north))
const extent = (a: MapArea) => (a.maxEast - a.minEast) * (a.maxNorth - a.minNorth)

/** What's asked of a map's areas with every snapshot, worked out once: The Long Dark has 160. */
interface AreaIndex {
  /** The first area of each name. */
  byName: ReadonlyMap<string, MapArea>
  /** The smallest first; those of one size in the map's order. */
  bySize: readonly MapArea[]
  regions: readonly MapArea[]
  interiors: readonly MapArea[]
}

/** Each list's index, for as long as the list is: a map's areas never change. */
const indexes = new WeakMap<readonly MapArea[], AreaIndex>()

function indexOf(areas: readonly MapArea[]): AreaIndex {
  let index = indexes.get(areas)
  if (!index) {
    const byName = new Map<string, MapArea>()
    for (const area of areas) if (!byName.has(area.name)) byName.set(area.name, area)
    const within = (a: MapArea) => a.parent !== undefined && byName.has(a.parent)
    index = { byName, bySize: areas.toSorted((a, b) => extent(a) - extent(b)), regions: areas.filter((a) => !within(a)), interiors: areas.filter(within) }
    indexes.set(areas, index)
  }
  return index
}

const NONE: readonly MapArea[] = []

/** The area a spot is in: the smallest that holds it, so a floor plan drawn inside its region's
 * rectangle still counts as the building. */
export function areaAt(areas: readonly MapArea[] | undefined, p: Axes, at: At): MapArea | undefined {
  if (!areas?.length) return undefined
  const [east, north] = [at[p.east], at[p.north]]
  return indexOf(areas).bySize.find((area) => holds(area, east, north))
}

/** The area a player is in: the part of the world the game has them in, as neighbours of an
 * island can overlap, else the one their spot is in. */
export function areaOf(areas: readonly MapArea[] | undefined, p: Axes, player: Pick<LocalPlayer, 'position' | 'scene'>): MapArea | undefined {
  const own = player.scene ? areas?.find((a) => a.scene === player.scene) : undefined
  return own ?? areaAt(areas, p, player.position)
}

/** The area a map shows: its middle's (see `areaNear`), or the player's own while that's within
 * `near` of them. */
export function areaShown(areas: readonly MapArea[] | undefined, p: Axes, middle: At, player: Pick<LocalPlayer, 'position' | 'scene'> | null | undefined, near: number): MapArea | undefined {
  const at = player?.position
  const there = at && Math.hypot(at[p.east] - middle[p.east], at[p.north] - middle[p.north]) <= near ? areaOf(areas, p, player) : undefined
  return there ?? areaNear(areas, p, middle)
}

/** Whether a spot is on a floor plan: drawn away from the land it belongs to, so a view of the
 * land has nothing there. For asking about many spots of one map. */
export function onFloorPlan(areas: readonly MapArea[] | undefined, p: Axes): (at: At) => boolean {
  const plans = interiors(areas)
  if (!plans.length) return () => false
  const all: WorldBounds = {
    minEast: Math.min(...plans.map((a) => a.minEast)),
    maxEast: Math.max(...plans.map((a) => a.maxEast)),
    minNorth: Math.min(...plans.map((a) => a.minNorth)),
    maxNorth: Math.max(...plans.map((a) => a.maxNorth)),
  }
  return (at) => inBounds(all, at[p.east], at[p.north]) && plans.some((a) => holds(a, at[p.east], at[p.north]))
}

/** The area a box of the world (game axes, `[x, y, z]`) is in, by its middle: where a place of
 * the 3D view is on the map. */
export function areaOfBox(areas: readonly MapArea[] | undefined, p: Axes, min: readonly number[], max: readonly number[]): MapArea | undefined {
  const [x, y, z] = [0, 1, 2].map((i) => (min[i] + max[i]) / 2)
  return areaAt(areas, p, { x, y, z })
}

/** Whether (east, north) is inside a polygon, by the even-odd rule. */
function inside(polygon: readonly [number, number][], east: number, north: number): boolean {
  let hit = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [x0, y0] = polygon[i]
    const [x1, y1] = polygon[j]
    if (y0 > north !== y1 > north && east < x0 + ((north - y0) * (x1 - x0)) / (y1 - y0)) hit = !hit
  }
  return hit
}

/** How far (east, north) is from an area's edge, outside it. */
function distanceTo(area: MapArea, east: number, north: number): number {
  const outline = area.outline
  if (!outline) return Math.hypot(Math.max(area.minEast - east, 0, east - area.maxEast), Math.max(area.minNorth - north, 0, north - area.maxNorth))
  let least = Infinity
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [ax, ay] = outline[j]
    const [dx, dy] = [outline[i][0] - ax, outline[i][1] - ay]
    const t = Math.max(0, Math.min(1, ((east - ax) * dx + (north - ay) * dy) / (dx * dx + dy * dy || 1)))
    least = Math.min(least, Math.hypot(ax + t * dx - east, ay + t * dy - north))
  }
  return least
}

/** The area a spot of the map shows: the one it's in, else the one whose edge is nearest. */
export function areaNear(areas: readonly MapArea[] | undefined, p: Axes, at: At): MapArea | undefined {
  const there = areaAt(areas, p, at)
  if (there) return there
  const [east, north] = [at[p.east], at[p.north]]
  let best: MapArea | undefined
  let least = Infinity
  for (const area of areas ?? []) {
    const far = distanceTo(area, east, north)
    if (far < least) [best, least] = [area, far]
  }
  return best
}

/** Where an area's name goes: the middle of its outline, else of its bounds. */
export function areaMiddle(area: MapArea): [number, number] {
  const outline = area.outline
  if (outline && outline.length > 2) {
    // The centroid of the polygon: its area-weighted middle.
    let [sum, east, north] = [0, 0, 0]
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const [x0, y0] = outline[j]
      const [x1, y1] = outline[i]
      const cross = x0 * y1 - x1 * y0
      sum += cross
      east += (x0 + x1) * cross
      north += (y0 + y1) * cross
    }
    if (sum !== 0) return [east / (3 * sum), north / (3 * sum)]
  }
  return [(area.minEast + area.maxEast) / 2, (area.minNorth + area.maxNorth) / 2]
}

/** The regions that make one island (those with an outline): together, what the map first
 * shows and what fitting a region shows. */
export const islandOf = (areas: readonly MapArea[] | undefined): MapArea[] => regions(areas).filter((a) => a.outline)

/** What the map shows of `area` when it's fitted to it: the whole island for one of its
 * regions, else the area itself. */
export function fittedArea(areas: readonly MapArea[] | undefined, area: MapArea | undefined): WorldBounds | undefined {
  const island = islandOf(areas)
  if (!area || area.parent || !area.outline || island.length < 2) return area
  return {
    minEast: Math.min(...island.map((a) => a.minEast)),
    maxEast: Math.max(...island.map((a) => a.maxEast)),
    minNorth: Math.min(...island.map((a) => a.minNorth)),
    maxNorth: Math.max(...island.map((a) => a.maxNorth)),
  }
}

/** The area named `name`. */
export const areaNamed = (areas: readonly MapArea[] | undefined, name: string | undefined) => (name === undefined || !areas ? undefined : indexOf(areas).byName.get(name))

/** The areas that aren't inside another (regions), in the map's order. */
export const regions = (areas: readonly MapArea[] | undefined): readonly MapArea[] => (areas ? indexOf(areas).regions : NONE)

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
export const interiors = (areas: readonly MapArea[] | undefined): readonly MapArea[] => (areas ? indexOf(areas).interiors : NONE)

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
