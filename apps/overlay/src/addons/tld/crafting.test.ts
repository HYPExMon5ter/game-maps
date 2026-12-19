import { describe, expect, it } from 'vitest'
import { listRecipes } from './crafting'
import { makeGuide, type GuideFile } from './guide'

const file: GuideFile = {
  version: 1,
  items: [
    { id: 'GEAR_Grounds', name: 'Grounds', category: 'x' },
    { id: 'GEAR_Acorns', name: 'Acorns', category: 'x' },
    { id: 'GEAR_BigAcorns', name: 'Big acorns', category: 'x' },
    { id: 'GEAR_Arrow', name: 'Arrow', category: 'x' },
  ],
  recipes: [
    { id: 'a', kind: 'craft', output: { item: 'GEAR_Grounds' }, inputs: [{ item: 'GEAR_Acorns', count: 4 }] },
    { id: 'b', kind: 'craft', output: { item: 'GEAR_Grounds' }, inputs: [{ item: 'GEAR_BigAcorns', count: 1 }] },
    { id: 'c', kind: 'craft', output: { item: 'GEAR_Arrow' }, inputs: [{ item: 'GEAR_Acorns', count: 1 }] },
    { id: 'd', kind: 'cook', output: { item: 'GEAR_Grounds' }, inputs: [{ item: 'GEAR_Acorns', count: 1 }] },
  ],
} as GuideFile

describe('listRecipes', () => {
  it('says what recipes that make the same thing are made from, and only those', () => {
    const rows = listRecipes(makeGuide('g', file, {}), 'craft')
    expect(rows.map((r) => [r.name, r.from])).toEqual([
      ['Arrow', null],
      ['Grounds', 'from Acorns'],
      ['Grounds', 'from Big acorns'],
    ])
  })
})
