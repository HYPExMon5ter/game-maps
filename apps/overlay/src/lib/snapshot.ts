// Keeping the world snapshot current from the agent's updates (see `SnapshotUpdate`).

import type { CompanionStatus, Environment, Palette, SnapshotUpdate, Vec3, WorldSnapshot } from './protocol'

function sameVec3(a: Vec3 | null, b: Vec3 | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.x === b.x && a.y === b.y && a.z === b.z
}

function sameCompanions(a: CompanionStatus[] | undefined, b: CompanionStatus[] | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const ca = a[i]
    const cb = b[i]
    if (
      ca.id !== cb.id ||
      ca.name !== cb.name ||
      ca.alive !== cb.alive ||
      ca.injured !== cb.injured ||
      ca.activity !== cb.activity ||
      !sameVec3(ca.position, cb.position) ||
      ca.stats.length !== cb.stats.length
    ) {
      return false
    }
    for (let j = 0; j < ca.stats.length; j++) {
      const sa = ca.stats[j]
      const sb = cb.stats[j]
      if (sa.name !== sb.name || sa.value !== sb.value || sa.max !== sb.max) return false
    }
  }
  return true
}

function sameEnvironment(a: Environment | undefined, b: Environment | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.day === b.day &&
    a.hour === b.hour &&
    a.minute === b.minute &&
    a.season === b.season &&
    a.weather === b.weather &&
    a.wind?.degrees === b.wind?.degrees &&
    a.wind?.strength === b.wind?.strength
  )
}

const samePalette = (a: Palette | undefined, b: Palette) => a?.accent === b.accent && a.surface === b.surface && a.ink === b.ink

/**
 * `snapshot` with `update` applied; `null` when the game has left the world.
 *
 * Updates come many times a second. The long lists only come when they changed, and the
 * small ones every update carries (companions, the time) keep their identity while they
 * say the same thing, so nothing that reads them runs again for nothing.
 */
export function applyUpdate(snapshot: WorldSnapshot, update: SnapshotUpdate): WorldSnapshot | null {
  if (!update.local && update.others.length === 0) return null
  return {
    ...snapshot,
    // Left out of an update when there are none.
    dropped_bag: undefined,
    dying: false,
    indoors: false,
    moves: undefined,
    ...update,
    companions: sameCompanions(snapshot.companions, update.companions) ? snapshot.companions : update.companions,
    environment: sameEnvironment(snapshot.environment, update.environment) ? snapshot.environment : update.environment,
    palette: !update.palette || samePalette(snapshot.palette, update.palette) ? snapshot.palette : update.palette,
  }
}
