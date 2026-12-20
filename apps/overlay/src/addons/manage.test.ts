import { Star } from 'lucide-react'
import { describe, expect, it } from 'vitest'
import { gameSettings, readSettings } from '../settings/model'
import { addonStatus, addonsSummary, dataParts, installedIds, partsToRemove, withInstalled, withOn, withRemoved, withWarnings } from './manage'
import type { AddonDef } from './types'

const addon = (id: string, extra: Partial<AddonDef> = {}): AddonDef => ({ id, games: ['g'], name: id, description: id, icon: Star, load: async () => ({}), ...extra })
const REGISTRY = [addon('guide', { dataPart: 'guide' }), addon('notes', { dataPart: 'guide' }), addon('console', { dataPart: 'guide', warning: 'It changes your save' }), addon('map', { dataPart: '3d' }), addon('plain')]
const none = { addons: [], installedAddons: [] }

describe('settings from 0.15.0', () => {
  // 0.15.0 had only the add-ons turned on, and these lists of the guide.
  const saved = { games: { 'the-long-dark': { addons: ['tld-field-guide', 'tld-console'], guideFavorites: ['item:GEAR_Hatchet'], guideRecent: ['note:a'], consoleRecent: [{ kind: 'time', hour: 6 }] } } }

  it('reads the add-ons that were on as installed and on, and keeps the guide and console lists', () => {
    const { settings } = readSettings(saved as never, ['the-long-dark'])
    const own = gameSettings(settings, 'the-long-dark')
    expect(installedIds(own)).toEqual(['tld-field-guide', 'tld-console'])
    expect(addonStatus(own, 'tld-console')).toBe('on')
    expect(addonStatus(own, 'tld-notes')).toBe('available')
    expect(own.guideFavorites).toEqual(['item:GEAR_Hatchet'])
    expect(own.guideRecent).toEqual(['note:a'])
    expect(own.consoleRecent).toEqual([{ kind: 'time', hour: 6 }])
  })

  it('keeps an add-on 0.15.0 turned on after a newer version removed it, as installed', () => {
    // Went back to 0.15.0, turned one on there, came back.
    expect(installedIds({ addons: ['notes'], installedAddons: ['guide'] })).toEqual(['guide', 'notes'])
  })
})

describe('installing and removing', () => {
  it('installs and turns on, and leaves what it does not know', () => {
    const lists = withInstalled({ addons: ['from-a-newer-version'], installedAddons: ['from-a-newer-version'] }, ['guide', 'notes'])
    expect(lists).toEqual({ installedAddons: ['from-a-newer-version', 'guide', 'notes'], addons: ['from-a-newer-version', 'guide', 'notes'] })
    expect(withInstalled(lists, ['guide'])).toEqual({ installedAddons: ['from-a-newer-version', 'notes', 'guide'], addons: ['from-a-newer-version', 'notes', 'guide'] })
  })

  it('removes: off and no longer installed', () => {
    const lists = withRemoved({ addons: ['guide', 'notes'], installedAddons: ['guide', 'notes', 'console'] }, ['notes', 'console'])
    expect(lists).toEqual({ installedAddons: ['guide'], addons: ['guide'] })
    expect(addonStatus(lists, 'notes')).toBe('available')
  })

  it('turns installed ones on and off, all at once, and no others', () => {
    const lists = { addons: ['guide'], installedAddons: ['guide', 'notes'] }
    expect(withOn(lists, ['guide', 'notes', 'console'], true)).toEqual({ addons: ['guide', 'notes'] })
    expect(withOn(lists, ['guide', 'notes', 'console'], false)).toEqual({ addons: [] })
    // Off is still installed.
    expect(addonStatus({ ...lists, addons: [] }, 'guide')).toBe('off')
  })

  it("sums up a game's add-ons", () => {
    const s = addonsSummary('g', { addons: ['notes'], installedAddons: ['guide'] }, REGISTRY)
    expect(s.all.map((a) => a.id)).toEqual(['guide', 'notes', 'console', 'map', 'plain'])
    expect(s.installed.map((a) => a.id)).toEqual(['guide', 'notes'])
    expect(s.on.map((a) => a.id)).toEqual(['notes'])
    expect(s.available.map((a) => a.id)).toEqual(['console', 'map', 'plain'])
    expect(addonsSummary('other', none, REGISTRY).all).toEqual([])
    expect(addonsSummary(null, none, REGISTRY).all).toEqual([])
  })
})

describe('their data', () => {
  it('downloads each part once for all of them', () => {
    expect(dataParts(REGISTRY)).toEqual(['guide', '3d'])
  })

  it('goes once no installed add-on needs it', () => {
    const before = { addons: ['guide', 'notes'], installedAddons: ['guide', 'notes', 'map'] }
    const removing = (ids: string[]) => partsToRemove('g', REGISTRY.filter((a) => ids.includes(a.id)), withRemoved(before, ids), REGISTRY)
    expect(removing(['notes'])).toEqual([])
    expect(removing(['guide', 'notes'])).toEqual(['guide'])
    expect(removing(['map'])).toEqual(['3d'])
    expect(removing(['plain'])).toEqual([])
  })
})

it('asks about the warnings of those being installed', () => {
  expect(withWarnings(REGISTRY).map((a) => a.id)).toEqual(['console'])
})
