import { describe, expect, it } from 'vitest'
import { nearestOfEachName } from './searchOrder'

describe('nearestOfEachName', () => {
  it('puts the nearest of the same name first, where the best of them was', () => {
    const found = [
      { name: 'Cave', at: 9 },
      { name: 'Camp', at: 1 },
      { name: 'Cave', at: 2 },
      { name: 'Camp', at: 0 },
      { name: 'Cave', at: 5 },
    ]
    expect(nearestOfEachName(found, (f) => f.name, (f) => f.at)).toEqual([
      { name: 'Cave', at: 2 },
      { name: 'Cave', at: 5 },
      { name: 'Cave', at: 9 },
      { name: 'Camp', at: 0 },
      { name: 'Camp', at: 1 },
    ])
  })
})
