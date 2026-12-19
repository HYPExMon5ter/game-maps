// The Long Dark's guide data (`games/the-long-dark/guide/`, the map pack part `guide`), as
// `docs/research/tld-companion-plan.md` describes it: `guide.json` with text keys, the text of
// each language in `text/<language>.json`, and pictures under `images/`. Made from the game's
// files by a script under `tools/`. Everything but ids is optional here, so data that grows
// keeps loading.

import { ASSET_BASE } from '../../lib/game'
import type { BuiltinLanguage } from '../../i18n/languages'

export interface GuideFile {
  version: number
  gameBuild?: string
  items?: GuideItem[]
  recipes?: GuideRecipe[]
  skills?: GuideSkill[]
  afflictions?: GuideAffliction[]
  feats?: GuideFeat[]
  notes?: GuideNote[]
  categories?: GuideCategory[]
}

export interface GuideItem {
  /** The game's prefab name (`GEAR_Hatchet`). */
  id: string
  name: string
  description?: string
  category: string
  subcategory?: string
  /** Under `guide/`. */
  image?: string
  weightKg?: number
  stats?: GuideStat[]
  /** Other items shown on this one's page, picked from a list. */
  variants?: string[]
  /** Names of the map's pins for it. */
  pinNames?: string[]
  /** Where it's found: text keys. */
  foundIn?: unknown[]
}

export interface GuideStat {
  label: string
  value: number | string
  unit?: string
}

export type RecipeKind = 'craft' | 'cook' | 'furnish'

export interface Amount {
  item: string
  count?: number
}

export interface GuideRecipe {
  id: string
  kind: RecipeKind
  output: Amount
  inputs?: Amount[]
  tools?: string[]
  station?: string
  minutes?: number
  requires?: Record<string, unknown>
  /** What it makes, when that isn't an item (furniture): a text key, and a picture. */
  name?: string
  image?: string
  /** A furnishing's group (beds, chairs...): a text key. */
  group?: string
}

export interface GuideSkill {
  id: string
  name: string
  description?: string
  icon?: string
  levels?: { level: number; benefits?: string[] }[]
}

export interface GuideAffliction {
  id: string
  name: string
  description?: string
  icon?: string
  /** Text keys, or items (`GEAR_...`). */
  causes?: string[]
  treatment?: string[]
}

export interface GuideFeat {
  id: string
  name: string
  description?: string
  icon?: string
  requirement?: string
}

export interface GuideNote {
  id: string
  title: string
  text: string
  /** The item that holds it, whose pins are where it is. */
  item?: string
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
  /** Recipes by what they make, and by what goes into them (materials and tools). */
  recipesFor: Map<string, GuideRecipe[]>
  recipesUsing: Map<string, GuideRecipe[]>
  skills: Map<string, GuideSkill>
  afflictions: Map<string, GuideAffliction>
  feats: Map<string, GuideFeat>
  notes: Map<string, GuideNote>
  /** Notes by the item that holds them. */
  notesIn: Map<string, GuideNote>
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
  if (list) list.push(value)
  else map.set(key, [value])
}

const byId = <T extends { id: string }>(list: T[] | undefined) => new Map((list ?? []).filter((x) => typeof x?.id === 'string').map((x) => [x.id, x]))

/** The guide from its files. */
export function makeGuide(gameId: string, file: GuideFile, text: Text, english: Text = text): Guide {
  const items = byId(file.items)
  const variantOf = new Map<string, string>()
  for (const item of items.values()) {
    for (const v of item.variants ?? []) if (v !== item.id && !variantOf.has(v)) variantOf.set(v, item.id)
  }
  const recipes = byId(file.recipes)
  const recipesFor = new Map<string, GuideRecipe[]>()
  const recipesUsing = new Map<string, GuideRecipe[]>()
  for (const r of recipes.values()) {
    if (r.output?.item) push(recipesFor, r.output.item, r)
    const used = new Set([...(r.inputs ?? []).map((i) => i.item), ...(r.tools ?? [])])
    for (const item of used) push(recipesUsing, item, r)
  }
  const notes = byId(file.notes)
  const notesIn = new Map<string, GuideNote>()
  for (const note of notes.values()) if (note.item && !notesIn.has(note.item)) notesIn.set(note.item, note)
  const base = `${ASSET_BASE}/games/${encodeURIComponent(gameId)}/guide/`
  return {
    gameId,
    file,
    items,
    variantOf,
    categories: (file.categories ?? []).filter((c) => typeof c?.id === 'string'),
    recipes,
    recipesFor,
    recipesUsing,
    skills: byId(file.skills),
    afflictions: byId(file.afflictions),
    feats: byId(file.feats),
    notes,
    notesIn,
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
  return guide.hasText(name) ? guide.text(name) : readable(name)
}

/** `GEAR_RifleHuntingLodge` as "Rifle Hunting Lodge", for what has no name. */
export function readable(id: string): string {
  return id
    .replace(/^(GEAR|OBJ|DECO)_/i, '')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .trim()
}

/** An item's name, or a readable id for one the guide doesn't have. */
export function itemName(guide: Guide, id: string): string {
  const item = guide.items.get(id)
  return item ? guide.text(item.name) : readable(id)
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
