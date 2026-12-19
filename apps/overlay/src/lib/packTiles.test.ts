import { describe, expect, it } from 'vitest'
import { packTiles } from './game'
import type { Projection } from './projection'

const grid = { tileZoom: 3, tileX: 3, tileY: 3 }
const projection: Projection = { east: 'x', north: 'z', up: 'y', minEast: -5, maxEast: 5, minNorth: -5, maxNorth: 5, ...grid }
const source = { url: 'tiles/surface/{z}/{x}/{y}.webp', tileSize: 256, minNativeZoom: 3, maxNativeZoom: 8, maxZoom: 11 }
const detail = { ...grid, tileSize: 256, minNativeZoom: 3, maxNativeZoom: 9 }

describe('installed pack resolution', () => {
  it('uses extra detail without moving the map or changing the zoom limit', () => {
    expect(packTiles(source, projection, { surface: detail })).toEqual({ ...source, maxNativeZoom: 9 })
  })

  it('keeps the depths of a map in parts, whose index has only its deepest', () => {
    const parted = { ...source, parts: [{ minEast: 0, maxEast: 10, minNorth: 0, maxNorth: 10, maxNativeZoom: 9 }] }
    expect(packTiles(parted, projection, { surface: detail })).toBe(parted)
  })

  it('keeps the bundled zoom for old, incompatible or unrelated data', () => {
    expect(packTiles(source, projection, {})).toBe(source)
    expect(packTiles(source, projection, { caves: detail })).toBe(source)
    for (const change of [
      { maxNativeZoom: 8 }, { maxNativeZoom: 7 }, { maxNativeZoom: 9.5 }, { maxNativeZoom: 99 },
      { tileSize: 512 }, { minNativeZoom: 4 }, { tileX: 4 }, { tileY: 4 }, { tileZoom: 4 },
    ]) {
      expect(packTiles(source, projection, { surface: { ...detail, ...change } })).toBe(source)
    }
  })
})
