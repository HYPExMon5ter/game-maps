// Danger alert: hostile creatures close to the player (see `ui/OverGame`).

import type { Creature, WorldSnapshot } from './protocol'

export interface Threat {
  creature: Creature
  /** Distance in world units. */
  distance: number
}

/** How many hostiles are marked at once. */
export const MAX_THREATS = 5

/** The last list: the alert, the mini-map and the friends' markers ask about the same snapshot. */
let listed: { snapshot: WorldSnapshot | null; radius: number; max: number; threats: Threat[] } | null = null

/** Hostiles within `radius` world units of the player, nearest first, at most `max`. */
export function nearbyHostiles(snapshot: WorldSnapshot | null, radius: number, max = MAX_THREATS): Threat[] {
  if (listed?.snapshot !== snapshot || listed.radius !== radius || listed.max !== max) listed = { snapshot, radius, max, threats: hostilesWithin(snapshot, radius, max) }
  return listed.threats
}

function hostilesWithin(snapshot: WorldSnapshot | null, radius: number, max: number): Threat[] {
  if (!hasNearbyHostile(snapshot, radius)) return []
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

/** The last answer: the HUD, its window and the markers all ask about the same snapshot. */
let asked: { snapshot: WorldSnapshot | null; radius: number; near: boolean } | null = null

/** Whether any hostile is within `radius` world units. */
export function hasNearbyHostile(snapshot: WorldSnapshot | null, radius: number): boolean {
  if (asked?.snapshot !== snapshot || asked.radius !== radius) asked = { snapshot, radius, near: anyWithin(snapshot, radius) }
  return asked.near
}

function anyWithin(snapshot: WorldSnapshot | null, radius: number): boolean {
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
