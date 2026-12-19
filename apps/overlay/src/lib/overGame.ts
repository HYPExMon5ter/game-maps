// Which layers are drawn over the game (see `ui/OverGame`), deciding whether the HUD
// window covers the game's screen.

import { useGameSetting, useSettings } from '../settings/store'
import { useStoreWhile } from '../state/live'
import { useStore } from '../state/store'
import { useEffect, useState } from 'react'
import { hasNearbyHostile, nearbyHostiles } from './danger'
import { moversCount } from './movers'
import type { CameraView, Vec3, WorldSnapshot } from './protocol'
import { hasSyncNotice, useSyncStore } from './sync/sync'
import { labelSide, projectToScreen } from './waypoint'

/** How far in from the screen edge danger chevrons and ping arrows sit (CSS pixels). */
export const DANGER_EDGE = 26
export const PING_EDGE = 56
/** How close to the mini-map a marker counts as in the way (CSS pixels). */
const OBSCURE_PAD = 36
/** How long the mini-map stays hidden after the last marker left it. */
const OBSCURE_HOLD_MS = 1500
/** How long the player's location can drop out before they count as out of the world. */
const WORLD_HOLD_MS = 4000

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/** Whether `p` is on `rect` or within `pad` of it. */
export function pointNear(p: { x: number; y: number } | null, rect: Rect, pad: number): boolean {
  return !!p && p.x >= rect.left - pad && p.x <= rect.left + rect.width + pad && p.y >= rect.top - pad && p.y <= rect.top + rect.height + pad
}

/** A screen point for `p`, from the camera when there is one, else the player's facing. */
export function screenPoint(snapshot: WorldSnapshot, p: Vec3, margin: number, side = margin) {
  const local = snapshot.local
  if (!local) return null
  const camera: CameraView | null =
    local.camera ??
    (local.forward
      ? // No camera from the agent: look along the player's facing, from about eye height.
        { position: { ...local.position, y: local.position.y + 1.6 }, forward: local.forward, up: { x: 0, y: 1, z: 0 }, fov_y: 60, aspect: window.innerWidth / window.innerHeight }
      : null)
  return camera ? projectToScreen(camera, p, window.innerWidth, window.innerHeight, margin, side) : null
}

/**
 * Whether a danger marker or ping is drawn on or next to `rect` (the mini-map). True at
 * once, and for a moment after the last one leaves, so it doesn't flicker in a fight.
 */
export function useObscured(rect: Rect, enabled: boolean): boolean {
  const gameId = useStore((s) => s.game?.id)
  const dangerOn = useGameSetting(gameId, 'dangerAlert')
  const dangerMeters = useGameSetting(gameId, 'dangerMeters')
  const pingsOn = useGameSetting(gameId, 'pingsInGame')
  const pings = useSyncStore((s) => s.pings)
  const near = useStoreWhile(enabled, (s) => {
    const snapshot = s.snapshot
    if (!enabled || !snapshot?.local) return false
    if (dangerOn) {
      for (const t of nearbyHostiles(snapshot, dangerMeters * (s.game?.unitsPerMeter ?? 1))) {
        if (pointNear(screenPoint(snapshot, t.creature.position, DANGER_EDGE), rect, OBSCURE_PAD)) return true
      }
    }
    if (pingsOn) {
      for (const p of pings) {
        if (pointNear(screenPoint(snapshot, p.position, PING_EDGE, labelSide(PING_EDGE)), rect, OBSCURE_PAD)) return true
      }
    }
    return false
  })
  return useHeld(near, OBSCURE_HOLD_MS)
}

/** `value`, staying true for `ms` after it turns false. */
function useHeld(value: boolean, ms: number): boolean {
  const [held, setHeld] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setHeld(value), value ? 0 : ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return value || held
}

/** What's drawn over the game right now. */
export interface OverGame {
  /** In a world (not at a menu) and alive, so the mini-map and compass have something to show. */
  playing: boolean
  waypoint: boolean
  pings: boolean
  danger: boolean
  /** A friend's track request or a playing-together notice. */
  notice: boolean
  /** Other players or companions to mark over the game. */
  friends: boolean
  /**
   * Whether the HUD window should cover the game's screen. Set by what could be drawn,
   * not what is: moving and resizing the window as enemies come and go makes it flash.
   */
  cover: boolean
  /** Whether something is drawn that moves with the game's camera. */
  following: boolean
}

/** Which over-the-game layers have something to show (decides the HUD window's size). */
export function useOverGame(): OverGame {
  const gameId = useStore((s) => s.game?.id)
  const tracking = useStore((s) => s.tracked !== null)
  const waypointOn = useSettings((s) => s.ui.hud.waypoint)
  const pingsOn = useGameSetting(gameId, 'pingsInGame')
  const hasPings = useSyncStore((s) => s.pings.length > 0)
  const inSession = useSyncStore((s) => s.session !== null)
  const notice = useSyncStore(hasSyncNotice)
  const friendsOn = useGameSetting(gameId, 'friendMarkers')
  const friends = useStore((s) => friendsOn && moversCount(s.snapshot) > 0)
  const dangerOn = useGameSetting(gameId, 'dangerAlert')
  const dangerMeters = useGameSetting(gameId, 'dangerMeters')
  const danger = useStore((s) => dangerOn && hasNearbyHostile(s.snapshot, dangerMeters * (s.game?.unitsPerMeter ?? 1)))
  // Dead, the game shows its own screens (The Long Dark's death journal) and the map has
  // nothing to steer by: gone at once, as the game says so, not after a dropout's hold.
  const alive = useStore((s) => !s.snapshot?.dying)
  const playing = useHeld(useStore((s) => !!s.snapshot?.local), WORLD_HOLD_MS) && alive
  const waypoint = tracking && waypointOn && playing
  const pings = hasPings && pingsOn
  return {
    playing,
    waypoint,
    pings,
    danger,
    notice,
    friends,
    cover: waypoint || dangerOn || inSession || hasPings || friends || notice,
    following: waypoint || pings || danger || friends,
  }
}

