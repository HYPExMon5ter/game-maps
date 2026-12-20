// The Long Dark's guide data (`games/the-long-dark/guide/`, the map pack part `guide`), as
// `tools/mapgen/tld_guide.py` writes it and docs/games/the-long-dark.md describes it: `guide.json`
// with the game's text keys, the text of each language in `text/<language>.json`, and pictures
// under `images/`. Everything but ids is optional here, so data that grows keeps loading.

import { ASSET_BASE } from '../../lib/game'
import type { BuiltinLanguage } from '../../i18n/languages'

export interface GuideFile {
  version: number
  gameBuild?: string
  gameVersion?: string
  items?: GuideItem[]
  recipes?: GuideRecipe[]
  decorations?: GuideDecoration[]
  stations?: Named[]
  difficulties?: Named[]
  skills?: GuideSkill[]
  afflictions?: GuideAffliction[]
  feats?: GuideFeat[]
  notes?: GuideNote[]
  categories?: GuideCategory[]
}

/** Something with an id and a name (a text key). */
export interface Named {
  id: string
  name: string
}

/** In kg: one weight, or the least and most (a fish). */
export type Weight = number | [number, number]

export interface GuideItem {
  /** The game's prefab name (`GEAR_Hatchet`). */
  id: string
  name: string
  description?: string
  category: string
  subcategory?: string
  /** Under `guide/`. */
  image?: string
  weightKg?: Weight
  stats?: GuideStat[]
  /** Items the game names the same, shown on this one's page; the others say `variantOf`. */
  variants?: string[]
  variantOf?: string
  /** Names of the map's pins for it. */
  pinNames?: string[]
  /** The Survival difficulties that leave it out (`difficulties` ids). */
  notIn?: string[]
  harvest?: Harvest
  repair?: Repair
  /** What it cures into. */
  becomes?: Becomes
  /** The skill a book trains (a `skills` id). */
  skill?: string
}

export interface GuideStat {
  id?: string
  label: string
  /** A number, the least and most, or a text key; none means yes (it stops bleeding). */
  value?: number | [number, number] | string
  /** `kg`, `cal`, `%`, `%/day`, `C`, `min`, `h`, `L`, `x`... */
  unit?: string
}

/** An item and how much of it: a count, or the kg or litres of a powder or liquid it holds. */
export interface Amount {
  item: string
  count?: number
  kg?: number
  liters?: number
}

export interface Harvest {
  minutes?: number
  yields?: Amount[]
  /** Any one of them. */
  tools?: string[]
}

export interface Repair {
  minutes?: number
  inputs?: Amount[]
  /** Any one of them. */
  tools?: string[]
  /** How much condition a repair gives back, in %. */
  condition?: number
}

export interface Becomes {
  item: string
  days?: number
  indoors?: boolean
}

export type RecipeKind = 'craft' | 'cook' | 'furnish'

export interface GuideRecipe {
  id: string
  kind: RecipeKind
  /** An item, or a furnishing (a `decorations` id). */
  output: { item?: string; decoration?: string; count?: number }
  inputs?: Amount[]
  /** Any one of them. */
  tools?: string[]
  /** A `stations` id. */
  station?: string
  minutes?: number
  /** Cooking: how long the food stays done before it burns. */
  readyMinutes?: number
  requires?: Requires
  /** The skill making it trains (a `skills` id). */
  improvesSkill?: string
}

export interface Requires {
  light?: boolean
  litFire?: boolean
  /** Locked in Survival until it's found. */
  unlock?: boolean
  /** The skill it's made with (a `skills` id). */
  skill?: string
  /** The level of `skill` it takes: a cooking pot's recipes (Tales from the Far Territory). */
  skillLevel?: number
}

export interface GuideDecoration {
  id: string
  name: string
  description?: string
  category?: string
  weightKg?: number
  image?: string
}

export interface GuideSkill {
  id: string
  name: string
  description?: string
  icon?: string
  /** The skill's large picture. */
  art?: string
  levels?: SkillLevel[]
}

export interface SkillLevel {
  level: number
  /** Points to reach it. */
  points?: number
  name?: string
  benefits?: string[]
  description?: string
}

