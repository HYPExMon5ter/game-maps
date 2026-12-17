import { describe, expect, it } from 'vitest'
import grounded from '../../../../games/grounded-2/game.json'
import type { GameMap } from './game'
import { beyondFrame, framePieces, MIN_MINIMAP_SIZE, miniBearing, minimapSize, miniOffset, onFrame, scaledMinimap } from './minimap'
import type { Projection } from './projection'

describe('minimap', () => {
  it("matches the park's native artwork unless the map follows a heading", () => {
    const map = grounded.maps[0] as GameMap
    expect(miniBearing(map, false, { x: 1, y: 0, z: 0 })).toBe(180)
    expect(miniBearing(map, true, null)).toBe(180)
    expect(miniBearing(map, true, null, false)).toBe(0)
    expect(miniBearing(map, false, { x: 1, y: 0, z: 0 }, false)).toBe(0)
    expect(miniBearing(map, true, { x: 1, y: 0, z: 0 }, false)).toBe(90)
    expect(miniBearing(map, true, { x: 1, y: 0, z: 0 })).toBe(90)
    expect(miniBearing({ ...map, bearing: undefined }, false, null)).toBe(0)
  })
  it('caps the size at half the screen', () => {
    expect(minimapSize({ shape: 'square', width: 1600, height: 300 }, { width: 3440, height: 1440 })).toEqual({ width: 1600, height: 300 })
    expect(minimapSize({ shape: 'square', width: 1600, height: 900 }, { width: 1920, height: 1080 })).toEqual({ width: 960, height: 540 })
  })
  it('is as wide as high when round', () => {
    expect(minimapSize({ shape: 'round', width: 400, height: 260 }, { width: 1920, height: 1080 })).toEqual({ width: 260, height: 260 })
  })

  it('finds places from the middle, however the map is turned', () => {
    const p = { east: 'x', north: 'z', up: 'y' } as Projection
    const here = { x: 10, y: 0, z: 10 }
    const round = ({ x, y }: { x: number; y: number }) => [Math.round(x) + 0, Math.round(y) + 0]
    const north = { x: 10, y: 0, z: 30 }
    expect(round(miniOffset(p, here, north, 0, 0))).toEqual([0, -20])
    expect(round(miniOffset(p, here, north, 1, 0))).toEqual([0, -40])
    // Facing east, north is on the left.
    expect(round(miniOffset(p, here, north, 0, 90))).toEqual([-20, 0])
    expect(round(miniOffset(p, here, north, 0, 180))).toEqual([0, 20])
  })

  it('puts what is too far away on the frame', () => {
    const size = { width: 300, height: 200 }
    expect(beyondFrame({ x: 120, y: 0 }, size, 'square')).toBe(false)
    expect(beyondFrame({ x: 0, y: 120 }, size, 'square')).toBe(true)
    expect(onFrame({ x: 0, y: 500 }, size, 'square')).toEqual({ x: 0, y: 95 })
    expect(onFrame({ x: 30, y: 40 }, { width: 110, height: 110 }, 'round')).toEqual({ x: 30, y: 40 })
  })

  it('cuts the frame in pieces of a round length', () => {
    const size = { width: 300, height: 300 }
    expect(framePieces(size, 'round', 0, 1, 'metric')).toEqual({ count: 46, meters: 20 })
    expect(framePieces(size, 'round', 1, 1, 'metric')).toEqual({ count: 46, meters: 10 })
    const { count, meters } = framePieces(size, 'square', 0, 1, 'imperial')
    expect(count % 2).toBe(0)
    expect(Math.round(meters * 3.28084)).toBe(50)
  })
  it('keeps its shape while it grows and shrinks, as far as it can', () => {
    const screen = { width: 1920, height: 1080 }
    expect(scaledMinimap({ width: 400, height: 200 }, 0.5, screen)).toEqual({ width: 480, height: 240 })
    expect(scaledMinimap({ width: 300, height: 300 }, 1, screen)).toEqual({ width: 960, height: 540 })
    expect(scaledMinimap({ width: 300, height: 300 }, 0, screen)).toEqual({ width: MIN_MINIMAP_SIZE, height: MIN_MINIMAP_SIZE })
  })
})
