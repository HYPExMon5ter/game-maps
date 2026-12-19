import { t } from '../i18n'
import { formatDistance, type Units } from './compass'
import type { GameMap } from './game'
import type { TeleportNote, Vec3 } from './protocol'
import { useSettings } from '../settings/store'
import { selectCanTeleport, useStore } from '../state/store'

/** The game can still be loading the landing or using a nearby destination. */
export function travelNotice(note: TeleportNote, units: Units): string {
  if (note.kind === 'awaiting_ground') return t('Waiting for the ground to load…')
  if (note.kind === 'sea_surface') return t('At the surface above this point. The map has no depth for this location.')
  if (note.kind === 'loading_area') return t('Loading {{place}}…', { place: t(note.destination) })
  const values = { place: t(note.destination), distance: formatDistance(note.meters, units) }
  if (note.kind === 'via') return t('Travelling via {{place}}, {{distance}} away. You’ll stay there if the target is blocked.', values)
  if (note.kind === 'nearest_unlocked') return t('Travelling to the nearest unlocked destination, {{place}}, {{distance}} from the target.', values)
  return t('Travelling to {{place}}, {{distance}} from the target.', values)
}

/** Warn on entry, without repeatedly interrupting travel within the same area. */
export function travelWarning(map: GameMap | null, here: Vec3 | undefined, target: Vec3 | undefined) {
  if (!map?.areas || !target) return
  const { east, north } = map.projection
  for (const area of map.areas) {
    const warning = area.travelWarning
    if (!warning) continue
    const inside = (p: Vec3) => p[east] >= area.minEast && p[east] <= area.maxEast && p[north] >= area.minNorth && p[north] <= area.maxNorth
    if (inside(target) && !(here && inside(here))) return { area: area.name, warning }
  }
}

/** Whether teleporting is offered at all (the player's choice). */
export function useTeleportOffered(): boolean {
  return useSettings((s) => s.ui.teleport)
}

/** Whether a teleport would work right now. */
export function useCanTeleport(): boolean {
  const connected = useStore(selectCanTeleport)
  return useTeleportOffered() && connected
}
