// What installing, removing and turning a game's add-ons on and off does to its settings, as
// pure functions (the store and downloads are in `state.ts`).
//
// An add-on is not installed, installed and off, or installed and on. Installing one agrees to
// its warning, downloads its data part, and turns it on; removing it turns it off, and its data
// part goes once no installed add-on of the game needs it. Ids this version doesn't know stay
// in the lists: a newer version may have saved them.

import type { GameSettings } from '../settings/model'
import { addonsOf, ADDONS } from './registry'
import type { AddonDef } from './types'

type Lists = Pick<GameSettings, 'addons' | 'installedAddons'>

/** The ids of a game's installed add-ons: those on are installed too, which is how 0.15.0 and
 * older, which had no install, are read. */
export function installedIds({ addons, installedAddons }: Lists): string[] {
  return [...new Set([...installedAddons, ...addons])]
}

export type AddonStatus = 'available' | 'off' | 'on'

export function addonStatus(lists: Lists, id: string): AddonStatus {
  if (lists.addons.includes(id)) return 'on'
  return installedIds(lists).includes(id) ? 'off' : 'available'
}

const without = (list: readonly string[], ids: readonly string[]) => list.filter((id) => !ids.includes(id))

/** Installs add-ons and turns them on. */
export function withInstalled(lists: Lists, ids: readonly string[]): Lists {
  return { installedAddons: [...without(installedIds(lists), ids), ...ids], addons: [...without(lists.addons, ids), ...ids] }
}

/** Removes add-ons: they're off and no longer installed. */
export function withRemoved(lists: Lists, ids: readonly string[]): Lists {
  return { installedAddons: without(installedIds(lists), ids), addons: without(lists.addons, ids) }
}

/** Turns installed add-ons on or off. Ones that aren't installed are left alone. */
export function withOn(lists: Lists, ids: readonly string[], on: boolean): Pick<Lists, 'addons'> {
  const installed = installedIds(lists)
  const mine = ids.filter((id) => installed.includes(id))
  return { addons: on ? [...without(lists.addons, mine), ...mine] : without(lists.addons, mine) }
}

/** What a game's add-ons come to, for its buttons and switches. */
export interface AddonsSummary {
  all: AddonDef[]
  installed: AddonDef[]
  on: AddonDef[]
  /** Not installed yet. */
  available: AddonDef[]
}

export function addonsSummary(gameId: string | null | undefined, lists: Lists, registry: readonly AddonDef[] = ADDONS): AddonsSummary {
  const all = addonsOf(gameId, registry)
  const installed = installedIds(lists)
  return {
    all,
    installed: all.filter((a) => installed.includes(a.id)),
    on: all.filter((a) => lists.addons.includes(a.id)),
    available: all.filter((a) => !installed.includes(a.id)),
  }
}

/** The data parts these add-ons need, each once. */
export function dataParts(addons: readonly AddonDef[]): string[] {
  return [...new Set(addons.map((a) => a.dataPart).filter((p): p is string => !!p))]
}

/** The data parts of the `removed` add-ons that none of the game's add-ons still installed
 * after the change (`after`) needs: they can go. */
export function partsToRemove(gameId: string, removed: readonly AddonDef[], after: Lists, registry: readonly AddonDef[] = ADDONS): string[] {
  const kept = dataParts(addonsSummary(gameId, after, registry).installed)
  return dataParts(removed).filter((part) => !kept.includes(part))
}

/** Of add-ons about to be installed, those with a warning to agree to first. */
export const withWarnings = (addons: readonly AddonDef[]): AddonDef[] => addons.filter((a) => !!a.warning)
