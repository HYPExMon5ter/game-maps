// The Long Dark guide's entries (`<kind>:<id>`), which add-on and page each kind is on, what
// each is called, and how they're found: by the map's search, and from the map's pins.

import MiniSearch from 'minisearch'
import { t } from '../../i18n'
import { searchTerm } from '../../i18n/search'
import type { Pin } from '../../lib/game'
import { joinedWords } from '../../lib/search'
import type { GuideHit } from '../types'
import { categoryName, itemName, pageItem, readable, type Guide, type GuideAffliction, type GuideItem, type GuideNote, type GuideRecipe } from './guide'

export type EntryKind = 'item' | 'recipe' | 'skill' | 'affliction' | 'feat' | 'note'

/** Which add-on each kind of entry belongs to, and the page it opens on. */
export const KINDS: Record<EntryKind, { addon: string; page: string }> = {
  item: { addon: 'tld-field-guide', page: 'catalog' },
  recipe: { addon: 'tld-crafting', page: 'crafting' },
  skill: { addon: 'tld-survival', page: 'survival' },
  affliction: { addon: 'tld-survival', page: 'survival' },
  feat: { addon: 'tld-survival', page: 'survival' },
  note: { addon: 'tld-notes', page: 'notes' },
}

export const entry = (kind: EntryKind, id: string) => `${kind}:${id}`

/** An entry's kind and id, for one of the guide's kinds. */
export function parseEntry(key: string | null | undefined): { kind: EntryKind; id: string } | null {
  if (!key) return null
  const i = key.indexOf(':')
  const kind = key.slice(0, i) as EntryKind
  return i > 0 && kind in KINDS ? { kind, id: key.slice(i + 1) } : null
}

/** What an entry is called, what it is (translated) and its picture: for lists of entries. Null
 * for one the guide doesn't have. `mono`: the picture is one of the game's white icons. */
export function describe(guide: Guide, key: string): { title: string; kind: string; image: string | null; mono?: boolean } | null {
  const e = parseEntry(key)
  if (!e) return null
  const { text } = guide
  switch (e.kind) {
    case 'item': {
      const item = guide.items.get(e.id)
      return item ? { title: text(item.name), kind: categoryName(guide, item.subcategory ?? item.category), image: guide.image(item.image) } : null
    }
    case 'recipe': {
      const r = guide.recipes.get(e.id)
      return r ? { title: recipeName(guide, r.id), kind: recipeKind(r.kind), image: recipeImage(guide, r) } : null
    }
    case 'skill': {
      const s = guide.skills.get(e.id)
      return s ? { title: text(s.name), kind: t('Skill'), image: guide.image(s.icon), mono: true } : null
    }
    case 'affliction': {
      const a = guide.afflictions.get(e.id)
      return a ? { title: afflictionTitle(guide, a), kind: afflictionKind(a.kind), image: guide.image(a.icon), mono: true } : null
    }
    case 'feat': {
      const f = guide.feats.get(e.id)
      return f ? { title: text(f.name), kind: t('Feat'), image: guide.image(f.icon) } : null
    }
    case 'note': {
      const n = guide.notes.get(e.id)
      return n ? { title: text(n.title), kind: noteKind(n.type), image: guide.image(n.image) } : null
    }
  }
}

/** What a kind of affliction is called: one, a risk of one, or a benefit. */
export function afflictionKind(kind: string | undefined): string {
  if (kind === 'risk') return t('Risk')
  if (kind === 'beneficial') return t('Benefit')
  return t('Affliction')
}

/** What a kind of note is called. */
export function noteKind(type: string | undefined): string {
  if (type === 'postcard') return t('Postcard')
  if (type === 'story') return t('Story item')
  return t('Note')
}

/** The picture of what a recipe makes. */
export function recipeImage(guide: Guide, r: GuideRecipe): string | null {
  const made = r.output.item ? guide.items.get(r.output.item) : r.output.decoration ? guide.decorations.get(r.output.decoration) : undefined
  return guide.image(made?.image)
}

/** What a kind of recipe is called. */
export function recipeKind(kind: string): string {
  if (kind === 'craft') return t('Crafting')
  if (kind === 'cook') return t('Cooking')
  if (kind === 'furnish') return t('Furnishing')
  return t('Recipe')
}

/** An affliction's name. The game calls both kinds of burns "Burns". */
export function afflictionTitle(guide: Guide, a: GuideAffliction): string {
  const name = guide.text(a.name)
  return a.id === 'BurnsElectric' ? t('{{name}} (electric)', { name }) : name
}

/** What a recipe makes. */
export function recipeName(guide: Guide, id: string): string {
  const r = guide.recipes.get(id)
  const made = r?.output.item ?? r?.output.decoration
  return made ? itemName(guide, made) : readable(id)
}

// Search ------------------------------------------------------------------------------

interface Doc {
  id: string
  title: string
  english: string
  /** Both names' neighbouring words run together (see `joinedWords`). */
  joined?: string
  kind: string
}

