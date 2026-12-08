// Danger alert: hostile creatures close to the player (see `ui/OverGame`).

import type { Creature, WorldSnapshot } from './protocol'

export interface Threat {
  creature: Creature
  /** Distance in world units. */
  distance: number
}

/** Hostiles within `radius` world units of the player, nearest first, at most `max`. */
export function nearbyHostiles(snapshot: WorldSnapshot | null, radius: number, max = 5): Threat[] {
  const p = snapshot?.local?.position
  if (!p || !snapshot?.creatures?.length) return []
  const radiusSq = radius * radius
  const out: Threat[] = []
  for (const creature of snapshot.creatures) {
    if (creature.kind !== 'hostile') continue
    const c = creature.position
    const dx = c.x - p.x
    const dy = c.y - p.y
    const dz = c.z - p.z
    const distSq = dx * dx + dy * dy + dz * dz
    if (distSq <= radiusSq) out.push({ creature, distance: Math.sqrt(distSq) })
  }
  return out.sort((a, b) => a.distance - b.distance).slice(0, max)
}

/** Fast zero-allocation check for whether any hostile is within `radius` world units. */
export function hasNearbyHostile(snapshot: WorldSnapshot | null, radius: number): boolean {
  const p = snapshot?.local?.position
  if (!p || !snapshot?.creatures?.length) return false
  const radiusSq = radius * radius
  for (const creature of snapshot.creatures) {
    if (creature.kind !== 'hostile') continue
    const c = creature.position
    const dx = c.x - p.x
    const dy = c.y - p.y
    const dz = c.z - p.z
    if (dx * dx + dy * dy + dz * dz <= radiusSq) return true
  }
  return false
}
