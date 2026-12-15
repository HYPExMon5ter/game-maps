import { describe, expect, it } from 'vitest'
import { pinsReached, ReachInputs } from './autoFound'
import type { Category, Pin } from './game'
import type { LocalPlayer } from './protocol'
import type { Projection } from './projection'

const projection: Projection = { east: 'x', north: 'z', up: 'y', minEast: -100, maxEast: 100, minNorth: -100, maxNorth: 100 }
const categories: Category[] = [
  { id: 'weapon', name: 'Weapons', color: '#f00', icon: 'builtin:pin', visible: true, autoFound: true },
  { id: 'cave', name: 'Caves', color: '#00f', icon: 'builtin:pin', visible: true },
]
const pin = (id: string, category: string, x: number, y: number, extra: Partial<Pin> = {}): Pin => ({
  id,
  category,
  name: id,
  position: { x, y, z: 0 },
  ...extra,
})
const at = (x: number, y: number, layer: LocalPlayer['layer'] = 'surface'): LocalPlayer => ({ position: { x, y, z: 0 }, forward: null, layer })

describe('pinsReached', () => {
  const pins = [
    pin('near', 'weapon', 1, 0),
    pin('far', 'weapon', 10, 0),
    pin('above', 'weapon', 0, 8),
    pin('cave-entrance', 'cave', 0, 0),
    pin('underground', 'weapon', 0, 0, { layer: 'caves' }),
    pin('mine', 'weapon', 0, 0, { custom: true }),
  ]

  it('marks collectibles the player stands at, on their layer', () => {
    expect(pinsReached(pins, categories, new Set(), at(0, 0), projection, 1).map((p) => p.id)).toEqual(['near'])
    expect(pinsReached(pins, categories, new Set(), at(0, 0, 'caves'), projection, 1).map((p) => p.id)).toEqual(['underground'])
  })

  it('skips pins already found', () => {
    expect(pinsReached(pins, categories, new Set(['near']), at(0, 0), projection, 1)).toEqual([])
  })
})

describe('ReachInputs', () => {
  const pins = [pin('edge', 'weapon', 2.6, 0)]
  const found: string[] = []
  type Over = { pins?: Pin[]; found?: string[]; world?: string }
  const ask = (inputs: ReachInputs, local: LocalPlayer, over: Over = {}) =>
    inputs.changed(over.pins ?? pins, categories, over.found ?? found, over.world ?? 'sp:1', local, projection)

  it('is the same while nothing a check goes by has changed', () => {
    const inputs = new ReachInputs()
    expect(ask(inputs, at(0, 0))).toBe(true)
    expect(ask(inputs, at(0, 0))).toBe(false)
  })

  it('changes with the smallest step, so a pin edged into range is found', () => {
    const inputs = new ReachInputs()
    const before = at(0, 0)
    const after = at(0.11, 0)
    ask(inputs, before)
    expect(pinsReached(pins, categories, new Set(), before, projection, 1)).toEqual([])
    expect(ask(inputs, after)).toBe(true)
    expect(pinsReached(pins, categories, new Set(), after, projection, 1).map((p) => p.id)).toEqual(['edge'])
  })

  it('changes with the layer, the pins, what is found and the world', () => {
    const changes: [LocalPlayer, Over][] = [
      [at(0, 0, 'caves'), {}],
      [at(0, 0), { pins: [...pins] }],
      [at(0, 0), { found: ['edge'] }],
      [at(0, 0), { world: 'sp:2' }],
    ]
    for (const [local, over] of changes) {
      const inputs = new ReachInputs()
      ask(inputs, at(0, 0))
      expect(ask(inputs, local, over)).toBe(true)
      expect(ask(inputs, local, over)).toBe(false)
    }
  })
})
