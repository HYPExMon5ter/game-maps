// Where a card on the map goes, beside what it's about.

import type { Map as MlMap } from 'maplibre-gl'
import { faces } from '../../map/faces'

/** What the card points at, in pixels of the map; `null` when it isn't on it. */
export type Anchor = (map: MlMap) => { x: number; y: number } | null

/** Between the card and what it's about, and around a face. */
export const GAP = 30
export const FACE_GAP = 36
/** From the map's edges and from the tabs that reach into it. */
export const MARGIN = 14
const TAB_MARGIN = 8
/** How far from the card's corners the notch stays. */
const NOTCH_END = 22

/** A face's anchor: it's where the face is drawn, which isn't always where the person is. */
export const faceAnchor =
  (id: string): Anchor =>
  () => {
    const piece = faces.get(id)
    return piece ? { x: piece.x, y: piece.y } : null
  }

interface Placed {
  side: 'left' | 'right'
  x: number
  y: number
  room: number
  top: number
  notch: number | null
}

/**
 * Where a card `width` by `height` goes beside `at` in an area `w` by `h` (all in interface
 * pixels), keeping to the side it was on while that has room. `tabs`: the boxes at the edges.
 */
export function placeCard(at: { x: number; y: number }, width: number, height: number, w: number, h: number, gap: number, side: 'left' | 'right' | null, tabs: readonly { left: number; right: number; top: number; bottom: number; side: string }[]): Placed {
  const fits = (s: 'left' | 'right') => (s === 'right' ? at.x + gap + width <= w - MARGIN : at.x - gap - width >= MARGIN)
  const order: ('left' | 'right')[] = side === 'left' ? ['left', 'right'] : side === 'right' ? ['right', 'left'] : ['right', 'left']
  const chosen = order.find(fits) ?? (at.x > w / 2 ? 'left' : 'right')
  const ideal = chosen === 'right' ? at.x + gap : at.x - gap - width
  const x = Math.min(Math.max(ideal, MARGIN), w - MARGIN - width)
  // Only the tabs above and below the card limit how high it can be.
  let top = MARGIN
  let bottom = h - MARGIN
  for (const tab of tabs) {
    if (tab.right <= x || tab.left >= x + width) continue
    if (tab.side.startsWith('top')) top = Math.max(top, tab.bottom + TAB_MARGIN)
    else if (tab.side.startsWith('bottom')) bottom = Math.min(bottom, tab.top - TAB_MARGIN)
  }
  const room = Math.max(0, bottom - top)
  const shown = Math.min(height, room)
  const y = Math.min(Math.max(at.y - shown * 0.36, top), bottom - shown)
  const notch = at.y - y
  const far = Math.abs(x - ideal) > 1 || notch < NOTCH_END || notch > shown - NOTCH_END || at.x < 0 || at.x > w || at.y < 0 || at.y > h
  return { side: chosen, x, y, room, top, notch: far ? null : notch }
}
