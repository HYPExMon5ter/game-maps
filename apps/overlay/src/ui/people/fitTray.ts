// What fits in the row of people at the bottom of the map. The widths are the ones the row
// uses (see `Tray`), so nothing in it has to be measured. First the distances go, then the
// second buttons, and then the people who are needed least.

/** Widths in interface pixels. */
const EDGES = 98
export const FOLD = 96
const COMPANIONS_FOLD = 132
const BRING_ALL = 156
const BRING_ALL_SHORT = 96
const BRING_EVERYONE = 135
export const YOU_WIDE = 365
export const YOU_TIGHT = 250
const YOU_BARE = 66
const CHIP_WIDE = 233
const CHIP_TIGHT = 165
export const CHIP_SMALL = 146
/** Below this many people in the row, "Bring all" gets shorter to make room. */
const ENOUGH = 4
/** From this many other players on there's a list of everyone. */
const LIST_FROM = 5

export interface TrayFit {
  size: 'wide' | 'tight' | 'small'
  /** How many of the players are in the row; the rest is in the list. */
  players: number
  /** Companions share one place. */
  foldCompanions: boolean
  /** There's a button for the list of everyone. */
  list: boolean
  /** "Bring all" has only room for its name. */
  short: boolean
  /** Only the player's face is left of their own part. */
  bare: boolean
  /** The room left over in the row, for names that need more than their part has. */
  spare: number
  /** Room kept for the player's own part on top of its size, before `spare` (see `fitTray`'s `you`). */
  you: number
}

/**
 * `room`: how wide the map is. `everyone`: there's a button that brings them all. `you`: how
 * much wider than its tight size the player's part would like to be, for what they track.
 */
export function fitTray(room: number, players: number, companions: number, everyone: boolean, you = 0): TrayFit {
  const list = players >= LIST_FROM
  const all = { players, foldCompanions: false, list, short: false, bare: false, you: 0 }
  const count = players + companions
  const sides = EDGES + (list ? FOLD : 0) + (!everyone ? 0 : list ? BRING_ALL : BRING_EVERYONE)
  const wide = sides + YOU_WIDE + count * CHIP_WIDE
  if (wide <= room) return { ...all, size: 'wide', spare: room - wide }
  const tight = sides + YOU_TIGHT + count * CHIP_TIGHT
  if (tight <= room) return { ...all, size: 'tight', spare: room - tight }
  const small = sides + YOU_TIGHT + count * CHIP_SMALL
  if (small <= room) return { ...all, size: 'small', spare: room - small }
  if (count === 0) return { ...all, size: 'small', bare: true, spare: 0 }
  const foldCompanions = companions > 1
  const seat = (kept: number) => {
    const free = room - EDGES - FOLD - YOU_TIGHT - kept - (foldCompanions ? COMPANIONS_FOLD : companions * CHIP_SMALL)
    const fits = (bringAll: number) => Math.min(players, Math.floor((free - (everyone ? bringAll : 0)) / CHIP_SMALL))
    const long = fits(BRING_ALL)
    const short = long < ENOUGH && fits(BRING_ALL_SHORT) > long
    const seats = short ? fits(BRING_ALL_SHORT) : long
    const spare = free - (everyone ? (short ? BRING_ALL_SHORT : BRING_ALL) : 0) - seats * CHIP_SMALL
    return { size: 'small', players: seats, foldCompanions, list: true, short, bare: false, spare, you: kept } as const
  }
  // With some in the list already, the whole name of what the player tracks comes before one
  // more face in the row, as long as a few are left there.
  const kept = seat(Math.max(0, you))
  if (kept.players >= Math.min(players, ENOUGH)) return kept
  const seated = seat(0)
  if (seated.players > 0) return seated
  // On a map made very small the player is only a face, and companions are in the list too.
  const few = Math.floor((room - EDGES - FOLD - YOU_BARE - (everyone ? BRING_ALL_SHORT : 0)) / CHIP_SMALL)
  return { size: 'small', players: Math.min(players, Math.max(0, few)), foldCompanions: true, list: true, short: true, bare: true, spare: 0, you: 0 }
}

/**
 * Who gets how much of `spare`, by how much more each needs: the least needed first, so as
 * many as can are whole, and the rest share what's left.
 */
export function shareRoom(needs: number[], spare: number): number[] {
  const out = needs.map(() => 0)
  const order = needs.map((need, i) => [Math.max(0, need), i]).toSorted((a, b) => a[0] - b[0])
  let left = Math.max(0, spare)
  for (let k = 0; k < order.length; k++) {
    const [need, i] = order[k]
    out[i] = Math.floor(Math.min(need, left / (order.length - k)))
    left -= out[i]
  }
  return out
}
