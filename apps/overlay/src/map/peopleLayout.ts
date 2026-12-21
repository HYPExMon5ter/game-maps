// Where the faces on the full map go: the people who stand together as one ring, those out of
// sight on the frame on the side where they are, and a name wherever there's room for it.
// Everything is in pixels of the map; `scale` is the interface's.

import { together } from '../lib/crowd'
import type { Box } from '../lib/mapEdges'

export interface PersonPoint {
  id: string
  x: number
  y: number
  name: string
  /** Never part of a ring: the player, who they track, whose card is open, whom they drag. */
  apart: boolean
}

export type NameSide = 'below' | 'above' | 'right' | 'left'

/** A face, or the ring that stands for several people. */
export interface Piece {
  /** The same from one layout to the next while it's about the same people. */
  key: string
  ids: string[]
  x: number
  y: number
  apart: boolean
  name: string
  nameSide: NameSide | null
  /** On the frame: where they are, in degrees clockwise from up. */
  turn: number | null
}

export interface Area {
  width: number
  height: number
  scale: number
  /** What reaches into the map from its edges. */
  tabs: readonly Box[]
  /** Pins that names keep clear of. */
  keepClear: readonly { x: number; y: number }[]
  /** How wide a name is drawn. */
  nameWidth(name: string): number
}

/** From this many people on, those in one place share a ring. */
const CROWD = 5
/** How close together they are for that. */
const CROWD_REACH = 27
/** How far apart faces are put. */
const FACE_GAP = 38
/** How far the middle of a face on the frame is from the edge of the map. */
const EDGE = 27
const EDGE_RADIUS = 21
const EDGE_GAP = 35
/** From this many people on, those near each other on the frame share a piece, and have no names. */
const EDGE_MANY = 7
/** How many pieces the frame holds before they're gathered further. */
const EDGE_MOST = 10

type Group = Pick<Piece, 'key' | 'ids'>

/**
 * Puts points within `reach` of the same one together, from `least` of them on, the densest
 * place first. `before`: the groups of a moment ago, which keep their key.
 */
export function gather<P extends { key: string; ids: string[]; x: number; y: number }>(points: P[], reach: number, least: number, before: readonly Group[]): { groups: (Group & { x: number; y: number })[]; rest: P[] } {
  const held = new Map(before.flatMap((g) => g.ids.map((id) => [id, g.key] as const)))
  const rest = new Set(points)
  const groups = together(points, reach, least, (i) => held.get(points[i].ids[0])).map((group) => {
    const best = group.map((i) => points[i])
    for (const p of best) rest.delete(p)
    const ids = best.flatMap((p) => p.ids)
    return {
      key: ids.find((id) => before.some((g) => g.key === id)) ?? ids[0],
      ids,
      x: best.reduce((sum, p) => sum + p.x, 0) / best.length,
      y: best.reduce((sum, p) => sum + p.y, 0) / best.length,
    }
  })
  return { groups, rest: [...rest] }
}

