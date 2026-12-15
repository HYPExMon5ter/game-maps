import MiniSearch from 'minisearch'
import type { Category, Pin } from './game'

interface Doc {
  id: string
  name: string
  category: string
  description: string
}

const NONE: Pin[] = []

/** Fuzzy, prefix-aware search over pin names, categories and descriptions. */
export class PinSearch {
  #index: MiniSearch<Doc>
  #names: Map<string, string>
  /** The player's and their friends' pins, as they are in the index. */
  #own = { pins: NONE, docs: [] as Doc[] }

  constructor(pins: Pin[], categories: Category[]) {
    this.#names = new Map(categories.map((c) => [c.id, c.name]))
    this.#index = new MiniSearch<Doc>({
      fields: ['name', 'category', 'description'],
      storeFields: ['id'],
      searchOptions: { prefix: true, fuzzy: 0.2, boost: { name: 3, category: 1.5 }, combineWith: 'AND' },
    })
    this.#index.addAll(pins.map((p) => this.#doc(p)))
  }

  #doc(p: Pin): Doc {
    return { id: p.id, name: p.name, category: this.#names.get(p.category) ?? p.category, description: p.description ?? '' }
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
    return this.#index.search(q).map((r) => r.id as string)
  }
}

/** Each map's index, for as long as its pins are the same ones: thousands of them take a while. */
const indexes = new WeakMap<Pin[], { categories: Category[]; index: PinSearch }>()

/** Ids of the pins matching `query`, best first: the game's and the player's `own`. */
export function searchPins(gamePins: Pin[], own: Pin[], categories: Category[], query: string): string[] {
  let cached = indexes.get(gamePins)
  if (cached?.categories !== categories) {
    cached = { categories, index: new PinSearch(gamePins, categories) }
    indexes.set(gamePins, cached)
  }
  cached.index.setOwn(own)
  return cached.index.search(query)
}
