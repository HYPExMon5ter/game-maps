import { describe, expect, it } from 'vitest'
import { findRoom, gather, together } from './crowd'

const at = (id: string, x: number, y = 0) => ({ id, x, y })

describe('gather', () => {
  it('puts those close together in one crowd and leaves the others alone', () => {
    const { crowds, rest } = gather([at('a', 0), at('b', 20), at('c', 300), at('d', 10)], 40)
    expect(crowds).toEqual([{ key: 'a', ids: ['a', 'b', 'd'], x: 10, y: 0 }])
    expect(rest.map((s) => s.id)).toEqual(['c'])
  })

  it('keeps a crowd and its key until they are well apart', () => {
    const was = gather([at('b', 0), at('a', 30)], 40).crowds
    expect(was[0].key).toBe('b')
    const still = gather([at('a', 48), at('b', 0)], 40, was).crowds
    expect(still.map((c) => c.key)).toEqual(['b'])
    expect(gather([at('a', 60), at('b', 0)], 40, was).crowds).toEqual([])
  })
})

describe('together', () => {
  /** The same by its definition: each time, whoever has the most left around them. */
  function plainly(points: { x: number; y: number }[], reach: number, least: number, held: (string | undefined)[]): number[][] {
    let left = points.map((_, i) => i)
    const groups: number[][] = []
    for (;;) {
      let most: number[] = []
      for (const i of left) {
        const around = left.filter((j) => Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y) <= (held[i] !== undefined && held[i] === held[j] ? reach * 1.35 : reach))
        if (around.length > most.length) most = around
      }
      if (most.length < least || !most.length) return groups
      groups.push(most)
      left = left.filter((i) => !most.includes(i))
    }
  }

  it('takes the densest places first, for any crowd', () => {
    // The same numbers every time, unlike `Math.random`.
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let round = 0; round < 200; round++) {
      const points = Array.from({ length: Math.floor(random() * 40) }, () => ({ x: random() * 300, y: random() * 300 }))
      const held = points.map(() => (random() < 0.4 ? `g${Math.floor(random() * 4)}` : undefined))
      const least = random() < 0.5 ? 2 : 5
      expect(together(points, 40, least, (i) => held[i])).toEqual(plainly(points, 40, least, held))
    }
  })
})

describe('findRoom', () => {
  const label = { left: 0, top: 100, right: 50, bottom: 120 }

  it('moves a label up until it is free', () => {
    const taken = [{ left: 40, top: 90, right: 90, bottom: 110 }]
    expect(findRoom(label, taken)).toBe(40)
    expect(taken).toHaveLength(2)
  })

  it('gives up where there is no room', () => {
    expect(findRoom(label, [{ left: 0, top: 0, right: 50, bottom: 120 }])).toBeNull()
  })
})
