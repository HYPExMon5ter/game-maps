import { describe, expect, it } from 'vitest'
import type { Pin } from '../../lib/game'
import file from '../../dev/guide/the-long-dark/guide/guide.json'
import english from '../../dev/guide/the-long-dark/guide/text/en.json'
import russian from '../../dev/guide/the-long-dark/guide/text/ru.json'
import { describe as describeEntry, entry, itemOfPin, parseEntry, pinOfItem, pinOfNote, recipeName, searchGuide } from './entries'
import { categoryName, categoryTree, difficultyName, duration, itemName, itemsIn, listedItems, makeGuide, pageItem, readable, stationName, type GuideFile } from './guide'

const guide = makeGuide('the-long-dark', file as GuideFile, english)
const ru = makeGuide('the-long-dark', file as GuideFile, russian, english)
const ALL = new Set(['tld-field-guide', 'tld-crafting', 'tld-survival', 'tld-notes'])
const ids = (list: { id: string }[] | undefined) => list?.map((x) => x.id).sort()

describe('makeGuide', () => {
  it('puts variants on the page of the item they belong to, from either side', () => {
    expect(guide.variantOf.get('GEAR_HatchetImprovised')).toBe('GEAR_Hatchet')
    expect(pageItem(guide, 'GEAR_HatchetImprovised')?.id).toBe('GEAR_Hatchet')
    expect(listedItems(guide).some((i) => i.id === 'GEAR_HatchetImprovised')).toBe(false)

    const onlyVariantOf = makeGuide('g', { version: 1, items: [{ id: 'GEAR_A', name: 'A', category: 'x' }, { id: 'GEAR_B', name: 'B', category: 'x', variantOf: 'GEAR_A' }] }, {})
    expect(onlyVariantOf.variantOf.get('GEAR_B')).toBe('GEAR_A')
  })

  it('links recipes to what they make, furnishings too, and to what goes into them', () => {
    expect(ids(guide.recipesFor.get('GEAR_CookedMeatDeer'))).toEqual(['cook:GEAR_RawMeatDeer'])
    expect(ids(guide.recipesFor.get('OBJ_RugBear_A_Prefab'))).toEqual(['BLUEPRINT_DECO_BearRug'])
    expect(ids(guide.recipesUsing.get('GEAR_ScrapMetal'))).toEqual(['BLUEPRINT_GEAR_Bullet_A', 'BLUEPRINT_GEAR_HatchetImprovised_A'])
    expect(ids(guide.recipesUsing.get('GEAR_Knife'))).toEqual(['BLUEPRINT_DECO_BearRug'])
    expect(ids(guide.trainedBy.get('Gunsmithing'))).toEqual(['BLUEPRINT_GEAR_Bullet_A'])
  })

  it('links items to what harvests into, repairs, cures into and treats with them', () => {
    expect(ids(guide.harvestedFrom.get('GEAR_Cloth'))).toEqual(['GEAR_WoolSocks'])
    expect(ids(guide.repairs.get('GEAR_Cloth'))).toEqual(['GEAR_WoolSocks'])
    expect(ids(guide.repairs.get('GEAR_Whetstone'))).toEqual(['GEAR_Hatchet'])
    expect(ids(guide.curedFrom.get('GEAR_BearHideDried'))).toEqual(['GEAR_BearHide'])
    expect(ids(guide.books.get('Archery'))).toEqual(['GEAR_BookArchery'])
    // A remedy and an alternate one with the same item: the affliction once.
    expect(ids(guide.treats.get('GEAR_HeavyBandage'))).toEqual(['Burns'])
  })

  it('keeps one of two notes with the same title and text, with both items', () => {
    expect([...guide.notes.keys()]).toEqual(['GEAR_BackerNote1B', 'GEAR_BackerNote2B', 'GEAR_PolaroidTower', 'GEAR_TrainBrakeLever'])
    expect(guide.notesIn.get('GEAR_TrainThrottleLever')?.id).toBe('GEAR_TrainBrakeLever')
    expect(guide.noteItems.get('GEAR_TrainBrakeLever')).toEqual(['GEAR_TrainBrakeLever', 'GEAR_TrainThrottleLever'])
  })

  it('takes text in the language, else in English, else the key', () => {
    expect(ru.text('GAMEPLAY_Hatchet')).toBe(russian.GAMEPLAY_Hatchet)
    expect(ru.text('GAMEPLAY_Toque')).toBe(english.GAMEPLAY_Toque)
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
    expect(tree.map((c) => c.category.id)).toEqual(['food', 'clothing', 'material', 'tool', 'firstaid'])
    expect(tree.find((c) => c.category.id === 'clothing')?.children.map((c) => c.id)).toEqual(['clothing.feet', 'clothing.head'])
    expect(categoryName(guide, 'food.food-fish')).toBe('Fish')
  })

  it('gives a heading to a category the file does not list', () => {
    const g = makeGuide('g', { version: 1, items: [{ id: 'GEAR_A', name: 'A', category: 'odd_things', subcategory: 'odd_things.small' }] }, {})
    const tree = categoryTree(g)
    expect(tree.map((c) => c.category.id)).toEqual(['odd_things'])
    expect(tree[0].children.map((c) => c.id)).toEqual(['odd_things.small'])
    expect(categoryName(g, 'odd_things')).toBe('odd things')
    expect(categoryName(g, 'odd_things.small')).toBe('small')
  })

  it('sorts a category by name', () => {
    expect(itemsIn(guide, 'clothing.feet').map((i) => i.id)).toEqual(['GEAR_InsulatedBoots', 'GEAR_WoolSocks'])
  })

  it('names what it has no entry for', () => {
    expect(readable('GEAR_RifleHuntingLodge')).toBe('Rifle Hunting Lodge')
    expect(itemName(guide, 'GEAR_Nope')).toBe('Nope')
    expect(itemName(guide, 'OBJ_RugBear_A_Prefab')).toBe('Bear Skin Rug')
    expect(recipeName(guide, 'BLUEPRINT_DECO_BearRug')).toBe('Bear Skin Rug')
    expect(duration(90)).toEqual({ hours: 1, minutes: 30 })
  })

  it('names difficulties and stations as the game does, else by their id', () => {
    expect(difficultyName(ru, 'Interloper')).toBe(russian.GAMEPLAY_Interloper)
    expect(difficultyName(guide, 'Custom')).toBe('Custom')
    expect(stationName(guide, 'ammo_workbench')).toBe('Ammunition workbench')
    expect(stationName(guide, 'forge')).toBe('forge')
  })
})

