import { describe, expect, it } from 'vitest'
import { pageZoom } from './screen'

describe('pageZoom', () => {
  it('gives a television the same page at every resolution', () => {
    expect(1080 / pageZoom('tv', 1080)).toBe(720)
    expect(2160 / pageZoom('tv', 2160)).toBe(720)
  })
  it('never shrinks the page', () => expect(pageZoom('tv', 600)).toBe(1))
  it('leaves a desk and a handheld alone, whatever their size', () => {
    expect(pageZoom('desktop', 2160)).toBe(1)
    expect(pageZoom('handheld', 800)).toBe(1)
  })
})
