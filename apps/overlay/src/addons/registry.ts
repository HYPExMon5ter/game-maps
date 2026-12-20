// Every add-on, as data. An add-on ships with the app, is not installed until the player
// installs it for a game (see `manage.ts`), and brings in its code (`load`) only once it's on
// and something needs it. See `types.ts` for what one can add, and docs/architecture.md → Add-ons.

import { BookOpen, Hammer, HeartPulse, ScrollText, Terminal } from 'lucide-react'
import type { Pin } from '../lib/game'
import type { AddonDef } from './types'

const TLD = ['the-long-dark']

/** The Long Dark's loot and plant pins: their item's picture is `game:item-<item>` (see
 * `tools/pins/tld.py`); those the map has none for (books, lichen) go by their name. */
const isItemPin = (pin: Pin) => !pin.custom && (pin.category === 'gear' || pin.category === 'plant' || !!pin.icon?.startsWith('game:item-'))

export const ADDONS: readonly AddonDef[] = [
  {
    id: 'tld-field-guide',
    games: TLD,
    name: 'Field guide',
    description: 'Every item in the game, with its picture, stats and where it is. Loot pins show their entry',
    icon: BookOpen,
    dataPart: 'guide',
    pins: isItemPin,
    searches: true,
    load: () => import('./tld/fieldGuide').then((m) => m.default),
  },
  {
    id: 'tld-crafting',
    games: TLD,
    name: 'Crafting & cooking',
    description: 'What to craft, cook and furnish a safehouse with, from what and where',
    icon: Hammer,
    dataPart: 'guide',
    searches: true,
    load: () => import('./tld/crafting').then((m) => m.default),
  },
  {
    id: 'tld-survival',
    games: TLD,
    name: 'Survival reference',
    description: 'Afflictions and how to treat them, skills and what each level brings, and feats',
    icon: HeartPulse,
    dataPart: 'guide',
    searches: true,
    load: () => import('./tld/survival').then((m) => m.default),
  },
  {
    id: 'tld-notes',
    games: TLD,
    name: 'Notes reader',
    description: 'The full text of the notes and journals you find, also on their pins',
    icon: ScrollText,
    dataPart: 'guide',
    pins: (pin) => !pin.custom && pin.category === 'collectible',
    searches: true,
    load: () => import('./tld/notes').then((m) => m.default),
  },
  {
    id: 'tld-console',
    games: TLD,
    name: 'Console',
    description: "Add items, set skills and the status bars, cure afflictions, change the time and weather, bring animals and reveal the map, the way the game's developer console does",
    icon: Terminal,
    // The item picker's names and pictures.
    dataPart: 'guide',
    warning:
      "The console changes your game, and what it does stays in your save. Revealing a region's map counts its places as surveyed, which counts toward the Faithful Cartographer achievement.",
    load: () => import('./tld/console').then((m) => m.default),
  },
]

/** The add-ons a game has. */
export function addonsOf(gameId: string | null | undefined, all: readonly AddonDef[] = ADDONS): AddonDef[] {
  return gameId ? all.filter((a) => a.games.includes(gameId)) : []
}

/** Whether a game has add-ons at all: only then do its card in the launcher, its map and its
 * settings have a way to them. A game gets one as soon as an add-on here is for it. */
export const hasAddons = (gameId: string | null | undefined, all: readonly AddonDef[] = ADDONS): boolean => addonsOf(gameId, all).length > 0

/** The add-ons turned on for a game, of those it has, in the registry's order. Ids the app no
 * longer knows (or another game's) are left out. */
export function addonsOn(gameId: string | null | undefined, on: readonly string[], all: readonly AddonDef[] = ADDONS): AddonDef[] {
  return addonsOf(gameId, all).filter((a) => on.includes(a.id))
}

export const addonById = (id: string, all: readonly AddonDef[] = ADDONS) => all.find((a) => a.id === id)