export type AfflictionKind = 'affliction' | 'risk' | 'beneficial'

export interface GuideAffliction {
  id: string
  name: string
  kind?: AfflictionKind
  description?: string
  icon?: string
  causes?: string[]
  treatment?: string[]
  /** What treats it, and what else does. */
  remedies?: Amount[]
  alternateRemedies?: Amount[]
  stats?: GuideStat[]
}

export interface GuideFeat {
  id: string
  name: string
  description?: string
  icon?: string
  requirement?: string
  benefit?: string
}

export interface GuideNote {
  id: string
  title: string
  text: string
  /** The item that holds it, whose pins are where it is. */
  item?: string
  /** `note`, `postcard` or `story`. */
  type?: string
  journalEntry?: number
  image?: string
  pinNames?: string[]
}

export interface GuideCategory {
  id: string
  name: string
  parent?: string
}

type Text = Record<string, string>

/** The guide, ready to show in one language. */
export interface Guide {
  gameId: string
  file: GuideFile
  items: Map<string, GuideItem>
  /** An item shown on another's page, by its id: the one whose page it is. */
  variantOf: Map<string, string>
  categories: GuideCategory[]
  recipes: Map<string, GuideRecipe>
  decorations: Map<string, GuideDecoration>
  stations: Map<string, Named>
  difficulties: Named[]
  /** Recipes by what they make (an item or a furnishing), and by what goes into them. */
  recipesFor: Map<string, GuideRecipe[]>
  recipesUsing: Map<string, GuideRecipe[]>
  /** Items by what harvesting them gives, by what repairs them, and by what they cure into. */
  harvestedFrom: Map<string, GuideItem[]>
  repairs: Map<string, GuideItem[]>
  curedFrom: Map<string, GuideItem[]>
  /** Afflictions an item treats. */
  treats: Map<string, GuideAffliction[]>
  /** By skill: the books that train it, and the recipes that do. */
  books: Map<string, GuideItem[]>
  trainedBy: Map<string, GuideRecipe[]>
  skills: Map<string, GuideSkill>
  afflictions: Map<string, GuideAffliction>
  feats: Map<string, GuideFeat>
  /** Notes with the same title and text are one. */
  notes: Map<string, GuideNote>
  /** Notes by the item that holds them, and each note's items. */
  notesIn: Map<string, GuideNote>
  noteItems: Map<string, string[]>
  /** The item whose page a pin name is on, for pins with no picture to tell (books, lichen).
   * A name more than one page has is left out. */
  pinNameItems: Map<string, string>
  /** A text key in the language, else in English, else the key itself. */
  text(key: string | undefined): string
  /** A text key in English, else the key itself: search finds English names too. */
  english(key: string): string
  /** Whether there's text for a key, in any language. */
  hasText(key: string): boolean
  /** A picture's address, from its path under `guide/`; null for one that isn't. */
  image(path: string | undefined): string | null
}

const SAFE_PATH = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:webp|png|jpg)$/

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key)
  if (!list) map.set(key, [value])
  else if (!list.includes(value)) list.push(value)
}

const byId = <T extends { id: string }>(list: T[] | undefined) => new Map((list ?? []).filter((x) => typeof x?.id === 'string').map((x) => [x.id, x]))