describe('entries', () => {
  it('reads entry keys of known kinds only', () => {
    expect(parseEntry('recipe:cook:GEAR_RawMeatDeer')).toEqual({ kind: 'recipe', id: 'cook:GEAR_RawMeatDeer' })
    expect(parseEntry('spell:x')).toBeNull()
    expect(parseEntry(null)).toBeNull()
    expect(describeEntry(guide, entry('item', 'GEAR_Knife'))?.title).toBe('Hunting Knife')
    expect(describeEntry(guide, entry('item', 'GEAR_Nope'))).toBeNull()
  })

  it('describes a furnishing by what it makes, and notes and afflictions by their kind', () => {
    expect(describeEntry(guide, entry('recipe', 'BLUEPRINT_DECO_BearRug'))).toMatchObject({ title: 'Bear Skin Rug', kind: 'Furnishing' })
    expect(describeEntry(guide, entry('affliction', 'HypothermiaRisk'))?.kind).toBe('Risk')
    expect(describeEntry(guide, entry('note', 'GEAR_PolaroidTower'))?.kind).toBe('Postcard')
  })
})

describe('searchGuide', () => {
  it('finds entries by part of their name', () => {
    expect(searchGuide(guide, 'hatch', ALL).map((h) => h.entry)).toEqual(expect.arrayContaining(['item:GEAR_Hatchet', 'recipe:BLUEPRINT_GEAR_HatchetImprovised_A']))
    expect(searchGuide(guide, 'rug', ALL).map((h) => h.entry)).toEqual(['recipe:BLUEPRINT_DECO_BearRug'])
  })

  it('finds a name of two words typed as one', () => {
    expect(searchGuide(guide, 'bearskin', ALL).map((h) => h.entry)).toEqual(['recipe:BLUEPRINT_DECO_BearRug'])
  })

  it('leaves out the kinds of add-ons that are off', () => {
    const hits = searchGuide(guide, 'hatch', new Set(['tld-field-guide']))
    expect(hits.every((h) => h.entry.startsWith('item:'))).toBe(true)
  })

  it('finds English names while showing another language', () => {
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

  it("finds the item of a loot pin with no picture by its name, where one page has that name", () => {
    // The app gives such pins a symbol of its own.
    expect(itemOfPin(guide, loot('builtin:gem', 'Gold Nugget'))?.id).toBe('GEAR_GoldNugget')
    expect(itemOfPin(guide, loot(undefined, 'Hatchet'))?.id).toBe('GEAR_Hatchet')
    expect(itemOfPin(guide, loot(undefined, 'Gold Nugget', 'landmark'))).toBeUndefined()
    expect(itemOfPin(guide, loot('builtin:gem', 'Gold Ingot'))).toBeUndefined()
    expect(itemOfPin(guide, { ...loot(undefined, 'Gold Nugget'), custom: true })).toBeUndefined()

    const shared = makeGuide('g', { version: 1, items: [{ id: 'GEAR_A', name: 'A', category: 'x', pinNames: ['Thing'] }, { id: 'GEAR_B', name: 'B', category: 'x', pinNames: ['Thing'] }] }, {})
    expect(itemOfPin(shared, loot(undefined, 'Thing'))).toBeUndefined()
  })

  it("matches an item's pins and its variants', by picture or by name", () => {
    const hatchet = pinOfItem(guide, guide.items.get('GEAR_Hatchet')!)
    expect(hatchet(loot('game:item-Hatchet'))).toBe(true)
    expect(hatchet(loot('game:item-HatchetImprovised'))).toBe(true)
    expect(hatchet(loot(undefined, 'Hatchet'))).toBe(true)
    expect(hatchet(loot(undefined, 'Hatchet', 'landmark'))).toBe(false)
    expect(hatchet({ ...loot('game:item-Hatchet'), custom: true })).toBe(false)
    expect(hatchet(loot('game:item-Knife'))).toBe(false)
  })

  it("matches a note's pins, both items of a note kept once", () => {
    const lever = pinOfNote(guide, guide.notes.get('GEAR_TrainBrakeLever')!)
    expect(lever(loot('game:item-TrainBrakeLever'))).toBe(true)
    expect(lever(loot('game:item-TrainThrottleLever'))).toBe(true)
    const note = pinOfNote(guide, guide.notes.get('GEAR_BackerNote1B')!)
    expect(note(loot(undefined, 'A Note Left Behind', 'collectible'))).toBe(true)
    expect(note(loot('game:item-BackerNote2B'))).toBe(false)
  })
})
