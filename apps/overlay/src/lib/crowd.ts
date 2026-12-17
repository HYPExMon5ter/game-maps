// People close together on a screen or a map: those who'd cover each other become one piece
// with their number, and names only go where there's room.

export interface Spot {
  id: string
  x: number
  y: number
}

/** Several in one place, in the middle of them. `key` stays while the crowd does. */
export interface Crowd {
  key: string
  ids: string[]
  x: number
  y: number
}

/** Those already together stay so until they're this much further apart: nobody flickers. */
const HOLD = 1.35

/**
 * Puts those within `reach` pixels of someone together, the biggest crowds first. `was`: the
 * crowds of the last time.
 */
export function gather<T extends Spot>(spots: T[], reach: number, was: Crowd[] = []): { crowds: Crowd[]; rest: T[] } {
  const rest = new Set(spots)
  const before = new Map(was.flatMap((c) => c.ids.map((id) => [id, c.key])))
  const crowds: Crowd[] = []
  while (rest.size > 1) {
    let most: T[] = []
    for (const a of rest) {
      const held = before.get(a.id)
      const around = [...rest].filter((b) => Math.hypot(a.x - b.x, a.y - b.y) <= (held && before.get(b.id) === held ? reach * HOLD : reach))
      if (around.length > most.length) most = around
    }
    if (most.length < 2) break
    for (const spot of most) rest.delete(spot)
    const ids = most.map((s) => s.id)
    const mean = (axis: 'x' | 'y') => most.reduce((sum, s) => sum + s[axis], 0) / most.length
    crowds.push({ key: ids.find((id) => was.some((c) => c.key === id)) ?? ids[0], ids, x: mean('x'), y: mean('y') })
  }
  return { crowds, rest: [...rest] }
}

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

const overlap = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

/**
 * How far up to move a label so it covers nothing in `taken`: 0, or one or more of its own
 * heights. Null when it would end up too far from what it names. Takes the place it found.
 */
export function findRoom(label: Box, taken: Box[], steps = 3): number | null {
  const height = label.bottom - label.top
  for (let up = 0; up <= steps; up++) {
    const lift = up * height
    const box = { ...label, top: label.top - lift, bottom: label.bottom - lift }
    if (taken.some((t) => overlap(t, box))) continue
    taken.push(box)
    return lift
  }
  return null
}
