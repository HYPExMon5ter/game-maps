import { describe, expect, it } from 'vitest'
import type { Projection } from '../lib/projection'
import { waterOf } from './water3d'

const MAP: Projection = { east: 'x', north: 'z', up: 'y', minEast: -100, maxEast: 300, minNorth: -200, maxNorth: 200 }
const SEA = { level: 4, shallow: [10, 20, 30] as [number, number, number], deep: [0, 0, 9] as [number, number, number], deepest: 30, clear: 5, most: 0.8 }

describe('waterOf', () => {
  it('is the surfaces a map has, even if there are none', () => {
    const own = waterOf('test', [{ file: '3d/water-0.bin', color: [1, 2, 3], cover: 0.5 }], SEA, MAP)
    expect(own).toMatchObject([{ color: [1, 2, 3], cover: 0.5 }])
    expect(waterOf('test', [], SEA, MAP)).toEqual([])
  })

  it('is a sheet as large as the map at the height of its sea otherwise', async () => {
    const [sea] = waterOf('test', undefined, SEA, MAP)
    const { min, max, indices } = await sea.mesh()
    expect([min, max, indices.length]).toEqual([[-100, 4, -200], [300, 4, 200], 6])
    expect(waterOf('test', undefined, undefined, MAP)).toEqual([])
  })
})
