// Live things on the map that can be selected, followed, tracked or teleported to:
// other players, companions (Kelvin from his GPS tracker, Virginia and other friendly
// creatures) and the game's live GPS markers (golf carts, gliders, boats, ...).

import { t } from '../i18n'
import { creatureName } from './creatures'
import { markerName } from './markers'
import type { Axis } from './projection'
import type { Marker, TeleportTarget, Vec3, WorldSnapshot } from './protocol'

export interface Mover {
  id: string
  name: string
  kind: 'player' | 'companion' | 'marker'
  /** CSS color for the marker dot. */
  color: string
  position: Vec3
  /** Game icon of live markers (`icons/game/<icon>.png`). */
  icon?: string
  appearance?: Marker['appearance']
  /** Which of the game's characters a player is, or what a companion is: what its picture
   * goes by (see `selectPortrait`). */
  character?: string
}

export const COMPANION_COLOR = '#f2c94c'
const DEFAULT_PLAYER_COLOR = '#f472b6'
const MARKER_COLOR = '#475569'

export const MOVER_KIND_LABELS: Record<Mover['kind'], string> = { player: 'Player', companion: 'Companion', marker: 'Live marker' }

/** A companion marker's name. */
const companionName = (m: Marker) => m.label ?? 'Companion'

/** Whether a companion of this name has a GPS tracker of its own, and so a marker already. */
function hasTracker(markers: Marker[] | undefined, name: string): boolean {
  if (!markers) return false
  for (const m of markers) if (m.kind === 'companion' && companionName(m) === name) return true
  return false
}

/** Every other player and companion, without making a list of them: asked with every snapshot. */
export function eachMover(snapshot: WorldSnapshot | null, visit: (id: string, name: string, kind: 'player' | 'companion', color: string, position: Vec3, character?: string, forward?: Vec3 | null) => void) {
  if (!snapshot) return
  const { others, markers, creatures } = snapshot
  for (const o of others) visit(o.id, o.name, 'player', o.color ? `rgb(${o.color[0]},${o.color[1]},${o.color[2]})` : DEFAULT_PLAYER_COLOR, o.position, o.character ?? undefined, o.forward)
  if (markers) for (const m of markers) if (m.kind === 'companion') visit(m.id, companionName(m), 'companion', COMPANION_COLOR, m.position, companionName(m))
  if (!creatures) return
  for (const c of creatures) {
    if (c.kind !== 'friendly') continue
    const name = creatureName(c.name)
    // A companion with a GPS tracker of its own is listed once.
    if (!hasTracker(markers, name)) visit(c.id, name, 'companion', COMPANION_COLOR, c.position, c.species ?? c.name)
  }
}

/**
 * Keep moving players and entities the provider can look up by id live right up
 * to arrival. Other games only accept player ids, so use the marker's latest
 * 3D position. Never silently travel to an old point after a marker disappears.
 */
export function liveDestination(snapshot: WorldSnapshot | null, id: string, game: string, up: Axis, units: number): TeleportTarget {
  const mover = findMover(snapshot, id)
  if (!mover) throw new Error(t('This marker is no longer available'))
  if (mover.kind === 'player' || game === 'sons-of-the-forest' || game === 'sunkenland' || game === 'valheim') return { kind: 'player', id }
  const position = { ...mover.position, [up]: mover.position[up] + units * 0.5 }
  if (!Object.values(position).every(Number.isFinite)) throw new Error(t('The marker has no valid position'))
  return { kind: 'position', position, snap_to_ground: false }
}

/** Count of other players and companions. */
export function moversCount(snapshot: WorldSnapshot | null): number {
  if (!snapshot) return 0
  const { others, markers, creatures } = snapshot
  let count = others.length
  if (markers) for (const m of markers) if (m.kind === 'companion') count++
  if (creatures) for (const c of creatures) if (c.kind === 'friendly' && !hasTracker(markers, creatureName(c.name))) count++
  return count
}

/** Other players and companions: drawn as named dots and listed in the players menu. */
export function movers(snapshot: WorldSnapshot | null): Mover[] {
  const out: Mover[] = []
  eachMover(snapshot, (id, name, kind, color, position, character) => out.push({ id, name, kind, color, position, ...(character && { character }) }))
  return out
}

const liveMarker = (m: Marker): Mover => ({ id: m.id, name: markerName(m), kind: 'marker', color: MARKER_COLOR, position: m.position, icon: m.icon ?? undefined, appearance: m.appearance })

/** Every live entity: players, companions and the other live markers. */
export function liveEntities(snapshot: WorldSnapshot | null): Mover[] {
  if (!snapshot) return []
  return [...movers(snapshot), ...(snapshot.markers ?? []).filter((m) => m.kind !== 'companion').map(liveMarker)]
}

/** Every snapshot's live entities by id: asked for each marker over the game in every frame. */
const moverIndexes = new WeakMap<WorldSnapshot, Map<string, Mover>>()

/** The live entity with this id; the first in `liveEntities`' order when several share it. */
export function findMover(snapshot: WorldSnapshot | null, id: string): Mover | undefined {
  if (!snapshot) return undefined
  let index = moverIndexes.get(snapshot)
  if (!index) {
    index = new Map()
    for (const mover of liveEntities(snapshot)) if (!index.has(mover.id)) index.set(mover.id, mover)
    moverIndexes.set(snapshot, index)
  }
  return index.get(id)
}
