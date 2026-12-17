// Compact on-map HUD controls: floating zoom/fit pill and zero-rerender scale bar + cursor coordinates.

import { t, useLanguage } from '../i18n'
import { MapPinned, Maximize2, Minus, Plus } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { formatUnit, type Units } from '../lib/compass'
import { toWorld } from '../lib/projection'
import { steppedZoom } from '../lib/zoom'
import { fitMapHandle, mapHandle, subscribeMapHandle, view3dHandle } from '../map/handle'
import { useSettings } from '../settings/store'
import { useStore } from '../state/store'

const METRIC_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000]
const FEET_STEPS = [5, 10, 25, 50, 100, 250, 500, 1000, 2000]
const MILE_STEPS = [0.25, 0.5, 1, 2, 5, 10, 25, 50]
const FEET_PER_METER = 3.28084
const METERS_PER_MILE = 1609.344
const MAX_BAR_PX = 88

function pickScale(metersPerPx: number, units: Units): { widthPx: number; label: string } | null {
  if (!Number.isFinite(metersPerPx) || metersPerPx <= 0) return null
  if (units === 'metric') {
    let chosen = METRIC_STEPS[0]
    for (const step of METRIC_STEPS) {
      if (step / metersPerPx <= MAX_BAR_PX) chosen = step
      else break
    }
    const widthPx = chosen / metersPerPx
    const label = chosen >= 1000 ? formatUnit(chosen / 1000, 'kilometer') : formatUnit(chosen, 'meter')
    return { widthPx: Math.max(24, Math.min(MAX_BAR_PX, widthPx)), label }
  }
  const maxMeters = MAX_BAR_PX * metersPerPx
  if (maxMeters >= METERS_PER_MILE * 0.25) {
    let chosen = MILE_STEPS[0]
    for (const step of MILE_STEPS) {
      if ((step * METERS_PER_MILE) / metersPerPx <= MAX_BAR_PX) chosen = step
      else break
    }
    const widthPx = (chosen * METERS_PER_MILE) / metersPerPx
    return { widthPx: Math.max(24, Math.min(MAX_BAR_PX, widthPx)), label: formatUnit(chosen, 'mile', chosen === 0.25 ? 2 : chosen === 0.5 ? 1 : 0) }
  }
  const feetPerPx = metersPerPx * FEET_PER_METER
  let chosen = FEET_STEPS[0]
  for (const step of FEET_STEPS) {
    if (step / feetPerPx <= MAX_BAR_PX) chosen = step
    else break
  }
  const widthPx = chosen / feetPerPx
  return { widthPx: Math.max(24, Math.min(MAX_BAR_PX, widthPx)), label: formatUnit(chosen, 'foot') }
}

/** Jump directly between landmasses that are far apart on the same map. */
export function MapAreas() {
  const areas = useStore((s) => s.map?.areas)
  if (!areas?.length) return null
  return (
    <div className="glass pointer-events-auto flex w-fit max-w-full items-center overflow-hidden rounded-xl" role="group" aria-label={t('Map areas')}>
      <MapPinned className="ml-2 size-3.5 shrink-0 text-ink-dim" aria-hidden />
      {areas.map((area) => (
        <button
          type="button"
          key={area.name}
          className="cursor-pointer truncate px-2.5 py-2 touch:py-3 text-xs font-medium text-ink-dim transition-colors hover:bg-panel-raised hover:text-ink"
          onClick={() => fitMapHandle.current?.(area)}
          title={t(area.name)}
        >
          {t(area.name)}
        </button>
      ))}
    </div>
  )
}

