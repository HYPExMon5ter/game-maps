// Moving around the guide and the map for add-ons (`GuideNav`), and what they call in the
// backend (`AddonBackend`).

import { invoke } from '@tauri-apps/api/core'
import { areaAt, regionOf } from '../lib/areas'
import { pinFilterKey } from '../lib/filters'
import type { Category, Pin } from '../lib/game'
import type { WorldBounds } from '../lib/projection'
import { fitMapHandle } from '../map/handle'
import { useStore } from '../state/store'
import { closeGuide, guideBack, noteRecent, showInGuide } from './state'
import type { AddonBackend, GuideNav } from './types'

/** The filters that show `pins` (see `lib/filters`). */
export function filterKeys(pins: readonly Pin[], categories: ReadonlyMap<string, Category>): string[] {
  const keys = new Set<string>()
  for (const pin of pins) keys.add(pinFilterKey(categories.get(pin.category), pin))
  return [...keys]
}

/** The rectangle around some positions. */
export function boundsOf(pins: readonly Pin[], east: 'x' | 'y' | 'z', north: 'x' | 'y' | 'z'): WorldBounds | null {
  if (!pins.length) return null
  const b = { minEast: Infinity, maxEast: -Infinity, minNorth: Infinity, maxNorth: -Infinity }
  for (const { position: p } of pins) {
    b.minEast = Math.min(b.minEast, p[east])
    b.maxEast = Math.max(b.maxEast, p[east])
    b.minNorth = Math.min(b.minNorth, p[north])
    b.maxNorth = Math.max(b.maxNorth, p[north])
  }
  return b
}

/**
 * Shows only the game's pins `match` lets through, named `label` in the legend, and frames them:
 * those in the region the player is in when there are some there, else all of them. How many
 * there are; with none, nothing changes.
 */
export function showPinsOnMap(label: string, match: (pin: Pin) => boolean): number {
  const s = useStore.getState()
  if (!s.game || !s.map) return 0
  const pins = s.gamePins.filter(match)
  if (!pins.length) return 0
  const categories = new Map(s.game.categories.map((c) => [c.id, c]))
  s.showOnlyKeys(`guide:${label}`, label, filterKeys(pins, categories))
  const { areas, projection } = s.map
  const here = s.snapshot?.local && regionOf(areas, areaAt(areas, projection, s.snapshot.local.position))
  const near = here ? pins.filter((p) => regionOf(areas, areaAt(areas, projection, p.position)) === here) : []
  const bounds = boundsOf(near.length ? near : pins, projection.east, projection.north)
  closeGuide()
  // After the guide is out of the way, so the map frames them in the room it has.
  if (bounds) requestAnimationFrame(() => fitMapHandle.current?.(bounds))
  return pins.length
}

/** Moving around the guide for a game's add-ons. */
export function guideNav(gameId: string): GuideNav {
  return {
    open: (entry) => {
      showInGuide(null, entry)
      noteRecent(gameId, entry)
    },
    page: (id) => showInGuide(id, null),
    back: guideBack,
    showOnMap: showPinsOnMap,
    close: closeGuide,
  }
}

/** The backend, for add-ons that act on the game. */
export function addonBackend(): AddonBackend {
  const status = useStore.getState().status
  return {
    call: <T>(command: string, args?: Record<string, unknown>) => invoke<T>(command, args),
    connected: status?.state === 'connected',
  }
}
