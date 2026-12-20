// What's shown on the map: groups of categories, and categories split into the kinds of
// thing in them ("Ore" into iron, copper...). A filter is a category id, or
// `<category>/<kind>` for one kind; a kind follows its category until it's set by itself.

import { packPicture } from './kindIcons'
import { FRIENDS_CATEGORY, GAME_MARKERS_CATEGORY, type BadgeShape, type Category, type GameDefinition, type Pin, type PinSize } from './game'

export interface Filters {
  hiddenCategories: string[]
  shownCategories: string[]
}

/** One line under a group: a whole category, or one kind in it. */
export interface FilterItem {
  key: string
  category: Category
  label: string
  icon?: string
  color?: string
  total: number
  found: number
}

/** Kinds listed together under a heading of their own: a split category, or part of one. */
export interface FilterSection {
  key: string
  category: Category
  label: string
  icon?: string
  color?: string
  /** What to set to show or hide it: the whole category where it can, so that kinds
   * found later follow. */
  keys: string[]
  items: FilterItem[]
  total: number
  found: number
}

/** A line of an open group. */
export type FilterRow = FilterItem | FilterSection

export interface FilterGroup {
  id: string
  name: string
  categories: Category[]
  rows: FilterRow[]
  /** Everything in `rows`, without the headings. */
  items: FilterItem[]
  total: number
  found: number
}

/** "Only this", and what to go back to. */
export interface OnlyFilter {
  key: string
  label: string
  before: Filters
}

/** Holds whatever a game's groups don't: the player's own pins, friends' pins and so on. */
const OWN_PINS_GROUP = { id: 'own-pins', name: 'Pins' }

const setCache = new WeakMap<readonly string[], Set<string>>()

function asSet(keys: readonly string[]): Set<string> {
  let set = setCache.get(keys)
  if (!set) {
    set = new Set(keys)
    setCache.set(keys, set)
  }
  return set
}

export function isCategoryVisible(category: Category | undefined, filters: Filters): boolean {
  if (!category) return true
  if (asSet(filters.hiddenCategories).has(category.id)) return false
  if (asSet(filters.shownCategories).has(category.id)) return true
  return category.visible
}

/** The kind of thing a pin is, in a category that's split. */
function kindOf(category: Category, pin: Pin): string {
  return category.mergeNames?.[pin.name] ?? pin.name
}

const kindKey = (category: Category, kind: string) => `${category.id}/${kind}`

/** The filter that shows or hides a pin: its kind in a split category, else its category. */
export function pinFilterKey(category: Category | undefined, pin: Pin): string {
  return category?.split ? kindKey(category, kindOf(category, pin)) : pin.category
}

function isKeyVisible(key: string, category: Category, filters: Filters): boolean {
  if (asSet(filters.hiddenCategories).has(key)) return false
  if (asSet(filters.shownCategories).has(key)) return true
  return isCategoryVisible(category, filters)
}

export function isPinVisible(category: Category | undefined, pin: Pin, filters: Filters): boolean {
  if (!category?.split) return isCategoryVisible(category, filters)
  return isKeyVisible(kindKey(category, kindOf(category, pin)), category, filters)
}

/** `isPinVisible` for many pins: goes by the category alone where none of its kinds is set by itself. */
export function pinFilter(categories: ReadonlyMap<string, Category>, filters: Filters): (pin: Pin) => boolean {
  const withKinds = new Set([...filters.hiddenCategories, ...filters.shownCategories].flatMap((key) => (key.includes('/') ? [key.split('/')[0]] : [])))
  const visible = new Map<string, boolean>()
  return (pin) => {
    if (withKinds.has(pin.category)) return isPinVisible(categories.get(pin.category), pin, filters)
    let v = visible.get(pin.category)
    if (v === undefined) visible.set(pin.category, (v = isCategoryVisible(categories.get(pin.category), filters)))
    return v
  }
}

export const isSection = (row: FilterRow): row is FilterSection => 'items' in row

export function isItemVisible(item: FilterItem, filters: Filters): boolean {
  return isKeyVisible(item.key, item.category, filters)
}

/** `filters` with one item set. */
export function withItem({ hiddenCategories, shownCategories }: Filters, key: string, visible: boolean): Filters {
  const others = (keys: string[]) => keys.filter((k) => k !== key)
  return visible ? { hiddenCategories: others(hiddenCategories), shownCategories: [...others(shownCategories), key] } : { hiddenCategories: [...others(hiddenCategories), key], shownCategories: others(shownCategories) }
}

