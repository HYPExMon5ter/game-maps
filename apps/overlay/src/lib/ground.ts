// Where a teleport to a spot on the map aims, from a map pack's `ground.bin`: the lowest
// ground around each cell, a little-endian u16 per cell in 16ths of a metre, row 0 in the
// south, 0 where a teleport can't land (water, outside the world). For games whose agent
// can't find the ground itself: Enshrouded lifts a player put a little under the ground
// onto it, and a fall kills, so a teleport aims under the ground, never above it.

import { gameAssetUrl } from './map3d'
import type { Projection } from './projection'

export interface GroundGrid {
  size: number
  heights: Uint16Array
  minEast: number
  minNorth: number
  /** World units per cell. */
  cell: number
  unitsPerMeter: number
}

const STEPS_PER_METER = 16

const grids = new Map<string, Promise<GroundGrid | null>>()

/** The game's ground, or null if its map pack has none. Loaded once per game and page (a new
 * map pack reloads the page). */
export function loadGround(gameId: string, p: Projection, unitsPerMeter: number): Promise<GroundGrid | null> {
  let grid = grids.get(gameId)
  if (!grid) {
    grid = fetch(gameAssetUrl(gameId, 'ground.bin'))
      .then(async (res) => (res.ok ? groundGrid(await res.arrayBuffer(), p, unitsPerMeter) : null))
      .catch(() => null)
    grids.set(gameId, grid)
  }
  return grid
}

export function groundGrid(bytes: ArrayBuffer, p: Projection, unitsPerMeter: number): GroundGrid | null {
  const heights = new Uint16Array(bytes.slice(0, bytes.byteLength - (bytes.byteLength % 2)))
  const size = Math.round(Math.sqrt(heights.length))
  if (size === 0 || size * size !== heights.length) return null
  return { size, heights, minEast: p.minEast, minNorth: p.minNorth, cell: (p.maxEast - p.minEast) / size, unitsPerMeter }
}

/**
 * The lowest ground around a world point, in world units: the lowest of the four nearest
 * cells; null where any of them has none (water nearby), or off the map.
 */
export function groundHeight(grid: GroundGrid, east: number, north: number): number | null {
  const { size, heights, cell } = grid
  const x0 = Math.floor((east - grid.minEast) / cell - 0.5)
  const y0 = Math.floor((north - grid.minNorth) / cell - 0.5)
  if (x0 < 0 || y0 < 0 || x0 + 1 >= size || y0 + 1 >= size) return null
  const at = (x: number, y: number) => heights[y * size + x]
  const lowest = Math.min(at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1))
  return lowest === 0 ? null : (lowest / STEPS_PER_METER) * grid.unitsPerMeter
}
