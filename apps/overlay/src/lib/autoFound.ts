// Marks collectibles found when the player passes them (categories with `autoFound`).

import type { Category, Pin } from './game'
import type { LocalPlayer } from './protocol'
import type { Projection } from './projection'

/** How close (in meters) the player has to come, across the ground and vertically. */
export const AUTO_FOUND_RADIUS = 2.5
export const AUTO_FOUND_HEIGHT = 3

/**
 * Everything `pinsReached` goes by, as it was last asked, to tell when asking again can't
 * give another answer: snapshots arrive many times a second, most of them with the player
 * where they were. `found` and `world` are what the caller reads the found pins and their
 * world from. Any step counts, however small: a pin can be edged into range.
 */
export class ReachInputs {
  #x = NaN
  #y = NaN
  #z = NaN
  #layer: unknown
  #pins: unknown
  #categories: unknown
  #found: unknown
  #world: unknown
  #projection: unknown

  /** Whether these differ from the last ones, which they then become. */
  changed(pins: Pin[], categories: Category[], found: unknown, world: unknown, local: LocalPlayer, projection: Projection): boolean {
    const { x, y, z } = local.position
    if (
      x === this.#x &&
      y === this.#y &&
      z === this.#z &&
      local.layer === this.#layer &&
      pins === this.#pins &&
      categories === this.#categories &&
      found === this.#found &&
      world === this.#world &&
      projection === this.#projection
    ) {
      return false
    }
    this.#x = x
    this.#y = y
    this.#z = z
    this.#layer = local.layer
    this.#pins = pins
    this.#categories = categories
    this.#found = found
    this.#world = world
    this.#projection = projection
    return true
  }
}

/** The pins that can be marked found by passing them, of the lists last asked about. */
let passable: { pins: Pin[]; categories: Category[]; of: Pin[] } | null = null

/**
 * The game's pins in auto-found categories: a few of a map's thousands, and the same until
 * the pins or the categories change, so a moving player's every snapshot doesn't go through
 * them all.
 */
function passablePins(pins: Pin[], categories: Category[]): Pin[] {
  if (passable?.pins !== pins || passable.categories !== categories) {
    const auto = new Set(categories.filter((c) => c.autoFound).map((c) => c.id))
    passable = { pins, categories, of: pins.filter((pin) => auto.has(pin.category) && !pin.custom) }
  }
  return passable.of
}

/** Pins in auto-found categories, not yet found, that the player is standing at. */
export function pinsReached(
  pins: Pin[],
  categories: Category[],
  found: ReadonlySet<string>,
  local: LocalPlayer,
  projection: Projection,
  unitsPerMeter: number,
): Pin[] {
  const radius = AUTO_FOUND_RADIUS * unitsPerMeter
  const height = AUTO_FOUND_HEIGHT * unitsPerMeter
  const { east, north, up } = projection
  const p = local.position
  const layer = local.layer === 'caves' ? 'caves' : 'surface'
  return passablePins(pins, categories).filter((pin) => {
    // Where it is first: that alone rules out nearly all of them.
    const q = pin.position
    const de = q[east] - p[east]
    const dn = q[north] - p[north]
    return de * de + dn * dn <= radius * radius && Math.abs(q[up] - p[up]) <= height && (pin.layer ?? 'surface') === layer && !found.has(pin.id)
  })
}
