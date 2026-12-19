// What reaches into the full map from its edges: the tabs with the title, the buttons and the
// row of people. Faces and cards on the map keep clear of them. They're measured when they
// change, so nothing that follows the map asks the page for its layout.

export type Side = 'top' | 'bottom' | 'left' | 'right'

export interface Box {
  left: number
  right: number
  top: number
  bottom: number
  side: Side
}

const tabs = new Map<Element, Side>()
const listeners = new Set<() => void>()
let area: HTMLElement | null = null
let boxes: Box[] | null = null

const changed = () => {
  boxes = null
  for (const listener of listeners) listener()
}
const observer = new ResizeObserver(changed)

/** The map's own area, which the boxes are relative to. For `ref`. */
export function mapArea(el: HTMLElement | null) {
  if (area) observer.unobserve(area)
  area = el
  if (el) observer.observe(el)
  changed()
}

const register = (side: Side) => (el: HTMLElement | null) => {
  if (!el) return
  tabs.set(el, side)
  observer.observe(el)
  changed()
  return () => {
    tabs.delete(el)
    observer.unobserve(el)
    changed()
  }
}

/** For `ref` on something that reaches into the map from that side of it. */
export const topTab = register('top')
export const bottomTab = register('bottom')
export const leftTab = register('left')
export const rightTab = register('right')

/** The boxes of everything at the edges, in pixels of the map. */
export function mapEdges(): readonly Box[] {
  if (boxes) return boxes
  if (!area) return []
  const base = area.getBoundingClientRect()
  // What's tucked away (see `ui/EdgeDrawer`) leaves its room, even while it slides out.
  boxes = [...tabs].filter(([el]) => !el.closest('[data-tucked]')).map(([el, side]) => {
    const r = el.getBoundingClientRect()
    return { side, left: r.left - base.left, right: r.right - base.left, top: r.top - base.top, bottom: r.bottom - base.top }
  })
  return boxes
}

/** Measures again: something at the edges was tucked away or brought back. */
export const refreshMapEdges = changed

/** Calls `listener` when something at the edges changed its size, came or went. */
export function onMapEdges(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
