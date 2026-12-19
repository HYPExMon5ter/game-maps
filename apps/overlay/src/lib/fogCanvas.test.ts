import { describe, expect, it } from 'vitest'
import { emptyFog } from './fog'
import { holeRect, imageAreaOf, imageScale } from './fogCanvas'

describe('imageScale', () => {
  it('keeps full detail on ordinary maps', () => {
    expect(imageScale({ width: 500, height: 480 })).toBe(2)
  })

  it('holds huge maps to one image size', () => {
    expect(imageScale({ width: 2048, height: 2048 })).toBe(1)
  })

  it('holds the mini-map to a small one', () => {
    expect(imageScale({ width: 2048, height: 2048 }, 512)).toBe(0.25)
  })
})

describe('imageAreaOf', () => {
  const mask = { width: 1024, height: 1024 }
  const image = { width: 2048, height: 2048 }

  it('covers the part of the mask, and what smoothing spreads of it', () => {
    expect(imageAreaOf({ left: 100, top: 200, width: 50, height: 40 }, mask, image)).toEqual({ left: 196, top: 396, width: 108, height: 88 })
  })

  it('stays within the image', () => {
    expect(imageAreaOf({ left: 0, top: 1000, width: 1024, height: 24 }, mask, image)).toEqual({ left: 0, top: 1996, width: 2048, height: 52 })
  })
})

describe('holeRect', () => {
  // 100 by 50 cells of 8 m, from (-400, -200): a picture 200 by 100, north up.
  const fog = emptyFog({ east: 'x', north: 'z', up: 'y', minEast: -400, maxEast: 400, minNorth: -200, maxNorth: 200 }, 1)
  const image = { width: 200, height: 100 }

  it('takes the whole pixels around a part of the world, north at the top', () => {
    expect(holeRect(fog, { minEast: -400, maxEast: -380, minNorth: 190, maxNorth: 200 }, image)).toEqual({ left: 0, top: 0, width: 5, height: 3 })
    expect(holeRect(fog, { minEast: 0, maxEast: 8, minNorth: -200, maxNorth: -196 }, image)).toEqual({ left: 100, top: 99, width: 2, height: 1 })
  })

  it('stays within the picture', () => {
    expect(holeRect(fog, { minEast: 390, maxEast: 500, minNorth: -300, maxNorth: -190 }, image)).toEqual({ left: 197, top: 97, width: 3, height: 3 })
  })
})
