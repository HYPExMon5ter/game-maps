import { describe, expect, it } from 'vitest'
import { checklistRows } from './checklist'
import type { Pin } from './game'

const pin = (id: string, name: string, more: Partial<Pin> = {}): Pin => ({ id, name, category: 'key', position: { x: 0, y: 0, z: 0 }, ...more })

describe('checklistRows', () => {
  const pins = [pin('a', 'Guest Keycard'), pin('b', 'Guest Keycard'), pin('c', 'Shovel'), pin('d', 'Shovel', { custom: true })]

  it('links entries to their pins', () => {
    const [row] = checklistRows([{ name: 'Shovel', pins: ['Shovel'] }], pins, [])
    expect(row.pins.map((p) => p.id)).toEqual(['c'])
    expect(row.done).toBe(false)
  })

  it('lists the pins of several names in the order the map has them', () => {
    const [row] = checklistRows([{ name: 'Either', pins: ['Shovel', 'Guest Keycard', 'Shovel'] }], pins, [])
    expect(row.pins.map((p) => p.id)).toEqual(['a', 'b', 'c'])
  })

  it('ticks an entry when any of its pins is found', () => {
    expect(checklistRows([{ name: 'Guest keycard', pins: ['Guest Keycard'] }], pins, ['b'])[0].done).toBe(true)
  })

  it('finds pins by id when they share a name', () => {
    const [row] = checklistRows([{ name: 'Second keycard', ids: ['b', 'd'] }], pins, ['a'])
    expect(row.pins.map((p) => p.id)).toEqual(['b'])
    expect(row.done).toBe(false)
  })

  it('ticks an entry of every pin only when all are found', () => {
    const entry = { name: 'Guest keycards', pins: ['Guest Keycard'], every: true }
    expect(checklistRows([entry], pins, ['a'])[0].done).toBe(false)
    expect(checklistRows([entry], pins, ['a', 'b'])[0].done).toBe(true)
    expect(checklistRows([{ ...entry, pins: ['Golden Armor'] }], pins, [])[0].done).toBe(false)
  })

  it('keeps entries the map has no pins for', () => {
    expect(checklistRows([{ name: 'Golden armor', pins: ['Golden Armor'] }], pins, [])).toEqual([{ name: 'Golden armor', done: false, pins: [] }])
  })
})
