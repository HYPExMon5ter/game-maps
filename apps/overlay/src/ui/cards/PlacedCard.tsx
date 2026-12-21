// A card beside what it's about on the map, with a notch pointing at it. It keeps clear of
// the tabs at the map's edges, changes sides where there's no room, and moves with the map
// and with the person it's about without a render: it's placed straight on the page.

import type { Map as MlMap } from 'maplibre-gl'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { mapEdges, onMapEdges, type Box } from '../../lib/mapEdges'
import { useUiScale } from '../../lib/uiScale'
import { onFaces } from '../../map/faces'
import { FACE_GAP, GAP, MARGIN, placeCard, type Anchor } from './placeCard'
import { mapHandle, view3dHandle } from '../../map/handle'
import { useStore } from '../../state/store'

/**
 * `anchor`: what it points at; `null` where nothing on the flat map can be pointed at, as in
 * the 3D underground: there it stands at the right. `onPeople`: it's about someone, and moves
 * with their face. `label`: what it's called for a screen reader.
 */
export function PlacedCard({ anchor, onPeople = false, label, wide = false, children }: { anchor: Anchor | null; onPeople?: boolean; label: string; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null)
  const uiScale = useUiScale()
  const side = useRef<'left' | 'right' | null>(null)
  const settled = useRef(false)
  const caves = !!view3dHandle.current

  useLayoutEffect(() => {
    const el = ref.current
    const map = mapHandle.current
    if (!el) return
    const parent = el.parentElement!
    // It's placed with every step someone takes and every frame the map moves. Reading its size
    // back lays the page out again, and so does writing what it already has: neither is done
    // unless something changed. What's in the card changing comes with another size, or it's
    // higher than its room before and after, which is all the same here.
    let size: { width: number; height: number; w: number; h: number } | null = null
    let edges: { of: readonly Box[]; tabs: readonly Box[] } | null = null
    let last: ReturnType<typeof placeCard> | null = null
    const place = () => {
      size ??= { width: el.offsetWidth, height: el.scrollHeight, w: parent.clientWidth, h: parent.clientHeight }
      const { width, height, w, h } = size
      const at = map && anchor && !view3dHandle.current ? anchor(map) : null
      const of = mapEdges()
      if (edges?.of !== of) edges = { of, tabs: of.map((b) => ({ ...b, left: b.left / uiScale, right: b.right / uiScale, top: b.top / uiScale, bottom: b.bottom / uiScale })) }
      const point = at ? { x: at.x / uiScale, y: at.y / uiScale } : { x: w, y: h * 0.4 }
      const placed = placeCard(point, width, height, w, h, onPeople ? FACE_GAP : GAP, at ? side.current : 'left', edges.tabs)
      side.current = placed.side
      if (last?.side !== placed.side) el.dataset.side = placed.side
      if (last?.x !== placed.x || last.y !== placed.y) el.style.translate = `${placed.x}px ${placed.y}px`
      if (last?.room !== placed.room) el.style.setProperty('--room', `${placed.room}px`)
      if (last?.notch !== placed.notch) {
        el.toggleAttribute('data-far', placed.notch === null)
        if (placed.notch !== null) el.style.setProperty('--notch', `${placed.notch}px`)
      }
      last = placed
      if (!settled.current && at && map) {
        settled.current = true
        settle(map, point, width, w, h, uiScale)
      }
    }
    place()
    const resized = new ResizeObserver(() => {
      size = null
      place()
    })
    resized.observe(el)
    resized.observe(parent)
    const stops = [onMapEdges(place), onPeople ? onFaces(place) : () => {}]
    if (map && !onPeople) map.on('move', place)
    return () => {
      resized.disconnect()
      for (const stop of stops) stop()
      map?.off('move', place)
    }
  }, [anchor, onPeople, uiScale, caves])

  return (
    <section
      ref={ref}
      data-area="card"
      aria-label={label}
      className={`map-card glass surface-in pointer-events-auto absolute top-0 left-0 z-10 flex max-h-(--room) max-w-[calc(100%-28px)] flex-col rounded-card ${wide ? 'w-[380px]' : 'w-[360px]'}`}
    >
      {children}
    </section>
  )
}

/**
 * Pans the map just enough that what the card is about isn't under the map's edge or the
 * tabs, and the card has room beside it. Only once, as it opens, and never while the map
 * moves or follows someone.
 */
function settle(map: MlMap, at: { x: number; y: number }, width: number, w: number, h: number, uiScale: number) {
  const s = useStore.getState()
  if (map.isMoving() || s.followId || s.followPlayer) return
  const low = Math.min(h, ...mapEdges().filter((b) => b.side === 'bottom').map((b) => b.top / uiScale)) - 34
  let dx = 0
  let dy = 0
  if (at.x < 40) dx = at.x - 60
  else if (at.x > w - 60) dx = at.x - (w - 90)
  // One side has to have room for the card.
  else if (at.x + GAP + width > w - MARGIN && at.x - GAP - width < MARGIN) dx = Math.max(0, at.x - (w - MARGIN - GAP - width))
  if (at.y < 84) dy = at.y - 110
  else if (at.y > low) dy = at.y - (low - 10)
  if (dx || dy) map.panBy([dx * uiScale, dy * uiScale], { duration: 300 })
}
