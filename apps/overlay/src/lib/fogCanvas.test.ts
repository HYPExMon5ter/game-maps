import { describe, expect, it } from 'vitest'
import { imageAreaOf, imageScale } from './fogCanvas'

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
