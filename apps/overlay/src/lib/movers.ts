// Live things on the map that can be selected, followed, tracked or teleported to:
// other players, companions (Kelvin from his GPS tracker, Virginia and other friendly
// creatures) and the game's live GPS markers (golf carts, gliders, boats, ...).

import { creatureName } from './creatures'
import { markerName } from './markers'
import type { Marker, Vec3, WorldSnapshot } from './protocol'

export interface Mover {
  id: string
  name: string
  kind: 'player' | 'companion' | 'marker'
  /** CSS color for the marker dot. */
  color: string
  position: Vec3
  /** Game icon of live markers (`icons/game/<icon>.png`). */
  icon?: string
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
export function eachMover(snapshot: WorldSnapshot | null, visit: (id: string, name: string, kind: 'player' | 'companion', color: string, position: Vec3) => void) {
  if (!snapshot) return
  const { others, markers, creatures } = snapshot
  for (const o of others) visit(o.id, o.name, 'player', o.color ? `rgb(${o.color[0]},${o.color[1]},${o.color[2]})` : DEFAULT_PLAYER_COLOR, o.position)
  if (markers) for (const m of markers) if (m.kind === 'companion') visit(m.id, companionName(m), 'companion', COMPANION_COLOR, m.position)
  if (!creatures) return
  for (const c of creatures) {
    if (c.kind !== 'friendly') continue
    const name = creatureName(c.name)
    // A companion with a GPS tracker of its own is listed once.
    if (!hasTracker(markers, name)) visit(c.id, name, 'companion', COMPANION_COLOR, c.position)
  }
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
  eachMover(snapshot, (id, name, kind, color, position) => out.push({ id, name, kind, color, position }))
  return out
}

const liveMarker = (m: Marker): Mover => ({ id: m.id, name: markerName(m), kind: 'marker', color: MARKER_COLOR, position: m.position, icon: m.icon ?? undefined })

/** Every live entity: players, companions and the other live markers. */
export function liveEntities(snapshot: WorldSnapshot | null): Mover[] {
  if (!snapshot) return []
  return [...movers(snapshot), ...(snapshot.markers ?? []).filter((m) => m.kind !== 'companion').map(liveMarker)]
}

/** The live entity with this id; the first in `liveEntities`' order when several share it. */
export function findMover(snapshot: WorldSnapshot | null, id: string): Mover | undefined {
  let found: Mover | undefined
  eachMover(snapshot, (moverId, name, kind, color, position) => {
    if (!found && moverId === id) found = { id, name, kind, color, position }
  })
  if (found) return found
  const marker = snapshot?.markers?.find((m) => m.kind !== 'companion' && m.id === id)
  return marker && liveMarker(marker)
}
