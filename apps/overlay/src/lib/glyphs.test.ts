import { Amphora, Anvil, ArchiveRestore, Armchair, Atom, AudioLines, Banana, Barrel, Bean, Beef, Blocks, Bone, Bot, Brain, BrickWall, BriefcaseMedical, Bubbles, Bug, Castle, Cherry, CircleDashed, CircleDot, CircleOff, Citrus, Cloud, CloudFog, Cog, Columns3, Container, CookingPot, Cpu, CupSoda, Cylinder, Diamond, Disc, DoorOpen, Droplet, Droplets, Drum, Egg, EyeOff, FishSymbol, Flame, FlameKindling, Flower, Flower2, FoldHorizontal, Footprints, Fuel, Grape, Grip, Ham, Helicopter, Hexagon, House, Landmark, LeafyGreen, LifeBuoy, Logs, MessageCircle, Microscope, Milk, Moon, MoveUpRight, Nut, Octagon, Orbit, PackageOpen, PackagePlus, PackageSearch, Palette, PanelTopBottomDashed, PanelsTopLeft, PawPrint, PiggyBank, Plane, PlantPot, Plug, Radar, Refrigerator, RotateCw, Satellite, Scan, Shapes, Shell, ShelvingUnit, Shield, ShieldAlert, ShieldCheck, Ship, ShipWheel, Shovel, Signpost, Snail, Sprout, Stone, Sun, SunMoon, Target, Terminal, ThermometerSun, Tombstone, ToolCase, Trash2, TreeDeciduous, Trees, TriangleAlert, Turtle, UtilityPole, Vault, Waves, Wheat, Wind, Wine, Zap, Anchor, Apple, Archive, Backpack, BedDouble, Bomb, BookOpen, Car, Clapperboard, Crosshair, Crown, DoorClosed, DraftingCompass, Fish, Flag, FlaskConical, Gem, Hammer, KeyRound, Layers, Leaf, Lock, Map as MapGlyph, MapPin, Mountain, Package, Pickaxe, Radiation, RadioTower, Sailboat, Scale, Shirt, Skull, Sword, Tent, TreePalm, UserRound, Users, Utensils, Warehouse, Wrench, type LucideIcon } from 'lucide-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import grounded from '../../../../games/grounded-2/game.json'
import subnautica from '../../../../games/subnautica-2/game.json'
import valheim from '../../../../games/valheim/game.json'
import enshrouded from '../../../../games/enshrouded/game.json'
import sonsOfTheForest from '../../../../games/sons-of-the-forest/game.json'
import strandedDeep from '../../../../games/stranded-deep/game.json'
import theLongDark from '../../../../games/the-long-dark/game.json'
import sunkenland from '../../../../games/sunkenland/game.json'
import { withFriendsCategory, withIconAliases, type Category, type GameDefinition, type Pin } from './game'
import { RESOURCE_SHAPES } from './glyphShapes'
import { GLYPH_NAMES, glyphUrl } from './glyphs'

const GAMES = [sonsOfTheForest, sunkenland, strandedDeep, enshrouded, valheim, subnautica, grounded, theLongDark] as unknown as GameDefinition[]
const builtin = (icon: string) => (icon.startsWith('builtin:') ? icon.slice('builtin:'.length) : null)

