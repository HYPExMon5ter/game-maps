import { Star } from 'lucide-react'
import { describe, expect, it } from 'vitest'
import type { Category, Pin } from '../lib/game'
import { DEFAULT_SETTINGS, gameSettings } from '../settings/model'
import { partState } from '../state/backendState'
import type { PackStatus } from '../lib/backend'
import { boundsOf, filterKeys } from './nav'
import { entryOnPage, guidePages, pageToShow } from './pages'
import { addonsOf, addonsOn, ADDONS, hasAddons } from './registry'
import { RECENT, withRecent } from './state'
import type { AddonDef, AddonModule, GuidePage } from './types'

const noop = () => null

describe('the registry', () => {
  it("gives every add-on a unique id, games, and its data part's name", () => {
    expect(new Set(ADDONS.map((a) => a.id)).size).toBe(ADDONS.length)
    for (const a of ADDONS) {
      expect(a.games.length).toBeGreaterThan(0)
      expect(a.dataPart === undefined || a.dataPart === 'guide').toBe(true)
    }
  })

  it("lists a game's add-ons, and those on in the registry's order", () => {
    expect(addonsOf('the-long-dark').map((a) => a.id)).toEqual(['tld-field-guide', 'tld-crafting', 'tld-survival', 'tld-notes', 'tld-console'])
    expect(addonsOf('valheim')).toEqual([])
    expect(addonsOf(null)).toEqual([])
    expect(addonsOn('the-long-dark', ['tld-notes', 'gone', 'tld-field-guide']).map((a) => a.id)).toEqual(['tld-field-guide', 'tld-notes'])
    // Another game's add-on isn't on for this one.
    expect(addonsOn('valheim', ['tld-notes'])).toEqual([])
  })

  it('gives a way to add-ons only to games that have some, from the registry', () => {
    // Only The Long Dark today: the other games get no add-ons button and no settings row.
    for (const id of ['sons-of-the-forest', 'sunkenland', 'valheim', 'stranded-deep', 'grounded-2', 'enshrouded', 'subnautica-2']) expect(hasAddons(id)).toBe(false)
    expect(hasAddons('the-long-dark')).toBe(true)
    expect(hasAddons(null)).toBe(false)
    // A game has them as soon as the registry has one for it.
    const future = { ...ADDONS[0], id: 'valheim-guide', games: ['valheim'] }
    expect(hasAddons('valheim', [...ADDONS, future])).toBe(true)
  })

  it('has every add-on off and not installed by default', () => {
    expect(gameSettings(DEFAULT_SETTINGS, 'the-long-dark').addons).toEqual([])
    expect(gameSettings(DEFAULT_SETTINGS, 'the-long-dark').installedAddons).toEqual([])
  })

  it('loads nothing until asked', () => {
    // Asking which pins an add-on is for loads none of its code.
    const pin: Pin = { id: 'gear:A:b@0,0', category: 'gear', name: 'b', position: { x: 0, y: 0, z: 0 }, icon: 'game:item-Hatchet' }
    const guide = ADDONS.find((a) => a.id === 'tld-field-guide')!
    expect(guide.pins?.(pin)).toBe(true)
    expect(guide.pins?.({ ...pin, custom: true })).toBe(false)
  })
})

describe('recent entries', () => {
  it('puts the latest first, once, and keeps so many', () => {
    expect(withRecent(['a', 'b'], 'b')).toEqual(['b', 'a'])
    const full = Array.from({ length: RECENT }, (_, i) => `e${i}`)
    const next = withRecent(full, 'new')
    expect(next).toHaveLength(RECENT)
    expect(next[0]).toBe('new')
    expect(next).not.toContain(`e${RECENT - 1}`)
  })
})

describe('the guide panel', () => {
  const page = (id: string, kinds?: string[]): GuidePage<unknown> => ({ id, title: id, icon: Star, kinds, Component: noop })
  const module = (...pages: GuidePage<unknown>[]): Pick<AddonDef, never> & { module: AddonModule; data: unknown } => ({ module: { pages }, data: pages[0]?.id })
  const starred = page('starred')
  const pages = guidePages([module(page('catalog', ['item']), starred), module(page('crafting', ['recipe']), starred), module(page('notes', ['note']), starred)])

  it('shows a shared page once, after the pages that open entries', () => {
    expect(pages.map((p) => p.page.id)).toEqual(['catalog', 'crafting', 'notes', 'starred'])
  })

  it('opens the page asked for, else the one for the entry, else the first', () => {
    expect(pageToShow(pages, 'notes', null)?.page.id).toBe('notes')
    expect(pageToShow(pages, null, 'recipe:x')?.page.id).toBe('crafting')
    expect(pageToShow(pages, 'gone', 'item:x')?.page.id).toBe('catalog')
    expect(pageToShow(pages, null, null)?.page.id).toBe('catalog')
    expect(pageToShow([], null, null)).toBeUndefined()
  })

  it("gives a page only an entry of a kind it opens", () => {
    expect(entryOnPage(pageToShow(pages, null, 'recipe:x'), 'recipe:x')).toBe('recipe:x')
    expect(entryOnPage(pageToShow(pages, 'starred', 'recipe:x'), 'recipe:x')).toBeNull()
  })
})

describe('showing pins on the map', () => {
  const category = (id: string, split?: boolean): Category => ({ id, name: id, color: '#fff', icon: 'builtin:pin', visible: true, ...(split && { split: true }) })
  const pin = (category: string, name: string, x = 0, z = 0): Pin => ({ id: `${category}:${name}@${x},${z}`, category, name, position: { x, y: 0, z } })

  it('turns on the kinds of split categories, and whole other ones', () => {
    const categories = new Map([
      ['gear', category('gear', true)],
      ['landmark', category('landmark')],
    ])
    const keys = filterKeys([pin('gear', 'Hatchet'), pin('gear', 'Hatchet', 5), pin('landmark', 'Camp Office')], categories)
    expect(keys).toHaveLength(2)
    expect(keys).toContain('landmark')
    expect(keys.find((k) => k.startsWith('gear/'))).toBeDefined()
  })

  it('frames them', () => {
    expect(boundsOf([pin('a', 'a', -5, 2), pin('a', 'b', 10, -3)], 'x', 'z')).toEqual({ minEast: -5, maxEast: 10, minNorth: -3, maxNorth: 2 })
    expect(boundsOf([], 'x', 'z')).toBeNull()
  })
})

describe("an add-on's data", () => {
  const pack = (extras: Partial<PackStatus['extras']>, available?: number) => ({ game_id: 'g', extras, available: available === undefined ? null : { extras: { guide: { size: available } } } }) as unknown as PackStatus

  it('is here, downloading, to get, or not published', () => {
    expect(partState(pack({ guide: { installed: '1' } } as never), 'guide')).toEqual({ state: 'installed' })
    expect(partState(pack({ guide: { downloading: { received: 5, total: 10 } } } as never), 'guide')).toEqual({ state: 'downloading', progress: 0.5, total: 10 })
    expect(partState(pack({}, 24), 'guide')).toEqual({ state: 'available', size: 24, error: null })
    expect(partState(pack({}), 'guide')).toEqual({ state: 'none' })
    expect(partState(undefined, 'guide')).toEqual({ state: 'none' })
  })
})
