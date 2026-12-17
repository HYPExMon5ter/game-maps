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
const YOU_WIDE = 405
const YOU_TIGHT = 226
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
}

/** `room`: how wide the map is. `everyone`: there's a button that brings them all. */
export function fitTray(room: number, players: number, companions: number, everyone: boolean): TrayFit {
  const list = players >= LIST_FROM
  const all = { players, foldCompanions: false, list, short: false, bare: false }
  const count = players + companions
  const sides = EDGES + (list ? FOLD : 0) + (!everyone ? 0 : list ? BRING_ALL : BRING_EVERYONE)
  if (sides + YOU_WIDE + count * CHIP_WIDE <= room) return { ...all, size: 'wide' }
  if (sides + YOU_TIGHT + count * CHIP_TIGHT <= room) return { ...all, size: 'tight' }
  if (sides + YOU_TIGHT + count * CHIP_SMALL <= room) return { ...all, size: 'small' }
  if (count === 0) return { ...all, size: 'small', bare: true }
  const foldCompanions = companions > 1
  const free = room - EDGES - FOLD - YOU_TIGHT - (foldCompanions ? COMPANIONS_FOLD : companions * CHIP_SMALL)
  const fits = (bringAll: number) => Math.min(players, Math.floor((free - (everyone ? bringAll : 0)) / CHIP_SMALL))
  const long = fits(BRING_ALL)
  const short = long < ENOUGH && fits(BRING_ALL_SHORT) > long
  const seats = short ? fits(BRING_ALL_SHORT) : long
  if (seats > 0) return { size: 'small', players: seats, foldCompanions, list: true, short, bare: false }
  // On a map made very small the player is only a face, and companions are in the list too.
  const few = Math.floor((room - EDGES - FOLD - YOU_BARE - (everyone ? BRING_ALL_SHORT : 0)) / CHIP_SMALL)
  return { size: 'small', players: Math.min(players, Math.max(0, few)), foldCompanions: true, list: true, short: true, bare: true }
}
