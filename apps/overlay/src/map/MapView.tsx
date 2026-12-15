import { Map as MlMap, type GeoJSONSource, type ImageSource, type RasterTileSource } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import './setup'
import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { NO_PADDING, usablePadding, type Insets } from '../lib/layout'
import { events } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { GAME_MARKERS_CATEGORY, tileUrl, type GameDefinition, type GameMap } from '../lib/game'
import { t, useLanguage } from '../i18n'
import { pinName } from '../i18n/pins'
import { LiveMarkerFilter, markerLook, markerName, withoutAppPings } from '../lib/markers'
import { findMover } from '../lib/movers'
import { resolveTracked } from '../lib/tracking'
import { mapBounds, mapCenter, toLngLat, zoomToFit, type LngLat, type Projection, type WorldBounds } from '../lib/projection'
import { gameSettings } from '../settings/model'
import { mapBearing, miniBearing } from '../lib/minimap'
import { CREATURE_COLORS, creatureName, visibleCreatures } from '../lib/creatures'
import { PING_MS, useSyncStore, type Ping } from '../lib/sync/sync'
import type { Creature, Marker, PathInfo, Vec3, WorldLayer } from '../lib/protocol'
import { CLOUD_BACKGROUND } from '../lib/clouds'
import type { Fog } from '../lib/fog'
import { FogPainter } from '../lib/fogCanvas'
import type { PixelRect } from '../lib/fogMask'
import { useFogStore, usePinFog } from '../state/fog'
import { foundSet, pinById } from '../lib/lookup'
import { trailLines, type TrailPoint } from '../lib/trail'
import { biomeFeatures, loadBiomeOutlines, type BiomeOutlines } from '../lib/biomeOutlines'
import { MOVE_COLORS, moveRuns, trackPath } from '../lib/route'
import { steppedZoom } from '../lib/zoom'
import { unlisten } from '../lib/unlisten'
import { useTrailStore } from '../state/trail'
import { IS_MAP_WINDOW } from '../lib/view'
import { shownPins, type ShownPin } from '../lib/filters'
import { EMPTY_USER_DATA, isCategoryVisible, selectAllPins, selectViewLayer, useStore } from '../state/store'
import { badgeKey, ensureBadge } from './badges'
import { fitMapHandle, mapHandle, setMapHandle } from './handle'
import { PlayerMarkers } from './players'
import { applyPinDisplay, buildStyle, CAVES_LAYER, FOG_LAYER, insetBounds, LABEL_ZOOM, markFoundPins, pinLabelZoom, showFog } from './style'
import { mapZoom } from '../lib/projection'
import { gameAssetUrl, trueScaleExaggeration } from '../lib/map3d'
import { START_PITCH, use3DMode, useMap3D } from '../state/view3d'
import { useUiScale } from '../lib/uiScale'
import { useGameSetting, useSettings } from '../settings/store'

export interface MapContextMenuEvent {
  lngLat: LngLat
  x: number
  y: number
  /** The pin clicked on, if any. */
  pinId?: string
  liveId?: string
  /** The exact spot, height included, when the view knows it (the 3D view). */
  world?: Vec3
}

interface Props {
  variant: 'full' | 'mini'
  onContextMenu?: (e: MapContextMenuEvent) => void
  /** Screen space covered by interface panels; the island is fitted into the rest. */
  fitPadding?: Insets
}

/** Mini-map zoom at the default `hud.zoom` of 0: about 1 screen pixel per world unit. */
function miniBaseZoom(p: Projection): number {
  return zoomToFit(p, p.maxEast - p.minEast)
}

/** Fit an area in the visible space. Keep the full image projection for pins and tiles. */
function fitIsland(m: MlMap, gameMap: GameMap, padding: Insets, area?: WorldBounds) {
  const [w, s, e, n] = mapBounds(gameMap.projection, area)
  const c = m.getContainer()
  m.fitBounds(
    [
      [w, s],
      [e, n],
    ],
    { padding: usablePadding(padding, c.clientWidth, c.clientHeight), bearing: m.getBearing(), animate: false },
  )
}

/**
 * Where a world's own imagery is. It's remade in place (a world explored further, a first
 * map), so each making has its own address and the old tiles aren't shown from memory.
 */
function worldTiles(game: GameDefinition, gameMap: GameMap, worldId: string, version: number): string {
  return `${tileUrl(game, gameMap, gameMap.tiles, worldId)}?v=${version}`
}

/** One map per game: its layers and images don't carry over to another. */
export function MapView(props: Props) {
  const gameId = useStore((s) => s.game?.id)
  // Mount with the right tile version once the download or world generation finishes.
  const waiting = useStore((s) => s.game?.pendingPack || (!!s.game?.worldMaps && !s.worldMapReady))
  return waiting ? null : <GameMapView key={gameId} {...props} />
}

