import { describe, expect, it } from 'vitest'
import type { GameEntry } from '../lib/backend'
import { applicableSettings, PAGES, SETTINGS, type SettingsContext } from './registry'

const game = (liveFeatures: boolean, id = 'g'): GameEntry => ({ id, name: 'G', process: 'g.exe', steamAppId: null, defaultHotkeys: [], liveFeatures })
const ctx = (g: GameEntry | null, window: SettingsContext['window'] = 'launcher'): SettingsContext => ({ game: g, window, onError: () => {} })
const ids = (c: SettingsContext) => applicableSettings(c).map((s) => s.id)

describe('settings registry', () => {
  it('has unique ids and something on every page, for any game', () => {
    expect(new Set(SETTINGS.map((s) => s.id)).size).toBe(SETTINGS.length)
    for (const g of [null, game(false), game(true)]) for (const p of PAGES) expect(applicableSettings(ctx(g)).some((s) => s.page === p.id), p.id).toBe(true)
  })

  it('shows per-game settings only with a game, and live ones only for live games', () => {
    expect(ids(ctx(null))).not.toContain('map-key')
    expect(ids(ctx(null))).toContain('back-key')
    expect(ids(ctx(game(false)))).toContain('map-key')
    expect(ids(ctx(game(false)))).not.toContain('creatures')
    expect(ids(ctx(game(true)))).toEqual(expect.arrayContaining(['map-key', 'creatures', 'play-together', 'connect']))
  })

  it('shows what one game has only for that game', () => {
    const special = (g: string) => applicableSettings(ctx(game(true, g))).filter((s) => s.only).map((s) => s.id)
    expect(special('g')).toEqual([])
    expect(special('valheim')).toEqual(['show-silver', 'teleport-restricted', 'resource-timers', 'share-locations'])
    expect(special('grounded-2')).toEqual(['map-orientation', 'survey-tracked'])
  })

  it('leaves what needs the map in front of the player to the map', () => {
    const onlyOnMap = ids(ctx(game(true), 'map')).filter((id) => !ids(ctx(game(true))).includes(id))
    expect(onlyOnMap).toEqual(['map-layout', 'pin-files', 'connection-check'])
  })
})
