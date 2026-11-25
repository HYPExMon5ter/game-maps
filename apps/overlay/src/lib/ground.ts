// The ground's height where a teleport can land exactly, from a map pack's `ground.bin`: a
// little-endian u16 per cell in 16ths of a metre, row 0 in the south, 0 where it can't
// (water, cliffs, outside the world). For games whose agent can't find the ground itself, so
// a spot picked on the map still gets a height.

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
 * The ground's height at a world point, in world units, between the four nearest cell
 * centres; null where any of them has no height, or off the map.
 */
export function groundHeight(grid: GroundGrid, east: number, north: number): number | null {
  const { size, heights, cell } = grid
  const fx = (east - grid.minEast) / cell - 0.5
  const fy = (north - grid.minNorth) / cell - 0.5
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  if (x0 < 0 || y0 < 0 || x0 + 1 >= size || y0 + 1 >= size) return null
  const at = (x: number, y: number) => heights[y * size + x]
  const corners = [at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1)]
  if (corners.some((h) => h === 0)) return null
  const tx = fx - x0
  const ty = fy - y0
  const south = corners[0] * (1 - tx) + corners[1] * tx
  const north_ = corners[2] * (1 - tx) + corners[3] * tx
  return ((south * (1 - ty) + north_ * ty) / STEPS_PER_METER) * grid.unitsPerMeter
}
