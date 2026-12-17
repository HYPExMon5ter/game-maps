// The mini-map's size, and where things are on it and its frame.

import type { HudSettings, MinimapShape } from '../settings/model'
import { FEET_PER_METER, type Units } from './compass'
import type { GameMap } from './game'
import type { Vec3 } from './protocol'
import { bearingOf, type Projection } from './projection'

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
export function minimapSize(hud: Pick<HudSettings, 'width' | 'height' | 'shape'>, screen: Size): Size {
  const max = maxMinimapSize(screen)
  const size = { width: Math.min(hud.width, max.width), height: Math.min(hud.height, max.height) }
  const side = Math.min(size.width, size.height)
  return hud.shape === 'round' ? { width: side, height: side } : size
}

/** Mini-map zoom 0: a pixel per unit of the world (see `miniBaseZoom` in `map/MapView`). */
const pixelsPerUnit = (zoom: number) => 2 ** zoom

/**
 * Where a spot is on the mini-map, in pixels right of and below the player in its middle.
 * `bearing`: which way its top points (see `miniBearing`).
 */
export function miniOffset(p: Projection, player: Vec3, spot: Vec3, zoom: number, bearing: number): { x: number; y: number } {
  const east = (spot[p.east] - player[p.east]) * pixelsPerUnit(zoom)
  const north = (spot[p.north] - player[p.north]) * pixelsPerUnit(zoom)
  const turn = (bearing * Math.PI) / 180
  return { x: east * Math.cos(turn) - north * Math.sin(turn), y: -(east * Math.sin(turn) + north * Math.cos(turn)) }
}

/** The frame's middle line, where a line from the middle of the mini-map in the direction of (`x`, `y`) meets it. */
export function onFrame({ x, y }: { x: number; y: number }, size: Size, shape: MinimapShape): { x: number; y: number } {
  const [w, h] = [size.width / 2 - FRAME / 2, size.height / 2 - FRAME / 2]
  const reach = shape === 'round' ? w / (Math.hypot(x, y) || 1) : Math.min(w / (Math.abs(x) || 1e-6), h / (Math.abs(y) || 1e-6))
  return { x: x * reach, y: y * reach }
}

/** Whether a spot (see `miniOffset`) is beyond the frame. */
export function beyondFrame({ x, y }: { x: number; y: number }, size: Size, shape: MinimapShape): boolean {
  return shape === 'round' ? Math.hypot(x, y) > size.width / 2 - FRAME : Math.abs(x) > size.width / 2 - FRAME || Math.abs(y) > size.height / 2 - FRAME
}

/** How wide the frame is, and the corners of a square one (CSS pixels). */
export const FRAME = 10
export const CORNER = 26
/** The shortest a piece of the frame may be. */
const MIN_PIECE = 15

/**
 * The frame is the scale, as on a printed map: how many light and dark pieces it has, and how
 * long each is in the world (meters), a round number of the player's units. The pieces have
 * to come out even, so they're off by a few percent at most.
 */
export function framePieces(size: Size, shape: MinimapShape, zoom: number, unitsPerMeter: number, units: Units): { count: number; meters: number } {
  const [w, h] = [size.width - FRAME, size.height - FRAME]
  const around = shape === 'round' ? Math.PI * w : 2 * (w + h) - (8 - 2 * Math.PI) * (CORNER - FRAME / 2)
  const unit = units === 'imperial' ? 1 / FEET_PER_METER : 1
  const pixels = pixelsPerUnit(zoom) * unitsPerMeter * unit
  let steps = 1
  for (let i = 0; steps * pixels < MIN_PIECE; i++) steps = [1, 2, 5][i % 3] * 10 ** Math.floor(i / 3)
  return { count: Math.max(4, 2 * Math.round(around / (2 * steps * pixels))), meters: steps * unit }
}

/** The shape `size` has, with a width of `share` of the largest there can be. */
export function scaledMinimap(size: Size, share: number, screen: Size): Size {
  const max = maxMinimapSize(screen)
  const width = Math.max(MIN_MINIMAP_SIZE, share * max.width)
  return { width: Math.round(width), height: Math.round(Math.min(max.height, Math.max(MIN_MINIMAP_SIZE, (size.height / size.width) * width))) }
}
