import { describe, expect, it } from 'vitest'
import { CaveBadgeLayout, caveBadgeSize } from './caveBadges'

describe('underground badges', () => {
  it('makes ordinary pins smaller at a distance, while keeping targets prominent', () => {
    const far = caveBadgeSize(0.5, 1, 1.35)
    const close = caveBadgeSize(45, 1, 1.35)
    expect(far.badge).toBeLessThan(close.badge)
    expect(far.focused).toBeGreaterThan(close.badge)
    expect(close.focused).toBeGreaterThan(close.badge)
    expect(caveBadgeSize(0.5, 1.4, 1.35).badge).toBeGreaterThan(far.badge)
    expect(caveBadgeSize(0.5, 1, 1.6).focused).toBeGreaterThan(far.focused)
  })

  it('keeps both targets, collapses lower priorities and releases space after zoom', () => {
    const layout = new CaveBadgeLayout()
    expect(layout.place(0, 0, 32, true)).toBe(true)
    expect(layout.place(7, 9, 32, true)).toBe(true)
    expect(layout.place(25, 9, 20, false)).toBe(false)
    expect(layout.place(37, 9, 20, false)).toBe(true)
    layout.clear()
    expect(layout.place(25, 9, 20, false)).toBe(true)
  })
})