function GameMapView({ variant, onContextMenu, fitPadding = NO_PADDING }: Props) {
  // Both maps stay mounted while out of sight, so coming back is instant. Nothing keeps
  // them up to date meanwhile: they would be redrawing for nobody.
  const shown = useStore((s) => IS_MAP_WINDOW || s.mode === (variant === 'mini' ? 'pinned' : 'open'))
  // Underground in 3D, the cave view lies over the whole full map.
  const covered = use3DMode() === 'caves' && variant === 'full'
  const active = shown && !covered
  const containerRef = useRef<HTMLDivElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<MlMap | null>(null)
  const game = useStore((s) => s.game)
  const gameMap = useStore((s) => s.map)
  const uiScale = useUiScale()
  const contextMenuRef = useRef(onContextMenu)
  const fitPaddingRef = useRef(fitPadding)
  useEffect(() => {
    contextMenuRef.current = onContextMenu
    fitPaddingRef.current = fitPadding
  }, [onContextMenu, fitPadding])

  // MapLibre can't initialize in a zero-size container; wait for real layout.
  const [hasSize, setHasSize] = useState(false)
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0 && entry.contentRect.height > 0) setHasSize(true)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Create the map once per game map/variant.
  useEffect(() => {
    const container = containerRef.current
    if (!container || !game || !gameMap || !hasSize) return
    const full = variant === 'full'
    const p = gameMap.projection
    const center = mapCenter(p)
    const { world, worldMapVersion, mapView } = useStore.getState()
    const initialCenter: [number, number] = full && mapView ? mapView.center : [center.lng, center.lat]
    const initialZoom = full && mapView ? mapView.zoom : miniBaseZoom(p) + (full ? 0 : useSettings.getState().ui.hud.zoom)
    const m = new MlMap({
      container,
      style: buildStyle(game, gameMap, game.worldMaps ? worldTiles(game, gameMap, world.id, worldMapVersion) : undefined),
      center: initialCenter,
      bearing: mapBearing(gameMap, gameSettings(useSettings.getState().ui, game.id).gameOrientation),
      zoom: initialZoom,
      minZoom: zoomToFit(p, 256),
      maxZoom: gameMap.tiles.maxZoom,
      renderWorldCopies: false,
      attributionControl: false,
      interactive: full,
      // Turning and tilting are for the 3D view only (see `useTerrain`); built in here
      // because tilting with the turn can't be added later.
      dragRotate: full,
      pitchWithRotate: full,
      touchPitch: full,
      maxPitch: MAX_PITCH,
      // A fade keeps the map redrawing for its whole length after every move: at walking
      // pace the mini-map would never stop. Without one it draws only when asked to.
      fadeDuration: 0,
    })
    m.touchZoomRotate.disableRotation()
    m.dragRotate.disable()
    m.touchPitch.disable()
    m.keyboard.disable() // the overlay handles its own keys (M / Esc)

    const ready = () => {
      if (full) setMapHandle(m)
      setMap(m)
    }
    m.on('load', ready)
    // The graphics driver was reset or ran out of memory. MapLibre puts the style back by
    // itself, but not what was drawn into it (the fog's picture above all): everything lets
    // go of the map until it can be drawn on again, and then starts over.
    m.on('webglcontextlost', () => {
      logUiError(`map (${variant}): lost the graphics context`)
      if (mapHandle.current === m) setMapHandle(null)
      // At once: the next snapshot would otherwise find a map without a style.
      flushSync(() => setMap(null))
    })
    m.on('webglcontextrestored', () => void m.once('style.load', ready))
    // A missing tile or image: the map carries on, but the log should say so.
    m.on('error', (e) => {
      const { game, worldMapReady } = useStore.getState()
      // Nothing to log: a generated world has no tiles until its map is made.
      if (game?.worldMaps && !worldMapReady) return
      logUiError(`map (${variant}): ${e.error?.message ?? 'unknown error'}`)
    })
    let hoverFrame = 0
    const hideTip = () => {
      const el = tipRef.current
      if (el) el.style.display = 'none'
    }
    if (full) {
      if (!mapView) fitIsland(m, gameMap, fitPaddingRef.current, gameMap.areas?.[0])
      setMapHandle(m)
      fitMapHandle.current = (area) => {
        const s = useStore.getState()
        if (s.followPlayer) s.setFollowPlayer(false)
        if (s.followId) s.setFollow(null)
        fitIsland(m, gameMap, fitPaddingRef.current, area)
      }
      const interactiveLayers = ['selected-pin', 'focus-markers', 'pins', 'pin-dots', 'markers']
      const hitAt = (point: Parameters<typeof m.queryRenderedFeatures>[0]) =>
        m.queryRenderedFeatures(point, { layers: interactiveLayers.filter((id) => m.getLayer(id)) })[0]
      m.on('click', (e) => {
        if (e.defaultPrevented || (e.originalEvent.target as HTMLElement | null)?.closest('.player-remote')) return
        const hit = hitAt(e.point)
        const id = hit?.properties?.id as string | undefined
        if (!id) return
        if (hit.source === 'markers') useStore.getState().selectLive(id)
        else useStore.getState().selectPin(id)
        e.preventDefault()
      })
      // Unified rAF-throttled hover check: eliminates cursor flicker between overlapping
      // layers and previews zoomed-out or decluttered pins without triggering React renders.
      m.on('mousemove', (e) => {
        const pt = e.point
        cancelAnimationFrame(hoverFrame)
        hoverFrame = requestAnimationFrame(() => {
          const hit = hitAt(pt)
          const canvas = m.getCanvas()
          canvas.style.cursor = hit ? 'pointer' : ''
          const name = hit?.properties?.name as string | undefined
          const { declutter, pinLabels } = useSettings.getState().ui
          const minZoom = declutter && hit?.layer.id === 'pins' ? Number(hit.properties?.nameZoom ?? LABEL_ZOOM) : LABEL_ZOOM
          const showTip = hit && name && (hit.layer.id === 'pin-dots' || !pinLabels || Math.floor(m.getZoom()) < mapZoom(p, minZoom))
          const el = tipRef.current
          if (!el) return
          if (!showTip) {
            el.style.display = 'none'
            return
          }
          const found = hit.state?.found === true || hit.properties?.found === true
          el.textContent = found ? `${name} ✓` : name
          el.style.display = 'block'
          const w = el.offsetWidth || 120
          const h = el.offsetHeight || 28
          const minX = w / 2 + 8
          const maxX = canvas.clientWidth - w / 2 - 8
          const cx = Math.min(Math.max(pt.x, minX), Math.max(minX, maxX))
          const cy = pt.y + 18 + h > canvas.clientHeight - 8 ? Math.max(8, pt.y - h - 12) : pt.y + 18
          el.style.transform = `translate3d(${Math.round(cx)}px, ${Math.round(cy)}px, 0) translateX(-50%)`
        })
      })
      m.on('mouseout', () => {
        cancelAnimationFrame(hoverFrame)
        m.getCanvas().style.cursor = ''
        hideTip()
      })
      m.on('dragstart', () => {
        hideTip()
        const s = useStore.getState()
        if (s.followPlayer) s.setFollowPlayer(false)
        if (s.followId) s.setFollow(null)
      })
      m.on('click', (e) => {
        // Player and companion markers are HTML elements and handle their own clicks.
        if (e.defaultPrevented || (e.originalEvent.target as HTMLElement | null)?.closest('.player-remote')) return
        useStore.getState().selectPin(null)
        useStore.getState().selectLive(null)
      })
      m.on('contextmenu', (e) => {
        hideTip()
        const hit = hitAt(e.point)
        const id = hit?.properties?.id as string | undefined
        const entity = hit?.source === 'markers' ? { liveId: id } : { pinId: id }
        contextMenuRef.current?.({ lngLat: e.lngLat, x: e.point.x, y: e.point.y, ...entity })
      })
    }
    return () => {
      cancelAnimationFrame(hoverFrame)
      hideTip()
      if (mapHandle.current === m) {
        setMapHandle(null)
        fitMapHandle.current = null
      }
      setMap(null)
      m.remove()
    }
  }, [game, gameMap, variant, hasSize])

  // Generated worlds each have their own tiles, and may only just have got them.
  const worldId = useStore((s) => s.world.id)
  const worldMapVersion = useStore((s) => s.worldMapVersion)
  useEffect(() => {
    if (!map || !game?.worldMaps || !gameMap) return
    const source = map.getSource<RasterTileSource>('base')
    const tiles = worldTiles(game, gameMap, worldId, worldMapVersion)
    // The map was made with them already, most of the time: setting them again would
    // throw away every tile on screen and fetch it once more.
    if (source && source.tiles[0] !== tiles) source.setTiles([tiles])
  }, [map, game, gameMap, worldId, worldMapVersion])

  useRefitOnResize(map, variant, containerRef)
  const live = active ? map : null
  usePinsLayer(map, active)
  useSelectedPinLayer(live)
  usePinDisplay(map)
  useLiveMarkers(live)
  useCreatures(live)
  useFogLayer(map, active, variant)
  usePings(live)
  useLayerShading(map)
  useTrackLine(live)
  useTrailLine(live)
  useBiomeLayer(map)
  usePlayers(map, active, variant)
  useMiniZoomKeys(map, variant)
  useTerrain(map, variant)
  // MapLibre's CSS forces `position: relative` on its container, so size it from a wrapper.
  return (
    <div className="absolute inset-0">
      <div ref={containerRef} className="h-full w-full" />
      {variant === 'full' && (
        <div
          ref={tipRef}
          // Not `zoom`: it would scale where the tip is put as well.
          style={{ display: 'none', left: 0, top: 0, fontSize: 12 * uiScale }}
          className="glass pointer-events-none absolute z-10 rounded-lg px-[0.8em] py-[0.3em] font-medium whitespace-nowrap"
        />
      )}
    </div>
  )
}


