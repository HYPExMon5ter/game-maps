// What the app asks of the game's own waypoint, which mirrors what the player tracks: set it
// to the tracked target, clear only one the app set, and never touch a waypoint in another
// world than the one it was set in.

import type { Vec3 } from './protocol'

/** The game's waypoint the app set, and the world it set it in. */
export interface MirrorState {
  world: string | null
  set: Vec3 | null
}

export interface MirrorInput {
  /** The mirror setting is on. */
  enabled: boolean
  /** The game's world as the agent reports it, when the shown world is that world and the
   * player is in it; null otherwise (menus, loading, another world on the map). */
  world: string | null
  /** Where the tracked target is now, if anything is tracked and has a position. */
  target: Vec3 | undefined
  /** The tracked target is the game's own waypoint (its live marker): leave it be. */
  targetIsGameWaypoint: boolean
}

/** What to send: a position to set, `null` to clear, `undefined` for nothing. */
export type MirrorAction = Vec3 | null | undefined

/** How far a target must move for the waypoint to follow, in world units. */
const MOVED = 1

const near = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < MOVED

/**
 * The action for `input`, and the state once it has gone through. Apply the state only
 * when the action succeeded (or there was none).
 */
export function mirrorWaypoint(state: MirrorState, input: MirrorInput): { action: MirrorAction; next: MirrorState } {
  // A waypoint set in another world is that world's: forget it, without clearing.
  const current: MirrorState = input.world !== null && state.world !== input.world ? { world: input.world, set: null } : state
  if (input.world === null) return { action: undefined, next: current }
  if (input.targetIsGameWaypoint) return { action: undefined, next: current }
  const want = input.enabled ? input.target : undefined
  if (want) {
    if (current.set && near(current.set, want)) return { action: undefined, next: current }
    return { action: want, next: { world: input.world, set: want } }
  }
  if (current.set) return { action: null, next: { world: input.world, set: null } }
  return { action: undefined, next: current }
}
