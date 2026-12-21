// What reaches into the map from its edges: the world and its clock at the top, the guide (with
// add-ons on; else the add-ons, in a game that has some), mini-map, settings and close in the
// corner, and how to look at the map under them on the right, clear of the bar at the bottom and
// the 3D tab on it. The row of people at the bottom is in `people/Tray`.

import { Check, ChevronDown, ChevronLeft, ChevronRight, Crosshair, LocateFixed, Maximize2, Minus, Moon, Move, PictureInPicture2, Plus, Settings, Sun, Users, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { AddonsMapButton } from '../addons/AddonsButton'
import { GuideButton } from '../addons/GuideHost'
import { t } from '../i18n'
import { centerOnPlayer } from '../lib/actions'
import { areaAt, areaNamed, areaOf, areaOfBox, areasInside, areaShown, areaTrail, hasInteriors, regionOf, regions } from '../lib/areas'
import { backend } from '../lib/backend'
import { hasClock } from '../lib/environment'
import { useControllerFocus } from '../lib/focusNav'
import { LAYER_LABELS, type MapArea } from '../lib/game'
import { undergroundAreas } from '../lib/map3d'
import { hotkeyLabel } from '../lib/keys'
import { leftTab, rightTab, topTab } from '../lib/mapEdges'
import { toLngLat, toWorld, type Projection } from '../lib/projection'
import type { WorldSnapshot } from '../lib/protocol'
import { IS_MAP_WINDOW } from '../lib/view'
import { steppedZoom } from '../lib/zoom'
import { fitMapHandle, mapHandle, subscribeMapHandle, view3dHandle } from '../map/handle'
import { mapHotkey, useSettings } from '../settings/store'
import { selectViewLayer, useStore } from '../state/store'
import { openOnShownPlace, START_PITCH, turnBetween, turnView, use3DDownload, use3DMode, useMap3D, useStartBearing, useView3D } from '../state/view3d'
import { Button, IconButton, Kbd, Slider, Toggle } from './controls'
import { Popover } from './surfaces'
import { useStatusLine } from './useStatusLine'
import { WorldMenu } from './WorldMenu'

// The top -----------------------------------------------------------------------------

export function TitleTab({ onMove, onToggleFill }: { onMove?: (e: ReactPointerEvent) => void; onToggleFill?: (e: ReactMouseEvent) => void }) {
  const status = useStatusLine()
  const night = useStore((s) => {
    const clock = s.snapshot?.environment
    return clock && hasClock(clock) ? clock.hour < 6 || clock.hour >= 20 : null
  })
  return (
    <div
      ref={topTab}
      data-area="bar"
      data-side="top"
      className={`map-tab pointer-events-auto relative! flex max-w-[calc(100%-300px)] items-center gap-2.5 px-3 pb-2 whitespace-nowrap ${onMove ? 'cursor-move touch-none' : ''}`}
      onPointerDown={onMove}
      onDoubleClick={onToggleFill}
    >
      <WorldMenu />
      <Layers />
      {/* The day and time stay whole: the names before them show all of themselves on hover. */}
      {status && (
        <span className="flex shrink-0 items-center gap-2 pr-1.5 font-medium tabular-nums">
          {night !== null && (night ? <Moon className="size-4 shrink-0 text-ink-dim" aria-hidden="true" /> : <Sun className="size-4 shrink-0 text-ink-dim" aria-hidden="true" />)}
          <span className="truncate">{status}</span>
        </span>
      )}
    </div>
  )
}

const SEGMENT = 'flex h-7.5 touch:h-10 min-w-12 cursor-pointer items-center gap-1.5 rounded-[7px] px-3 font-medium transition-colors'
const segment = (on: boolean) => `${SEGMENT} ${on ? 'bg-panel text-accent shadow-[0_1px_2px_rgb(0_0_0/0.18)]' : 'text-ink-dim hover:text-ink'}`

/** How many other players are in each region of the map (with the buildings in it), as one
 * string: it hardly ever changes. Empty while there's nobody else. */
function regionCounts(snapshot: WorldSnapshot | null, areas: MapArea[], axes: Pick<Projection, 'east' | 'north'>): string {
  if (!snapshot?.others.length) return ''
  const counts = new Map<MapArea | undefined, number>()
  for (const o of snapshot.others) {
    const region = regionOf(areas, areaAt(areas, axes, o.position))
    counts.set(region, (counts.get(region) ?? 0) + 1)
  }
  return regions(areas).map((r) => counts.get(r) ?? 0).join()
}

/** How many other players are in each region, by its name. */
function useRegionCounts(): Map<string, number> {
  const areas = useStore((s) => s.map?.areas)
  const counts = useStore((s) => (s.map?.areas ? regionCounts(s.snapshot, s.map.areas, s.map.projection) : ''))
  return useMemo(() => {
    const numbers = counts.split(',').map(Number)
    return new Map(regions(areas).map((r, i) => [r.name, numbers[i] ?? 0]))
  }, [areas, counts])
}

/** The area the player is in, if they're in one. */
function usePlayerArea(): MapArea | undefined {
  const areas = useStore((s) => s.map?.areas)
  const name = useStore((s) => {
    const local = s.snapshot?.local
    return local && s.map ? areaOf(s.map.areas, s.map.projection, local)?.name : undefined
  })
  return areaNamed(areas, name)
}

/** A switch between the areas of a map with only a few of them, side by side. */
const SWITCH_MOST = 3

/** Surface and caves; or the landmasses of one map that are far apart. */
function Layers() {
  const gameMap = useStore((s) => s.map)
  const viewLayer = useStore(selectViewLayer)
  const override = useStore((s) => s.viewLayerOverride)
  const setViewLayer = useStore((s) => s.setViewLayer)
  const areas = gameMap?.areas
  return (
    <>
      {gameMap?.layers.includes('caves') && (
        <div className="flex min-w-0 shrink-0 rounded-field bg-well p-0.5" role="group" aria-label={t('Map layer')}>
          {(['surface', 'caves'] as const).map((layer) => (
            <button
              key={layer}
              type="button"
              aria-pressed={viewLayer === layer}
              title={override === layer ? t('Pinned to this layer — click again to auto-follow (L)') : t('Show the {{layer}} map (L)', { layer: t(LAYER_LABELS[layer]) })}
              className={segment(viewLayer === layer)}
              onClick={() => setViewLayer(override === layer ? null : layer)}
            >
              {t(LAYER_LABELS[layer])}
              {override === layer && <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
      {!!areas?.length && (hasInteriors(areas) || areas.length > SWITCH_MOST ? <AreaPicker areas={areas} /> : <AreaSwitch areas={areas} />)}
    </>
  )
}

/** How many other players are there, after an area's name. */
function PlayerCount({ count }: { count: number }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5 tabular-nums" aria-label={t('{{count}} players are there', { count })}>
      <Users className="size-3.5" aria-hidden="true" /> {count}
    </span>
  )
}

/** A map's few areas side by side, the one in view pressed. */
function AreaSwitch({ areas }: { areas: MapArea[] }) {
  const shown = useShownArea()
  const counts = useRegionCounts()
  return (
    // Each name keeps a few letters (`min-w-12`), the whole on hover.
    <div className="flex rounded-field bg-well p-0.5" style={{ minWidth: `calc(${areas.length} * 3rem + 4px)` }} role="group" aria-label={t('Map areas')}>
      {areas.map((area) => (
        <button key={area.name} type="button" aria-pressed={shown === area} title={t(area.name)} className={segment(shown === area)} onClick={() => fitMapHandle.current?.(area)}>
          <span className="truncate">{t(area.name)}</span>
          {shown !== area && !!counts.get(area.name) && <PlayerCount count={counts.get(area.name)!} />}
        </button>
      ))}
    </div>
  )
}

/**
 * Which of many areas is in view, as "Region › Building" with the region a button back to it,
 * and a list to go to another region or another building of this one.
 */
function AreaPicker({ areas }: { areas: MapArea[] }) {
  const shown = useShownArea()
  const mine = usePlayerArea()
  const counts = useRegionCounts()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const menu = useRef<HTMLDivElement>(null)
  useControllerFocus(menu, open)
  const trail = areaTrail(areas, shown)
  const region = trail[0]
  const inside = trail.length > 1 ? trail[trail.length - 1] : null
  const mineIn = areaTrail(areas, mine)
  const go = (area: MapArea) => {
    close()
    fitMapHandle.current?.(area)
  }
  const row = (area: MapArea, count = 0) => {
    const current = area === (inside ?? region)
    const here = mineIn.includes(area)
    return (
      <button
        key={area.name}
        type="button"
        aria-current={current || undefined}
        className={`flex w-full cursor-pointer items-center gap-2 rounded-field px-2.5 py-1.5 text-left touch:py-2.5 ${current ? 'bg-well' : 'hover:bg-well'}`}
        onClick={() => go(area)}
      >
        <span className="min-w-0 flex-1 truncate font-semibold" title={t(area.name)}>
          {t(area.name)}
        </span>
        {here && <LocateFixed className="size-4 shrink-0 text-live" aria-label={t('You are here')} />}
        {count > 0 && <PlayerCount count={count} />}
        {current && <Check className="size-4 shrink-0" aria-hidden="true" />}
      </button>
    )
  }
  const within = region ? areasInside(areas, region) : []
  const name = inside ?? region
  return (
    <div className="flex min-w-0 items-center rounded-field bg-well p-0.5">
      {inside && region && (
        <>
          <button type="button" title={t('Show all of {{area}}', { area: t(region.name) })} className={`${segment(false)} min-w-12 max-w-40 shrink-[2]`} onClick={() => fitMapHandle.current?.(region)}>
            <span className="truncate">{t(region.name)}</span>
          </button>
          <ChevronRight className="size-4 shrink-0 text-ink-dim" aria-hidden="true" />
        </>
      )}
      <Popover
        open={open}
        onClose={close}
        label={t('Map areas')}
        className="top-full left-0 mt-2 w-[300px] cursor-default whitespace-normal"
        trigger={
          <button type="button" aria-expanded={open} title={name ? t(name.name) : t('Map areas')} className={`${segment(true)} max-w-60 min-w-12`} onClick={() => setOpen(!open)}>
            <span className="truncate">{name ? t(name.name) : t('Map areas')}</span>
            <ChevronDown className="size-4 shrink-0 text-ink-dim" aria-hidden="true" />
          </button>
        }
      >
        <div ref={menu}>
          <h3 className="px-2.5 pb-1 font-medium text-ink-dim">{t('Regions')}</h3>
          {regions(areas).map((r) => row(r, counts.get(r.name)))}
          {region && within.length > 0 && (
            <>
              <h3 className="mt-2 border-t border-line px-2.5 pt-2.5 pb-1 font-medium text-ink-dim">{t('Inside {{area}}', { area: t(region.name) })}</h3>
              {within.map((area) => row(area))}
            </>
          )}
        </div>
      </Popover>
    </div>
  )
}

/** Metres from the player within which the middle of the view counts as on them: following them
 * keeps it there. */
const ON_PLAYER = 50

/** Which of the map's areas is in view: the one the middle of the view is in, or nearest; with
 * the player in the middle, the one the game has them in. The
 * 3D view of a cave or building covers the 2D map, which stays where it was: there, the place
 * that view shows. */
function useShownArea(): MapArea | undefined {
  const gameMap = useStore((s) => s.map)
  const scene = useStore((s) => s.snapshot?.local?.scene)
  const [shown, setShown] = useState<MapArea>()
  const mode = use3DMode()
  const data = useMap3D()
  const place = useView3D((s) => s.current)
  const in3d = useMemo(() => {
    const area = mode === 'caves' && data && place !== null ? undergroundAreas(data).find((a) => a.id === place) : undefined
    return area && gameMap ? areaOfBox(gameMap.areas, gameMap.projection, area.min, area.max) : undefined
  }, [mode, data, place, gameMap])
  useEffect(() => {
    const areas = gameMap?.areas
    if (!gameMap || !areas?.length) return
    const p = gameMap.projection
    let map = mapHandle.current
    const look = () => {
      const { snapshot, game } = useStore.getState()
      if (map) setShown(areaShown(areas, p, toWorld(p, map.getCenter()), snapshot?.local, ON_PLAYER * (game?.unitsPerMeter ?? 1)))
    }
    const bind = (next: typeof map) => {
      map?.off('moveend', look)
      map = next
      map?.on('moveend', look)
      look()
    }
    bind(map)
    const unsubscribe = subscribeMapHandle(bind)
    return () => {
      unsubscribe()
      bind(null)
    }
  }, [gameMap, scene])
  return in3d ?? shown
}

// The corner --------------------------------------------------------------------------

export function CornerTab({ settingsOpen, onSettings }: { settingsOpen: boolean; onSettings: () => void }) {
  const game = useStore((s) => s.game)
  const hotkey = useSettings((s) => mapHotkey(s.app, game))
  return (
    <div ref={topTab} data-area="bar" data-side="top-right" className="map-tab pointer-events-auto z-20 flex items-center gap-0.5 pb-2 pl-2 has-[[data-menu]]:z-30">
      <GuideButton />
      <AddonsMapButton />
      <MiniMapButton />
      <IconButton label={t('Settings')} active={settingsOpen} onClick={onSettings}>
        <Settings className="size-5" />
      </IconButton>
      {!IS_MAP_WINDOW && (
        <button
          type="button"
          title={t('Close')}
          aria-label={t('Close')}
          className="flex h-8.5 touch:h-10 cursor-pointer items-center gap-1.5 rounded-control pr-1.5 pl-2 hover:bg-hover"
          onClick={() => void backend.closeOverlay()}
        >
          <X className="size-5" aria-hidden="true" />
          {hotkey && <Kbd>{hotkeyLabel(hotkey)}</Kbd>}
        </button>
      )}
    </div>
  )
}

/** The mini-map's settings that are changed while playing. The rest is in the settings. */
function MiniMapButton() {
  const hud = useSettings((s) => s.ui.hud)
  const setHud = useSettings((s) => s.setHud)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <Popover
      open={open}
      onClose={close}
      label={t('Mini-map')}
      className="top-full right-0 mt-2 grid w-[310px] gap-3 p-4!"
      trigger={
        <IconButton label={t('Mini-map')} active={open} aria-expanded={open} onClick={() => setOpen(!open)}>
          <PictureInPicture2 className="size-5" />
        </IconButton>
      }
    >
      <Toggle label={t('Show the mini-map while playing')} checked={hud.minimap} onChange={(minimap) => setHud({ minimap })} />
      <Slider label={t('See-through')} value={1 - hud.opacity} min={0} max={0.7} step={0.02} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setHud({ opacity: 1 - v })} />
      <Toggle label={t('Turn the mini-map with me')} checked={hud.rotateWithPlayer} onChange={(rotateWithPlayer) => setHud({ rotateWithPlayer })} />
      {!IS_MAP_WINDOW && (
        <Button
          onClick={() => {
            close()
            useStore.getState().setEditingLayout(true)
          }}
        >
          <Move className="size-4" aria-hidden="true" /> {t('Move things on the real screen')}
        </Button>
      )}
    </Popover>
  )
}

// How to look at the map --------------------------------------------------------------

function zoom(steps: number) {
  if (view3dHandle.current) return view3dHandle.current.zoom(steps)
  const map = mapHandle.current
  map?.easeTo({ zoom: steppedZoom(map.getZoom(), steps, map.getMinZoom(), map.getMaxZoom()), duration: 150 })
}

/** Turning 3D on and off. Without its data, that's offered as a download first (see `Download3D`). */
function use3DSwitch() {
  const gameMap = useStore((s) => s.map)
  const gameId = useStore((s) => s.game?.id)
  const layer = useStore(selectViewLayer)
  const data = useMap3D()
  const download = use3DDownload()
  const on = useSettings((s) => s.ui.map3d) && data !== null
  const setUi = useSettings((s) => s.setUi)
  const setOffer = useView3D((s) => s.setOffer)
  const withCaves = data ? data.meshes.length > 0 : !!gameMap?.layerTiles?.caves
  const hasLayer = layer === 'caves' ? withCaves : layer === 'surface' && (!data || !!data.terrain || !!data.underground?.apart)
  const offered = hasLayer && (data !== null || download.state === 'available' || download.state === 'downloading')
  const pick = useCallback(
    (next: boolean) => {
      if (next && !data && gameId) {
        if (download.state === 'downloading') setUi({ map3d: true })
        return setOffer(gameId)
      }
      setOffer(null)
      if (next) openOnShownPlace(data)
      setUi({ map3d: next })
    },
    [data, download.state, gameId, setOffer, setUi],
  )
  useEffect(() => {
    if (!offered) return
    const toggle = (e: Event) => {
      e.preventDefault()
      pick(!on)
    }
    window.addEventListener('gm:toggle-3d', toggle)
    return () => window.removeEventListener('gm:toggle-3d', toggle)
  }, [offered, on, pick])
  return { offered, on, pick, withCaves }
}

export function ViewTab() {
  const follow = useStore((s) => s.followPlayer)
  const hasLocation = useStore((s) => !!s.snapshot?.local)
  const mode = use3DMode()
  const view3d = use3DSwitch()
  // The first click centres the map on the player, the next one keeps it there.
  const center = () => {
    const { setFollowPlayer } = useStore.getState()
    if (follow) return setFollowPlayer(false)
    if (playerIsCentered()) setFollowPlayer(true)
    else centerOnPlayer()
  }
  return (
    <div ref={rightTab} data-area="tools" data-side="right" className="map-tab pointer-events-auto relative! grid justify-items-center gap-0.5 py-2 pr-1 pl-2" role="group" aria-label={t('Map view')}>
      {mode === 'surface' && <Dial />}
      <IconButton label={follow ? t('Stop following me (F)') : t('Center on me (C). Click again to follow me (F)')} active={follow} disabled={!hasLocation} onClick={center}>
        {follow ? <Crosshair className="size-5" /> : <LocateFixed className="size-5" />}
      </IconButton>
      {view3d.offered && (
        <IconButton
          label={view3d.on ? t('The flat map (3)') : view3d.withCaves ? t('Tilt the terrain; see caves and bunkers as 3D models (3)') : t('Tilt and rotate the terrain (3)')}
          active={view3d.on}
          onClick={() => view3d.pick(!view3d.on)}
        >
          <b className="text-body font-bold tracking-tight">3D</b>
        </IconButton>
      )}
      {/* A controller zooms with its triggers. */}
      <span className="contents controller:hidden">
        <IconButton label={t('Zoom in (+)')} onClick={() => zoom(1)}>
          <Plus className="size-5" />
        </IconButton>
        <IconButton label={t('Zoom out (-)')} onClick={() => zoom(-1)}>
          <Minus className="size-5" />
        </IconButton>
      </span>
      {mode !== 'caves' && (
        <IconButton label={t('Fit whole map (0)')} onClick={() => fitMapHandle.current?.()}>
          <Maximize2 className="size-4.5" />
        </IconButton>
      )}
    </div>
  )
}

function playerIsCentered(): boolean {
  const map = mapHandle.current
  const local = useStore.getState().snapshot?.local
  const gameMap = useStore.getState().map
  if (!map || !local || !gameMap || view3dHandle.current) return false
  const { clientWidth, clientHeight } = map.getContainer()
  const at = map.project(toLngLat(gameMap.projection, local.position))
  return Math.hypot(at.x - clientWidth / 2, at.y - clientHeight / 2) < 30
}

/** The compass of the tilted map: shows north. It turns the map back to how it started, and from
 * there, on a map that doesn't start north up, to north up and back. */
function Dial() {
  const [view, setView] = useState({ bearing: 0, pitch: START_PITCH })
  const start = useStartBearing()
  useEffect(() => {
    const map = mapHandle.current
    if (!map) return
    const look = () => setView({ bearing: Math.round(map.getBearing()), pitch: Math.round(map.getPitch()) })
    look()
    map.on('rotate', look)
    map.on('pitch', look)
    return () => {
      map.off('rotate', look)
      map.off('pitch', look)
    }
  }, [])
  const near = (a: number, b: number) => Math.abs(turnBetween(a, b)) < 2
  const atStart = near(view.bearing, start) && Math.abs(view.pitch - START_PITCH) < 2
  const northNext = atStart && !near(start, 0)
  const label = northNext ? t('North up') : t('Reset view')
  return (
    <button
      type="button"
      title={northNext ? t('North up') : t('Back to how the map faced and tilted at the start')}
      aria-label={label}
      className="mb-1 grid size-11 cursor-pointer place-items-center rounded-full inset-ring-[1.5px] inset-ring-line-strong hover:bg-hover"
      onClick={() => turnView(northNext ? 0 : start)}
    >
      <span className="grid justify-items-center gap-0.5" style={{ rotate: `${-view.bearing}deg` } as CSSProperties}>
        <b className="text-small leading-none font-bold">{t('N')}</b>
        <i className="h-0 w-0 border-x-[5px] border-b-[12px] border-x-transparent border-b-route" />
      </span>
    </button>
  )
}

// The legend's handle -----------------------------------------------------------------

export function LegendHandle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? t('Hide the list ([)') : t('Show the list ([)')
  const Icon = open ? ChevronLeft : ChevronRight
  return (
    <button
      type="button"
      ref={leftTab}
      data-area="tools"
      title={label}
      aria-label={label}
      aria-expanded={open}
      className="pointer-events-auto absolute top-1/2 -left-px z-20 grid h-13 w-5.5 -translate-y-1/2 cursor-pointer place-items-center rounded-r-field bg-panel text-ink-dim hover:text-ink touch:h-16 touch:w-8"
      onClick={onToggle}
    >
      <Icon className="size-4.5" aria-hidden="true" />
    </button>
  )
}
