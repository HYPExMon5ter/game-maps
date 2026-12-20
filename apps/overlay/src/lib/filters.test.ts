import { describe, expect, it } from 'vitest'
import { filterGroups, isItemVisible, isPinVisible, isSection, onlyFilters, pinRanks, shownPins, withCategories, withItem, withSection, type Filters, type FilterSection } from './filters'
import { withFriendsCategory, type Category, type GameDefinition, type Pin } from './game'

const ore: Category = { id: 'ore', name: 'Ore', color: '#000', icon: 'builtin:gem', visible: false, split: true, mergeNames: { 'Iron vein': 'Iron' } }
const fish: Category = { id: 'fish', name: 'Fish', color: '#000', icon: 'builtin:gem', visible: true }
const custom: Category = { id: 'custom', name: 'My Pins', color: '#fff', icon: 'builtin:pin', visible: true }
const game = { categories: [ore, fish, custom], groups: [{ id: 'nature', name: 'Nature', categories: ['ore', 'fish'] }] } as GameDefinition
const pin = (id: string, category: string, name: string): Pin => ({ id, category, name, position: { x: 0, y: 0, z: 0 } })
const pins = [pin('1', 'ore', 'Iron'), pin('2', 'ore', 'Iron vein'), pin('3', 'ore', 'Copper'), pin('4', 'fish', 'Shark')]
const none: Filters = { hiddenCategories: [], shownCategories: [] }

describe('filterGroups', () => {
  const [nature, own] = filterGroups(game, pins, new Set(['1']))

  it('splits a category into kinds, most common first, and adds up what they hold', () => {
    expect(nature.items.map((i) => [i.label, i.total, i.found])).toEqual([['Iron', 2, 1], ['Copper', 1, 0], ['Fish', 1, 0]])
    expect([nature.total, nature.found]).toEqual([4, 1])
  })

  it('keeps a split category together under its own heading', () => {
    expect(nature.rows.map((row) => [row.label, row.total, isSection(row) ? row.items.map((i) => i.label) : null])).toEqual([['Ore', 3, ['Iron', 'Copper']], ['Fish', 1, null]])
  })

  it('lists a group that is one category without repeating it', () => {
    const alone = { ...game, groups: [{ id: 'ores', name: 'Ores', categories: ['ore'] }] }
    expect(filterGroups(alone, pins, new Set())[0].rows.map((row) => row.label)).toEqual(['Iron', 'Copper'])
  })

  it('divides a long list by its kind groups, and leaves the rest under the category', () => {
    const metals = { ...ore, kindGroups: [{ name: 'Metals', kinds: ['Iron', 'Copper'] }, { name: 'Empty', kinds: ['Mithril'] }] }
    const more = [...pins, pin('5', 'ore', 'Salt'), pin('6', 'ore', 'Coal')]
    const [{ rows }] = filterGroups({ ...game, categories: [metals, fish, custom] }, more, new Set())
    expect(rows.map((row) => [row.label, isSection(row) ? row.items.map((i) => i.label) : null])).toEqual([['Metals', ['Iron', 'Copper']], ['Ore', ['Coal', 'Salt']], ['Fish', null]])
  })

  it('puts what no group holds in Pins', () => {
    expect(own.name).toBe('Pins')
    expect(own.items.map((i) => i.key)).toEqual(['custom'])
  })

  it('separates the game’s live markers from personal and shared pins', () => {
    const [, live, saved] = filterGroups(withFriendsCategory(game), pins, new Set())
    expect(live.items.map((i) => i.key)).toEqual(['game-markers'])
    expect(saved.items.map((i) => i.key)).toEqual(['custom', 'friends'])
  })

  it('keeps a split category with nothing in it yet as one line', () => {
    expect(filterGroups(game, [], new Set())[0].items.map((i) => i.key)).toEqual(['ore', 'fish'])
  })
})

describe('category pictures', () => {
  it('are the one all its pins share, never just the first', () => {
    const shown = (...icons: string[]) => filterGroups(game, icons.map((icon, i) => ({ ...pin(`${i}`, 'fish', `Fish ${i}`), icon })), new Set())[0].items.find((item) => item.category.id === 'fish')?.icon
    expect(shown('game:creature-Shark', 'game:creature-Shark')).toBe('game:creature-Shark')
    expect(shown('game:creature-Shark', 'game:creature-Marlin')).toBeUndefined()
  })

  it('give a kind the picture of its first pin that has one', () => {
    const veins = [pin('1', 'ore', 'Iron vein'), { ...pin('2', 'ore', 'Iron'), icon: 'game:iron', color: '#111' }]
    const iron = filterGroups(game, veins, new Set())[0].items.find((item) => item.label === 'Iron')
    expect([iron?.icon, iron?.color]).toEqual(['game:iron', '#111'])
  })
})

