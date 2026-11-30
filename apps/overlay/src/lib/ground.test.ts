import { describe, expect, it } from 'vitest'
import { groundGrid, groundHeight } from './ground'
import type { Projection } from './projection'

const p = { east: 'x', north: 'z', up: 'y', minEast: 0, maxEast: 40, minNorth: 0, maxNorth: 40 } as Projection

/** A 4 x 4 grid of 10-unit cells, row 0 south, heights in metres. */
function grid(rows: number[][]) {
  const cells = new Uint16Array(rows.flat().map((m) => m * 16))
  return groundGrid(cells.buffer, p, 1)!
}

describe('groundHeight', () => {
  const flat = grid([
    [100, 100, 100, 100],
    [100, 110, 100, 100],
    [100, 100, 100, 100],
    [100, 100, 100, 0],
  ])

  it('is the lowest of the four nearest cells', () => {
    expect(groundHeight(flat, 12, 12)).toBeCloseTo(100)
    expect(groundHeight(flat, 5, 5)).toBeCloseTo(100)
  })

  it('takes the hollow beside a rise', () => {
    const rise = grid([
      [120, 120, 120, 120],
      [120, 95, 120, 120],
      [120, 120, 120, 120],
      [120, 120, 120, 120],
    ])
    expect(groundHeight(rise, 20, 20)).toBeCloseTo(95)
    expect(groundHeight(rise, 25, 25)).toBeCloseTo(120)
  })

  it('has no height next to a cell without one, or off the map', () => {
    expect(groundHeight(flat, 33, 33)).toBeNull()
    expect(groundHeight(flat, 2, 2)).toBeNull()
    expect(groundHeight(flat, 60, 15)).toBeNull()
  })

  it('rejects a file that is not a square grid', () => {
    expect(groundGrid(new Uint16Array(5).buffer, p, 1)).toBeNull()
  })
})
