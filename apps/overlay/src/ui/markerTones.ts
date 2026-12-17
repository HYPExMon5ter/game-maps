// The shapes, colours and measures of the markers over the game (see `MarkerLook`).

import type { ScreenPoint } from '../lib/waypoint'

/** From the middle of a marker's picture to the tip of its drop, and to its rim (CSS pixels). */
export const TIP = 33
export const RIM = 20

const ROUND = 'M0 -33 L15.9 -12.1 A20 20 0 1 1 -15.9 -12.1 Z'
/** With corners: an enemy has to stand out by its outline too, not only by its colour. */
const CORNERED = 'M0 -33 L19.5 -12 L19.5 10 L0 23 L-19.5 10 L-19.5 -12 Z'

const DARK = 'rgb(10 16 13 / 0.6)'

/**
 * What each kind of marker looks like. The colours stay the same over any game and theme, but for
 * the paper. `tint` colours the game's own frame where a pack has one (see `MarkerLook`).
 */
export const TONES = {
  /** Players and companions. */
  person: { path: ROUND, fill: DARK, line: '#ffffff', tint: '#ffffff', label: 'bg-[#0c1411]/85 text-white', distance: 'text-white/80' },
  /** What's tracked. */
  place: { path: ROUND, fill: 'var(--color-route)', line: '#ffffff', tint: 'var(--color-route)', label: 'bg-panel text-ink', distance: 'text-route-ink font-semibold' },
  ping: { path: ROUND, fill: DARK, line: '#6ad5f7', tint: '#6ad5f7', label: 'bg-[#0c1411]/85 text-white', distance: 'text-white/80' },
  enemy: { path: CORNERED, fill: '#b92613', line: '#ffffff', tint: null, label: 'bg-[#b92613] text-white', distance: 'text-white' },
} as const

export type Tone = keyof typeof TONES

/** Which side of the marker its label is on: over it, or at the screen's edge on the inside. */
export type Side = 'over' | 'under' | 'left' | 'right'

export function labelPlace({ x, y, onScreen }: ScreenPoint, width = window.innerWidth, height = window.innerHeight): Side {
  if (onScreen) return 'over'
  const [dx, dy] = [x / width - 0.5, y / height - 0.5]
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'left' : 'right'
  return dy > 0 ? 'over' : 'under'
}
