import { describe, expect, it } from 'vitest'
import grounded from '../../../../games/grounded-2/game.json'
import type { GameMap } from './game'
import { MIN_MINIMAP_SIZE, miniBearing, minimapSize, scaledMinimap } from './minimap'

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
    expect(minimapSize({ width: 1600, height: 300 }, { width: 3440, height: 1440 })).toEqual({ width: 1600, height: 300 })
    expect(minimapSize({ width: 1600, height: 900 }, { width: 1920, height: 1080 })).toEqual({ width: 960, height: 540 })
  })
  it('keeps its shape while it grows and shrinks, as far as it can', () => {
    const screen = { width: 1920, height: 1080 }
    expect(scaledMinimap({ width: 400, height: 200 }, 0.5, screen)).toEqual({ width: 480, height: 240 })
    expect(scaledMinimap({ width: 300, height: 300 }, 1, screen)).toEqual({ width: 960, height: 540 })
    expect(scaledMinimap({ width: 300, height: 300 }, 0, screen)).toEqual({ width: MIN_MINIMAP_SIZE, height: MIN_MINIMAP_SIZE })
  })
})