const indexes = new WeakMap<Guide, MiniSearch<Doc>>()

function tokenize(text: string) {
  return text.split(/[\p{Z}\p{P}\s]+|(?=\p{Script=Han})|(?<=\p{Script=Han})/u).filter(Boolean)
}

/** Every entry, searchable by its name in the language shown and in English. */
function indexOf(guide: Guide): MiniSearch<Doc> {
  const { english } = guide
  let index = indexes.get(guide)
  if (index) return index
  index = new MiniSearch<Doc>({
    tokenize,
    processTerm: searchTerm,
    fields: ['title', 'english', 'joined'],
    storeFields: ['id', 'kind'],
    searchOptions: { prefix: true, fuzzy: 0.2, boost: { title: 2 }, combineWith: 'AND' },
  })
  const docs: Doc[] = []
  const add = (kind: EntryKind, id: string, name: string) => docs.push({ id: entry(kind, id), title: guide.text(name), english: english(name), kind })
  for (const item of guide.items.values()) if (!guide.variantOf.has(item.id)) add('item', item.id, item.name)
  for (const r of guide.recipes.values()) {
    const made = r.output.item ?? r.output.decoration ?? r.id
    const name = (guide.items.get(made) ?? guide.decorations.get(made))?.name
    docs.push({ id: entry('recipe', r.id), title: recipeName(guide, r.id), english: name ? english(name) : made, kind: 'recipe' })
  }
  for (const s of guide.skills.values()) add('skill', s.id, s.name)
  for (const a of guide.afflictions.values()) docs.push({ id: entry('affliction', a.id), title: afflictionTitle(guide, a), english: english(a.name), kind: 'affliction' })
  for (const f of guide.feats.values()) add('feat', f.id, f.name)
  for (const n of guide.notes.values()) add('note', n.id, n.title)
  index.addAll(docs.map((d) => ({ ...d, joined: `${joinedWords(d.title)} ${joinedWords(d.english)}` })))
  indexes.set(guide, index)
  return index
}

/** Entries matching `query`, best first, of the kinds whose add-on is on. */
export function searchGuide(guide: Guide, query: string, on: ReadonlySet<string>, limit = 8): GuideHit[] {
  const q = query.trim()
  if (!q) return []
  const index = indexOf(guide)
  const exact = index.search(q, { fuzzy: false })
  const hits: GuideHit[] = []
  for (const r of exact.length ? exact : index.search(q)) {
    if (!on.has(KINDS[r.kind as EntryKind].addon)) continue
    const d = describe(guide, r.id as string)
    if (d) hits.push({ entry: r.id as string, title: d.title, kind: d.kind, image: d.image ?? undefined })
    if (hits.length >= limit) break
  }
  return hits
}

// Pins ----------------------------------------------------------------------------------

const ITEM_ICON = 'game:item-'

/** The map's pin categories whose pins are of an item lying there; notes' pins are collectibles. */
const ITEM_PINS = new Set(['gear', 'plant'])

/** The item a loot pin is of, as its page has it: by its picture (`icon: game:item-<name>`, the
 * item `GEAR_<name>`), or by its name where the map has no picture for it (the app gives those
 * a symbol of its own, `builtin:book`). */
export function itemOfPin(guide: Guide, pin: Pin): GuideItem | undefined {
  if (pin.custom) return undefined
  if (pin.icon?.startsWith(ITEM_ICON)) return pageItem(guide, `GEAR_${pin.icon.slice(ITEM_ICON.length)}`)
  if (!ITEM_PINS.has(pin.category)) return undefined
  const id = guide.pinNameItems.get(pin.name)
  return id === undefined ? undefined : guide.items.get(id)
}

/** Whether a pin is of an item or one of its variants: by its picture, or by its name where
 * the guide lists the item's pin names. */
export function pinOfItem(guide: Guide, item: GuideItem): (pin: Pin) => boolean {
  const ids = [item.id, ...(item.variants ?? []), ...[...guide.variantOf].filter(([, of]) => of === item.id).map(([v]) => v)]
  const names = [item.pinNames ?? [], ...ids.map((id) => guide.items.get(id)?.pinNames ?? [])].flat()
  return pinOf(ids, names)
}

/** Whether a pin is where a note lies: by its items' pictures or its pin names. */
export function pinOfNote(guide: Guide, note: GuideNote): (pin: Pin) => boolean {
  return pinOf(guide.noteItems.get(note.id) ?? (note.item ? [note.item] : []), note.pinNames ?? [])
}

function pinOf(ids: string[], pinNames: string[]): (pin: Pin) => boolean {
  const icons = new Set(ids.map((id) => ITEM_ICON + id.replace(/^GEAR_/, '')))
  const names = new Set(pinNames)
  return (pin) => !pin.custom && ((!!pin.icon && icons.has(pin.icon)) || (names.size > 0 && names.has(pin.name) && (ITEM_PINS.has(pin.category) || pin.category === 'collectible')))
}
