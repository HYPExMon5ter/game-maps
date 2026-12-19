import { describe, expect, it } from 'vitest'
import type { Pin } from '../../lib/game'
import file from '../../dev/guide/the-long-dark/guide/guide.json'
import english from '../../dev/guide/the-long-dark/guide/text/en.json'
import russian from '../../dev/guide/the-long-dark/guide/text/ru.json'
import { describe as describeEntry, entry, itemOfPin, parseEntry, pinOfItem, recipeName, searchGuide } from './entries'
import { categoryName, categoryTree, duration, itemName, itemsIn, listedItems, makeGuide, pageItem, readable, type GuideFile } from './guide'

const guide = makeGuide('the-long-dark', file as GuideFile, english)
const ALL = new Set(['tld-field-guide', 'tld-crafting', 'tld-survival', 'tld-notes'])

describe('makeGuide', () => {
  it('puts variants on the page of the item they belong to', () => {
    expect(guide.variantOf.get('GEAR_HatchetImprovised')).toBe('GEAR_Hatchet')
    expect(pageItem(guide, 'GEAR_HatchetImprovised')?.id).toBe('GEAR_Hatchet')
    expect(listedItems(guide).some((i) => i.id === 'GEAR_HatchetImprovised')).toBe(false)
  })

  it('links recipes to what they make and what goes into them, tools too', () => {
    expect(guide.recipesFor.get('GEAR_CookedMeatDeer')?.map((r) => r.id)).toEqual(['cook:GEAR_CookedMeatDeer'])
    expect(guide.recipesUsing.get('GEAR_Gut')?.map((r) => r.id).sort()).toEqual(['craft:GEAR_HatchetImprovised', 'furnish:DECO_BearHideBed'])
    expect(guide.recipesUsing.get('GEAR_CookingPot')?.map((r) => r.id)).toEqual(['cook:GEAR_BirchbarkTea'])
  })

  it('finds a note by the item that holds it', () => {
    expect(guide.notesIn.get('GEAR_CanneryMemo')?.id).toBe('CanneryMemo')
  })

  it('takes text in the language, else in English, else the key', () => {
    const ru = makeGuide('the-long-dark', file as GuideFile, russian, english)
    expect(ru.text('GAMEPLAY_Hatchet')).toBe(russian.GAMEPLAY_Hatchet)
    expect(ru.text('FOUND_Sheds')).toBe(english.FOUND_Sheds)
    expect(ru.text('NO_SUCH_KEY')).toBe('NO_SUCH_KEY')
    expect(ru.english('GAMEPLAY_Hatchet')).toBe('Hatchet')
  })

  it('only gives pictures under the guide folder', () => {
    expect(guide.image('images/items/GEAR_Hatchet.webp')).toMatch(/\/games\/the-long-dark\/guide\/images\/items\/GEAR_Hatchet\.webp$/)
    expect(guide.image('../secrets.png')).toBeNull()
    expect(guide.image('images/../../x.png')).toBeNull()
    expect(guide.image('https://example.com/x.png')).toBeNull()
    expect(guide.image(undefined)).toBeNull()
  })

  it('keeps loading data with fields it does not know and entries without ids', () => {
    const odd = makeGuide('g', { version: 2, items: [{ id: 'GEAR_A', name: 'A', category: 'x', extra: 1 } as never, { name: 'no id' } as never], future: [] } as GuideFile, {})
    expect([...odd.items.keys()]).toEqual(['GEAR_A'])
  })
})

