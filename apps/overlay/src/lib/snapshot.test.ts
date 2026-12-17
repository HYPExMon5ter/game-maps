import { describe, expect, it } from 'vitest'
import type { CompanionStatus, SnapshotUpdate, WorldSnapshot } from './protocol'
import { applyUpdate } from './snapshot'

const local = { position: { x: 1, y: 2, z: 3 }, forward: null, layer: 'surface' as const }
const kelvin: CompanionStatus = { id: 'kelvin', name: 'Kelvin', position: { x: 0, y: 0, z: 0 }, alive: true, injured: false, activity: null, stats: [] }

const snapshot: WorldSnapshot = {
  frame: 1,
  local,
  others: [],
  markers: [{ id: 'm', kind: 'locator', label: null, icon: null, position: { x: 0, y: 0, z: 0 } }],
  companions: [kelvin],
  environment: { day: 3, hour: 9, minute: 30, season: null, weather: null },
  progress: ['boss'],
  visited: [{ x: 5, y: 0, z: 5 }],
  dying: true,
  indoors: true,
  dropped_bag: { x: 9, y: 9, z: 9 },
}

const update = (more: Partial<SnapshotUpdate> = {}): SnapshotUpdate => ({ frame: 2, local, others: [], ...more })

describe('applyUpdate', () => {
  it('keeps the lists an update leaves out', () => {
    const next = applyUpdate(snapshot, update())
    expect(next?.markers).toBe(snapshot.markers)
    expect(next?.progress).toBe(snapshot.progress)
    expect(next?.visited).toBe(snapshot.visited)
    expect(next?.frame).toBe(2)
  })

  it('takes the lists an update carries, empty ones too', () => {
    const next = applyUpdate(snapshot, update({ progress: [], visited: [{ x: 1, y: 0, z: 1 }], markers: [] }))
    expect(next?.progress).toEqual([])
    expect(next?.visited).toEqual([{ x: 1, y: 0, z: 1 }])
    expect(next?.markers).toEqual([])
  })

  it('clears what every update says, when it says nothing', () => {
    const next = applyUpdate(snapshot, update())
    expect(next?.dying).toBe(false)
    expect(next?.indoors).toBe(false)
    expect(next?.dropped_bag).toBeUndefined()
    expect(next?.companions).toBeUndefined()
    expect(next?.environment).toBeUndefined()
  })

  it('keeps companions and the time as they were while they say the same', () => {
    const same = applyUpdate(snapshot, update({ companions: [{ ...kelvin }], environment: { ...snapshot.environment! } }))
    expect(same?.companions).toBe(snapshot.companions)
    expect(same?.environment).toBe(snapshot.environment)
    const moved = applyUpdate(snapshot, update({ companions: [{ ...kelvin, injured: true }], environment: { ...snapshot.environment!, minute: 31 } }))
    expect(moved?.companions).not.toBe(snapshot.companions)
    expect(moved?.companions?.[0].injured).toBe(true)
    expect(moved?.environment?.minute).toBe(31)
  })

  it('keeps the palette until the game says another', () => {
    const palette = { accent: '#ff9d2e', surface: '#2a1c12' }
    const first = applyUpdate(snapshot, update({ palette }))
    expect(first?.palette).toEqual(palette)
    expect(applyUpdate(first!, update())?.palette).toBe(first?.palette)
    expect(applyUpdate(first!, update({ palette: { ...palette } }))?.palette).toBe(first?.palette)
    expect(applyUpdate(first!, update({ palette: { accent: '#00ff00' } }))?.palette).toEqual({ accent: '#00ff00' })
  })

  it('is no world once the game has left it', () => {
    expect(applyUpdate(snapshot, update({ local: null }))).toBeNull()
    const friend = { id: '1', name: 'A', color: null, position: { x: 0, y: 0, z: 0 }, forward: null }
    expect(applyUpdate(snapshot, update({ local: null, others: [friend] }))?.others).toEqual([friend])
  })
})