/**
 * Full map view: saves position and zoom per game, and keeps the center on resize.
 */
function useRefitOnResize(map: MlMap | null, variant: 'full' | 'mini', containerRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = containerRef.current
    const gameMap = useStore.getState().map
    if (!map || !el || !gameMap || variant !== 'full') return
    let last = `${el.clientWidth}x${el.clientHeight}`
    // After the map settles: following the player moves it with every snapshot.
    let saving: ReturnType<typeof setTimeout> | undefined
    const save = () => {
      clearTimeout(saving)
      saving = setTimeout(() => useStore.getState().setMapView({ center: map.getCenter().toArray() as [number, number], zoom: map.getZoom() }), VIEW_SAVE_MS)
    }
    map.on('moveend', save)
    const ro = new ResizeObserver(() => {
      const size = `${el.clientWidth}x${el.clientHeight}`
      if (size === last || el.clientWidth === 0 || el.clientHeight === 0) return
      last = size
      map.resize() // keeps the center
      map.redraw() // in this frame: resizing clears the canvas, which would flicker
    })
    ro.observe(el)
    return () => {
      clearTimeout(saving)
      ro.disconnect()
      map.off('moveend', save)
    }
  }, [map, variant, containerRef])
}

/** Per-projection cache of projected coordinates for immutable position objects. */
const projectedCache = new WeakMap<Projection, WeakMap<Vec3, [number, number]>>()

function projectedCoords(projection: Projection, pos: Vec3): [number, number] {
  let byPos = projectedCache.get(projection)
  if (!byPos) {
    byPos = new WeakMap()
    projectedCache.set(projection, byPos)
  }
  let coords = byPos.get(pos)
  if (!coords) {
    const ll = toLngLat(projection, pos)
    coords = [ll.lng, ll.lat]
    byPos.set(pos, coords)
  }
  return coords
}

type DrawnPin = ShownPin & { key: string }

/** Whether two lists of pins look the same on the map. */
function samePins(a: DrawnPin[], b: DrawnPin[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].key !== b[i].key) return false
    const p = a[i].pin
    const q = b[i].pin
    // The game's own pins are the same objects every time; friends' are sent again.
    if (p === q) continue
    if (p.id !== q.id || p.name !== q.name || p.category !== q.category || p.layer !== q.layer) return false
    if (p.position.x !== q.position.x || p.position.y !== q.position.y || p.position.z !== q.position.z) return false
  }
  return true
}