/** The Lucide icon each symbol is drawn from. */
const SOURCES: Record<string, LucideIcon> = {
  ammo: Bomb,
  'alert': TriangleAlert,
  'amphora': Amphora,
  'anvil': Anvil,
  'archive-restore': ArchiveRestore,
  'armchair': Armchair,
  'atom': Atom,
  'audio-lines': AudioLines,
  'banana': Banana,
  'barrel': Barrel,
  'bean': Bean,
  'beef': Beef,
  'blocks': Blocks,
  'bone': Bone,
  'bot': Bot,
  'brain': Brain,
  'brick-wall': BrickWall,
  'briefcase-medical': BriefcaseMedical,
  'bubbles': Bubbles,
  'bug': Bug,
  'cabinet': PanelTopBottomDashed,
  'castle': Castle,
  'cherry': Cherry,
  'circle-dashed': CircleDashed,
  'circle-dot': CircleDot,
  'circle-off': CircleOff,
  'citrus': Citrus,
  'cloud': Cloud,
  'cloud-fog': CloudFog,
  'cog': Cog,
  'columns-3': Columns3,
  'container': Container,
  'cooking-pot': CookingPot,
  'cpu': Cpu,
  'cup-soda': CupSoda,
  'cylinder': Cylinder,
  'diamond': Diamond,
  'disc': Disc,
  'door-open': DoorOpen,
  'droplet': Droplet,
  'droplets': Droplets,
  'drum': Drum,
  'egg': Egg,
  'eye-off': EyeOff,
  'fish-symbol': FishSymbol,
  'flame': Flame,
  'flame-kindling': FlameKindling,
  'flower': Flower,
  'flower-2': Flower2,
  'fold-horizontal': FoldHorizontal,
  'footprints': Footprints,
  'fragile': Wine,
  'fuel': Fuel,
  'grape': Grape,
  'grip': Grip,
  'ham': Ham,
  'helicopter': Helicopter,
  'hexagon': Hexagon,
  'house': House,
  'landmark': Landmark,
  'leafy-green': LeafyGreen,
  'life-buoy': LifeBuoy,
  'logs': Logs,
  'message': MessageCircle,
  'microscope': Microscope,
  'milk': Milk,
  'moon': Moon,
  'move-up-right': MoveUpRight,
  'nut': Nut,
  'octagon': Octagon,
  'orbit': Orbit,
  'package-open': PackageOpen,
  'package-plus': PackagePlus,
  'package-search': PackageSearch,
  'palette': Palette,
  'panels-top-left': PanelsTopLeft,
  'paw-print': PawPrint,
  'piggy-bank': PiggyBank,
  'plane': Plane,
  'plant-pot': PlantPot,
  'plug': Plug,
  'radar': Radar,
  'refrigerator': Refrigerator,
  'rotate-cw': RotateCw,
  'satellite': Satellite,
  'scan': Scan,
  'shapes': Shapes,
  'shell': Shell,
  'shelving-unit': ShelvingUnit,
  'shield': Shield,
  'shield-alert': ShieldAlert,
  'shield-check': ShieldCheck,
  'ship': Ship,
  'ship-wheel': ShipWheel,
  'shovel': Shovel,
  'signpost': Signpost,
  'snail': Snail,
  'sprout': Sprout,
  'stone': Stone,
  'sun': Sun,
  'sun-moon': SunMoon,
  'target': Target,
  'terminal': Terminal,
  'thermometer-sun': ThermometerSun,
  'tombstone': Tombstone,
  'tool-case': ToolCase,
  'trash-2': Trash2,
  'tree-deciduous': TreeDeciduous,
  'trees': Trees,
  'turtle': Turtle,
  'utility-pole': UtilityPole,
  'vault': Vault,
  'waves': Waves,
  'wheat': Wheat,
  'wind': Wind,
  'zap': Zap,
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
    expect(GLYPH_NAMES.sort()).toEqual([...Object.keys(SOURCES), ...Object.keys(RESOURCE_SHAPES)].sort())
    for (const name of Object.keys(SOURCES)) {
      const icon = renderToStaticMarkup(createElement(SOURCES[name], { size: 96, color: '#ffffff', strokeWidth: 2.4 }))
      expect(decodeURIComponent(glyphUrl(name)!.slice('data:image/svg+xml,'.length))).toBe(drawn(icon))
    }
  })

  it('keeps original resource art distinct and drawable', () => {
    const shapes = Object.values(RESOURCE_SHAPES)
    expect(new Set(shapes).size).toBe(shapes.length)
    for (const name of Object.keys(RESOURCE_SHAPES)) expect(glyphUrl(name)).toMatch(/^data:image/)
  })

  it('knows nothing of a made-up symbol', () => {
    expect(glyphUrl('nope')).toBeNull()
  })
})

/** Categories the game's own map draws in one colour, told apart by their symbol alone. */
const SAME_COLOR_IN_GAME: Record<string, string[]> = { 'grounded-2': ['mixr'] }

describe.each(GAMES.map((g) => [g.id, g] as const))('%s badges', (gameId, definition) => {
  const categories: Category[] = withFriendsCategory(definition).categories

  it('only uses symbols that exist', () => {
    const icons = [...categories.map((c) => c.icon), ...Object.values(definition.iconAliases ?? {})]
    for (const icon of icons) {
      const name = builtin(icon)
      if (name) expect(GLYPH_NAMES).toContain(name)
    }
  })

  it('tells every category apart by color and by symbol', () => {
    const colored = categories.filter((c) => !SAME_COLOR_IN_GAME[gameId]?.includes(c.id))
    expect(new Set(colored.map((c) => c.color)).size).toBe(colored.length)
    expect(new Set(categories.map((c) => c.icon)).size).toBe(categories.length)
  })
})

describe('withIconAliases', () => {
  it('swaps listed icons only', () => {
    const pins = [{ id: 'a', icon: 'game:Old' }, { id: 'b', icon: 'game:Other' }, { id: 'c' }] as Pin[]
    expect(withIconAliases(pins, { 'game:Old': 'builtin:new' }).map((p) => p.icon)).toEqual(['builtin:new', 'game:Other', undefined])
  })
})
