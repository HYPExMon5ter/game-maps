import { describe, expect, it } from 'vitest'
import { tapPoints } from './touch'

describe('tapPoints', () => {
  it('is only the point itself for a mouse', () => expect(tapPoints(40, 30, false)).toEqual([[40, 30]]))
  it('looks around a finger, the nearest first', () => {
    const points = tapPoints(40, 30, true)
    expect(points[0]).toEqual([40, 30])
    const away = points.map(([x, y]) => Math.round(Math.hypot(x - 40, y - 30)))
    expect(away).toEqual([...away].sort((a, b) => a - b))
    expect(Math.max(...away)).toBeLessThan(20)
  })
})