/** The guide from its files. */
export function makeGuide(gameId: string, file: GuideFile, text: Text, english: Text = text): Guide {
  const items = byId(file.items)
  const variantOf = new Map<string, string>()
  for (const item of items.values()) {
    for (const v of item.variants ?? []) if (v !== item.id && !variantOf.has(v)) variantOf.set(v, item.id)
  }
  for (const item of items.values()) if (item.variantOf && item.variantOf !== item.id && !variantOf.has(item.id)) variantOf.set(item.id, item.variantOf)

  const recipes = byId(file.recipes)
  const recipesFor = new Map<string, GuideRecipe[]>()
  const recipesUsing = new Map<string, GuideRecipe[]>()
  const trainedBy = new Map<string, GuideRecipe[]>()
  for (const r of recipes.values()) {
    const made = r.output?.item ?? r.output?.decoration
    if (made) push(recipesFor, made, r)
    for (const used of [...(r.inputs ?? []).map((i) => i.item), ...(r.tools ?? [])]) push(recipesUsing, used, r)
    if (r.improvesSkill) push(trainedBy, r.improvesSkill, r)
  }

  const harvestedFrom = new Map<string, GuideItem[]>()
  const repairs = new Map<string, GuideItem[]>()
  const curedFrom = new Map<string, GuideItem[]>()
  const books = new Map<string, GuideItem[]>()
  for (const item of items.values()) {
    if (variantOf.has(item.id)) continue
    for (const y of item.harvest?.yields ?? []) push(harvestedFrom, y.item, item)
    for (const used of [...(item.repair?.inputs ?? []).map((i) => i.item), ...(item.repair?.tools ?? [])]) push(repairs, used, item)
    if (item.becomes?.item) push(curedFrom, item.becomes.item, item)
    if (item.skill) push(books, item.skill, item)
  }

  const afflictions = byId(file.afflictions)
  const treats = new Map<string, GuideAffliction[]>()
  for (const a of afflictions.values()) for (const r of [...(a.remedies ?? []), ...(a.alternateRemedies ?? [])]) push(treats, r.item, a)

  // The game has a few notes twice over (two levers with one text): one entry, both items' pins.
  const notes = new Map<string, GuideNote>()
  const notesIn = new Map<string, GuideNote>()
  const noteItems = new Map<string, string[]>()
  const same = new Map<string, GuideNote>()
  for (const note of byId(file.notes).values()) {
    const kept = same.get(`${note.title}\n${note.text}`) ?? note
    same.set(`${note.title}\n${note.text}`, kept)
    if (kept === note) notes.set(note.id, note)
    if (note.item) {
      if (!notesIn.has(note.item)) notesIn.set(note.item, kept)
      push(noteItems, kept.id, note.item)
    }
  }

  const pinNameItems = new Map<string, string>()
  const sharedNames = new Set<string>()
  for (const item of items.values()) {
    const page = variantOf.get(item.id) ?? item.id
    for (const name of item.pinNames ?? []) {
      const had = pinNameItems.get(name)
      if (had === undefined && !sharedNames.has(name)) pinNameItems.set(name, page)
      else if (had !== page) {
        sharedNames.add(name)
        pinNameItems.delete(name)
      }
    }
  }

  const base = `${ASSET_BASE}/games/${encodeURIComponent(gameId)}/guide/`
  return {
    gameId,
    file,
    items,
    variantOf,
    categories: (file.categories ?? []).filter((c) => typeof c?.id === 'string'),
    recipes,
    decorations: byId(file.decorations),
    stations: byId(file.stations),
    difficulties: (file.difficulties ?? []).filter((d) => typeof d?.id === 'string'),
    recipesFor,
    recipesUsing,
    harvestedFrom,
    repairs,
    curedFrom,
    treats,
    books,
    trainedBy,
    skills: byId(file.skills),
    afflictions,
    feats: byId(file.feats),
    notes,
    notesIn,
    noteItems,
    pinNameItems,
    text: (key) => (key === undefined ? '' : (text[key] ?? english[key] ?? key)),
    english: (key) => english[key] ?? key,
    hasText: (key) => key in text || key in english,
    image: (path) => (path && SAFE_PATH.test(path) && !path.includes('..') ? base + path : null),
  }
}

async function json<T>(url: string): Promise<T | null> {
  const response = await fetch(url)
  if (!response.ok) return null
  return (await response.json()) as T
}

const loaded = new Map<string, Promise<Guide>>()

/** A game's guide in a language, loaded once per language (the last one only). */
export function loadGuide(gameId: string, language: BuiltinLanguage): Promise<Guide> {
  const key = `${gameId}|${language}`
  let guide = loaded.get(key)
  if (!guide) {
    guide = fetchGuide(gameId, language)
    guide.catch(() => loaded.delete(key))
    // One language at a time: the old one's text isn't needed after a switch.
    for (const k of loaded.keys()) if (k.startsWith(`${gameId}|`)) loaded.delete(k)
    loaded.set(key, guide)
  }
  return guide
}