describe('the catalog', () => {
  it('lists categories in the file order, with those under them that have items', () => {
    const tree = categoryTree(guide)
    expect(tree.map((c) => c.category.id)).toEqual(['tools', 'clothing', 'provisions', 'firstaid', 'materials', 'arsenal', 'findings'])
    expect(tree.find((c) => c.category.id === 'provisions')?.children.map((c) => c.id)).toEqual(['meat', 'drinks'])
  })

  it('gives a heading to a category the file does not list', () => {
    const g = makeGuide('g', { version: 1, items: [{ id: 'GEAR_A', name: 'A', category: 'odd_things', subcategory: 'small' }] }, {})
    const tree = categoryTree(g)
    expect(tree.map((c) => c.category.id)).toEqual(['odd_things'])
    expect(tree[0].children.map((c) => c.id)).toEqual(['small'])
    expect(categoryName(g, 'odd_things')).toBe('odd things')
  })

  it('sorts a category by name', () => {
    expect(itemsIn(guide, 'feet').map((i) => i.id)).toEqual(['GEAR_InsulatedBoots', 'GEAR_WoolSocks'])
  })

  it('names what it has no entry for', () => {
    expect(readable('GEAR_RifleHuntingLodge')).toBe('Rifle Hunting Lodge')
    expect(itemName(guide, 'GEAR_BearHideDried')).toBe('Bear Hide Dried')
    expect(recipeName(guide, 'furnish:DECO_BearHideBed')).toBe('Bear Hide Bed')
    expect(duration(90)).toEqual({ hours: 1, minutes: 30 })
  })
})

describe('entries', () => {
  it('reads entry keys of known kinds only', () => {
    expect(parseEntry('recipe:craft:GEAR_HatchetImprovised')).toEqual({ kind: 'recipe', id: 'craft:GEAR_HatchetImprovised' })
    expect(parseEntry('spell:x')).toBeNull()
    expect(parseEntry(null)).toBeNull()
    expect(describeEntry(guide, entry('item', 'GEAR_Knife'))?.title).toBe('Hunting Knife')
    expect(describeEntry(guide, entry('item', 'GEAR_Nope'))).toBeNull()
  })
})

describe('searchGuide', () => {
  it('finds entries by part of their name', () => {
    expect(searchGuide(guide, 'hatch', ALL).map((h) => h.entry)).toEqual(expect.arrayContaining(['item:GEAR_Hatchet', 'recipe:craft:GEAR_HatchetImprovised']))
  })

  it("leaves out the kinds of add-ons that are off", () => {
    const hits = searchGuide(guide, 'hatch', new Set(['tld-field-guide']))
    expect(hits.every((h) => h.entry.startsWith('item:'))).toBe(true)
  })

  it('finds English names while showing another language', () => {
    const ru = makeGuide('the-long-dark', file as GuideFile, russian, english)
    const hits = searchGuide(ru, 'hatchet', ALL)
    expect(hits[0]?.entry).toBe('item:GEAR_Hatchet')
    expect(hits[0]?.title).toBe(russian.GAMEPLAY_Hatchet)
  })

  it('finds nothing for nothing', () => {
    expect(searchGuide(guide, '  ', ALL)).toEqual([])
  })
})

describe('pins', () => {
  const loot = (icon: string | undefined, name = 'x', category = 'gear'): Pin => ({ id: `gear:Scene:${name}@0,0`, category, name, position: { x: 0, y: 0, z: 0 }, ...(icon && { icon }) })

  it("finds a loot pin's item, on its page", () => {
    expect(itemOfPin(guide, loot('game:item-Hatchet'))?.id).toBe('GEAR_Hatchet')
    expect(itemOfPin(guide, loot('game:item-HatchetImprovised'))?.id).toBe('GEAR_Hatchet')
    expect(itemOfPin(guide, loot('builtin:pin'))).toBeUndefined()
    expect(itemOfPin(guide, loot(undefined))).toBeUndefined()
  })

  it("matches an item's pins and its variants', by picture or by name", () => {
    const hatchet = pinOfItem(guide.items.get('GEAR_Hatchet')!)
    expect(hatchet(loot('game:item-Hatchet'))).toBe(true)
    expect(hatchet(loot('game:item-HatchetImprovised'))).toBe(true)
    expect(hatchet(loot(undefined, 'Hatchet'))).toBe(true)
    expect(hatchet(loot(undefined, 'Hatchet', 'landmark'))).toBe(false)
    expect(hatchet({ ...loot('game:item-Hatchet'), custom: true })).toBe(false)
    expect(hatchet(loot('game:item-Knife'))).toBe(false)
  })
})
