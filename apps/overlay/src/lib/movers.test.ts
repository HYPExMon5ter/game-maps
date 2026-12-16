import { describe, expect, it } from 'vitest'
import { findMover, liveDestination, liveEntities, movers } from './movers'
import type { WorldSnapshot } from './protocol'

const snap: WorldSnapshot = {
  frame: 1,
  local: null,
  others: [{ id: 'p1', name: 'Alex', color: [255, 0, 0], position: { x: 1, y: 2, z: 3 }, forward: null }],
  markers: [
    { id: 'gps:1', kind: 'companion', label: 'Kelvin', icon: 'RobbyLogo', position: { x: 4, y: 5, z: 6 } },
    { id: 'gps:2', kind: 'locator', label: null, icon: 'GolfCartIcon', position: { x: 7, y: 8, z: 9 } },
  ],
}

describe('live travel', () => {
  it.each(['grounded-2', 'subnautica-2', 'stranded-deep', 'enshrouded'])('keeps players live and uses the current marker position in %s', (game) => {
    expect(liveDestination(snap, 'p1', game, 'y', 1)).toEqual({ kind: 'player', id: 'p1' })
    expect(liveDestination(snap, 'gps:1', game, 'y', 1)).toEqual({ kind: 'position', position: { x: 4, y: 5.5, z: 6 }, snap_to_ground: false })
    expect(liveDestination(snap, 'gps:2', game, 'z', 100)).toEqual({ kind: 'position', position: { x: 7, y: 8, z: 59 }, snap_to_ground: false })
  })
  it.each(['valheim', 'sunkenland', 'sons-of-the-forest'])('keeps provider entity tracking in %s', (game) => {
    expect(liveDestination(snap, 'gps:2', game, 'y', 1)).toEqual({ kind: 'player', id: 'gps:2' })
  })
  it('refuses stale or corrupt marker positions', () => {
    expect(() => liveDestination(null, 'gps:2', 'grounded-2', 'y', 1)).toThrow(/no longer/)
    const invalid = { ...snap, markers: [{ ...snap.markers![0], position: { x: 1, y: NaN, z: 2 } }] }
    expect(() => liveDestination(invalid, 'gps:1', 'grounded-2', 'y', 1)).toThrow(/valid position/)
  })
})

describe('movers', () => {
  it('lists players and companions, not other markers', () => {
    expect(movers(snap).map((m) => [m.id, m.name, m.kind])).toEqual([
      ['p1', 'Alex', 'player'],
      ['gps:1', 'Kelvin', 'companion'],
    ])
  })
  it('finds companions by id for tracking and teleports', () => {
    expect(findMover(snap, 'gps:1')?.position).toEqual({ x: 4, y: 5, z: 6 })
    expect(findMover(null, 'gps:1')).toBeUndefined()
  })
  it('includes live markers among live entities, named from their icon', () => {
    expect(liveEntities(snap).map((m) => [m.id, m.name, m.kind])).toEqual([
      ['p1', 'Alex', 'player'],
      ['gps:1', 'Kelvin', 'companion'],
      ['gps:2', 'Golf Cart', 'marker'],
    ])
    expect(findMover(snap, 'gps:2')?.icon).toBe('GolfCartIcon')
  })
  it('lists friendly creatures (Virginia) as companions, once', () => {
    const withCreatures: WorldSnapshot = {
      ...snap,
      creatures: [
        { id: 'actor:a', kind: 'friendly', name: 'Virginia', position: { x: 1, y: 1, z: 1 } },
        { id: 'actor:b', kind: 'friendly', name: 'Kelvin', position: { x: 4, y: 5, z: 6 } },
        { id: 'actor:c', kind: 'hostile', name: 'Fingers', position: { x: 0, y: 0, z: 0 } },
      ],
    }
    expect(movers(withCreatures).map((m) => [m.id, m.name, m.kind])).toEqual([
      ['p1', 'Alex', 'player'],
      ['gps:1', 'Kelvin', 'companion'],
      ['actor:a', 'Virginia', 'companion'],
    ])
    expect(findMover(withCreatures, 'actor:a')?.name).toBe('Virginia')
  })
  it('knows what a companion is in any language, for its picture', () => {
    const tame: WorldSnapshot = { ...snap, creatures: [{ id: 'w', kind: 'friendly', name: 'Волк', species: 'enemy_wolf', position: { x: 1, y: 1, z: 1 } }] }
    expect(movers(tame).map((m) => m.character)).toEqual([undefined, 'Kelvin', 'enemy_wolf'])
  })
})
