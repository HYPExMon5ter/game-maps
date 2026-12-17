import { describe, expect, it } from 'vitest'
import { autoUiScale, controllerUiScale, MAX_UI_SCALE, MIN_UI_SCALE } from './uiScale'

describe('autoUiScale', () => {
  it('is 1 at 1080p', () => expect(autoUiScale(1080)).toBe(1))
  it('grows on taller screens (1440p ultrawide, 4K)', () => {
    expect(autoUiScale(1440)).toBeGreaterThan(1)
    expect(autoUiScale(2160)).toBeGreaterThan(autoUiScale(1440))
  })
  it('shrinks on small screens and stays within bounds', () => {
    expect(autoUiScale(720)).toBeLessThan(1)
    expect(autoUiScale(100)).toBe(MIN_UI_SCALE)
    expect(autoUiScale(10000)).toBe(MAX_UI_SCALE)
  })
  it('never shrinks on a touch screen (a Steam Deck), and grows with it like any other', () => {
    expect(autoUiScale(800, true)).toBeGreaterThan(1)
    expect(autoUiScale(720, true)).toBe(autoUiScale(800, true))
    expect(autoUiScale(2160, true)).toBe(autoUiScale(2160))
  })
})

describe('controllerUiScale', () => {
  it('is larger than with a mouse', () => {
    expect(controllerUiScale({ width: 1920, height: 1080 })).toBe(1.5)
    expect(controllerUiScale({ width: 3440, height: 1440 })).toBeGreaterThan(autoUiScale(1440))
  })
  it('stays as large as the interface fits, and never below the usual', () => {
    expect(controllerUiScale({ width: 1280, height: 720 })).toBeLessThan(1.3)
    expect(controllerUiScale({ width: 800, height: 600 })).toBe(autoUiScale(600))
  })
})
