// Keeping the world snapshot current from the agent's updates (see `SnapshotUpdate`).

import type { SnapshotUpdate, WorldSnapshot } from './protocol'

/** `next`, or `prev` itself when it says the same: whatever draws it can tell nothing changed. */
function kept<T>(prev: T, next: T): T {
  return prev !== undefined && next !== undefined && JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}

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
    ...update,
    companions: kept(snapshot.companions, update.companions),
    environment: kept(snapshot.environment, update.environment),
  }
}