function usePinsLayer(map: MlMap | null, active: boolean) {
  const revision = useLanguage()
  /** What the map shows, and what that was worked out from. */
  const drawn = useRef<{ map: MlMap; inputs: unknown[]; viewLayer: WorldLayer; pins: DrawnPin[] } | null>(null)
  const marked = useRef<{ map: MlMap; found: Set<string> } | null>(null)
  const game = useStore((s) => s.game)
  const gameMap = useStore((s) => s.map)
  const gamePins = useStore((s) => s.gamePins)
  // Only what decides which pins show: notes, timers and open groups change far more often.
  // Selection is drawn on its own 1-feature layer (`useSelectedPinLayer`), so clicking a
  // pin never rebuilds or re-tiles 10,000 GeoJSON features.
  const customPins = useStore((s) => s.user.customPins)
  const foundIds = useStore((s) => s.user.found)
  const hiddenCategories = useStore((s) => s.user.hiddenCategories)
  const shownCategories = useStore((s) => s.user.shownCategories)
  const showFound = useStore((s) => s.showFound)
  const viewLayer = useStore(selectViewLayer)
  const friendPins = useStore((s) => s.friendPins)
  const pins = useMemo(() => selectAllPins({ gamePins, user: { ...EMPTY_USER_DATA, customPins }, friendPins }), [gamePins, customPins, friendPins])
  // The selected pin is left hidden here like any other: its own layer shows it.
  const hiddenByFog = usePinFog(false)

  // Which pins are found: a change of state, not of the pins, so it costs the same for ten
  // thousand of them as for one.
  useEffect(() => {
    if (!map) {
      marked.current = null
      return
    }
    if (!active) return
    if (marked.current?.map !== map) marked.current = { map, found: new Set() }
    markFoundPins(map, marked.current.found, foundSet(foundIds))
  }, [map, active, foundIds])

  // Which ids are found only matters here while found pins are left out.
  const leftOut = showFound ? null : foundIds
  useEffect(() => {
    if (!map) {
      drawn.current = null
      return
    }
    if (!active || !game || !gameMap) return
    const inputs = [game, gameMap, revision, pins, leftOut, hiddenCategories, shownCategories, viewLayer, hiddenByFog]
    const last = drawn.current?.map === map ? drawn.current : null
    // Coming back to a map that nothing has changed on.
    if (last && last.inputs.every((v, i) => v === inputs[i])) return
    let cancelled = false
    const categories = new Map(game.categories.map((c) => [c.id, c]))
    const rank = new Map(game.categories.map((c, i) => [c.id, i]))
    const keys = new Map<string, string>()
    const keyOf = ({ color, icon, shape }: ShownPin) => {
      const look = `${color}|${icon}|${shape}`
      let key = keys.get(look)
      if (key === undefined) keys.set(look, (key = badgeKey(color, icon, shape)))
      return key
    }
    const visible: DrawnPin[] = shownPins(pins, categories, { hiddenCategories, shownCategories }, foundSet(leftOut ?? NOTHING_FOUND), {
      selected: null,
      showFound: leftOut === null,
      hiddenByFog,
    }).map((v) => ({ ...v, key: keyOf(v) }))
    // Exploring re-runs this every couple of seconds, usually with the same pins showing.
    if (last && last.inputs[0] === game && last.inputs[1] === gameMap && last.inputs[2] === revision && last.viewLayer === viewLayer && samePins(last.pins, visible)) {
      last.inputs = inputs
      return
    }
    const needed = new Map(visible.map((v) => [v.key, v]))
    void Promise.all([...needed.values()].map((v) => ensureBadge(map, v.key, game.id, v.color, v.icon, v.shape))).then(() => {
      if (cancelled) return
      drawn.current = { map, inputs, viewLayer, pins: visible }
      const source = map.getSource<GeoJSONSource>('pins')
      const nameZoom = pinLabelZoom(gameMap)
      source?.setData({
        type: 'FeatureCollection',
        features: visible.map(({ pin, key, color }) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: projectedCoords(gameMap.projection, pin.position) },
          properties: {
            id: pin.id,
            icon: key,
            color,
            rank: pin.custom || pin.category === 'friends' ? -1 : (rank.get(pin.category) ?? game.categories.length),
            name: pinName(pin),
            nameZoom: nameZoom(pin),
            // Entrances connect both layers, so they stay fully visible on either.
            otherLayer: (pin.layer ?? 'surface') !== viewLayer && !categories.get(pin.category)?.entrance,
          },
        })),
      })
    })
    return () => {
      cancelled = true
    }
  }, [map, active, game, gameMap, revision, pins, leftOut, hiddenCategories, shownCategories, viewLayer, hiddenByFog])
}

const NOTHING_FOUND: string[] = []

/** Selected and tracked pins stay visible, even if their category is filtered out. */
function useSelectedPinLayer(map: MlMap | null) {
  const revision = useLanguage()
  const game = useStore((s) => s.game)
  const gameMap = useStore((s) => s.map)
  const selectedId = useStore((s) => s.selectedPinId)
  const trackedId = useStore((s) => (s.tracked?.kind === 'pin' ? s.tracked.id : null))
  const gamePins = useStore((s) => s.gamePins)
  const customPins = useStore((s) => s.user.customPins)
  const friendPins = useStore((s) => s.friendPins)
  const foundIds = useStore((s) => s.user.found)

  useEffect(() => {
    if (!map || !game || !gameMap) return
    const source = map.getSource<GeoJSONSource>('selected-pin')
    if (!source) return
    const ids = new Set([trackedId, selectedId])
    const focused = [...ids].flatMap((id) => {
      if (!id) return []
      const pin = pinById(gamePins, id) ?? pinById(customPins, id) ?? pinById(friendPins, id)
      return pin ? [pin] : []
    })
    let cancelled = false
    const features = focused.map(async (pin) => {
      const cat = game.categories.find((c) => c.id === pin.category)
      const color = pin.color ?? cat?.color ?? '#ffffff'
      const icon = pin.icon ?? cat?.icon ?? 'builtin:pin'
      const key = badgeKey(color, icon, cat?.shape)
      await ensureBadge(map, key, game.id, color, icon, cat?.shape)
      return {
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: projectedCoords(gameMap.projection, pin.position) },
        properties: { id: pin.id, icon: key, name: pinName(pin), found: foundSet(foundIds).has(pin.id), tracked: pin.id === trackedId },
      }
    })
    void Promise.all(features).then((features) => {
      if (!cancelled) source.setData({ type: 'FeatureCollection', features })
    })
    return () => {
      cancelled = true
    }
  }, [map, revision, game, gameMap, selectedId, trackedId, gamePins, customPins, friendPins, foundIds])
}

/** Applies the user's pin size and declutter settings. */
function usePinDisplay(map: MlMap | null) {
  const gameMap = useStore((s) => s.map)
  const size = useSettings((s) => s.ui.pinSize)
  const focusSize = useSettings((s) => s.ui.focusSize)
  const labels = useSettings((s) => s.ui.pinLabels)
  const declutter = useSettings((s) => s.ui.declutter)
  useEffect(() => {
    if (map && gameMap) applyPinDisplay(map, gameMap, { size, declutter, focusSize, labels })
  }, [map, gameMap, size, declutter, focusSize, labels])
}

