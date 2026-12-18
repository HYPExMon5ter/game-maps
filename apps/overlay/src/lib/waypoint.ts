// Projects a world position onto the game's screen using the game camera, for
// waypoints drawn over the game.

import type { CameraView, Vec3 } from './protocol'
import { isTv } from './screen'

export interface ScreenPoint {
  /** CSS pixels from the screen's top-left. */
  x: number
  y: number
  /** Inside the screen (minus `margin`) and in front of the camera. */
  onScreen: boolean
  /** Direction from the screen center towards the target, degrees clockwise from up. */
  angle: number
}

/** How far in from the screen's edge the tracked target's marker stays (CSS pixels). */
export const EDGE = 48
/** How much of the screen's height at the bottom is kept clear: games put their hotbar and
 * health there, under which a marker would hide what matters most. */
const GAME_HUD_BAND = 0.15
/** The same at the top, where games put a boss's health and their compass. */
const GAME_TOP_BAND = 0.12
/** Half of the widest label on a television, where the text is large, and some air. */
const TV_LABEL_SIDE = 124

/** How far in from the sides a marker with a label stays, so a television shows all of it. */
export const labelSide = (edge: number): number => (isTv() ? TV_LABEL_SIDE : edge)

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x })
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a.x, a.y, a.z) || 1
  return { x: a.x / l, y: a.y / l, z: a.z / l }
}

/**
 * Screen position (CSS pixels) of `p`, wherever it falls, or null when it's behind
 * the camera. For drawing shapes in the world, which may reach past the screen edges.
 */
export function projectPoint(camera: CameraView, p: Vec3, width: number, height: number): { x: number; y: number } | null {
  const forward = norm(camera.forward)
  const up = norm(camera.up)
  const right = norm(cross(up, forward))
  const d = sub(p, camera.position)
  const cz = dot(d, forward)
  if (cz <= 0.05) return null
  const tanY = Math.tan((camera.fov_y * Math.PI) / 360)
  const tanX = tanY * (camera.aspect || width / height)
  return { x: width / 2 + (dot(d, right) / (cz * tanX)) * (width / 2), y: height / 2 - (dot(d, up) / (cz * tanY)) * (height / 2) }
}

/**
 * Screen position of `target` for a `width` x `height` screen (Unity cameras: +Y up,
 * +Z forward). Targets off screen or behind the camera are pinned to the screen edge,
 * `margin` pixels in (`side` at the left and right), in their direction. At the bottom and the
 * top they stay clear of the game's own HUD (`GAME_HUD_BAND`, `GAME_TOP_BAND`), and what's
 * behind it counts as off screen.
 */
export function projectToScreen(camera: CameraView, target: Vec3, width: number, height: number, margin = EDGE, side = margin): ScreenPoint {
  const forward = norm(camera.forward)
  const up = norm(camera.up)
  const right = norm(cross(up, forward))
  const d = sub(target, camera.position)
  const cx = dot(d, right)
  const cy = dot(d, up)
  const cz = dot(d, forward)

  const tanY = Math.tan((camera.fov_y * Math.PI) / 360)
  const tanX = tanY * (camera.aspect || width / height)
  const halfW = width / 2
  const halfH = height / 2
  const bottom = Math.max(margin, height * GAME_HUD_BAND)
  const top = Math.max(margin, height * GAME_TOP_BAND)
  const angle = (Math.atan2(cx, cy) * 180) / Math.PI

  if (cz > 0.01) {
    const x = halfW + (cx / (cz * tanX)) * halfW
    const y = halfH - (cy / (cz * tanY)) * halfH
    if (x >= side && x <= width - side && y >= top && y <= height - bottom) {
      return { x, y, onScreen: true, angle }
    }
  }
  // Off screen or behind: on the edge, along the direction from the screen center.
  const dx = Math.sin((angle * Math.PI) / 180)
  const dy = -Math.cos((angle * Math.PI) / 180)
  const scale = Math.min((halfW - side) / Math.max(Math.abs(dx), 1e-6), (dy > 0 ? halfH - bottom : halfH - top) / Math.max(Math.abs(dy), 1e-6))
  return { x: halfW + dx * scale, y: halfH + dy * scale, onScreen: false, angle }
}