/** Pushes pieces that would cover each other apart. */
export function spread(pieces: { x: number; y: number }[], gap: number) {
  for (let round = 0; round < 14; round++) {
    let moved = false
    for (let i = 0; i < pieces.length; i++) {
      for (let j = i + 1; j < pieces.length; j++) {
        const a = pieces[i]
        const b = pieces[j]
        let dx = b.x - a.x
        let dy = b.y - a.y
        let distance = Math.hypot(dx, dy)
        if (distance >= gap) continue
        if (distance < 0.5) [dx, dy, distance] = [1, 0.2, 1]
        const push = (gap - distance) / 2 + 0.2
        a.x -= (dx / distance) * push
        a.y -= (dy / distance) * push
        b.x += (dx / distance) * push
        b.y += (dy / distance) * push
        moved = true
      }
    }
    if (!moved) return
  }
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const inside = (p: { x: number; y: number }, box: Box) => p.x > box.left && p.x < box.right && p.y > box.top && p.y < box.bottom

interface EdgePiece extends Piece {
  /** It's on the top or bottom edge, and can slide sideways along it. */
  flat: boolean
}

/** The people out of sight, on the frame; they make room for those `within` the map. */
function onFrame(off: Piece[], within: Piece[], { width, height, scale, tabs }: Area, before: readonly Group[]): EdgePiece[] {
  if (off.length === 0) return []
  const margin = EDGE * scale
  const radius = EDGE_RADIUS * scale
  const midX = width / 2
  const midY = height / 2
  const points: EdgePiece[] = off.map((p) => {
    const dx = p.x - midX
    const dy = p.y - midY
    const toSide = (midX - margin) / Math.abs(dx)
    const toTop = (midY - margin) / Math.abs(dy)
    const reach = Math.min(toSide, toTop)
    const at: EdgePiece = { ...p, x: midX + dx * reach, y: midY + dy * reach, flat: toTop < toSide }
    // Where a tab reaches into the map, they stand before the tab. Twice: one may lead to another.
    for (let round = 0; round < 2; round++) {
      for (const tab of tabs) {
        if (at.x <= tab.left - radius || at.x >= tab.right + radius || at.y <= tab.top - radius || at.y >= tab.bottom + radius) continue
        if (tab.side === 'top') at.y = tab.bottom + radius
        else if (tab.side === 'bottom') at.y = tab.top - radius
        else if (tab.side === 'left') at.x = tab.right + radius
        else at.x = tab.left - radius
      }
    }
    return at
  })
  const named = points.length < EDGE_MANY
  let pieces = points
  for (let reach = 42; !named && reach < 400 && (reach === 42 || pieces.length > EDGE_MOST); reach *= 1.5) {
    const apart = points.filter((p) => p.apart)
    const { groups, rest } = gather(points.filter((p) => !p.apart), reach * scale, 2, before)
    const byId = new Map(points.map((p) => [p.key, p]))
    pieces = [...apart, ...groups.map((g) => ({ ...byId.get(g.key)!, ...g })), ...rest]
  }
  const gap = EDGE_GAP * scale
  const along = (p: EdgePiece) => (p.flat ? p.x : p.y)
  const slide = (p: EdgePiece, to: number) => {
    if (p.flat) p.x = to
    else p.y = to
  }
  for (let round = 0; round < 10; round++) {
    for (let i = 0; i < pieces.length; i++) {
      for (let j = i + 1; j < pieces.length; j++) {
        const a = pieces[i]
        const b = pieces[j]
        if (Math.hypot(a.x - b.x, a.y - b.y) >= gap) continue
        const from = along(a)
        const to = a.flat ? b.x : b.y
        const push = ((gap - Math.abs(to - from)) / 2 + 0.2) * (to < from ? -1 : 1)
        slide(a, from - push)
        if (a.flat) b.x += push
        else b.y += push
      }
    }
    for (const a of pieces) {
      for (const b of within) {
        const across = a.flat ? a.y - b.y : a.x - b.x
        const clear = Math.sqrt(Math.max(0, (39 * scale) ** 2 - across ** 2))
        const there = a.flat ? b.x : b.y
        if (Math.abs(along(a) - there) < clear) slide(a, there + (along(a) < there ? -clear : clear))
      }
    }
  }
  for (const p of pieces) {
    p.x = clamp(p.x, margin, width - margin)
    p.y = clamp(p.y, margin, height - margin)
    p.turn = (Math.atan2(p.x - midX, midY - p.y) * 180) / Math.PI
    if (!named) p.name = ''
  }
  return pieces
}

export type Rect = Pick<Box, 'left' | 'right' | 'top' | 'bottom'>
const overlap = (a: Rect, b: Rect) => b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top
const around = (p: { x: number; y: number }, r: number): Rect => ({ left: p.x - r, right: p.x + r, top: p.y - r, bottom: p.y + r })
const SIDES: NameSide[] = ['below', 'above', 'right', 'left']

/** Where a piece's name would be on each side of it. */
function nameRects(p: Piece, { scale, nameWidth }: Pick<Area, 'scale' | 'nameWidth'>): Record<NameSide, Rect> {
  const full = nameWidth(p.name) + 4 * scale
  const half = full / 2
  return {
    below: { left: p.x - half, right: p.x + half, top: p.y + 23 * scale, bottom: p.y + 41 * scale },
    above: { left: p.x - half, right: p.x + half, top: p.y - 41 * scale, bottom: p.y - 23 * scale },
    right: { left: p.x + 24 * scale, right: p.x + 24 * scale + full, top: p.y - 9 * scale, bottom: p.y + 9 * scale },
    left: { left: p.x - 24 * scale - full, right: p.x - 24 * scale, top: p.y - 9 * scale, bottom: p.y + 9 * scale },
  }
}

/** What a piece covers of the map: its face, and its name where it has one. */
export function pieceRects(p: Piece, area: Pick<Area, 'scale' | 'nameWidth'>): Rect[] {
  const face = around(p, 20 * area.scale)
  return p.nameSide ? [face, nameRects(p, area)[p.nameSide]] : [face]
}

/** Puts each name where nobody stands; without room there's none until the pointer is over them. */
function placeNames(pieces: (Piece & { flat?: boolean })[], { width, height, scale, tabs, keepClear, nameWidth }: Area) {
  const faces = pieces.map((p) => around(p, 20 * scale))
  const names: Rect[] = []
  const pins = keepClear.map((p) => around(p, 16 * scale))
  const edge = 7 * scale
  const free = (name: Rect, own: number) =>
    name.left > edge && name.top > edge && name.right < width - edge && name.bottom < height - edge && !faces.some((f, i) => i !== own && overlap(name, f)) && ![names, pins, tabs].some((all) => all.some((r) => overlap(name, r)))
  pieces.forEach((p, own) => {
    p.nameSide = null
    if (!p.name) return
    const at = nameRects(p, { scale, nameWidth })
    // From the frame, a name goes into the map.
    const inward: NameSide[] = p.flat ? [p.y < height / 2 ? 'below' : 'above'] : [p.x < width / 2 ? 'right' : 'left']
    p.nameSide = (p.turn === null ? SIDES : inward).find((side) => free(at[side], own)) ?? null
    if (p.nameSide) names.push(at[p.nameSide])
  })
}

/** What a layout is worked out from, but for the last one. */
export interface Scene {
  people: readonly PersonPoint[]
  area: Area
}

/** Moves smaller than this can't be seen: places are written to a tenth of a pixel. */
const STILL = 0.05

/** Whether a layout of `a` is still right for `b`: nothing in it moved, came, went or changed. */
export function sameScene(a: Scene, b: Scene): boolean {
  const still = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.abs(p.x - q.x) < STILL && Math.abs(p.y - q.y) < STILL
  const [was, is] = [a.area, b.area]
  return (
    was.width === is.width &&
    was.height === is.height &&
    was.scale === is.scale &&
    was.nameWidth === is.nameWidth &&
    // The list itself is only made again when something at the edges changed.
    (was.tabs === is.tabs || (!was.tabs.length && !is.tabs.length)) &&
    was.keepClear.length === is.keepClear.length &&
    was.keepClear.every((p, i) => still(p, is.keepClear[i])) &&
    a.people.length === b.people.length &&
    a.people.every((p, i) => {
      const q = b.people[i]
      return p.id === q.id && p.name === q.name && p.apart === q.apart && still(p, q)
    })
  )
}

/** `people` in the order in which they get room. `before`: the pieces of the last layout. */
export function layoutPeople(people: readonly PersonPoint[], area: Area, before: readonly Piece[]): Piece[] {
  const { width, height, scale, tabs } = area
  const margin = 8 * scale
  const on: Piece[] = []
  const off: Piece[] = []
  for (const { id, ...p } of people) {
    const piece: Piece = { ...p, key: id, ids: [id], nameSide: null, turn: null }
    const away = p.x < margin || p.y < margin || p.x > width - margin || p.y > height - margin || tabs.some((tab) => inside(p, tab))
    ;(away ? off : on).push(piece)
  }
  const { groups, rest } = gather(on.filter((p) => !p.apart), CROWD_REACH * scale, CROWD, before.filter((p) => p.turn === null && p.ids.length > 1))
  const names = new Map(people.map((p) => [p.id, p.name]))
  const crowds = groups.map((g): Piece => ({ ...g, apart: false, name: `${names.get(g.ids[0])} +${g.ids.length - 1}`, nameSide: null, turn: null }))
  const within = [...on.filter((p) => p.apart), ...crowds, ...rest]
  spread(within, FACE_GAP * scale)
  const pieces = [...within, ...onFrame(off, within, area, before.filter((p) => p.turn !== null && p.ids.length > 1))]
  placeNames(pieces, area)
  return pieces
}