/** Floating zoom in / out / fit whole map buttons. Works in both 2D and 3D views. */
export function MapZoomControls({ inCaves3d }: { inCaves3d: boolean }) {
  const zoom = (steps: number) => {
    if (view3dHandle.current) {
      view3dHandle.current.zoom(steps)
      return
    }
    const map = mapHandle.current
    if (!map) return
    map.easeTo({ zoom: steppedZoom(map.getZoom(), steps, map.getMinZoom(), map.getMaxZoom()), duration: 150 })
  }
  const btn =
    'grid size-8 touch:size-11 cursor-pointer place-items-center text-ink-dim transition-colors hover:bg-panel-raised hover:text-ink active:scale-[0.95]'
  return (
    // A controller zooms with its triggers, and leaves the room to the cards.
    <div className="glass pointer-events-auto flex controller:hidden flex-col overflow-hidden rounded-xl" role="group" aria-label={t('Map zoom')}>
      <button type="button" className={btn} title={t('Zoom in (+)')} aria-label={t('Zoom in')} onClick={() => zoom(1)}>
        <Plus className="size-4" />
      </button>
      <div className="h-px bg-line" />
      <button type="button" className={btn} title={t('Zoom out (-)')} aria-label={t('Zoom out')} onClick={() => zoom(-1)}>
        <Minus className="size-4" />
      </button>
      {!inCaves3d && (
        <>
          <div className="h-px bg-line" />
          <button type="button" className={btn} title={t('Fit whole map (0)')} aria-label={t('Fit whole map')} onClick={() => fitMapHandle.current?.()}>
            <Maximize2 className="size-3.5" />
          </button>
        </>
      )}
    </div>
  )
}

/**
 * Dynamic scale bar and live cursor coordinates on the 2D/surface map.
 * Updates DOM nodes directly from MapLibre events so moving the cursor or zooming never triggers React renders.
 */
export function MapScaleAndCoords({ uiScale }: { uiScale: number }) {
  const map = useStore((s) => s.map)
  const revision = useLanguage()
  const unitsPerMeter = useStore((s) => s.game?.unitsPerMeter ?? 1)
  const units = useSettings((s) => s.ui.units)
  const coordsRef = useRef<HTMLSpanElement>(null)
  const barRef = useRef<HTMLSpanElement>(null)
  const labelRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!map) return
    const p = map.projection
    const worldSpanMeters = (p.maxEast - p.minEast) / unitsPerMeter
    const tileZoom = p.tileZoom ?? 0

    let attached: HTMLElement | null = null
    let currentMl = mapHandle.current
    let raf = 0
    let lastX = ''

    const updateScale = () => {
      if (!currentMl || !barRef.current || !labelRef.current) return
      const metersPerCssPx = worldSpanMeters / (512 * 2 ** (currentMl.getZoom() - tileZoom))
      const res = pickScale(metersPerCssPx * uiScale, units)
      if (!res) return
      barRef.current.style.width = `${Math.round(res.widthPx)}px`
      labelRef.current.textContent = res.label
    }

    const onMouseMove = (e: { lngLat: { lng: number; lat: number } }) => {
      const w = toWorld(p, e.lngLat)
      const next = `${Math.round(w[p.east])}, ${Math.round(w[p.north])}`
      if (next === lastX) return
      lastX = next
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        if (coordsRef.current) coordsRef.current.textContent = lastX
      })
    }

    const onMouseLeave = () => {
      lastX = ''
      if (raf) {
        cancelAnimationFrame(raf)
        raf = 0
      }
      if (coordsRef.current) coordsRef.current.textContent = ''
    }

    const bind = (ml: typeof mapHandle.current) => {
      if (currentMl) {
        currentMl.off('zoom', updateScale)
        currentMl.off('mousemove', onMouseMove)
      }
      if (attached) attached.removeEventListener('mouseleave', onMouseLeave)
      currentMl = ml
      attached = null
      if (!ml) return
      ml.on('zoom', updateScale)
      ml.on('mousemove', onMouseMove)
      attached = ml.getCanvas()
      attached.addEventListener('mouseleave', onMouseLeave)
      updateScale()
    }

    bind(mapHandle.current)
    const unsub = subscribeMapHandle(bind)
    return () => {
      unsub()
      bind(null)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [map, unitsPerMeter, units, uiScale, revision])

  if (!map) return null
  return (
    <div className="glass pointer-events-none flex items-center gap-2.5 rounded-xl px-2.5 py-1 text-[11px] tabular-nums text-ink-dim large:whitespace-nowrap">
      <span className="flex items-center gap-1.5">
        <span ref={barRef} className="inline-block h-1.5 border-x border-b border-ink-dim" style={{ width: 56 }} />
        <span ref={labelRef} className="min-w-[34px]" />
      </span>
      <span ref={coordsRef} className="font-mono text-ink-faint empty:hidden" />
    </div>
  )
}
