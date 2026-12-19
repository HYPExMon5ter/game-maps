// A game's checklist of key items, from `game.json`, linked to their pins.

import type { Pin } from './game'
import { foundSet } from './lookup'

/** An entry as `game.json` lists it. */
export interface ChecklistEntry {
  name: string
  /** Names of the pins that count (any one found ticks the entry). */
  pins?: string[]
  /** Ids of the pins that count, for pins the map gives one name. */
  ids?: string[]
  /** Ticked only when all of its pins are found, not any one. */
  every?: boolean
  /** The game's own milestone that ticks it, in place of finding a pin. */
  key?: string
  /** What it's good for. */
  note?: string
}

export interface ChecklistRow {
  name: string
  done: boolean
  note?: string
  /** The pins that count; empty when this map doesn't have them. */
  pins: Pin[]
}

/** Where the game's own pins are in the list, by name: every entry asks, and there are thousands. */
const placesByName = new WeakMap<Pin[], Map<string, number[]>>()

function placesOf(pins: Pin[]): Map<string, number[]> {
  let places = placesByName.get(pins)
  if (!places) {
    places = new Map()
    for (let i = 0; i < pins.length; i++) {
      if (pins[i].custom) continue
      const same = places.get(pins[i].name)
      if (same) same.push(i)
      else places.set(pins[i].name, [i])
    }
    placesByName.set(pins, places)
  }
  return places
}

export function checklistRows(entries: ChecklistEntry[], pins: Pin[], found: readonly string[], progress: string[] = []): ChecklistRow[] {
  const isFound = foundSet(found)
  const places = placesOf(pins)
  return entries.map((entry) => {
    // In the order the map lists them, whatever the names' order.
    const ids = new Set(entry.ids)
    const byId = ids.size ? pins.flatMap((p, i) => (!p.custom && ids.has(p.id) ? [i] : [])) : []
    const matching = [...new Set([...new Set(entry.pins)].flatMap((name) => places.get(name) ?? []).concat(byId))].sort((a, b) => a - b).map((i) => pins[i])
    const done = entry.key
      ? progress.includes(entry.key)
      : entry.every
        ? matching.length > 0 && matching.every((p) => isFound.has(p.id))
        : matching.some((p) => isFound.has(p.id))
    return { name: entry.name, done, note: entry.note, pins: matching }
  })
}
