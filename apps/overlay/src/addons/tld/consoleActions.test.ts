import { describe, expect, it } from 'vitest'
import type { ConsoleAction } from '../../lib/protocol'
import { afflictionName, describeAction, isRecentAction, RECENT_ACTIONS, skillName, withRecentAction } from './consoleActions'
import { describe as describeEntry } from './entries'
import { makeGuide } from './guide'

// As the guide data names them (`tools/mapgen/tld_guide_read.py`).
const guide = makeGuide(
  'the-long-dark',
  {
    version: 1,
    items: [{ id: 'GEAR_Hatchet', name: 'GAMEPLAY_Hatchet', category: 'tools' }],
    skills: [{ id: 'ClothingRepair', name: 'GAMEPLAY_ClothingRepair' }],
    afflictions: [
      { id: 'Burns', name: 'GAMEPLAY_Burns' },
      { id: 'BurnsElectric', name: 'GAMEPLAY_Burns' },
    ],
  },
  { GAMEPLAY_Hatchet: 'Hatchet', GAMEPLAY_ClothingRepair: 'Mending', GAMEPLAY_Burns: 'Burns' },
)

describe('console names', () => {
  it("uses the game's own names from the guide, and readable ids without one", () => {
    expect(skillName(guide, 'mending')).toBe('Mending')
    expect(skillName(guide, 'ice_fishing')).toBe('Ice fishing')
    expect(afflictionName(guide, 'burns')).toBe('Burns')
    expect(afflictionName(guide, 'electric_burns')).toBe('Burns (electric)')
  })

  it('tells the two burns apart in the guide too', () => {
    expect(describeEntry(guide, 'affliction:Burns')?.title).toBe('Burns')
    expect(describeEntry(guide, 'affliction:BurnsElectric')?.title).toBe('Burns (electric)')
  })

  it('says what an action does', () => {
    expect(describeAction(guide, { action: 'add_item', item: 'GEAR_Hatchet', count: 2, condition: null })).toBe('Add 2 × Hatchet')
    expect(describeAction(guide, { action: 'add_item', item: 'GEAR_Hatchet', count: 1, condition: 40 })).toBe('Add 1 × Hatchet at 40%')
    expect(describeAction(guide, { action: 'set_skill', skill: 'mending', level: 3 })).toBe('Mending to level 3')
    expect(describeAction(guide, { action: 'set_stat', stat: 'cold', percent: 49.6 })).toBe('Warmth to 50%')
    expect(describeAction(guide, { action: 'cure', affliction: null })).toBe('Cure every affliction')
    expect(describeAction(guide, { action: 'set_time', hour: 7 })).toBe('Time to 07:00')
    expect(describeAction(guide, { action: 'spawn', animal: 'timberwolf' })).toBe('Timberwolf near you')
  })
})

describe('recent console actions', () => {
  const hatchet: ConsoleAction = { action: 'add_item', item: 'GEAR_Hatchet', count: 1, condition: null }
  const noon: ConsoleAction = { action: 'set_time', hour: 12 }

  it('keeps the latest first, once each, and not reading the status', () => {
    expect(withRecentAction([hatchet, noon], { ...noon })).toEqual([noon, hatchet])
    expect(withRecentAction([hatchet], { action: 'status' })).toEqual([hatchet])
  })

  it('keeps a few', () => {
    let recent: ConsoleAction[] = []
    for (let hour = 0; hour < 20; hour++) recent = withRecentAction(recent, { action: 'set_time', hour })
    expect(recent).toHaveLength(RECENT_ACTIONS)
    expect(recent[0]).toEqual({ action: 'set_time', hour: 19 })
  })

  it('drops saved actions of a shape it no longer runs', () => {
    expect(isRecentAction(hatchet)).toBe(true)
    expect(isRecentAction({ action: 'reveal_map' })).toBe(true)
    expect(isRecentAction({ action: 'status' })).toBe(false)
    expect(isRecentAction({ action: 'give_affliction', affliction: 'burns' })).toBe(false)
    expect(isRecentAction({ action: 'add_item', item: 'GEAR_Hatchet' })).toBe(false)
    expect(isRecentAction('set_time 12')).toBe(false)
  })
})
