import { describe, expect, it } from 'vitest'
import { changedCells, clearFog, copyFog, decodeFog, emptyFog, encodeFog, exploredAt, exploredCount, exploredFraction, exploredIn, isExplored, loadFog, mergeFog, reveal, revealArea, saveFog, savedToFog, type Fog } from './fog'
import type { Projection } from './projection'

const p: Projection = { east: 'x', north: 'z', up: 'y', minEast: -400, maxEast: 400, minNorth: -400, maxNorth: 400 }

describe('fog of war', () => {
  it('merges what another player explored, once', () => {
    const mine = emptyFog(p, 1)
    const theirs = emptyFog(p, 1)
    reveal(mine, -200, 0, 40)
    reveal(theirs, 200, 0, 40)
    expect(mergeFog(mine, theirs)).toBe(true)
    expect(exploredAt(mine, -200, 0)).toBe(true)
    expect(exploredAt(mine, 200, 0)).toBe(true)
    expect(mergeFog(mine, theirs)).toBe(false)
  })

  it('uses 8 m cells over the map rectangle', () => {
    const fog = emptyFog(p, 1)
    expect([fog.cell, fog.width, fog.height]).toEqual([8, 100, 100])
    expect(exploredFraction(fog)).toBe(0)
  })

  it('caps the bitmap size for huge maps', () => {
    const fog = emptyFog({ ...p, minEast: -50_000, maxEast: 50_000 }, 1)
    expect(fog.width).toBeLessThanOrEqual(2048)
  })

  it('reveals a circle around a point, once', () => {
    const fog = emptyFog(p, 1)
    expect(reveal(fog, 0, 0, 40)).toBe(true)
    expect(isExplored(fog, 50, 50)).toBe(true)
    expect(isExplored(fog, 50 + 6, 50)).toBe(false)
    expect(isExplored(fog, 0, 0)).toBe(false)
    expect(reveal(fog, 0, 0, 40)).toBe(false)
    const area = exploredFraction(fog) * 100 * 100
    expect(area).toBeGreaterThan(70)
    expect(area).toBeLessThan(90)
  })

  it('round-trips through its saved form, and starts over if the map changed', () => {
    const fog = emptyFog(p, 1)
    reveal(fog, 100, -200, 30)
    const back = loadFog(saveFog(fog), emptyFog(p, 1))
    expect(back.bits).toEqual(fog.bits)
    const other = emptyFog({ ...p, maxEast: 800 }, 1)
    expect(exploredFraction(loadFog(saveFog(fog), other))).toBe(0)
    expect(exploredFraction(loadFog(null, other))).toBe(0)
  })

  it('round-trips through its file, and starts over if the map changed or the file is damaged', () => {
    const fog = emptyFog(p, 1)
    reveal(fog, 100, -200, 30)
    const file = encodeFog(fog)
    expect(decodeFog(file, emptyFog(p, 1)).bits).toEqual(fog.bits)
    // What an older version saved becomes the same file.
    expect(encodeFog(savedToFog(saveFog(fog)))).toEqual(file)
    expect(exploredFraction(decodeFog(file, emptyFog({ ...p, minEast: -401, maxEast: 399 }, 1)))).toBe(0)
    expect(exploredFraction(decodeFog(file.slice(0, -1), emptyFog(p, 1)))).toBe(0)
    expect(exploredFraction(decodeFog(file.fill(0, 0, 4), emptyFog(p, 1)))).toBe(0)
    expect(exploredFraction(decodeFog(null, emptyFog(p, 1)))).toBe(0)
  })

  it('takes damaged saves and messages as nothing explored', () => {
    const fog = emptyFog(p, 1)
    const damaged = { ...saveFog(fog), bits: 'not base64!' }
    expect(exploredFraction(loadFog(damaged, emptyFog(p, 1)))).toBe(0)
    expect(savedToFog(damaged).bits).toEqual(fog.bits)
  })

  it('keeps count of what has been explored', () => {
    const count = (fog: Fog) => {
      let n = 0
      for (let row = 0; row < fog.height; row++) for (let col = 0; col < fog.width; col++) if (isExplored(fog, col, row)) n++
      return n
    }
    const fog = emptyFog(p, 1)
    for (let i = 0; i < 20; i++) {
      reveal(fog, i * 30 - 300, i * 17 - 200, 45)
      expect(exploredCount(fog)).toBe(count(fog))
    }
    const copy = copyFog(fog)
    const theirs = emptyFog(p, 1)
    reveal(theirs, 300, -300, 80)
    mergeFog(fog, theirs)
    expect(exploredCount(fog)).toBe(count(fog))
    expect(exploredCount(copy)).toBe(count(copy))
    expect(exploredCount(copy)).toBeLessThan(exploredCount(fog))
    clearFog(fog)
    expect([exploredCount(fog), count(fog)]).toEqual([0, 0])
  })

  it('finds the cells that changed', () => {
    const fog = emptyFog(p, 1)
    const before = copyFog(fog)
    expect(changedCells(before.bits, fog.bits, fog.width, fog.height)).toBeNull()
    reveal(fog, -396, 396, 1) // the north-west corner cell
    expect(changedCells(before.bits, fog.bits, fog.width, fog.height)).toEqual({ left: 0, top: 99, right: 1, bottom: 100 })
    reveal(fog, 0, 0, 40)
    const all = changedCells(before.bits, fog.bits, fog.width, fog.height)
    expect(all).toEqual({ left: 0, top: 45, right: 55, bottom: 100 })
  })

  it('looks up whether a world point is explored', () => {
    const fog = emptyFog(p, 1)
    reveal(fog, 100, 100, 20)
    expect(exploredAt(fog, 105, 95)).toBe(true)
    expect(exploredAt(fog, 200, 100)).toBe(false)
    expect(exploredAt(fog, 5000, 0)).toBe(false)
  })

  it('reveals only what is in the area the player is in', () => {
    const fog = emptyFog(p, 1)
    const region = { minEast: -400, maxEast: 0, minNorth: -400, maxNorth: 400 }
    reveal(fog, -4, 0, 40, region)
    expect(exploredAt(fog, -20, 0)).toBe(true)
    expect(exploredAt(fog, 20, 0)).toBe(false)
    expect(exploredCount(fog)).toBe(exploredCount(copyFog(fog)))
  })

  it('reveals a whole building, and tells whether any of it is explored', () => {
    const fog = emptyFog(p, 1)
    const building = { minEast: 101, maxEast: 115, minNorth: -60, maxNorth: -51 }
    expect(exploredIn(fog, building)).toBe(false)
    reveal(fog, 108, -40, 4)
    expect(exploredIn(fog, building)).toBe(false)
    const before = exploredCount(fog)
    expect(revealArea(fog, building)).toBe(true)
    expect(revealArea(fog, building)).toBe(false)
    // Every cell it touches: 96 to 120 east, -64 to -48 north.
    expect(exploredCount(fog) - before).toBe(3 * 2)
    expect([exploredAt(fog, 97, -63), exploredAt(fog, 119, -49), exploredAt(fog, 121, -55), exploredAt(fog, 100, -45)]).toEqual([true, true, false, false])
    expect(exploredIn(fog, building)).toBe(true)
  })
})