/** `filters` with whole categories set, and any kinds in them back to following along. */
export function withCategories({ hiddenCategories, shownCategories }: Filters, ids: string[], visible: boolean): Filters {
  const others = (keys: string[]) => keys.filter((k) => !ids.includes(k.split('/')[0]))
  return visible ? { hiddenCategories: others(hiddenCategories), shownCategories: [...others(shownCategories), ...ids] } : { hiddenCategories: [...others(hiddenCategories), ...ids], shownCategories: others(shownCategories) }
}

/** `filters` with everything under a heading set. */
export function withSection(filters: Filters, { category, keys }: FilterSection, visible: boolean): Filters {
  if (keys.includes(category.id)) return withCategories(filters, [category.id], visible)
  return keys.reduce((next, key) => withItem(next, key, visible), filters)
}

/** Filters that show `keys` and nothing else. */
export function onlyFilters(categories: Category[], keys: string[]): Filters {
  return { hiddenCategories: categories.map((c) => c.id).filter((id) => !keys.includes(id)), shownCategories: keys }
}

const sum = (items: FilterItem[]) => ({ total: items.reduce((n, i) => n + i.total, 0), found: items.reduce((n, i) => n + i.found, 0) })

/** The lines of one category: itself, or its kinds under their headings. */
function rowsOf(category: Category, items: FilterItem[]): FilterRow[] {
  if (items.length === 1) return items
  const section = (label: string, items: FilterItem[]): FilterRow => items.length === 1 ? items[0] : ({
    key: `${category.id}#${label}`, category, label, icon: items[0].icon, color: items[0].color, keys: items.map((i) => i.key), items, ...sum(items),
  })
  const heading = new Map((category.kindGroups ?? []).flatMap((g) => g.kinds.map((kind) => [kindKey(category, kind), g.name] as const)))
  const named = (category.kindGroups ?? []).flatMap(({ name }) => {
    const members = items.filter((item) => heading.get(item.key) === name)
    return members.length ? [section(name, members)] : []
  })
  const rest = items.filter((item) => !heading.has(item.key))
  if (!named.length) return [{ ...section(category.name, items), icon: undefined, color: undefined, keys: [category.id] }]
  return rest.length ? [...named, section(category.name, rest)] : named
}

function itemsOf(category: Category, pins: Pin[], found: ReadonlySet<string>): FilterItem[] {
  const count = (items: Map<string, FilterItem>, key: string, label: string, pin: Pin) => {
    const item = items.get(key) ?? { key, category, label, icon: pin.icon, color: pin.color, total: 0, found: 0 }
    // It looks like its first pin with a picture: one without (merged in, say) mustn't hide the rest's.
    if (!item.icon && pin.icon) Object.assign(item, { icon: pin.icon, color: pin.color })
    item.total++
    if (found.has(pin.id)) item.found++
    items.set(key, item)
  }
  const items = new Map<string, FilterItem>()
  for (const pin of pins) {
    if (!category.split) count(items, category.id, category.name, pin)
    else count(items, kindKey(category, kindOf(category, pin)), kindOf(category, pin), pin)
  }
  const kinds = [...items.values()].sort((a, b) => b.total - a.total || a.label.localeCompare(b.label))
  // With nothing in it yet, as in a world that's still being explored, it's one line.
  if (category.split && kinds.length > 0) return kinds
  // A picture all its pins share (e.g. Copper's, or a creature's) stands for the whole
  // category. Never let the first arbitrary item stand for a mixed group.
  if (kinds.length && packPicture(kinds[0].icon) && pins.every((pin) => pin.icon === kinds[0].icon)) return kinds
  return kinds.length > 0 ? kinds.map((k) => ({ ...k, icon: undefined, color: undefined })) : [{ key: category.id, category, label: category.name, total: 0, found: 0 }]
}

let lastGroups: { game: GameDefinition; pins: Pin[]; found: ReadonlySet<string>; groups: FilterGroup[] } | null = null

/**
 * The game's categories as the sidebar lists them, with what's in each. Goes through every
 * pin, so the last answer is kept: the list and the search both ask, each time they open.
 */
export function filterGroups(game: GameDefinition, pins: Pin[], found: ReadonlySet<string>): FilterGroup[] {
  if (lastGroups?.game !== game || lastGroups.pins !== pins || lastGroups.found !== found) lastGroups = { game, pins, found, groups: groupPins(game, pins, found) }
  return lastGroups.groups
}

