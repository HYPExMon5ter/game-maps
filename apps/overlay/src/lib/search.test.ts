import { describe, expect, it, vi } from 'vitest'
import { languageRevision, selectLanguage } from '../i18n'
import type { Category, Pin } from './game'
import { PinSearch, prepareSearch, searchPins, searchReady } from './search'

const categories: Category[] = [
  { id: 'weapon', name: 'Weapons & Armor', color: '#f00', icon: 'game:KnightVIcon', visible: true },
  { id: 'tool', name: 'Tools & Gear', color: '#0f0', icon: 'game:WrenchIcon', visible: true },
]
const pin = (id: string, name: string, category: string, description?: string): Pin => ({
  id,
  name,
  category,
  description,
  position: { x: 0, y: 0, z: 0 },
})
const pins = [
  pin('1', 'Shotgun', 'weapon'),
  pin('2', 'Rope Gun', 'tool', 'Fires a zipline rope'),
  pin('3', 'Modern Axe', 'tool'),
  pin('4', 'Golden Armor', 'weapon'),
]

describe('PinSearch', () => {
  const s = new PinSearch(pins, categories)

  it('matches by prefix and tolerates typos', () => {
    expect(s.search('shot')).toEqual(['1'])
    expect(s.search('shotgum')).toContain('1')
  })

  it('searches categories and descriptions', () => {
    expect(s.search('weapons').sort()).toEqual(['1', '4'])
    expect(s.search('zipline')).toEqual(['2'])
  })

  it('prefers an exact description over a similar name, while retaining typo recovery', () => {
    const index = new PinSearch([pin('a', 'Ranger Outpost', 'tool'), pin('b', 'Coat', 'tool', 'Masked Stranger gear')], categories)
    expect(index.search("Stranger's")).toEqual(['b'])
    expect(index.search('stranjer')).toContain('b')
  })

  it('matches diacritics and short Chinese words in either direction', () => {
    const index = new PinSearch([pin('a', 'Estación', 'tool'), pin('b', '松果碎片', 'tool')], categories)
    expect(index.search('estacion')).toEqual(['a'])
    expect(index.search('松果')).toEqual(['b'])
  })

  it('folds ё for Russian keyboards but keeps й and и distinct', () => {
    const index = new PinSearch([pin('1', 'Ёлка', 'tool'), pin('2', 'Май', 'tool'), pin('3', 'Маи', 'tool')], categories)
    expect(index.search('елка')).toEqual(['1'])
    expect(index.search('май')).toEqual(['2'])
    expect(index.search('маи')).toEqual(['3'])
  })

  it('finds a name of two words typed as one', () => {
    const index = new PinSearch([pin('a', 'Cat Tail Stalk', 'tool'), pin('b', 'Catalogue', 'tool')], categories)
    expect(index.search('cattail')).toEqual(['a'])
    expect(index.search('cat tail')).toEqual(['a'])
    expect(index.search('tailstalk')).toEqual(['a'])
    expect(s.search('ropegun')).toEqual(['2'])
  })

  it('requires every term to match', () => {
    expect(s.search('modern axe')).toEqual(['3'])
  })

  it('returns nothing for blank queries', () => {
    expect(s.search('   ')).toEqual([])
  })
})

describe('prepareSearch', () => {
  // More than one slice of them, however quick the computer: the clock is looked at every 32.
  const many = () => Array.from({ length: 200 }, (_, i) => pin(`m${i}`, i % 2 ? `Rope ${i}` : `Axe ${i}`, 'tool'))
  const never = new AbortController().signal

  it('finds what an index made in one go would', async () => {
    const all = many()
    expect(searchReady(all, categories, languageRevision())).toBe(false)
    expect(await prepareSearch(all, categories, languageRevision(), never)).toBe(true)
    expect(searchReady(all, categories, languageRevision())).toBe(true)
    const once = new PinSearch(all, categories)
    for (const query of ['rope', 'axe 12', 'tools', 'rop 7']) expect(searchPins(all, [], categories, query)).toEqual(once.search(query))
  })

  it('leaves the page time in between, and stops when called off or the language changes', async () => {
    // Every look at the clock says the time is up.
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 100))
    try {
      const all = many()
      const abort = new AbortController()
      const calledOff = prepareSearch(all, categories, languageRevision(), abort.signal)
      abort.abort()
      expect(await calledOff).toBe(false)
      // It waits for its next slice until the language has loaded, however long that takes.
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      const overtaken = prepareSearch(all, categories, languageRevision(), never)
      await selectLanguage('es')
      vi.runAllTimers()
      vi.useRealTimers()
      expect(await overtaken).toBe(false)
      expect(searchReady(all, categories, languageRevision())).toBe(false)
      expect(await prepareSearch(all, categories, languageRevision(), never)).toBe(true)
    } finally {
      vi.useRealTimers()
      clock.mockRestore()
      await selectLanguage('en')
    }
  })
})

describe('searchPins', () => {
  const own = [pin('mine', 'Rope Bridge', 'custom'), pin('camp', 'Base camp', 'custom')]

  it('ranks own pins among the game’s as one index of all of them would', () => {
    const together = new PinSearch([...pins, ...own], categories)
    for (const query of ['rope', 'camp', 'gun', 'weapons']) expect(searchPins(pins, own, categories, query)).toEqual(together.search(query))
  })

  it('follows own pins as they come and go', () => {
    expect(searchPins(pins, own, categories, 'bridge')).toEqual(['mine'])
    expect(searchPins(pins, [pin('mine', 'Cellar', 'custom')], categories, 'bridge')).toEqual([])
    expect(searchPins(pins, [pin('mine', 'Cellar', 'custom')], categories, 'cellar')).toEqual(['mine'])
    expect(searchPins(pins, [], categories, 'cellar')).toEqual([])
    expect(searchPins(pins, [], categories, 'shot')).toEqual(['1'])
  })

  it('leaves out an own pin with an id that is taken', () => {
    const taken = [pin('1', 'Lighthouse', 'custom'), pin('x', 'Harbour', 'custom'), pin('x', 'Jetty', 'custom')]
    expect(searchPins(pins, taken, categories, 'lighthouse')).toEqual([])
    expect(searchPins(pins, taken, categories, 'harbour')).toEqual(['x'])
    expect(searchPins(pins, taken, categories, 'jetty')).toEqual([])
    expect(searchPins(pins, [], categories, 'shot')).toEqual(['1'])
  })
})
