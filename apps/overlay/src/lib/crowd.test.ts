import { describe, expect, it } from 'vitest'
import { findRoom, gather } from './crowd'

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
