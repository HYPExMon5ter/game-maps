// Where things are between two snapshots, for what's drawn over the game: the screen shows
// several frames for each one, and the game says where creatures and players are less often
// still.

import type { Vec3, WorldSnapshot } from './protocol'

/** The longest a move is drawn out: the slowest any game's creatures are read, and some. */
const MAX_GLIDE_MS = 300

/** Something on its way from where it was drawn to where the game last had it. */
interface Track {
  from: Vec3
  to: Vec3
  start: number
  end: number
}

const mix = (a: Vec3, b: Vec3, t: number): Vec3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t })

function trackAt({ from, to, start, end }: Track, now: number): Vec3 {
  return now >= end ? to : mix(from, to, Math.max(0, (now - start) / (end - start)))
}

/**
 * Follows everyone in the snapshots. A move is drawn over as long as it took to hear of it,
 * so someone who keeps walking keeps moving, at their own pace and one reading behind.
 */
export class Glide {
  private snapshot: WorldSnapshot | null = null
  private tracks = new Map<string, Track>()
  /** Until when someone is on their way somewhere. */
  private until = 0
  /** The last snapshot with everyone where they stopped, once nobody is on the way: the same
   * object every frame then, so what's worked out from it once holds until the next snapshot. */
  private settled: WorldSnapshot | null = null

  /** Takes the snapshot that arrived at `now` (milliseconds, as `performance.now()`). */
  take(snapshot: WorldSnapshot | null, now: number) {
    const last = this.snapshot
    this.snapshot = snapshot
    this.settled = null
    if (!snapshot) return this.tracks.clear()
    if (snapshot.others !== last?.others) for (const o of snapshot.others) this.move(o.id, o.position, now)
    if (snapshot.creatures !== last?.creatures) for (const c of snapshot.creatures ?? []) this.move(c.id, c.position, now)
    for (const m of snapshot.moves ?? []) if (this.tracks.has(m.id)) this.move(m.id, m.position, now)
    this.forget(snapshot)
  }

  /**
   * The last snapshot with everyone where they're drawn at `now`. What isn't on its way
   * somewhere stays as it is, and the snapshot itself while nobody is.
   */
  at(now: number): WorldSnapshot | null {
    const { snapshot } = this
    if (!snapshot) return null
    if (this.moving(now)) return this.placed(snapshot, now)
    return (this.settled ??= this.placed(snapshot, now))
  }

  /** Whether anyone is still on their way somewhere at `now`. */
  moving(now: number): boolean {
    return now < this.until
  }

  private placed(snapshot: WorldSnapshot, now: number): WorldSnapshot {
    const others = this.placeAll(snapshot.others, now)
    const creatures = snapshot.creatures && this.placeAll(snapshot.creatures, now)
    return others === snapshot.others && creatures === snapshot.creatures ? snapshot : { ...snapshot, others, creatures }
  }

  /** `all` with everyone where they're drawn at `now`; `all` itself when that's where they are. */
  private placeAll<T extends { id: string; position: Vec3 }>(all: T[], now: number): T[] {
    let out: T[] | null = null
    for (let i = 0; i < all.length; i++) {
      const of = all[i]
      const track = this.tracks.get(of.id)
      if (!track) continue
      const at = trackAt(track, now)
      if (at.x === of.position.x && at.y === of.position.y && at.z === of.position.z) continue
      out ??= all.slice()
      out[i] = { ...of, position: at }
    }
    return out ?? all
  }

  private move(id: string, to: Vec3, now: number) {
    const track = this.tracks.get(id)
    if (!track) {
      this.tracks.set(id, { from: to, to, start: now, end: now })
    } else if (to.x !== track.to.x || to.y !== track.to.y || to.z !== track.to.z) {
      const end = now + Math.min(now - track.start, MAX_GLIDE_MS)
      this.tracks.set(id, { from: trackAt(track, now), to, start: now, end })
      this.until = Math.max(this.until, end)
    }
  }

  /** Drops the tracks of those who are gone. */
  private forget({ others, creatures = [] }: WorldSnapshot) {
    if (this.tracks.size <= others.length + creatures.length) return
    const here = new Set([...others, ...creatures].map((who) => who.id))
    for (const id of this.tracks.keys()) if (!here.has(id)) this.tracks.delete(id)
  }
}
