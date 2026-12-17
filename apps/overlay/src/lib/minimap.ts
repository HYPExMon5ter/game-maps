// Mini-map size limits.

import type { HudSettings } from '../settings/model'
import type { GameMap } from './game'
import type { Vec3 } from './protocol'
import { bearingOf } from './projection'

export function mapBearing(map: GameMap, matchGame: boolean): number {
  return matchGame ? map.bearing ?? 0 : 0
}

/** A rotating map faces the player. A fixed one matches the game's own artwork. */
export function miniBearing(map: GameMap, rotate: boolean, forward: Vec3 | null | undefined, matchGame = true): number {
  const heading = rotate && forward ? bearingOf(map.projection, forward) : null
  return heading ?? mapBearing(map, matchGame)
}

export const MIN_MINIMAP_SIZE = 160

type Size = { width: number; height: number }

/** Largest mini-map on a screen: half its width and half its height. */
export function maxMinimapSize(screen: Size): Size {
  return { width: Math.round(screen.width / 2), height: Math.round(screen.height / 2) }
}

/** Mini-map size, capped so a size picked on a bigger screen still fits this one. */
export function minimapSize(hud: Pick<HudSettings, 'width' | 'height'>, screen: Size): Size {
  const max = maxMinimapSize(screen)
  return { width: Math.min(hud.width, max.width), height: Math.min(hud.height, max.height) }
}

/** The shape `size` has, with a width of `share` of the largest there can be. */
export function scaledMinimap(size: Size, share: number, screen: Size): Size {
  const max = maxMinimapSize(screen)
  const width = Math.max(MIN_MINIMAP_SIZE, share * max.width)
  return { width: Math.round(width), height: Math.round(Math.min(max.height, Math.max(MIN_MINIMAP_SIZE, (size.height / size.width) * width))) }
}
