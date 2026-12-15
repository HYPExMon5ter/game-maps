import { Anchor, Apple, Archive, Backpack, BedDouble, Bomb, BookOpen, Car, Clapperboard, Crosshair, Crown, DoorClosed, DraftingCompass, Fish, Flag, FlaskConical, Gem, Hammer, KeyRound, Layers, Leaf, Lock, Map as MapGlyph, MapPin, Mountain, Package, Pickaxe, Radiation, RadioTower, Sailboat, Scale, Shirt, Skull, Sword, Tent, TreePalm, UserRound, Users, Utensils, Warehouse, Wrench, type LucideIcon } from 'lucide-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import enshrouded from '../../../../games/enshrouded/game.json'
import sonsOfTheForest from '../../../../games/sons-of-the-forest/game.json'
import strandedDeep from '../../../../games/stranded-deep/game.json'
import sunkenland from '../../../../games/sunkenland/game.json'
import { withIconAliases, type Category, type GameDefinition, type Pin } from './game'
import { GLYPH_NAMES, glyphUrl } from './glyphs'

const GAMES = [sonsOfTheForest, sunkenland, strandedDeep, enshrouded] as unknown as GameDefinition[]
const builtin = (icon: string) => (icon.startsWith('builtin:') ? icon.slice('builtin:'.length) : null)

/** The Lucide icon each symbol is drawn from. */
const SOURCES: Record<string, LucideIcon> = {
  ammo: Bomb,
  anchor: Anchor,
  backpack: Backpack,
  bed: BedDouble,
  blueprint: DraftingCompass,
  book: BookOpen,
  box: Package,
  bunker: DoorClosed,
  car: Car,
  cave: Mountain,
  chest: Archive,
  crate: Warehouse,
  crown: Crown,
  film: Clapperboard,
  fish: Fish,
  flag: Flag,
  food: Apple,
  friends: Users,
  gem: Gem,
  hammer: Hammer,
  hazard: Radiation,
  island: TreePalm,
  key: KeyRound,
  layers: Layers,
  leaf: Leaf,
  lock: Lock,
  map: MapGlyph,
  mod: Crosshair,
  person: UserRound,
  pickaxe: Pickaxe,
  pin: MapPin,
  radio: RadioTower,
  research: FlaskConical,
  sailboat: Sailboat,
  shirt: Shirt,
  skull: Skull,
  sword: Sword,
  tent: Tent,
  trade: Scale,
  utensils: Utensils,
  wrench: Wrench,
}

/** The same markup without what doesn't show: how tags are closed, classes, accessibility. */
const drawn = (svg: string) => svg.replace(/><\/(path|circle|rect|line|polyline)>/g, '/>').replace(/ (class|aria-hidden)="[^"]*"/g, '')

describe('glyphs', () => {
  it('draws every symbol as the icon it came from', () => {
    expect(GLYPH_NAMES.sort()).toEqual(Object.keys(SOURCES).sort())
    for (const name of GLYPH_NAMES) {
      const icon = renderToStaticMarkup(createElement(SOURCES[name], { size: 96, color: '#ffffff', strokeWidth: 2.4 }))
      expect(decodeURIComponent(glyphUrl(name)!.slice('data:image/svg+xml,'.length))).toBe(drawn(icon))
    }
  })

  it('knows nothing of a made-up symbol', () => {
    expect(glyphUrl('nope')).toBeNull()
  })
})

describe.each(GAMES.map((g) => [g.id, g] as const))('%s badges', (_, definition) => {
  const categories: Category[] = definition.categories.filter((c) => c.id !== 'custom')

  it('only uses symbols that exist', () => {
    const icons = [...definition.categories.map((c) => c.icon), ...Object.values(definition.iconAliases ?? {})]
    for (const icon of icons) {
      const name = builtin(icon)
      if (name) expect(GLYPH_NAMES).toContain(name)
    }
  })

  it('tells every category apart by color and by symbol', () => {
    expect(new Set(categories.map((c) => c.color)).size).toBe(categories.length)
    expect(new Set(categories.map((c) => c.icon)).size).toBe(categories.length)
  })
})

describe('withIconAliases', () => {
  it('swaps listed icons only', () => {
    const pins = [{ id: 'a', icon: 'game:Old' }, { id: 'b', icon: 'game:Other' }, { id: 'c' }] as Pin[]
    expect(withIconAliases(pins, { 'game:Old': 'builtin:new' }).map((p) => p.icon)).toEqual(['builtin:new', 'game:Other', undefined])
  })
})
