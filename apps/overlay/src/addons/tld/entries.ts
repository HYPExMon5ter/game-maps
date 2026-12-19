// The Long Dark guide's entries (`<kind>:<id>`), which add-on and page each kind is on, what
// each is called, and how they're found: by the map's search, and from the map's pins.

import MiniSearch from 'minisearch'
import { t } from '../../i18n'
import { searchTerm } from '../../i18n/search'
import type { Pin } from '../../lib/game'
import type { GuideHit } from '../types'
import { categoryName, itemName, pageItem, readable, type Guide, type GuideItem } from './guide'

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
 * for one the guide doesn't have. */
export function describe(guide: Guide, key: string): { title: string; kind: string; image: string | null } | null {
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
      if (!r) return null
      const out = guide.items.get(r.output.item)
      return { title: recipeName(guide, r.id), kind: recipeKind(r.kind), image: guide.image(r.image ?? out?.image) }
    }
    case 'skill': {
      const s = guide.skills.get(e.id)
      return s ? { title: text(s.name), kind: t('Skill'), image: guide.image(s.icon) } : null
    }
    case 'affliction': {
      const a = guide.afflictions.get(e.id)
      return a ? { title: text(a.name), kind: t('Affliction'), image: guide.image(a.icon) } : null
    }
    case 'feat': {
      const f = guide.feats.get(e.id)
      return f ? { title: text(f.name), kind: t('Feat'), image: guide.image(f.icon) } : null
    }
    case 'note': {
      const n = guide.notes.get(e.id)
      return n ? { title: text(n.title), kind: t('Note'), image: guide.image(n.item ? guide.items.get(n.item)?.image : undefined) } : null
    }
  }
}

/** What a kind of recipe is called. */
export function recipeKind(kind: string): string {
  if (kind === 'craft') return t('Crafting')
  if (kind === 'cook') return t('Cooking')
  if (kind === 'furnish') return t('Furnishing')
  return t('Recipe')
}

/** What a recipe makes. */
export function recipeName(guide: Guide, id: string): string {
  const r = guide.recipes.get(id)
  if (!r) return readable(id)
  if (r.name) return guide.hasText(r.name) ? guide.text(r.name) : readable(r.name)
  return itemName(guide, r.output.item)
}

// Search ------------------------------------------------------------------------------

interface Doc {
  id: string
  title: string
  english: string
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
    fields: ['title', 'english'],
    storeFields: ['id', 'kind'],
    searchOptions: { prefix: true, fuzzy: 0.2, boost: { title: 2 }, combineWith: 'AND' },
  })
  const docs: Doc[] = []
  const add = (kind: EntryKind, id: string, name: string) => docs.push({ id: entry(kind, id), title: guide.text(name), english: english(name), kind })
  for (const item of guide.items.values()) if (!guide.variantOf.has(item.id)) add('item', item.id, item.name)
  for (const r of guide.recipes.values()) docs.push({ id: entry('recipe', r.id), title: recipeName(guide, r.id), english: r.name ? english(r.name) : english(guide.items.get(r.output.item)?.name ?? r.output.item), kind: 'recipe' })
  for (const s of guide.skills.values()) add('skill', s.id, s.name)
  for (const a of guide.afflictions.values()) add('affliction', a.id, a.name)
  for (const f of guide.feats.values()) add('feat', f.id, f.name)
  for (const n of guide.notes.values()) add('note', n.id, n.title)
  index.addAll(docs)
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

/** The item a loot pin is of (`icon: game:item-<name>`, the item `GEAR_<name>`), as its page has it. */
export function itemOfPin(guide: Guide, pin: Pin): GuideItem | undefined {
  if (!pin.icon?.startsWith(ITEM_ICON)) return undefined
  return pageItem(guide, `GEAR_${pin.icon.slice(ITEM_ICON.length)}`)
}

/** Whether a pin is of an item or one of its variants: by its picture, or by its name where
 * the guide lists the item's pin names. */
export function pinOfItem(item: GuideItem): (pin: Pin) => boolean {
  const icons = new Set([item.id, ...(item.variants ?? [])].map((id) => ITEM_ICON + id.replace(/^GEAR_/, '')))
  const names = new Set(item.pinNames ?? [])
  return (pin) => !pin.custom && ((!!pin.icon && icons.has(pin.icon)) || (names.size > 0 && names.has(pin.name) && (pin.category === 'gear' || pin.category === 'plant' || pin.category === 'collectible')))
}
