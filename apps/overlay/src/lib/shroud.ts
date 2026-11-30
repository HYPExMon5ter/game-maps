// Where the Shroud is, from a map pack's `shroud.bin` (Enshrouded): a byte per cell, row 0
// in the south, the Shroud's zone (1 to 10) or 0 outside it. Whether a zone kills depends on
// the player's Flame level, which the map doesn't know, so it's a warning, not a refusal.
// Only the surface: the Shroud in caves and dungeons isn't in the game's map data.

import { gameAssetUrl } from './map3d'
import type { Projection } from './projection'

export interface ShroudGrid {
  size: number
  zones: Uint8Array
  minEast: number
  minNorth: number
  cell: number
}

const grids = new Map<string, Promise<ShroudGrid | null>>()

/** The game's Shroud, or null if its map pack has none. Loaded once per game and page. */
export function loadShroud(gameId: string, p: Projection): Promise<ShroudGrid | null> {
  let grid = grids.get(gameId)
  if (!grid) {
    grid = fetch(gameAssetUrl(gameId, 'shroud.bin'))
      .then(async (res) => (res.ok ? shroudGrid(new Uint8Array(await res.arrayBuffer()), p) : null))
      .catch(() => null)
    grids.set(gameId, grid)
  }
  return grid
}

export function shroudGrid(zones: Uint8Array, p: Projection): ShroudGrid | null {
  const size = Math.round(Math.sqrt(zones.length))
  if (size === 0 || size * size !== zones.length) return null
  return { size, zones, minEast: p.minEast, minNorth: p.minNorth, cell: (p.maxEast - p.minEast) / size }
}

/** Whether a world point is in the Shroud (its cell or one next to it). */
export function inShroud(grid: ShroudGrid, east: number, north: number): boolean {
  const col = Math.floor((east - grid.minEast) / grid.cell)
  const row = Math.floor((north - grid.minNorth) / grid.cell)
  for (let r = row - 1; r <= row + 1; r++) {
    for (let c = col - 1; c <= col + 1; c++) {
      if (r >= 0 && c >= 0 && r < grid.size && c < grid.size && grid.zones[r * grid.size + c] > 0) return true
    }
  }
  return false
}