function groupPins(game: GameDefinition, pins: Pin[], found: ReadonlySet<string>): FilterGroup[] {
  const byCategory = new Map<string, Pin[]>()
  for (const pin of pins) {
    let list = byCategory.get(pin.category)
    if (!list) {
      list = []
      byCategory.set(pin.category, list)
    }
    list.push(pin)
  }
  const categories = new Map(game.categories.map((c) => [c.id, c]))
  const grouped = new Set((game.groups ?? []).flatMap((g) => g.categories))
  const rest = game.categories.filter((c) => !grouped.has(c.id) && c.id !== GAME_MARKERS_CATEGORY).map((c) => c.id)
  const groups = [...(game.groups ?? [])]
  const live = categories.get(GAME_MARKERS_CATEGORY)
  if (live && !grouped.has(live.id)) groups.push({ id: live.id, name: live.name, categories: [live.id] })
  if (rest.length) groups.push({ ...OWN_PINS_GROUP, categories: rest })
  return groups.map(({ id, name, categories: ids }) => {
    const members = ids.flatMap((c) => categories.get(c) ?? [])
    const rows = members.flatMap((c) => rowsOf(c, itemsOf(c, byCategory.get(c.id) ?? [], found)))
    const items = rows.flatMap((row) => (isSection(row) ? row.items : row))
    // A group that is one category has its heading already.
    const only = rows.length === 1 && isSection(rows[0])
    return { id, name, categories: members, rows: only ? items : rows, items, ...sum(items) }
  })
}

/** How a pin is drawn. All that look the same share one, as there are thousands of pins and
 * about a hundred looks. */
export interface PinLook {
  color: string
  icon: string
  shape?: BadgeShape
  /** Multiplies the size the badge has at this zoom. */
  scale: number
}

/** A pin as the map draws it. */
export interface ShownPin {
  pin: Pin
  look: PinLook
}

const PIN_SCALE: Record<PinSize, number> = { small: 0.74, normal: 1, large: 1.2 }
const PIN_TIERS: Record<PinSize, number> = { large: 0, normal: 1, small: 2 }

/** Which pins win where badges collide, best (lowest) first: the larger ones, then in the
 * game's order of categories. */
export function pinRanks(categories: Category[]): (pin: Pin) => number {
  const ranks = new Map(categories.map((c, i) => [c.id, PIN_TIERS[c.size ?? 'normal'] * categories.length + i]))
  return (pin) => (pin.custom || pin.category === FRIENDS_CATEGORY ? -1 : (ranks.get(pin.category) ?? categories.length * 3))
}

/**
 * The pins a map shows: those its filters let through, less found ones (unless found
 * pins are shown) and those the fog of war hides. Focus overrides category and found filters.
 */
export function shownPins(
  pins: Pin[],
  categories: Map<string, Category>,
  filters: Filters,
  found: ReadonlySet<string>,
  options: { selected: string | null; tracked?: string | null; showFound: boolean; hiddenByFog?: ((pin: Pin) => boolean) | null },
): ShownPin[] {
  const out: ShownPin[] = []
  const isVisible = pinFilter(categories, filters)
  const looks = new Map<string, ReturnType<typeof categoryLooks>>()
  for (const pin of pins) {
    const selected = pin.id === options.selected || pin.id === options.tracked
    if (!selected && !isVisible(pin)) continue
    if (!selected && !options.showFound && found.has(pin.id)) continue
    if (options.hiddenByFog?.(pin)) continue
    let lookOf = looks.get(pin.category)
    if (!lookOf) looks.set(pin.category, (lookOf = categoryLooks(categories.get(pin.category))))
    out.push({ pin, look: lookOf(pin) })
  }
  return out
}

/** The looks of a category's pins: its own, or with a pin's own colour or icon. */
function categoryLooks(category: Category | undefined): (pin: Pin) => PinLook {
  const { color = '#ffffff', icon = 'builtin:pin', shape, size = 'normal' } = category ?? {}
  const looks = new Map<string, PinLook>()
  return (pin) => {
    const key = pin.color ? `${pin.icon}|${pin.color}` : (pin.icon ?? '')
    let look = looks.get(key)
    if (!look) looks.set(key, (look = { color: pin.color ?? color, icon: pin.icon ?? icon, shape, scale: PIN_SCALE[size] }))
    return look
  }
}
