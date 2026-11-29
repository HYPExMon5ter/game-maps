import { describe, expect, it } from 'vitest'
import type { Projection } from './projection'
import { inShroud, shroudGrid } from './shroud'

const p = { east: 'x', north: 'z', up: 'y', minEast: 0, maxEast: 40, minNorth: 0, maxNorth: 40 } as Projection

describe('inShroud', () => {
  // 4 x 4 cells of 10 units, row 0 south; the Shroud in the north-east cell.
  const grid = shroudGrid(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4]), p)!

  it('is the Shroud in its cell and the ones around it', () => {
    expect(inShroud(grid, 35, 35)).toBe(true)
    expect(inShroud(grid, 25, 25)).toBe(true)
    expect(inShroud(grid, 5, 5)).toBe(false)
  })

  it('rejects a file that is not a square grid', () => {
    expect(shroudGrid(new Uint8Array(5), p)).toBeNull()
  })
})