/** Color of live GPS marker badges, distinct from every pin category. */

/** Draws the game's live GPS markers that the static pins don't already cover. */
function useLiveMarkers(map: MlMap | null) {
  const revision = useLanguage()
  const game = useStore((s) => s.game)
  const gameMap = useStore((s) => s.map)
  const gamePins = useStore((s) => s.gamePins)
  const selectedId = useStore((s) => s.selectedLiveId)
  const trackedId = useStore((s) => (s.tracked?.kind === 'live' ? s.tracked.id : null))
  const filter = useMemo(() => (game ? new LiveMarkerFilter(gamePins, game.unitsPerMeter) : null), [gamePins, game])
  const shown = useStore((s) => isCategoryVisible(s.game?.categories.find((c) => c.id === GAME_MARKERS_CATEGORY), s.user))

  useEffect(() => {
    if (!map || !game || !gameMap || !filter) return
    // Not a possible key, so the first pass always draws (hiding markers must clear them).
    let last: string | null = null
    let cancelled = false
    let seq = 0
    const apply = (markers: Marker[]) => {
      const visible = shown ? withoutAppPings(filter.visible(markers, selectedId, trackedId), useSyncStore.getState().pings, game.unitsPerMeter) : markers.filter((m) => m.kind !== 'companion' && (m.id === trackedId || m.id === selectedId))
      const looks = visible.map((m) => markerLook(m, game.markerArt))
      const key = visible.map((m, i) => `${m.id}:${looks[i].icon}:${looks[i].color}:${m.label}:${m.translate_label}:${m.kind}:${m.position[gameMap.projection.east].toFixed(1)},${m.position[gameMap.projection.north].toFixed(1)}`).join('|')
      if (key === last) return
      last = key
      const run = ++seq
      const keys = looks.map(({ color, icon }) => badgeKey(color, icon))
      const icons = new Map(keys.map((k, i) => [k, looks[i]]))
      void Promise.all([...icons].map(([key, { color, icon }]) => ensureBadge(map, key, game.id, color, icon))).then(() => {
        if (cancelled || run !== seq) return
        map.getSource<GeoJSONSource>('markers')?.setData({
          type: 'FeatureCollection',
          features: visible.map((m, i) => {
            const ll = toLngLat(gameMap.projection, m.position)
            return {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [ll.lng, ll.lat] },
              properties: { id: m.id, name: markerName(m), objective: m.kind === 'objective', tracked: m.id === trackedId, focus: m.kind === 'objective' || m.id === trackedId || m.id === selectedId, icon: keys[i] },
            }
          }),
        })
      })
    }
    apply(useStore.getState().snapshot?.markers ?? [])
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.snapshot?.markers !== prev.snapshot?.markers) apply(s.snapshot?.markers ?? [])
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [map, revision, game, gameMap, filter, shown, trackedId, selectedId])
}

/** Creatures around the player, refreshed with each snapshot. */
function useCreatures(map: MlMap | null) {
  const revision = useLanguage()
  const gameMap = useStore((s) => s.map)
  const gameId = useStore((s) => s.game?.id)
  const show = useGameSetting(gameId, 'showCreatures')
  const animals = useGameSetting(gameId, 'showAnimals')
  useEffect(() => {
    if (!map || !gameMap) return
    // Not a possible key, so the first pass always draws.
    let last: string | null = null
    const apply = (creatures: Creature[] = []) => {
      const visible = visibleCreatures(creatures, show, animals)
      // Every snapshot is new data; most of the time nothing on the map has moved.
      const key = visible.map((c) => `${c.id}:${c.position.x.toFixed(0)},${c.position.z.toFixed(0)}`).join('|')
      if (key === last) return
      last = key
      map.getSource<GeoJSONSource>('creatures')?.setData({
        type: 'FeatureCollection',
        features: visible.map((c) => {
          const ll = toLngLat(gameMap.projection, c.position)
          return {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [ll.lng, ll.lat] },
            properties: { id: c.id, name: t(creatureName(c.name)), color: CREATURE_COLORS[c.kind] },
          }
        }),
      })
    }
    apply(useStore.getState().snapshot?.creatures)
    return useStore.subscribe((s, prev) => {
      if (s.snapshot?.creatures !== prev.snapshot?.creatures) apply(s.snapshot?.creatures)
    })
  }, [map, revision, gameMap, show, animals])
}

/** Spots players pinged, fading out over `PING_MS`. */
function usePings(map: MlMap | null) {
  const revision = useLanguage()
  const gameMap = useStore((s) => s.map)
  useEffect(() => {
    if (!map || !gameMap) return
    let last: Ping[] | null = null
    let timer: ReturnType<typeof setInterval> | null = null
    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }
    const apply = (pings: Ping[], fading = false) => {
      if (pings === last && !fading) return
      last = pings
      const now = Date.now()
      map.getSource<GeoJSONSource>('pings')?.setData({
        type: 'FeatureCollection',
        features: pings.map((p) => {
          const ll = toLngLat(gameMap.projection, p.position)
          return {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [ll.lng, ll.lat] },
            properties: { label: p.from ?? t('You'), fade: Math.max(0.15, 1 - (now - p.at) / PING_MS) },
          }
        }),
      })
      if (pings.length > 0 && timer === null) {
        timer = setInterval(() => {
          const cur = useSyncStore.getState().pings
          if (cur.length) apply(cur, true)
          else stopTimer()
        }, 1000)
      } else if (pings.length === 0) {
        stopTimer()
      }
    }
    apply(useSyncStore.getState().pings)
    const unsubscribe = useSyncStore.subscribe((s) => apply(s.pings))
    return () => {
      unsubscribe()
      stopTimer()
    }
  }, [map, gameMap, revision])
}

/** How long the map has to stay put before its position is saved. */
const VIEW_SAVE_MS = 500

const FOG_SOURCE = 'fog'

/** Most often the fog image is redrawn while exploring. */
const FOG_REDRAW_MS = 1500
/** Opacity of the fog when it only shades unexplored areas. */
const FOG_SHADE = 0.55

