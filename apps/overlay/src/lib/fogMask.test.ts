import { describe, expect, it } from 'vitest'
import { changedCells, emptyFog, reveal, type Fog } from './fog'
import { maskAreaOf, maskPixels, maskScale, maskSize, type PixelRect } from './fogMask'
import type { Projection } from './projection'

const square = (side: number): Projection => ({ east: 'x', north: 'z', up: 'y', minEast: 0, maxEast: side, minNorth: 0, maxNorth: side })
/** A fog of `side` cells each way, with a few walks already explored. */
function walked(side: number, height = side): Fog {
  const fog = emptyFog({ ...square(side * 8), maxNorth: height * 8 }, 1)
  for (let i = 0; i < 30; i++) reveal(fog, ((i * 7919) % side) * 8, ((i * 104729) % height) * 8, 60 + (i % 5) * 20)
  return fog
}

const alphaAt = (pixels: Uint8ClampedArray, width: number, x: number, y: number) => pixels[(y * width + x) * 4 + 3]

/** `whole` with `part` put in its place. */
function paste(whole: Uint8ClampedArray, width: number, part: Uint8ClampedArray, area: PixelRect) {
  for (let y = 0; y < area.height; y++) whole.set(part.subarray(y * area.width * 4, (y + 1) * area.width * 4), ((area.top + y) * width + area.left) * 4)
}

describe('maskPixels', () => {
  it('is solid where nothing was explored, to the very edge, and clear well inside what was', () => {
    const fog = emptyFog(square(800), 1)
    const blank = maskPixels(fog)
    for (let i = 3; i < blank.length; i += 4) expect(blank[i]).toBe(255)
    reveal(fog, 400, 400, 300)
    expect(alphaAt(maskPixels(fog), 100, 50, 50)).toBe(0)
    expect(alphaAt(maskPixels(fog), 100, 2, 2)).toBe(255)
  })

  it('puts north at the top', () => {
    const fog = emptyFog(square(800), 1)
    reveal(fog, 100, 700, 250)
    const mask = maskPixels(fog)
    expect(alphaAt(mask, 100, 18, 18)).toBe(0)
    expect(alphaAt(mask, 100, 18, 82)).toBe(255)
  })

  // The mask at a pixel per cell, at two and at four cells per pixel, and in between.
  it.each([
    ['a pixel per cell', 120, 90, 1024],
    ['two cells per pixel', 128, 128, 64],
    ['four cells per pixel', 256, 200, 64],
    ['an uneven number of cells per pixel', 150, 130, 96],
  ])('draws a step exactly as it would the whole map: %s', (_, width, height, maxSide) => {
    const fog = walked(width, height)
    const size = maskSize(fog, maxSide)
    const mask = maskPixels(fog, undefined, maxSide)
    const steps: [number, number][] = [[width * 4, height * 4], [0, 0], [width * 8, height * 8], [width * 3, 8]]
    for (const [east, north] of steps) {
      const before = fog.bits.slice()
      reveal(fog, east, north, 70)
      const cells = changedCells(before, fog.bits, fog.width, fog.height)
      if (!cells) continue
      const area = maskAreaOf(fog, cells, maxSide)
      paste(mask, size.width, maskPixels(fog, area, maxSide), area)
      expect(mask).toEqual(maskPixels(fog, undefined, maxSide))
    }
  })

  it('only looks at what is near the step', () => {
    const fog = walked(512)
    const before = fog.bits.slice()
    reveal(fog, 3000, 1200, 60)
    const area = maskAreaOf(fog, changedCells(before, fog.bits, fog.width, fog.height)!)
    expect(area.width * area.height).toBeLessThan(0.02 * 512 * 512)
  })
})

describe('maskScale', () => {
  it('is a pixel per cell on ordinary maps', () => {
    expect(maskScale({ width: 500, height: 480 })).toBe(1)
  })

  it('halves on the largest maps', () => {
    expect(maskScale({ width: 2048, height: 2048 })).toBe(0.5)
  })
})