describe('visibility', () => {
  it('has kinds follow their category until they are set', () => {
    expect(isPinVisible(ore, pins[0], none)).toBe(false)
    const shown = withCategories(none, ['ore'], true)
    expect(isPinVisible(ore, pins[0], shown)).toBe(true)
    const noIron = withItem(shown, 'ore/Iron', false)
    expect(isPinVisible(ore, pins[0], noIron)).toBe(false)
    expect(isPinVisible(ore, pins[1], noIron)).toBe(false)
    expect(isPinVisible(ore, pins[2], noIron)).toBe(true)
  })

  it('keeps tracked and selected cave pins through category filters while respecting fog', () => {
    const shown = shownPins(pins, new Map([[ore.id, ore], [fish.id, fish]]), none, new Set(['2']), {
      selected: '1', tracked: '2', showFound: false, hiddenByFog: (pin) => pin.id === '4',
    })
    expect(shown.map((v) => v.pin.id)).toEqual(['1', '2'])
  })

  it('filters many pins as it does each one, and has them share their looks', () => {
    const categories = new Map([ore, { ...fish, size: 'small' as const }].map((c) => [c.id, c]))
    const more = [...pins, { ...pins[0], id: '5', icon: 'game:iron' }, { ...pins[0], id: '6', icon: 'game:iron', color: '#111' }, { ...pins[1], id: '7', icon: 'game:iron' }, pin('8', 'gone', 'Odd')]
    for (const filters of [none, withItem(none, 'ore/Iron', true), withItem(withCategories(none, ['ore'], true), 'ore/Copper', false), withCategories(none, ['fish'], false)]) {
      const shown = shownPins(more, categories, filters, new Set(), { selected: null, showFound: true })
      expect(shown.map((v) => v.pin)).toEqual(more.filter((p) => isPinVisible(categories.get(p.category), p, filters)))
    }
    const all = shownPins(more, categories, withCategories(none, ['ore'], true), new Set(), { selected: null, showFound: true })
    const look = (id: string) => all.find((v) => v.pin.id === id)!.look
    expect(look('1')).toBe(look('3'))
    expect(look('5')).toBe(look('7'))
    expect([look('5').icon, look('5').color, look('6').color, look('4').scale, look('8').icon]).toEqual(['game:iron', '#000', '#111', 0.74, 'builtin:pin'])
  })

  it('shows one kind while its category is off', () => {
    expect(isPinVisible(ore, pins[0], withItem(none, 'ore/Iron', true))).toBe(true)
    expect(isPinVisible(ore, pins[2], withItem(none, 'ore/Iron', true))).toBe(false)
  })

  it('clears kinds when the whole category is set', () => {
    const filters = withCategories(withItem(none, 'ore/Iron', false), ['ore'], true)
    expect(filters).toEqual({ hiddenCategories: [], shownCategories: ['ore'] })
  })

  it('sets a whole category at its heading, and only its own kinds at part of one', () => {
    const heading = filterGroups(game, pins, new Set())[0].rows[0] as FilterSection
    expect(withSection(withItem(none, 'ore/Iron', false), heading, true)).toEqual({ hiddenCategories: [], shownCategories: ['ore'] })
    const part = { ...heading, keys: ['ore/Iron'] }
    const shown = withSection(none, part, true)
    expect(pins.map((p) => isPinVisible(game.categories.find((c) => c.id === p.category), p, shown))).toEqual([true, true, false, true])
  })

  it('shows only one thing, a kind or a whole category', () => {
    const iron = onlyFilters(game.categories, ['ore/Iron'])
    expect(pins.filter((p) => isPinVisible(game.categories.find((c) => c.id === p.category), p, iron)).map((p) => p.id)).toEqual(['1', '2'])
    const onlyFish = onlyFilters(game.categories, ['fish'])
    expect(pins.filter((p) => isPinVisible(game.categories.find((c) => c.id === p.category), p, onlyFish)).map((p) => p.id)).toEqual(['4'])
    const [nature] = filterGroups(game, pins, new Set())
    expect(nature.items.map((i) => isItemVisible(i, iron))).toEqual([true, false, false])
  })
})

describe('visual order', () => {
  it('ranks large badges over the rest, and personal pins over all of them', () => {
    const rank = pinRanks([{ ...ore, size: 'small' }, fish, { ...custom, id: 'boss', size: 'large' }])
    const order = [pin('a', 'ore', 'Iron'), pin('b', 'fish', 'Shark'), pin('c', 'boss', 'Queen'), { ...pin('d', 'custom', 'Home'), custom: true }]
    expect(order.sort((a, b) => rank(a) - rank(b)).map((p) => p.id)).toEqual(['d', 'c', 'b', 'a'])
  })
})