/** The mini-map is about 240 px across: a fog picture this wide is plenty for it. */
const MINI_FOG_SIDE = 512

type Corners = [[number, number], [number, number], [number, number], [number, number]]

/** The map coordinates of the fog's corners, clockwise from the north-west. */
function fogCorners(p: Projection, fog: Fog): Corners {
  const corner = (east: number, north: number): [number, number] => {
    const v: Vec3 = { x: 0, y: 0, z: 0 }
    v[p.east] = east
    v[p.north] = north
    const ll = toLngLat(p, v)
    return [ll.lng, ll.lat]
  }
  const [w, s, e, n] = [fog.minEast, fog.minNorth, fog.minEast + fog.width * fog.cell, fog.minNorth + fog.height * fog.cell]
  return [corner(w, n), corner(e, n), corner(e, s), corner(w, s)]
}

/**
 * Puts the painter's picture on the map. `changed`: the part of it that's new, if any: only
 * that is sent to the graphics card, as the whole picture is up to 16 MB.
 */
function showFogPicture(map: MlMap, painter: FogPainter, changed: PixelRect | null, coordinates: Corners) {
  const { canvas } = painter
  if (!canvas) return
  let source = map.getSource<ImageSource>(FOG_SOURCE)
  if (!source) {
    map.addSource(FOG_SOURCE, { type: 'image', coordinates })
    map.addLayer(
      { id: FOG_LAYER, type: 'raster', source: FOG_SOURCE, paint: { 'raster-opacity': FOG_SHADE, 'raster-fade-duration': 0, 'raster-resampling': 'linear' } },
      // Above the imagery and cave layouts (hidden on the surface), under routes and pins.
      'trail-line',
    )
    showFog(map, true)
    source = map.getSource<ImageSource>(FOG_SOURCE)
  }
  if (!source) return
  const showing = source.image === canvas
  if (showing && !changed) return
  const texture = showing ? source.texture : null
  const whole = !changed || (changed.width === canvas.width && changed.height === canvas.height)
  const patch = texture && !whole ? painter.patch(changed) : null
  if (texture && patch) {
    texture.update(patch, undefined, { x: changed!.left, y: changed!.top })
    // Draws the map again, and what's kept of it for draping over the 3D terrain.
    source.setCoordinates(coordinates)
  } else {
    // The canvas itself: encoding it to an image and decoding that takes far longer.
    source.updateImage({ image: canvas, coordinates })
  }
}

/** Fog of war over the surface imagery (see `state/fog`). */
function useFogLayer(map: MlMap | null, active: boolean, variant: 'full' | 'mini') {
  const gameMap = useStore((s) => s.map)
  const enabled = useSettings((s) => s.ui.fogOfWar)
  const hideMap = useSettings((s) => s.ui.fogHideMap)
  const surface = useStore(selectViewLayer) === 'surface'
  // Draws the fog now, while there's a map to draw it on.
  const redraw = useRef<(() => void) | null>(null)
  const painter = useRef<FogPainter | null>(null)
  const drawnAt = useRef(0)
  // The layer comes with the first picture, and needs its settings then.
  const [hasLayer, setHasLayer] = useState(false)

  // Subscribed rather than selected: exploring would otherwise render the map every few steps.
  useEffect(() => {
    if (!map || !gameMap || !active || !enabled) return
    let pending: ReturnType<typeof setTimeout> | null = null
    const draw = () => {
      if (pending) clearTimeout(pending)
      pending = null
      const { fog } = useFogStore.getState()
      if (!fog) return
      drawnAt.current = Date.now()
      painter.current ??= new FogPainter(() => redraw.current?.(), variant === 'mini' ? MINI_FOG_SIDE : undefined)
      const changed = painter.current.paint(fog)
      showFogPicture(map, painter.current, changed, fogCorners(gameMap.projection, fog))
      setHasLayer(true)
    }
    // Exploring changes the fog every few steps: redraw at most every FOG_REDRAW_MS.
    const drawSoon = () => {
      const wait = FOG_REDRAW_MS - (Date.now() - drawnAt.current)
      if (wait <= 0) draw()
      else pending ??= setTimeout(draw, wait)
    }
    redraw.current = draw
    draw()
    const unsubscribe = useFogStore.subscribe((s, prev) => {
      // Another world's fog: at once, so the last one's isn't shown over it.
      if (s.fog !== prev.fog) draw()
      else if (s.version !== prev.version) drawSoon()
    })
    return () => {
      redraw.current = null
      unsubscribe()
      if (pending) clearTimeout(pending)
    }
  }, [map, gameMap, active, enabled, variant])

  useEffect(() => {
    if (!map?.getLayer(FOG_LAYER)) return
    showFog(map, enabled && surface)
    // Covering hides what hasn't been explored; shading only marks it.
    map.setPaintProperty(FOG_LAYER, 'raster-opacity', hideMap ? 1 : FOG_SHADE)
  }, [map, enabled, hideMap, surface, hasLayer])
}

/** Underground view: dims the surface imagery and shows the cave layouts on top. */
function useLayerShading(map: MlMap | null) {
  const underground = useStore(selectViewLayer) === 'caves'
  const clouded = useSettings((s) => s.ui.fogOfWar && s.ui.fogHideMap)
  useEffect(() => {
    if (!map) return
    map.setPaintProperty('base', 'raster-brightness-max', underground ? 0.32 : 1)
    map.setPaintProperty('base', 'raster-saturation', underground ? -0.7 : 0)
    if (map.getLayer(CAVES_LAYER)) map.setLayoutProperty(CAVES_LAYER, 'visibility', underground ? 'visible' : 'none')
    const surface = clouded ? CLOUD_BACKGROUND : (useStore.getState().map?.background ?? '#000')
    map.setPaintProperty('background', 'background-color', underground ? '#11161c' : surface)
  }, [map, underground, clouded])
}

/** A feature of the track source (MapLibre's GeoJSON types, without a direct dependency). */
type TrackFeature = Extract<Parameters<GeoJSONSource['setData']>[0], { type: 'FeatureCollection' }>['features'][number]

