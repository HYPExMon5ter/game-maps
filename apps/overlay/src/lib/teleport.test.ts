import { describe, expect, it } from 'vitest'
import grounded from '../../../../games/grounded-2/game.json'
import type { GameMap } from './game'
import { selectLanguage } from '../i18n'
import { travelNotice, travelWarning } from './teleport'
import { selectCanTeleport, useStore } from '../state/store'
import type { GameDefinition } from './game'
import type { LinkStatus, WorldSnapshot } from './protocol'

it('distinguishes pending landings and names the real destination in the selected units', async () => {
  const route = { kind: 'nearest_unlocked', destination: 'Ancient Spire', meters: 2500 } as const
  expect(travelNotice(route, 'imperial')).toContain('1.55 mi')
  expect(travelNotice({ kind: 'awaiting_ground' }, 'metric')).toMatch(/Waiting/)
  expect(travelNotice({ kind: 'sea_surface' }, 'metric')).toMatch(/surface/)
  try {
    await selectLanguage('ru')
    const text = travelNotice(route, 'metric')
    expect(text).toContain('Шпиль Древних')
    expect(text).toContain('2,50')
    expect(text).not.toContain('{{')
  } finally {
    await selectLanguage('en', null)
  }
})

it('allows hosts and guests only on the map of the living, loaded character', () => {
  const state = useStore.getInitialState()
  const game = grounded as GameDefinition
  const status: LinkStatus = { game_id: game.id, state: 'connected', capabilities: { teleport: true, live_location: true, hotkeys: true, other_players: true }, pid: 1, message: null }
  const snapshot: WorldSnapshot = {
    frame: 1, world: { id: state.world.id, name: null, kind: 'joined' },
    local: { position: { x: 2, y: 1, z: 1 }, forward: null, layer: 'surface' }, others: [],
  }
  const joined = { ...state, status, game, snapshot }
  expect(selectCanTeleport(joined)).toBe(true)
  expect(selectCanTeleport({ ...joined, snapshot: { ...snapshot, world: undefined } })).toBe(true)
  expect(selectCanTeleport({ ...joined, snapshot: { ...snapshot, local: null } })).toBe(false)
  expect(selectCanTeleport({ ...joined, snapshot: { ...snapshot, dying: true } })).toBe(false)
  expect(selectCanTeleport({ ...joined, world: { ...state.world, id: 'other' } })).toBe(false)
  expect(selectCanTeleport({ ...joined, status: { ...status, game_id: 'another' } })).toBe(false)
})

describe('hazardous destinations', () => {
  const map = grounded.maps[0] as GameMap
  const spawn = { x: 1382, y: 148, z: -1353 }
  const bismuth = { x: 1947.14, y: -144.3, z: 1923.25 }
  it('catches the Abyss with or without height and before the first player sample', () => {
    expect(travelWarning(map, spawn, bismuth)?.area).toBe('The Abyss')
    expect(travelWarning(map, undefined, { ...bismuth, y: 0 })?.warning).toContain('pressure')
  })
  it('allows normal travel, leaving the Abyss and travel within it', () => {
    expect(travelWarning(map, bismuth, spawn)).toBeUndefined()
    expect(travelWarning(map, bismuth, { ...bismuth, x: 1800 })).toBeUndefined()
    expect(travelWarning(map, spawn, { ...spawn, x: 30 })).toBeUndefined()
    expect(travelWarning({ ...map, areas: undefined }, spawn, bismuth)).toBeUndefined()
  })
})
