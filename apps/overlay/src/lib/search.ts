import { languageRevision, t } from '../i18n'
import { pinDescription, pinName } from '../i18n/pins'
import { searchTerm } from '../i18n/search'
import MiniSearch from 'minisearch'
import type { Category, Pin } from './game'

interface Doc {
  id: string
  name: string
  /** The name's neighbouring words run together (see `joinedWords`). */
  joined: string
  category: string
  description: string
}

const NONE: Pin[] = []

function bilingual(original: string, localized: string): string {
  return original === localized ? original : original + ' ' + localized
}

// MiniSearch's word boundaries don't split Chinese names. Index Han characters
// separately so a short query can match part of a compound word.
function tokenize(text: string) {
  return text.replace(/['’]s\b/gi, '').split(/[\p{Z}\p{P}\s]+|(?=\p{Script=Han})|(?<=\p{Script=Han})/u).filter(Boolean)
}

/**
 * Each two neighbouring words of a name as one: a game may write as two words what players
 * type as one ("Cat Tail Stalk", searched as "cattail").
 */
export function joinedWords(name: string): string {
  const words = name.split(/[\p{Z}\p{P}\s]+/u).filter(Boolean)
  return words.slice(1).map((word, i) => words[i] + word).join(' ')
}

/** Fuzzy, prefix-aware search over pin names, categories and descriptions. */
export class PinSearch {
  #index: MiniSearch<Doc>
  #names: Map<string, string>
  /** The player's and their friends' pins, as they are in the index. */
  #own = { pins: NONE, docs: [] as Doc[] }

  constructor(pins: Pin[], categories: Category[]) {
    this.#names = new Map(categories.map((c) => [c.id, bilingual(c.name, t(c.name))]))
    this.#index = new MiniSearch<Doc>({
      tokenize,
      processTerm: searchTerm,
      fields: ['name', 'joined', 'category', 'description'],
      storeFields: ['id'],
      searchOptions: { prefix: true, fuzzy: 0.2, boost: { name: 3, joined: 2, category: 1.5 }, combineWith: 'AND' },
    })
    this.#index.addAll(pins.map((p) => this.#doc(p)))
  }

  #doc(p: Pin): Doc {
    const name = pinName(p)
    return {
      id: p.id,
      name: bilingual(p.name, name),
      joined: p.name === name ? joinedWords(name) : `${joinedWords(p.name)} ${joinedWords(name)}`,
      category: this.#names.get(p.category) ?? p.category,
      description: bilingual(p.description ?? '', pinDescription(p)),
    }
  }

  /**
   * Searches `pins` too, in place of the ones set before: they change with every pin placed,
   * and a game's thousands don't have to be read again for that.
   */
  setOwn(pins: Pin[]) {
    if (pins === this.#own.pins) return
    this.#index.removeAll(this.#own.docs)
    const docs: Doc[] = []
    for (const pin of pins) {
      // Friends' pins come from their apps: an id that's taken isn't worth failing over.
      if (this.#index.has(pin.id)) continue
      const doc = this.#doc(pin)
      this.#index.add(doc)
      docs.push(doc)
    }
    this.#own = { pins, docs }
  }

  /** Pin ids ordered by relevance. */
  search(query: string): string[] {
    const q = query.trim()
    if (!q) return []
    // Corrections like “Stranger” → “Ranger” can otherwise outrank real
    // matches in descriptions and drown out relevant items.
    const exact = this.#index.search(q, { fuzzy: false })
    return (exact.length ? exact : this.#index.search(q)).map((r) => r.id as string)
  }
}

/** Each map's index, for as long as its pins are the same ones: thousands of them take a while. */
const indexes = new WeakMap<Pin[], { categories: Category[]; index: PinSearch; revision: number }>()

/** Ids of the pins matching `query`, best first: the game's and the player's `own`. */
export function searchPins(gamePins: Pin[], own: Pin[], categories: Category[], query: string, revision = languageRevision()): string[] {
  let cached = indexes.get(gamePins)
  if (cached?.categories !== categories || cached.revision !== revision) {
    cached = { revision, categories, index: new PinSearch(gamePins, categories) }
    indexes.set(gamePins, cached)
  }
  cached.index.setOwn(own)
  return cached.index.search(query)
}
