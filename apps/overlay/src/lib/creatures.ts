// Creatures around the player (enemies, animals, companions) as the map shows them.

import type { Creature, CreatureKind } from './protocol'

/** Dot colors on the map. */
export const CREATURE_COLORS: Record<CreatureKind, string> = {
  hostile: '#ef4444',
  animal: '#f5b942',
  friendly: '#4ade80',
}

/** Asked for with every snapshot, of the few dozen kinds a game has. */
const displayNames = new Map<string, string>()

/** Display name from the game's type name: "MuddyFemale" → "Muddy female". Names that
 *  already have words, as players see them in the game, stay as they are. */
export function creatureName(name: string): string {
  let display = displayNames.get(name)
  if (display === undefined) {
    display = spacedOut(name)
    displayNames.set(name, display)
  }
  return display
}

function spacedOut(name: string): string {
  if (name.includes(' ')) return name
  const words = name
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .trim()
    .split(/\s+/)
  return words.map((w, i) => (i === 0 ? w : w.toLowerCase())).join(' ')
}

/**
 * The creatures to draw as dots, per the map settings. Friendly ones are companions,
 * drawn and listed with the players (see `lib/movers`).
 */
export function visibleCreatures(creatures: Creature[], show: boolean, animals: boolean): Creature[] {
  if (!show) return []
  return creatures.filter((c) => c.kind !== 'friendly' && (animals || c.kind !== 'animal'))
}
