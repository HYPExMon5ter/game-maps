import { describe, expect, it } from 'vitest'
import { pointNear } from './overGame'

describe('pointNear', () => {
  const rect = { left: 100, top: 50, width: 200, height: 100 }

  it('finds a point on the rectangle or within the padding', () => {
    expect(pointNear({ x: 150, y: 100 }, rect, 0)).toBe(true)
    expect(pointNear({ x: 90, y: 100 }, rect, 20)).toBe(true)
    expect(pointNear({ x: 90, y: 100 }, rect, 5)).toBe(false)
    expect(pointNear({ x: 310, y: 40 }, rect, 20)).toBe(true)
    expect(pointNear({ x: 500, y: 500 }, rect, 20)).toBe(false)
    expect(pointNear(null, rect, 20)).toBe(false)
  })
})
