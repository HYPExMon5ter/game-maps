// Whether the interface is made for fingers: larger text and controls, and no need to point
// at something to find out what it does. `touch:` classes follow it too (see `index.css`).

import { useSyncExternalStore } from 'react'
import { ON_LINUX } from './platform'

/**
 * Coarse: a finger. On a tablet that's the main pointer. WebKitGTK always calls a mouse or
 * trackpad the main one, and a Steam Deck has both, so there any touch screen counts.
 */
const QUERY = ON_LINUX ? '(any-pointer: coarse)' : '(pointer: coarse)'

let query: MediaQueryList | null = null
const media = () => (query ??= window.matchMedia(QUERY))

export const isTouch = (): boolean => media().matches

function subscribe(changed: () => void) {
  const list = media()
  list.addEventListener('change', changed)
  return () => list.removeEventListener('change', changed)
}

export const useTouch = (): boolean => useSyncExternalStore(subscribe, isTouch)

/** Fingertips cover more than they point at: how far around a tap to look (CSS pixels). */
const REACH = [6, 13]
const AROUND = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4)

/** Where to look for what was tapped on the map, the nearest first. With a mouse, only there. */
export function tapPoints(x: number, y: number, touch = isTouch()): [number, number][] {
  const points: [number, number][] = [[x, y]]
  if (touch) for (const r of REACH) for (const a of AROUND) points.push([x + r * Math.cos(a), y + r * Math.sin(a)])
  return points
}

/** Puts it on the page for the styles, and keeps it there. */
export function markTouch() {
  const mark = () => document.documentElement.toggleAttribute('data-touch', isTouch())
  mark()
  subscribe(mark)
}
