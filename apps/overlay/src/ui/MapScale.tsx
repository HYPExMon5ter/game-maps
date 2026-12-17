// The frame around the flat map is its scale: each light or dark piece is as long as it says
// at the bottom left. Where the mouse is in the world is next to that. All of it is written
// to the page as the map moves, without a React render.

import { useEffect, useRef } from 'react'
import { useLanguage } from '../i18n'
import { formatUnit, type Units } from '../lib/compass'
import { toLngLat, toWorld } from '../lib/projection'
import { mapHandle, subscribeMapHandle } from '../map/handle'
import { useSettings } from '../settings/store'
import { useStore } from '../state/store'

const METRIC_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000]
const FEET_STEPS = [5, 10, 25, 50, 100, 250, 500, 1000, 2000]
const MILE_STEPS = [0.25, 0.5, 1, 2, 5, 10, 25, 50]
const FEET_PER_METER = 3.28084
const METERS_PER_MILE = 1609.344
const MAX_PIECE_PX = 96
const MIN_PIECE_PX = 24

const longest = (steps: number[], perPx: number) => steps.findLast((step) => step / perPx <= MAX_PIECE_PX) ?? steps[0]

/** The longest round distance that fits a piece of the frame. */
function pickScale(metersPerPx: number, units: Units): { px: number; label: string } | null {
  if (!Number.isFinite(metersPerPx) || metersPerPx <= 0) return null
  const piece = (meters: number, label: string) => ({ px: Math.min(MAX_PIECE_PX, Math.max(MIN_PIECE_PX, meters / metersPerPx)), label })
  if (units === 'metric') {
    const meters = longest(METRIC_STEPS, metersPerPx)
    return piece(meters, meters >= 1000 ? formatUnit(meters / 1000, 'kilometer') : formatUnit(meters, 'meter'))
  }
  if (MAX_PIECE_PX * metersPerPx >= METERS_PER_MILE * 0.25) {
    const miles = longest(MILE_STEPS, metersPerPx / METERS_PER_MILE)
    return piece(miles * METERS_PER_MILE, formatUnit(miles, 'mile', miles === 0.25 ? 2 : miles === 0.5 ? 1 : 0))
  }
  const feet = longest(FEET_STEPS, metersPerPx * FEET_PER_METER)
  return piece(feet / FEET_PER_METER, formatUnit(feet, 'foot'))
}

export function MapScale({ uiScale }: { uiScale: number }) {
  const gameMap = useStore((s) => s.map)
  const revision = useLanguage()
  const unitsPerMeter = useStore((s) => s.game?.unitsPerMeter ?? 1)
  const units = useSettings((s) => s.ui.units)
  const frame = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const coords = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!gameMap) return
    const p = gameMap.projection
    const meters = (p.maxEast - p.minEast) / unitsPerMeter
    const origin = toLngLat(p, { x: 0, y: 0, z: 0 })
    let map = mapHandle.current
    // Panning changes neither: read and worked out again only on a zoom or a resize.
    let height = 0
    let zoom = NaN
    let scale: ReturnType<typeof pickScale> = null

    const update = () => {
      const el = frame.current
      if (!map || !el || !bar.current || !label.current) return
      if (map.getZoom() !== zoom) {
        zoom = map.getZoom()
        scale = pickScale((meters / (512 * 2 ** (zoom - (p.tileZoom ?? 0)))) * uiScale, units)
      }
      if (!scale) return
      const piece = scale.px * uiScale
      const { x, y } = map.project(origin)
      const set = (name: string, value: number) => el.style.setProperty(name, `${value.toFixed(1)}px`)
      set('--piece', piece)
      set('--x', x % (2 * piece))
      set('--y', y % (2 * piece))
      // The label is beside the lowest dark piece that's whole, above the corner.
      const bottom = height - 30 * uiScale
      const top = y + Math.floor((bottom - y) / (2 * piece)) * 2 * piece
      const at = top + piece > bottom ? top - 2 * piece : top
      bar.current.style.transform = `translateY(${at.toFixed(1)}px)`
      bar.current.style.height = `${piece}px`
      if (label.current.textContent !== scale.label) label.current.textContent = scale.label
    }
    const resize = () => {
      height = frame.current?.clientHeight ?? 0
      update()
    }
    const onMouseMove = (e: { lngLat: { lng: number; lat: number } }) => {
      const at = toWorld(p, e.lngLat)
      if (coords.current) coords.current.textContent = `${Math.round(at[p.east])}, ${Math.round(at[p.north])}`
    }
    const onMouseOut = () => {
      if (coords.current) coords.current.textContent = ''
    }
    const bind = (next: typeof map) => {
      map?.off('move', update)
      map?.off('resize', resize)
      map?.off('mousemove', onMouseMove)
      map?.off('mouseout', onMouseOut)
      map = next
      if (!next) return
      height = frame.current?.clientHeight ?? 0
      next.on('move', update)
      next.on('resize', resize)
      next.on('mousemove', onMouseMove)
      next.on('mouseout', onMouseOut)
      update()
    }
    bind(map)
    const unsubscribe = subscribeMapHandle(bind)
    return () => {
      unsubscribe()
      bind(null)
    }
  }, [gameMap, unitsPerMeter, units, uiScale, revision])

  if (!gameMap) return null
  return (
    <div ref={frame} className="map-scale" style={{ '--thick': `${5.6 * uiScale}px` } as React.CSSProperties} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <div ref={bar} className="absolute top-0" style={{ left: 5.6 * uiScale, width: 10 * uiScale }}>
        <span className="map-scale-label" style={{ fontSize: 13 * uiScale, left: 13 * uiScale }} ref={label} />
      </div>
      <span ref={coords} className="map-scale-label tabular-nums" style={{ fontSize: 13 * uiScale, left: 16 * uiScale, bottom: 10 * uiScale }} />
    </div>
  )
}