/** Most often the line to the tracked target follows the player's steps. */
const TRACK_REDRAW_MS = 120
/** How far either end of it has to move to be drawn again. */
const TRACK_STEP_METERS = 0.5

function useTrackLine(map: MlMap | null) {
  const gameMap = useStore((s) => s.map)

  // Subscribed rather than selected: re-rendering the map with every snapshot is wasted.
  useEffect(() => {
    if (!map || !gameMap) return
    const source = map.getSource<GeoJSONSource>('track')
    const coords = (points: Vec3[]) =>
      points.map((p) => {
        const ll = toLngLat(gameMap.projection, p)
        return [ll.lng, ll.lat]
      })
    let pending: ReturnType<typeof setTimeout> | null = null
    let drawnAt = 0
    // What the line was last drawn from; the route is a new object each time it's worked out.
    let last: { from: Vec3; to: Vec3; route: PathInfo | null } | 'nothing' | null = null
    const apply = () => {
      if (pending) clearTimeout(pending)
      pending = null
      const { snapshot, tracked, route, game } = useStore.getState()
      const from = snapshot?.local?.position
      const to = tracked ? resolveTracked(tracked, snapshot).position : undefined
      if (!from || !to) {
        if (last !== 'nothing') source?.setData({ type: 'FeatureCollection', features: [] })
        last = 'nothing'
        return
      }
      // Less than a step can't be told apart, and each change sends the whole line again.
      const step = TRACK_STEP_METERS * (game?.unitsPerMeter ?? 1)
      const near = (a: Vec3, b: Vec3) => Math.abs(a.x - b.x) < step && Math.abs(a.z - b.z) < step && Math.abs(a.y - b.y) < step
      if (last && last !== 'nothing' && last.route === route && near(last.from, from) && near(last.to, to)) return
      last = { from, to, route }
      drawnAt = Date.now()
      const path = trackPath(from, to, route, game?.unitsPerMeter)
      const end = path.points.length - 1
      const features: TrackFeature[] = []
      // A line per stretch walked, swum, climbed or ridden: each has its color.
      for (const run of moveRuns(path))
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: coords(path.points.slice(run.from, run.to + 1)) },
          properties: { walkable: true, color: MOVE_COLORS[run.move] },
        })
      if (path.walkable < end)
        features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords(path.points.slice(path.walkable)) }, properties: { walkable: false } })
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: coords([to])[0] }, properties: { pin: tracked?.kind === 'pin' } })
      source?.setData({ type: 'FeatureCollection', features })
    }
    apply()
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.tracked !== prev.tracked || s.route !== prev.route || s.gamePins !== prev.gamePins || s.user !== prev.user) return apply()
      if (s.snapshot === prev.snapshot || !s.tracked || pending) return
      // Walking: a few times a second is as smooth as the dashes get.
      const wait = TRACK_REDRAW_MS - (Date.now() - drawnAt)
      if (wait <= 0) apply()
      else pending = setTimeout(apply, wait)
    })
    return () => {
      unsubscribe()
      if (pending) clearTimeout(pending)
    }
  }, [map, gameMap])
}

/** The map pack's biomes: tint, borders and names, while the setting is on. */
function useBiomeLayer(map: MlMap | null) {
  const revision = useLanguage()
  const game = useStore((s) => s.game)
  const gameMap = useStore((s) => s.map)
  const shown = useSettings((s) => s.ui.showBiomes)
  // Kept with the game they're of, so another game's never show while its own load.
  const [loaded, setLoaded] = useState<{ gameId: string; outlines: BiomeOutlines | null } | null>(null)
  const outlines = loaded && loaded.gameId === game?.id ? loaded.outlines : null
  useEffect(() => {
    if (!shown || !game?.biomes || game.worldMaps) return
    let current = true
    loadBiomeOutlines(game.id)
      .then((o) => current && setLoaded({ gameId: game.id, outlines: o }))
      .catch((e: unknown) => logUiError(`could not load the biomes: ${String(e)}`))
    return () => {
      current = false
    }
  }, [game, shown])
  // Sent once, the first time they're shown; toggling after that only flips the layers.
  useEffect(() => {
    if (!map || !gameMap || !game || !outlines) return
    const colors = new Map((game.biomes ?? []).flatMap((b) => (b.color ? [[b.id, b.color] as const] : [])))
    map.getSource<GeoJSONSource>('biomes')?.setData(biomeFeatures(outlines, gameMap.projection, colors))
  }, [map, revision, game, gameMap, outlines])
  useEffect(() => {
    if (!map) return
    const vis = shown && !!outlines ? 'visible' : 'none'
    for (const id of ['biome-fill', 'biome-line', 'biome-label']) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis)
    }
  }, [map, shown, outlines])
}

/** Where the player has walked, on the layer shown (see `state/trail`). */
function useTrailLine(map: MlMap | null) {
  const gameMap = useStore((s) => s.map)
  const shown = useSettings((s) => s.ui.showTrail)
  const layer = useStore(selectViewLayer)
  // The map that has no line drawn: it isn't handed the same nothing again.
  const empty = useRef<MlMap | null>(null)
  useEffect(() => {
    if (!map || !gameMap) return
    const draw = (points: TrailPoint[]) => {
      const lines = trailLines(points, layer)
      if (lines.length === 0 && empty.current === map) return
      empty.current = lines.length === 0 ? map : null
      map.getSource<GeoJSONSource>('trail')?.setData({
        type: 'Feature',
        geometry: {
          type: 'MultiLineString',
          coordinates: lines.map((line) => line.map((p) => projectedCoords(gameMap.projection, p))),
        },
        properties: {},
      })
    }
    if (!shown) return draw([])
    draw(useTrailStore.getState().points)
    // Subscribed rather than selected, and only while shown: the trail grows every few meters.
    return useTrailStore.subscribe((s, prev) => {
      if (s.points !== prev.points) draw(s.points)
    })
  }, [map, gameMap, shown, layer])
}

