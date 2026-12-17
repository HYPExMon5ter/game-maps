import { describe, expect, it } from 'vitest'
import { nearestThatWay } from './mapCursor'

const HERE = { x: 100, y: 100 }

describe('nearestThatWay', () => {
  it('takes the nearest that way only', () => {
    const points = [
      { x: 160, y: 100 },
      { x: 140, y: 105 },
      { x: 90, y: 100 },
    ]
    expect(nearestThatWay(points, HERE, 'right')).toBe(points[1])
    expect(nearestThatWay(points, HERE, 'left')).toBe(points[2])
    expect(nearestThatWay(points, HERE, 'up')).toBe(null)
  })
  it('rather goes straight on than to the side', () => {
    const straight = { x: 100, y: 160 }
    expect(nearestThatWay([{ x: 135, y: 140 }, straight], HERE, 'down')).toBe(straight)
  })
  it('skips the pin the cursor is on', () => expect(nearestThatWay([{ x: 103, y: 100 }], HERE, 'right')).toBe(null))
})
