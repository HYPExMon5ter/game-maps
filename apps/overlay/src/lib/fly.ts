// Flying the 3D views like a drone: how keys and sticks become a speed, how that speed eases in
// and out, and which way the camera's own forward, right and up are. Nothing here knows a view:
// each turns these into its own camera (see `map/fly.ts`).

/** Where to go, each -1..1 of full speed: along the view, to its right, and straight up. */
export interface Thrust {
  forward: number
  right: number
  up: number
}

export const NO_THRUST: Thrust = { forward: 0, right: 0, up: 0 }

/** A way to go in the world, in the view's units. */
export interface Offset {
  east: number
  north: number
  up: number
}

/** Seconds in which most of the way to a new speed is made: going faster, and slowing down. */
const SPEED_UP = 0.18
const SLOW_DOWN = 0.22
/** Below this share of full speed it has stopped. */
const STOPPED = 0.002
/** Times as fast with Shift. */
const BOOST = 4
/** Heights above the ground gone in a second at full speed: as fast close to a leaf as above
 * the whole map, to the eye. */
const HEIGHTS_PER_SECOND = 1.1

/** Degrees the view turns for a pixel the mouse moves while looking. */
export const LOOK_PER_PIXEL = 0.2

/** What each key does, by where it is on the keyboard (`KeyboardEvent.code`), whatever its letter. */
const KEYS: Record<string, Partial<Thrust> | 'boost'> = {
  KeyW: { forward: 1 },
  KeyS: { forward: -1 },
  KeyD: { right: 1 },
  KeyA: { right: -1 },
  Space: { up: 1 },
  KeyE: { up: 1 },
  KeyQ: { up: -1 },
  ControlLeft: { up: -1 },
  ControlRight: { up: -1 },
  ShiftLeft: 'boost',
  ShiftRight: 'boost',
}

/** Whether a key is one of the flying keys. */
export const isFlyKey = (code: string): boolean => code in KEYS

const AXES = ['forward', 'right', 'up'] as const

/**
 * Where the keys held down (`KeyboardEvent.code`) and a controller's push (each -1..1) say to go,
 * in shares of full speed. Two ways at once go no faster than one, Shift goes faster.
 */
export function thrustOf(held: Iterable<string>, push: Thrust = NO_THRUST): Thrust {
  const sum = { ...push }
  let boost = false
  for (const code of new Set(held)) {
    const key = KEYS[code]
    if (key === 'boost') boost = true
    else if (key) for (const axis of AXES) sum[axis] += key[axis] ?? 0
  }
  for (const axis of AXES) sum[axis] = Math.max(-1, Math.min(1, sum[axis]))
  const length = Math.hypot(sum.forward, sum.right, sum.up)
  const scale = (length > 1 ? 1 / length : 1) * (boost ? BOOST : 1)
  return { forward: sum.forward * scale, right: sum.right * scale, up: sum.up * scale }
}

export const isStill = (t: Thrust): boolean => t.forward === 0 && t.right === 0 && t.up === 0

/** Full speed in the view's units a second, `height` above what's under the camera. `least`:
 * the height it counts as at least, so that it never stops right above the ground. */
export function flySpeed(height: number, least: number): number {
  return Math.max(height, least) * HEIGHTS_PER_SECOND
}

/**
 * The speed of a flight, which follows what's asked of it smoothly: it eases in and out the
 * same whether frames come 30 or 240 times a second.
 */
export class Flight {
  #speed = { ...NO_THRUST }

  /** Whether it's still going. */
  get moving(): boolean {
    return !isStill(this.#speed)
  }

  /** Goes on for `ms` towards `thrust`. Says how far it went along each axis, in seconds at
   * full speed. */
  step(thrust: Thrust, ms: number): Thrust {
    const s = Math.max(0, ms) / 1000
    const gone = { ...NO_THRUST }
    for (const axis of AXES) {
      const from = this.#speed[axis]
      const to = thrust[axis]
      const ease = Math.abs(to) > Math.abs(from) && Math.sign(to) !== -Math.sign(from) ? SPEED_UP : SLOW_DOWN
      // The speed comes closer to what's asked by the same share each second, and the way gone
      // is all of it on the way (the integral), so that steps add up the same however long.
      const left = Math.exp(-s / ease)
      const speed = to + (from - to) * left
      gone[axis] = to * s + (from - to) * ease * (1 - left)
      this.#speed[axis] = to === 0 && Math.abs(speed) < STOPPED ? 0 : speed
    }
    return gone
  }

  /** Stops at once. */
  stop() {
    this.#speed = { ...NO_THRUST }
  }
}

const RADIANS = Math.PI / 180

/**
 * Which way the camera looks: `bearing` in degrees clockwise from north, `pitch` in degrees from
 * straight down (90 is the horizon), as MapLibre has them.
 */
export function viewDirection(bearing: number, pitch: number): Offset {
  const b = bearing * RADIANS
  const p = pitch * RADIANS
  return { east: Math.sin(b) * Math.sin(p), north: Math.cos(b) * Math.sin(p), up: -Math.cos(p) }
}

/** The bearing and pitch a camera has that looks along `d`. Straight up or down, north. */
export function bearingPitch(d: Offset): { bearing: number; pitch: number } {
  const length = Math.hypot(d.east, d.north, d.up) || 1
  const pitch = Math.acos(Math.max(-1, Math.min(1, -d.up / length))) / RADIANS
  const bearing = d.east || d.north ? Math.atan2(d.east, d.north) / RADIANS : 0
  return { bearing, pitch }
}

/** Where a way along the view goes in the world: forward where the camera looks (down or up
 * too), right level with the ground, and up straight up. */
export function alongView(bearing: number, pitch: number, by: Thrust): Offset {
  const forward = viewDirection(bearing, pitch)
  const b = bearing * RADIANS
  return {
    east: forward.east * by.forward + Math.cos(b) * by.right,
    north: forward.north * by.forward - Math.sin(b) * by.right,
    up: forward.up * by.forward + by.up,
  }
}

/** The bearing and pitch after looking around, the pitch kept within `least`..`most`. */
export function lookedAround(bearing: number, pitch: number, turn: number, tilt: number, least: number, most: number): { bearing: number; pitch: number } {
  return { bearing: (((bearing + turn + 180) % 360) + 360) % 360 - 180, pitch: Math.max(least, Math.min(most, pitch + tilt)) }
}

/**
 * Moves a position by `by`, except further out of the box `min`..`max` than it already is: it
 * can always come back, or move along an edge.
 */
export function keepInside(at: number[], by: number[], min: number[], max: number[]): number[] {
  return at.map((v, i) => {
    const to = v + by[i]
    if (by[i] > 0 && to > max[i]) return Math.max(v, max[i])
    if (by[i] < 0 && to < min[i]) return Math.min(v, min[i])
    return to
  })
}