function usePlayers(map: MlMap | null, active: boolean, variant: 'full' | 'mini') {
  const gameMap = useStore((s) => s.map)
  const gameId = useStore((s) => s.game?.id)
  const matchGame = useGameSetting(gameId, 'gameOrientation')
  const markers = useRef<PlayerMarkers | null>(null)

  // Kept while the map is out of sight, so they're there the moment it's back.
  useEffect(() => {
    if (!map || !gameMap) return
    const pm = new PlayerMarkers(map, gameMap.projection, variant === 'mini', variant === 'full' ? (id) => useStore.getState().selectLive(id) : undefined)
    markers.current = pm
    return () => {
      pm.remove()
      markers.current = null
    }
  }, [map, gameMap, variant])

  useEffect(() => {
    const pm = markers.current // made by the effect above for the same map
    if (!map || !gameMap || !pm || !active) return
    // Where the mini-map last moved to: a camera move on the same spot, with the map not
    // turning with the player, isn't worth a repaint.
    let view = ''
    const apply = () => {
      const { snapshot, followPlayer } = useStore.getState()
      const { hud } = useSettings.getState().ui
      pm.update(snapshot)
      const local = snapshot?.local
      if (variant === 'mini') {
        const zoom = miniBaseZoom(gameMap.projection) + hud.zoom
        if (!local) return map.jumpTo({ zoom, bearing: mapBearing(gameMap, matchGame) })
        const center = toLngLat(gameMap.projection, local.position)
        const bearing = miniBearing(gameMap, hud.rotateWithPlayer, local.forward, matchGame)
        // Moves under half a pixel can't be seen, and each one would repaint the whole map.
        const halfPixel = 180 / (512 * 2 ** zoom)
        const next = `${Math.round(center.lng / halfPixel)},${Math.round(center.lat / halfPixel)},${zoom},${bearing.toFixed(1)}`
        if (next === view) return
        view = next
        map.jumpTo({ center: [center.lng, center.lat], zoom, bearing })
        return
      }
      const followed = useStore.getState().followId
      const target = followed ? findMover(snapshot, followed)?.position : followPlayer ? local?.position : undefined
      if (target) {
        const center = toLngLat(gameMap.projection, target)
        // Already there (to within what can be seen): each move would repaint the whole map.
        const at = map.project([center.lng, center.lat])
        const middle = map.project(map.getCenter())
        if (Math.hypot(at.x - middle.x, at.y - middle.y) < 0.5) return
        map.jumpTo({ center: [center.lng, center.lat] })
      }
    }
    apply()
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.snapshot !== prev.snapshot || s.followPlayer !== prev.followPlayer || s.followId !== prev.followId) apply()
    })
    const unsubscribeHud = useSettings.subscribe((s, prev) => {
      if (s.ui.hud !== prev.ui.hud) apply()
    })
    return () => {
      unsubscribe()
      unsubscribeHud()
    }
  }, [map, gameMap, variant, active, matchGame])
}

/** Zoom keys pressed in the game zoom the mini-map; the zoom is saved with the settings. */
function useMiniZoomKeys(map: MlMap | null, variant: 'full' | 'mini') {
  const gameMap = useStore((s) => s.map)
  useEffect(() => {
    if (!map || !gameMap || variant !== 'mini') return
    const keys = events.mapZoom((steps) => {
      const { ui, setHud } = useSettings.getState()
      const base = miniBaseZoom(gameMap.projection)
      const zoom = steppedZoom(base + ui.hud.zoom, steps, map.getMinZoom(), map.getMaxZoom())
      setHud({ zoom: zoom - base })
    })
    return () => unlisten(keys)
  }, [map, gameMap, variant])
}

const DEM_SOURCE = 'terrain'
/** Steepest tilt of the 3D surface view (degrees from looking straight down). */
const MAX_PITCH = 72
/** How far the true-scale height factor may drift before the terrain is updated. */
const EXAGGERATION_SLACK = 0.02

/**
 * 3D surface view: the map draped over the terrain at true scale, and free to turn and
 * tilt (right-drag). Pins, players and routes stay on the ground. Off again, the map
 * goes back to flat and the game's default orientation.
 */
function useTerrain(map: MlMap | null, variant: 'full' | 'mini') {
  const mode = use3DMode()
  const data = useMap3D()
  const game = useStore((s) => s.game)
  const gameMap = useStore((s) => s.map)
  const matchGame = useGameSetting(game?.id, 'gameOrientation')
  const terrain = variant === 'full' && mode === 'surface' ? data?.terrain : undefined
  useEffect(() => {
    if (!map || !game || !gameMap) return
    if (terrain) {
      if (!map.getSource(DEM_SOURCE)) {
        map.addSource(DEM_SOURCE, {
          type: 'raster-dem',
          tiles: [gameAssetUrl(game.id, terrain.url)],
          tileSize: terrain.tileSize,
          minzoom: terrain.minNativeZoom,
          maxzoom: terrain.maxNativeZoom,
          encoding: 'mapbox',
          bounds: insetBounds(mapBounds(gameMap.projection)),
        })
      }
      // MapLibre scales heights by the latitude in the middle of the view, which changes
      // across the map's Mercator tile: kept at true scale wherever the view settles.
      let exaggeration = 0
      const applyScale = () => {
        const next = trueScaleExaggeration(gameMap.projection, map.getCenter().lat)
        if (Math.abs(next / exaggeration - 1) < EXAGGERATION_SLACK) return
        exaggeration = next
        map.setTerrain({ source: DEM_SOURCE, exaggeration })
      }
      applyScale()
      map.on('moveend', applyScale)
      map.dragRotate.enable()
      map.touchPitch.enable()
      map.touchZoomRotate.enableRotation()
      if (map.getPitch() < 5) map.easeTo({ pitch: START_PITCH, duration: 500 })
      return () => {
        map.off('moveend', applyScale)
      }
    }
    if (map.getTerrain()) map.setTerrain(null)
    map.dragRotate.disable()
    map.touchPitch.disable()
    map.touchZoomRotate.disableRotation()
    const bearing = mapBearing(gameMap, matchGame)
    if (variant === 'full' && (map.getPitch() || map.getBearing() !== bearing)) map.easeTo({ pitch: 0, bearing, duration: 400 })
  }, [map, game, gameMap, terrain, variant, matchGame])
}