async function fetchGuide(gameId: string, language: BuiltinLanguage): Promise<Guide> {
  const base = `${ASSET_BASE}/games/${encodeURIComponent(gameId)}/guide`
  const [file, english, own] = await Promise.all([
    json<GuideFile>(`${base}/guide.json`),
    json<Text>(`${base}/text/en.json`),
    language === 'en' ? null : json<Text>(`${base}/text/${language}.json`),
  ])
  if (!file || typeof file !== 'object') throw new Error(`no guide for ${gameId}`)
  return makeGuide(gameId, file, own ?? english ?? {}, english ?? {})
}

// What's on an item's page ----------------------------------------------------------

/** The item whose page an item is on: itself, or the one it's a variant of. */
export function pageItem(guide: Guide, id: string): GuideItem | undefined {
  return guide.items.get(guide.variantOf.get(id) ?? id)
}

/** The items listed in the catalog: those that aren't another's variant. */
export function listedItems(guide: Guide): GuideItem[] {
  return [...guide.items.values()].filter((i) => !guide.variantOf.has(i.id))
}

/** A category's name, or the id made readable. */
export function categoryName(guide: Guide, id: string | undefined): string {
  if (!id) return ''
  const name = guide.categories.find((c) => c.id === id)?.name ?? id
  return guide.hasText(name) ? guide.text(name) : readable(name.replace(/^.*\./, ''))
}

/** `GEAR_RifleHuntingLodge` as "Rifle Hunting Lodge", for what has no name. */
export function readable(id: string): string {
  return id
    .replace(/^(GEAR|OBJ|DECO)_/i, '')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .trim()
}

/** An item's or furnishing's name, or a readable id for one the guide doesn't have. */
export function itemName(guide: Guide, id: string): string {
  const named = guide.items.get(id) ?? guide.decorations.get(id)
  return named ? guide.text(named.name) : readable(id)
}

/** A difficulty's name, as the game has it. */
export function difficultyName(guide: Guide, id: string): string {
  const d = guide.difficulties.find((x) => x.id === id)
  return d && guide.hasText(d.name) ? guide.text(d.name) : id
}

/** Where a recipe is made, as the game names it. */
export function stationName(guide: Guide, id: string): string {
  const s = guide.stations.get(id)
  return s && guide.hasText(s.name) ? guide.text(s.name) : readable(id)
}

/** The top-level categories, and the ones under each, in the file's order. Categories no item
 * is in are left out. */
export function categoryTree(guide: Guide): { category: GuideCategory; children: GuideCategory[] }[] {
  const used = new Set<string>()
  for (const item of listedItems(guide)) {
    used.add(item.category)
    if (item.subcategory) used.add(item.subcategory)
  }
  // A category or subcategory the file doesn't list still gets a heading.
  const all = [...guide.categories]
  const known = new Set(all.map((c) => c.id))
  for (const item of listedItems(guide)) {
    for (const [id, parent] of [[item.category, undefined], [item.subcategory, item.category]] as const) {
      if (!id || known.has(id)) continue
      known.add(id)
      all.push({ id, name: id, parent })
    }
  }
  const childrenOf = (id: string) => all.filter((c) => c.parent === id && used.has(c.id))
  return all
    .filter((c) => !c.parent || !known.has(c.parent))
    .map((category) => ({ category, children: childrenOf(category.id) }))
    .filter(({ category, children }) => used.has(category.id) || children.length > 0)
}

/** The items in a category or one under it, by name. */
export function itemsIn(guide: Guide, category: string): GuideItem[] {
  return listedItems(guide)
    .filter((i) => i.category === category || i.subcategory === category)
    .sort((a, b) => guide.text(a.name).localeCompare(guide.text(b.name)))
}

/** How long, in hours and minutes. */
export function duration(minutes: number): { hours: number; minutes: number } {
  return { hours: Math.floor(minutes / 60), minutes: Math.round(minutes % 60) }
}
