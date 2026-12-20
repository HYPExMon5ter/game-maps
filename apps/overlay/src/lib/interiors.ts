// What's inside a building or cave whose floor plan the map has (The Long Dark's interiors):
// its plan's area, and the pins on it.
//
// Found through what the map's data keeps when its layout changes, never by how near things
// are: a building's pin links (`Pin.link`) to the exit inside it; the exit's id names the scene
// it's in (`<category>:<scene>:<slug>@<x>,<z>`, see tools/pins/tld.py), and so do the ids of the
// other pins there; the plan is the area with a `parent` (its region) that holds the exit, as the
// atlas lays out both together. A pin without a link finds a plan with its own name in its region.

import { areaAt, areaNamed, interiors, regionOf } from './areas'
import type { MapArea, Pin } from './game'
import { pinById } from './lookup'
import type { Axis, Projection } from './projection'
import type { Vec3 } from './protocol'

type Axes = Pick<Projection, 'east' | 'north'>

/** The scene a pin's id names (`exit:AshCabinD:…` → `AshCabinD`), if it names one. */
export function sceneOf(id: string): string | null {
  const parts = id.split(':')
  return parts.length >= 3 && parts[1] ? parts[1] : null
}

const NONE: readonly Pin[] = []
/** Each pin list's pins by the scene their ids name, worked out once per list: reading every id
 * of a map's thousands of pins took a few milliseconds a building. */
const scenes = new WeakMap<readonly Pin[], Map<string, Pin[]>>()

/** The pins of `pins` whose ids name `scene`, in their order. */
function pinsOfScene(pins: readonly Pin[], scene: string): readonly Pin[] {
  let by = scenes.get(pins)
  if (!by) {
    by = new Map()
    for (const pin of pins) {
      const of = sceneOf(pin.id)
      if (of === null) continue
      const list = by.get(of)
      if (list) list.push(pin)
      else by.set(of, [pin])
    }
    scenes.set(pins, by)
  }
  return by.get(scene) ?? NONE
}

/** A building or cave's floor plan, and what's on it. */
export interface Interior {
  area: MapArea
  /** The pins inside it, the ways out of it left out. */
  pins: Pin[]
}

const holds = (area: MapArea, p: Axes, pin: Pin) => {
  const at = pin.position as Record<Axis, number>
  return at[p.east] >= area.minEast && at[p.east] <= area.maxEast && at[p.north] >= area.minNorth && at[p.north] <= area.maxNorth
}

/** The floor plan `pin` (a building, a cave...) leads into, if the map has one. */
export function interiorOf(pin: Pin, pins: readonly Pin[], areas: readonly MapArea[] | undefined, p: Axes): Interior | null {
  if (!areas?.length) return null
  const to = pin.link ? pinById(pins, pin.link) : undefined
  let area: MapArea | undefined
  let inside: Pin[] = []
  if (to) {
    const there = areaAt(areas, p, to.position)
    // Only a plan: a link to another region's door isn't into a building.
    if (!there?.parent || !areaNamed(areas, there.parent) || there === areaAt(areas, p, pin.position)) return null
    area = there
    const scene = sceneOf(to.id)
    inside = scene ? pinsOfScene(pins, scene).filter((x) => !x.custom) : []
  } else {
    const region = regionOf(areas, areaAt(areas, p, pin.position))
    area = areas.find((a) => a.name === pin.name && a.parent !== undefined && a.parent === region?.name)
    if (!area) return null
  }
  // Ids without a scene: what lies on the plan.
  if (!inside.length) inside = pins.filter((x) => !x.custom && holds(area, p, x))
  // The ways out (exits, doors) link elsewhere: they aren't what's inside.
  return { area, pins: inside.filter((x) => !x.link && x.id !== pin.id) }
}

/**
 * The door on the land into the building or cave of `scene`: a pin linking to one in it, from
 * a scene not in `apart` (the other places lying apart from the land, whose ways in aren't on
 * it). One floor plan can serve several houses: the door nearest `near`, else the first.
 */
export function doorOutside(scene: string, pins: readonly Pin[], apart: ReadonlySet<string>, near: Vec3 | null, p: Axes): Pin | undefined {
  const inside = new Set(pinsOfScene(pins, scene).map((x) => x.id))
  const doors = pins.filter((x) => {
    if (!x.link || !inside.has(x.link)) return false
    const from = sceneOf(x.id)
    return from !== null && from !== scene && !apart.has(from)
  })
  return nearestDoor(doors, near, p)
}

/**
 * The doors on the land into the floor plan `plan`: pins linking to one on it, lying on no
 * plan themselves (a cave's other way in, from a mine, isn't on the land).
 */
export function doorsInto(plan: MapArea, pins: readonly Pin[], areas: readonly MapArea[] | undefined, p: Axes): Pin[] {
  const plans = interiors(areas)
  const inside = new Set(pins.filter((x) => holds(plan, p, x)).map((x) => x.id))
  return pins.filter((x) => !!x.link && inside.has(x.link) && !plans.some((a) => holds(a, p, x)))
}

/** Of `doors`, the one nearest `near` (where the player last was on the land), else the first. */
export function nearestDoor(doors: readonly Pin[], near: Vec3 | null, p: Axes): Pin | undefined {
  if (!near) return doors[0]
  const far = (x: Pin) => Math.hypot(x.position[p.east] - near[p.east], x.position[p.north] - near[p.north])
  return doors.reduce<Pin | undefined>((best, x) => (!best || far(x) < far(best) ? x : best), undefined)
}

/** Pins by what they are, for a list: each name once, with how many there are. */
export function tally(pins: readonly Pin[], name: (pin: Pin) => string): { name: string; count: number; first: Pin }[] {
  const by = new Map<string, { name: string; count: number; first: Pin }>()
  for (const pin of pins) {
    const n = name(pin)
    const row = by.get(n)
    if (row) row.count++
    else by.set(n, { name: n, count: 1, first: pin })
  }
  return [...by.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}
