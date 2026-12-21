import { describe, expect, it } from 'vitest'
import type { Pin } from '../game'
import { pinDescription } from '../../i18n/pins'
import { friendPin, parseMessage, sameLocations, toSharedPin, type Location } from './messages'

const at = { x: 1, y: 2, z: 3 }

it('tells whether a world has other locations than were sent', () => {
  const sent = (): Location[] => [['a', 'ruin', 'Tower', 1, 2, 3], ['b', 'camp', 'Camp', 4, 5, 6]]
  expect(sameLocations(sent(), sent())).toBe(true)
  expect(sameLocations([], [])).toBe(true)
  expect(sameLocations(sent(), sent().slice(1))).toBe(false)
  expect(sameLocations(sent(), sent().toReversed())).toBe(false)
  for (const [i, other] of ['c', 'port', 'Port', 9, 9, 9].entries()) {
    const changed = sent()
    changed[1][i] = other
    expect(sameLocations(sent(), changed)).toBe(false)
  }
})

describe('parseMessage', () => {
  it('accepts well-formed messages', () => {
    expect(parseMessage({ type: 'hello', version: 1, name: 'Ana', host: true })).toEqual({ type: 'hello', version: 1, name: 'Ana', host: true })
    expect(parseMessage({ type: 'ping', position: at, layer: 'caves' })).toEqual({ type: 'ping', position: at, layer: 'caves' })
    expect(parseMessage({ type: 'track', target: { name: 'Shovel', position: at, layer: 'surface', pinId: 'p1' } })).toEqual({
      type: 'track',
      target: { name: 'Shovel', position: at, layer: 'surface', pinId: 'p1' },
    })
    expect(parseMessage({ type: 'pins', pins: [{ id: 'a', name: 'Base', position: at, layer: 'surface', category: 'custom', extra: 1 }] })).toEqual({
      type: 'pins',
      pins: [{ id: 'a', name: 'Base', position: at, layer: 'surface', category: 'custom' }],
    })
  })

  it('reads who someone is and what they ask for', () => {
    expect(parseMessage({ type: 'hello', version: 1, name: 'Ana', player: 'id-1', teleports: true })).toEqual({ type: 'hello', version: 1, name: 'Ana', host: false, player: 'id-1', teleports: true })
    expect(parseMessage({ type: 'hello', version: 1, name: 'Ana', player: 'x'.repeat(65) })).toEqual({ type: 'hello', version: 1, name: 'Ana', host: false })
    const target = { name: 'Shovel', position: at, layer: 'surface', snapToGround: true }
    expect(parseMessage({ type: 'teleport', target, toSender: true })).toEqual({ type: 'teleport', target, toSender: true })
    expect(parseMessage({ type: 'teleport', target: { ...target, position: null } })).toBeNull()
  })

  it('reads whom to move, and where', () => {
    const target = { name: 'Ana', position: at, layer: 'surface' }
    expect(parseMessage({ type: 'hello', version: 1, name: 'Ana', moves: true })).toEqual({ type: 'hello', version: 1, name: 'Ana', host: false, moves: true })
    expect(parseMessage({ type: 'move', players: ['Bo'], target, toSender: true })).toEqual({ type: 'move', players: ['Bo'], target, toSender: true })
    for (const players of [undefined, [], 'Bo', [1], Array(65).fill('Bo')]) expect(parseMessage({ type: 'move', players, target })).toBeNull()
    expect(parseMessage({ type: 'move', players: ['Bo'] })).toBeNull()
  })

  it('rejects anything else', () => {
    expect(parseMessage(null)).toBeNull()
    expect(parseMessage('ping')).toBeNull()
    expect(parseMessage({ type: 'nope' })).toBeNull()
    expect(parseMessage({ type: 'ping', position: { x: 1, y: 2 }, layer: 'surface' })).toBeNull()
    expect(parseMessage({ type: 'ping', position: { x: Infinity, y: 0, z: 0 }, layer: 'surface' })).toBeNull()
    expect(parseMessage({ type: 'ping', position: at, layer: 'space' })).toBeNull()
    expect(parseMessage({ type: 'track', target: { name: 'x'.repeat(5000), position: at, layer: 'surface' } })).toBeNull()
    expect(parseMessage({ type: 'pins', pins: 'many' })).toBeNull()
  })

  it('takes answers it knows, to something that was asked', () => {
    expect(parseMessage({ type: 'answer', ask: 'a1', answer: 'no' })).toEqual({ type: 'answer', ask: 'a1', answer: 'no' })
    expect(parseMessage({ type: 'answer', ask: 'a1', answer: 'maybe' })).toBeNull()
    expect(parseMessage({ type: 'answer', answer: 'no' })).toBeNull()
    expect(parseMessage({ type: 'cancel', ask: 'a1' })).toEqual({ type: 'cancel', ask: 'a1' })
    expect(parseMessage({ type: 'cancel', ask: 'a'.repeat(1000) })).toBeNull()
  })

  it('keeps the good pins of a list with a bad one', () => {
    const good = { id: 'b', name: 'Base', position: at, layer: 'surface', category: 'custom' }
    expect(parseMessage({ type: 'pins', pins: [{ id: 'a' }, good] })).toEqual({ type: 'pins', pins: [good] })
  })
})

describe('shared pins', () => {
  const pin: Pin = { id: 'custom-1', category: 'custom', name: 'Base', position: at, custom: true, shared: true, icon: 'user:me.png', color: '#fff' }

  it('leave out icons only this computer has', () => {
    expect(toSharedPin(pin)).toEqual({ id: 'custom-1', name: 'Base', position: at, layer: 'surface', category: 'custom', color: '#fff' })
  })

  it('show up as the friend’s pins, credited to them', () => {
    const p = friendPin('peer1', 'Ana', toSharedPin({ ...pin, description: 'Our base' }))
    expect(p.id).toBe('friend:peer1:custom-1')
    expect(p.category).toBe('friends')
    expect(p.description).toBe('Our base')
    expect(pinDescription(p)).toBe('Shared by Ana\nOur base')
    expect(p.custom).toBeUndefined()
  })
})
