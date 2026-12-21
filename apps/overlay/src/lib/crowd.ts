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
 * Which of `points` stand within `reach` of the same one, from `least` of them on, the densest
 * place first: each group as places in the list, in its order. `heldIn`: the group a point was
 * in a moment ago, if any.
 */
export function together(points: readonly { x: number; y: number }[], reach: number, least: number, heldIn: (i: number) => string | undefined): number[][] {
  const held = points.map((_, i) => heldIn(i))
  // Who is near whom is worked out once; each group taken out only lowers its neighbours' counts.
  const near = points.map((a, i) => {
    const around: number[] = []
    points.forEach((b, j) => {
      const far = held[i] !== undefined && held[j] === held[i] ? reach * HOLD : reach
      const dx = a.x - b.x
      const dy = a.y - b.y
      if (dx * dx + dy * dy <= far * far) around.push(j)
    })
    return around
  })
  const count = near.map((around) => around.length)
  const left = points.map(() => true)
  const groups: number[][] = []
  for (let size = points.length; size >= least; ) {
    let densest = -1
    for (let i = 0; i < points.length; i++) if (left[i] && (densest < 0 || count[i] > count[densest])) densest = i
    if (densest < 0 || count[densest] < least) break
    const taken = near[densest].filter((j) => left[j])
    for (const j of taken) {
      left[j] = false
      size--
      for (const k of near[j]) count[k]--
    }
    groups.push(taken)
  }
  return groups
}

/**
 * Puts those within `reach` pixels of someone together, the biggest crowds first. `was`: the
 * crowds of the last time.
 */
export function gather<T extends Spot>(spots: T[], reach: number, was: Crowd[] = []): { crowds: Crowd[]; rest: T[] } {
  const before = new Map(was.flatMap((c) => c.ids.map((id) => [id, c.key])))
  const rest = new Set(spots)
  const crowds = together(spots, reach, 2, (i) => before.get(spots[i].id)).map((group): Crowd => {
    const most = group.map((i) => spots[i])
    for (const spot of most) rest.delete(spot)
    const ids = most.map((s) => s.id)
    const mean = (axis: 'x' | 'y') => most.reduce((sum, s) => sum + s[axis], 0) / most.length
    return { key: ids.find((id) => was.some((c) => c.key === id)) ?? ids[0], ids, x: mean('x'), y: mean('y') }
  })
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
