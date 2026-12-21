import type { Feature } from 'geojson'
import { Map as MlMap, type GeoJSONSource, type ImageSource, type RasterTileSource } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import './setup'
import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { NO_PADDING, usablePadding, type Insets } from '../lib/layout'
import { events } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { GAME_MARKERS_CATEGORY, iconStyle, iconUrl, tileUrl, type GameDefinition, type GameMap, type MapArea } from '../lib/game'
import { isMarkerArt } from '../lib/markerSet'
import { t, useLanguage } from '../i18n'
import { pinName } from '../i18n/pins'
import { LiveMarkerFilter, markerLook, markerName, withoutAppPings } from '../lib/markers'
import { findMover } from '../lib/movers'
import { resolveTracked } from '../lib/tracking'
import { mapBounds, mapCenter, toLngLat, toWorld, zoomToFit, type Projection, type WorldBounds } from '../lib/projection'
import { apart, areaAt, areaMiddle, areaNear, fittedArea, followsIntoArea, interiors, onFloorPlan, regions } from '../lib/areas'
import { gameSettings } from '../settings/model'
import { mapBearing, miniBearing } from '../lib/minimap'
import { CREATURE_COLORS, creatureName, visibleCreatures } from '../lib/creatures'
import { PING_MS, useSyncStore, type Ping } from '../lib/sync/sync'
import type { Creature, Marker, PathInfo, Vec3, WorldLayer } from '../lib/protocol'
import { CLOUD_BACKGROUND } from '../lib/clouds'
import { exploredAt, exploredIn, type Fog } from '../lib/fog'
import { dropClouds, FogPainter } from '../lib/fogCanvas'
import type { PixelRect } from '../lib/fogMask'
import { useFogStore, usePinFog } from '../state/fog'
import { foundSet, pinById } from '../lib/lookup'
import { trailLines, type TrailPoint } from '../lib/trail'
import { biomeFeatures, biomePicture, loadBiomeOutlines, type BiomeOutlines } from '../lib/biomeOutlines'
import { MOVE_COLORS, moveRuns, trackPath } from '../lib/route'
import { steppedZoom } from '../lib/zoom'
import { unlisten } from '../lib/unlisten'
import { onSnapshotFrame } from '../state/live'
import { useMapUi } from '../state/mapUi'
import { useTrailStore } from '../state/trail'
import { IS_MAP_WINDOW } from '../lib/view'
import { pinRanks, shownPins, type PinLook, type ShownPin } from '../lib/filters'
import { EMPTY_USER_DATA, isCategoryVisible, selectAllPins, selectPlayerMarker, selectPortrait, selectViewLayer, useStore } from '../state/store'
import { badgeKey, ensureBadge, withBadges } from './badges'
import { areaZoomHandle, fitMapHandle, mapHandle, OUTSIDE_STEPS, setMapHandle } from './handle'
import { chooseAt, featureAt, pointAt, tappedAt } from './hit'
import { MapPeople } from './MapPeople'
import { PlayerMarkers, type Portrait } from './players'
import { MODELS_LAYER, ModelsLayer } from './modelsLayer'
import { useModelsRest } from './modelsRest'
import { waterOf } from './water3d'
import { applyPinDisplay, AREA_FOG, AREA_NAMES, baseLayers, BIOME_TINT, buildStyle, CAVES_LAYER, DOT_LAYERS, FOG_LAYER, FOG_SHADE, insetBounds, LABEL_ZOOM, markPins, nameBiomes, paintFocus, pinLabelZoom, placeBiomeNames, raiseMarks, setMarks } from './style'
import { adaptTerrain } from './terrainShaders'
import { useSurfaceFlight } from './surfaceFly'
import { mapZoom } from '../lib/projection'
import { trueScaleExaggeration, type GroundInfo, type TerrainInfo } from '../lib/map3d'
import { heightMap } from '../lib/terrain'
import { START_PITCH, use3DMode, useMap3D } from '../state/view3d'
import { TOUCH_SLOP } from '../lib/longPress'
import { controllerInUse } from '../lib/controller'
import { isTouch } from '../lib/touch'
import { useUiScale } from '../lib/uiScale'
import { useTheme } from '../lib/theme/theme'
import { useGameSetting, useSettings } from '../settings/store'

interface Props {
  variant: 'full' | 'mini'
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

/** The zoom at which `area` fills the map, less `padding`; no closer than the map goes. */
function zoomToArea(m: MlMap, gameMap: GameMap, area: WorldBounds, padding: Insets | number, bearing = m.getBearing()): number {
  const [w, s, e, n] = mapBounds(gameMap.projection, area)
  const c = m.getContainer()
  const inset = typeof padding === 'number' ? padding : usablePadding(padding, c.clientWidth, c.clientHeight)
  const zoom = m.cameraForBounds([[w, s], [e, n]], { padding: inset, bearing })?.zoom
  return Math.min(m.getMaxZoom(), zoom ?? m.getZoom())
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

function GameMapView({ variant, fitPadding = NO_PADDING }: Props) {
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
  const fitPaddingRef = useRef(fitPadding)
  /** Whether the right button was last dragged to look around the 3D view, not clicked. */
  const lookedRef = useRef<() => boolean>(() => false)
  useEffect(() => {
    fitPaddingRef.current = fitPadding
  }, [fitPadding])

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
      style: buildStyle(game, gameMap, game.worldMaps ? worldTiles(game, gameMap, world.id, worldMapVersion) : undefined, variant),
      center: initialCenter,
      bearing: mapBearing(gameMap, gameSettings(useSettings.getState().ui, game.id).gameOrientation),
      zoom: initialZoom,
      minZoom: zoomToFit(p, 256),
      maxZoom: gameMap.tiles.maxZoom,
      renderWorldCopies: false,
      attributionControl: false,
      interactive: full,
      // Turning and tilting are for the 3D view only (see `useTerrain`), where the mouse looks
      // around instead (see `useSurfaceFlight`).
      dragRotate: false,
      touchPitch: full,
      maxPitch: MAX_PITCH,
      // How far a click or long press may stray. MapLibre's own is meant for a mouse.
      ...(isTouch() && { clickTolerance: TOUCH_SLOP }),
      // A fade keeps the map redrawing for its whole length after every move: at walking
      // pace the mini-map would never stop. Without one it draws only when asked to.
      fadeDuration: 0,
      // Tiles kept once out of view, in screenfuls. MapLibre's 5 hold 290 MB of graphics
      // memory on an ultrawide screen, which the game needs while the map is hidden too.
      maxTileCacheZoomLevels: full ? 2 : 1,
      // Strips that hang from the edges of tiles, against cracks between near and far ones
      // (see `adaptTerrain`).
      terrainSkirtLength: 'auto',
    })
    const gl = full && m.getCanvas().getContext('webgl2')
    if (gl) adaptTerrain(gl)
    m.touchZoomRotate.disableRotation()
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
    let dragging = false
    const hideTip = () => {
      const el = tipRef.current
      if (el) el.style.display = 'none'
    }
    if (full) {
      if (!mapView) fitIsland(m, gameMap, fitPaddingRef.current, fittedArea(gameMap.areas, gameMap.areas?.[0]))
      setMapHandle(m)
      fitMapHandle.current = (area) => {
        const s = useStore.getState()
        if (s.followPlayer) s.setFollowPlayer(false)
        if (s.followId) s.setFollow(null)
        // On a map of several areas, the whole of the one in view (of the island it's part of).
        fitIsland(m, gameMap, fitPaddingRef.current, area ?? fittedArea(gameMap.areas, areaNear(gameMap.areas, p, toWorld(p, m.getCenter()))))
      }
      areaZoomHandle.current = (area) => zoomToArea(m, gameMap, area, fitPaddingRef.current)
      m.on('click', (e) => {
        if (isTouch()) {
          // A finger doesn't stay over what it tapped, so neither does its name.
          cancelAnimationFrame(hoverFrame)
          hideTip()
        }
        chooseAt(m, e.point, false)
      })
      // Unified rAF-throttled hover check: eliminates cursor flicker between overlapping
      // layers and previews zoomed-out or decluttered pins without triggering React renders.
      m.on('mousemove', (e) => {
        // Looking around the 3D view.
        if (e.originalEvent.buttons & 2) return
        const pt = e.point
        pointAt(pt)
        cancelAnimationFrame(hoverFrame)
        // A drag hides the name and has nothing to point at.
        if (dragging) return
        hoverFrame = requestAnimationFrame(() => {
          // With a controller, what pressing A would open.
          const hit = controllerInUse() ? tappedAt(m, pt) : featureAt(m, pt)
          const canvas = m.getCanvas()
          canvas.style.cursor = useMapUi.getState().placing ? 'crosshair' : hit ? 'pointer' : ''
          const name = hit?.properties?.name as string | undefined
          const { declutter, pinLabels } = useSettings.getState().ui
          const minZoom = declutter && hit?.layer.id === 'pins' ? Number(hit.properties?.nameZoom ?? LABEL_ZOOM) : LABEL_ZOOM
          const showTip = hit && name && (DOT_LAYERS.includes(hit.layer.id) || !pinLabels || Math.floor(m.getZoom()) < mapZoom(p, minZoom))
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
        pointAt(null)
        hideTip()
      })
      m.on('dragend', () => void (dragging = false))
      m.on('dragstart', () => {
        dragging = true
        hideTip()
        const s = useStore.getState()
        if (s.followPlayer) s.setFollowPlayer(false)
        if (s.followId) s.setFollow(null)
      })
      m.on('contextmenu', (e) => {
        hideTip()
        if (lookedRef.current()) return
        chooseAt(m, e.point, true)
      })
    }
    return () => {
      cancelAnimationFrame(hoverFrame)
      hideTip()
      if (mapHandle.current === m) {
        setMapHandle(null)
        fitMapHandle.current = null
        areaZoomHandle.current = null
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
  const relief = useTerrain(map, variant)
  useSurfaceFlight(map, active && relief !== null, lookedRef)
  usePinsLayer(map, active, relief)
  useSelectedPinLayer(live, relief)
  usePinDisplay(map, relief)
  useFocusColor(map)
  useLiveMarkers(live, relief)
  useCreatures(live, relief)
  useFogLayer(map, active, variant, relief)
  useModelsFog(relief, active)
  useModelsRest(relief?.models, shown)
  usePings(live, relief)
  useLayerShading(map)
  useTrackLine(live, relief)
  useTrailLine(live)
  useBiomeLayer(map, active, relief)
  useFollowing(map, active, covered, variant, fitPaddingRef)
  useAreaNames(variant === 'full' ? map : null)
  useMiniPlayers(variant === 'mini' ? map : null, active)
  const project = useMemo(() => (relief && gameMap ? projectRaised(relief, gameMap.projection) : undefined), [relief, gameMap])
  useMiniZoomKeys(map, variant)
  // MapLibre's CSS forces `position: relative` on its container, so size it from a wrapper.
  return (
    <div className="absolute inset-0">
      <div ref={containerRef} className="h-full w-full" />
      {variant === 'full' && live && gameMap && <MapPeople map={live} projection={gameMap.projection} project={project} />}
      {variant === 'full' && (
        <div
          ref={tipRef}
          // Not `zoom`: it would scale where the tip is put as well.
          style={{ display: 'none', left: 0, top: 0, fontSize: 13 * uiScale }}
          className="glass pointer-events-none absolute z-10 rounded-control px-[0.8em] py-[0.3em] font-medium whitespace-nowrap"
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

/** Whether two lists of pins look the same on the map. */
function samePins(a: ShownPin[], b: ShownPin[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const { pin: p, look } = a[i]
    const { pin: q, look: other } = b[i]
    if (look.color !== other.color || look.icon !== other.icon || look.shape !== other.shape) return false
    // The game's own pins are the same objects every time; friends' are sent again.
    if (p === q) continue
    if (p.id !== q.id || p.name !== q.name || p.category !== q.category || p.layer !== q.layer) return false
    if (p.position.x !== q.position.x || p.position.y !== q.position.y || p.position.z !== q.position.z) return false
  }
  return true
}

function usePinsLayer(map: MlMap | null, active: boolean, relief: Relief | null) {
  const revision = useLanguage()
  /** What the map shows, and what that was worked out from. */
  const drawn = useRef<{ map: MlMap; inputs: unknown[]; viewLayer: WorldLayer; pins: ShownPin[] } | null>(null)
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
  const inView = useMemo(() => pins.filter(drawnIn(relief, gameMap)), [pins, relief, gameMap])

  // Which pins are found: a change of state, not of the pins, so it costs the same for ten
  // thousand of them as for one.
  useEffect(() => {
    if (!map) {
      marked.current = null
      return
    }
    if (!active) return
    if (marked.current?.map !== map) marked.current = { map, found: new Set() }
    markPins(map, 'found', marked.current.found, foundSet(foundIds))
  }, [map, active, foundIds])

  // Which ids are found only matters here while found pins are left out.
  const leftOut = showFound ? null : foundIds
  useEffect(() => {
    if (!map) {
      drawn.current = null
      return
    }
    if (!active || !game || !gameMap) return
    const inputs = [game, gameMap, revision, relief, inView, leftOut, hiddenCategories, shownCategories, viewLayer, hiddenByFog]
    const last = drawn.current?.map === map ? drawn.current : null
    // Coming back to a map that nothing has changed on.
    if (last && last.inputs.every((v, i) => v === inputs[i])) return
    let cancelled = false
    const categories = new Map(game.categories.map((c) => [c.id, c]))
    const visible = shownPins(inView, categories, { hiddenCategories, shownCategories }, foundSet(leftOut ?? NOTHING_FOUND), {
      selected: null,
      showFound: leftOut === null,
      hiddenByFog,
    })
    // Exploring re-runs this every couple of seconds, usually with the same pins showing.
    if (last && [0, 1, 2, 3].every((i) => last.inputs[i] === inputs[i]) && last.viewLayer === viewLayer && samePins(last.pins, visible)) {
      last.inputs = inputs
      return
    }
    const keys = new Map<PinLook, string>()
    for (const { look } of visible) if (!keys.has(look)) keys.set(look, badgeKey(look.color, look.icon, look.shape))
    withBadges(map, game.id, new Map([...keys].map(([look, key]) => [key, look])), () => {
      if (cancelled) return
      drawn.current = { map, inputs, viewLayer, pins: visible }
      const rank = pinRanks(game.categories)
      const nameZoom = pinLabelZoom(gameMap)
      setMarks(
        map,
        'pins',
        visible.map(({ pin, look }) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: projectedCoords(gameMap.projection, pin.position) },
          properties: {
            id: pin.id,
            icon: keys.get(look),
            color: look.color,
            scale: look.scale,
            rank: rank(pin),
            name: pinName(pin),
            nameZoom: nameZoom(pin),
            above: relief?.above(pin.position),
            // Entrances connect both layers, so they stay fully visible on either.
            otherLayer: (pin.layer ?? 'surface') !== viewLayer && !categories.get(pin.category)?.entrance,
          },
        })),
      )
    })
    return () => {
      cancelled = true
    }
  }, [map, active, game, gameMap, revision, relief, inView, leftOut, hiddenCategories, shownCategories, viewLayer, hiddenByFog])
}

const NOTHING_FOUND: string[] = []

/** Which of what's marked the map's view has a place for: the land in 3D has no floor plans, and
 * what's on them would float over the empty sea they're laid out on. */
function drawnIn(relief: Relief | null, map: GameMap | null): (mark: { position: Vec3 }) => boolean {
  if (!relief || !map) return () => true
  const elsewhere = onFloorPlan(map.areas, map.projection)
  return (mark) => !elsewhere(mark.position)
}

/** Selected and tracked pins stay visible, even if their category is filtered out. */
function useSelectedPinLayer(map: MlMap | null, relief: Relief | null) {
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
    const ids = new Set([trackedId, selectedId])
    const focused = [...ids].flatMap((id) => {
      if (!id) return []
      const pin = pinById(gamePins, id) ?? pinById(customPins, id) ?? pinById(friendPins, id)
      return pin ? [pin] : []
    }).filter(drawnIn(relief, gameMap))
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
        properties: { id: pin.id, icon: key, name: pinName(pin), found: foundSet(foundIds).has(pin.id), tracked: pin.id === trackedId, above: relief?.above(pin.position) },
      }
    })
    void Promise.all(features).then((features) => {
      if (!cancelled) setMarks(map, 'selected-pin', features)
    })
    return () => {
      cancelled = true
    }
  }, [map, revision, relief, game, gameMap, selectedId, trackedId, gamePins, customPins, friendPins, foundIds])
}

/** Applies the user's pin size and declutter settings. */
function usePinDisplay(map: MlMap | null, relief: Relief | null) {
  const raised = relief !== null
  const gameMap = useStore((s) => s.map)
  const size = useSettings((s) => s.ui.pinSize)
  const focusSize = useSettings((s) => s.ui.focusSize)
  const labels = useSettings((s) => s.ui.pinLabels)
  const declutter = useSettings((s) => s.ui.declutter)
  useEffect(() => {
    if (map && gameMap) applyPinDisplay(map, gameMap, { size, declutter, focusSize, labels, raised })
  }, [map, gameMap, size, declutter, focusSize, labels, raised])
}

/** Rings the open pin in the game's own accent while its colours are used. */
function useFocusColor(map: MlMap | null) {
  const accent = useTheme((s) => s.gameAccent)
  const gameMap = useStore((s) => s.map)
  useEffect(() => {
    if (map && gameMap) paintFocus(map, accent ?? '#ffffff')
  }, [map, gameMap, accent])
}

/** Draws the game's live GPS markers that the static pins don't already cover. */
function useLiveMarkers(map: MlMap | null, relief: Relief | null) {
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
    const inView = drawnIn(relief, gameMap)
    const apply = (all: Marker[]) => {
      const markers = all.filter(inView)
      const visible = shown ? withoutAppPings(filter.visible(markers, selectedId, trackedId), useSyncStore.getState().pings, game.unitsPerMeter) : markers.filter((m) => m.kind !== 'companion' && (m.id === trackedId || m.id === selectedId))
      const looks = visible.map((m) => markerLook(m, game.markerArt))
      const key = visible.map((m, i) => `${m.id}:${looks[i].icon}:${looks[i].color}:${m.label}:${m.translate_label}:${m.kind}:${m.position[gameMap.projection.east].toFixed(1)},${m.position[gameMap.projection.north].toFixed(1)},${relief?.above(m.position).toFixed(1)}`).join('|')
      if (key === last) return
      last = key
      const run = ++seq
      const keys = looks.map(({ color, icon, shape }) => badgeKey(color, icon, shape))
      withBadges(map, game.id, new Map(keys.map((k, i) => [k, looks[i]])), () => {
        if (cancelled || run !== seq) return
        setMarks(
          map,
          'markers',
          visible.map((m, i) => {
            const ll = toLngLat(gameMap.projection, m.position)
            return {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [ll.lng, ll.lat] },
              properties: {
                id: m.id,
                name: markerName(m),
                objective: m.kind === 'objective',
                tracked: m.id === trackedId,
                focus: m.kind === 'objective' || m.id === trackedId || m.id === selectedId,
                icon: keys[i],
                anchor: looks[i].shape === 'waypoint' ? 'bottom' : 'center',
                above: relief?.above(m.position),
              },
            }
          }),
        )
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
  }, [map, revision, relief, game, gameMap, filter, shown, trackedId, selectedId])
}

/** Creatures around the player, refreshed with each snapshot. */
function useCreatures(map: MlMap | null, relief: Relief | null) {
  const revision = useLanguage()
  const gameMap = useStore((s) => s.map)
  const gameId = useStore((s) => s.game?.id)
  const icons = useStore((s) => s.creatureIcons)
  const show = useGameSetting(gameId, 'showCreatures')
  const animals = useGameSetting(gameId, 'showAnimals')
  useEffect(() => {
    if (!map || !gameMap || !gameId) return
    // Not a possible key, so the first pass always draws.
    let last: string | null = null
    let seq = 0
    const apply = (creatures: Creature[] = []) => {
      const visible = visibleCreatures(creatures, show, animals)
      // Every snapshot is new data; most of the time nothing on the map has moved.
      const key = visible.map((c) => `${c.id}:${c.kind}:${c.position.x.toFixed(0)},${c.position.z.toFixed(0)},${relief?.above(c.position).toFixed(0)}`).join('|')
      if (key === last) return
      last = key
      const run = ++seq
      const badges = visible.map((c) => {
        const icon = icons?.[c.species ?? c.name]
        return icon ? { key: badgeKey(CREATURE_COLORS[c.kind], icon), color: CREATURE_COLORS[c.kind], icon } : null
      })
      withBadges(map, gameId, new Map(badges.flatMap((b) => (b ? [[b.key, b]] : []))), () => {
        if (run !== seq) return
        setMarks(
          map,
          'creatures',
          visible.map((c, i) => {
            const ll = toLngLat(gameMap.projection, c.position)
            return {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [ll.lng, ll.lat] },
              properties: { id: c.id, name: t(creatureName(c.name)), color: CREATURE_COLORS[c.kind], above: relief?.above(c.position), ...(badges[i] && { icon: badges[i].key }) },
            }
          }),
        )
      })
    }
    apply(useStore.getState().snapshot?.creatures)
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.snapshot?.creatures !== prev.snapshot?.creatures) apply(s.snapshot?.creatures)
    })
    return () => {
      seq++
      unsubscribe()
    }
  }, [map, revision, relief, gameMap, gameId, icons, show, animals])
}

/** Spots players pinged, fading out over `PING_MS`. */
function usePings(map: MlMap | null, relief: Relief | null) {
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
      setMarks(
        map,
        'pings',
        pings.map((p) => {
          const ll = toLngLat(gameMap.projection, p.position)
          return {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [ll.lng, ll.lat] },
            properties: { label: p.from ?? t('You'), fade: Math.max(0.15, 1 - (now - p.at) / PING_MS), above: relief?.above(p.position) },
          }
        }),
      )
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
  }, [map, gameMap, relief, revision])
}

/** How long the map has to stay put before its position is saved. */
const VIEW_SAVE_MS = 500

const FOG_SOURCE = 'fog'
/** For paint on 3D ground: MapLibre drapes it there once, as it is at the start of a change. */
const AT_ONCE = { duration: 0, delay: 0 }

/** Most often the fog image is redrawn while exploring. */
const FOG_REDRAW_MS = 1500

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
 * that is sent to the graphics card, as the whole picture is up to 16 MB. Says whether the
 * fog's layer had to be added.
 */
function showFogPicture(map: MlMap, painter: FogPainter, changed: PixelRect | null, coordinates: Corners): boolean {
  const { canvas } = painter
  if (!canvas) return false
  let source = map.getSource<ImageSource>(FOG_SOURCE)
  const added = !source
  if (!source) {
    map.addSource(FOG_SOURCE, { type: 'image', coordinates })
    map.addLayer(
      { id: FOG_LAYER, type: 'raster', source: FOG_SOURCE, paint: { 'raster-opacity': FOG_SHADE, 'raster-opacity-transition': AT_ONCE, 'raster-fade-duration': 0, 'raster-resampling': 'linear' } },
      // Above the imagery and cave layouts (hidden on the surface), under routes and pins.
      'trail-line',
    )
    source = map.getSource<ImageSource>(FOG_SOURCE)
  }
  if (!source) return false
  const showing = source.image === canvas
  if (showing && !changed) return false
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
  return added
}

/** Fog of war over the surface imagery (see `state/fog`). */
function useFogLayer(map: MlMap | null, active: boolean, variant: 'full' | 'mini', relief: Relief | null) {
  const gameMap = useStore((s) => s.map)
  const enabled = useSettings((s) => s.ui.fogOfWar)
  const hideMap = useSettings((s) => s.ui.fogHideMap)
  const surface = useStore(selectViewLayer) === 'surface'
  // Draws the fog now, while there's a map to draw it on.
  const redraw = useRef<(() => void) | null>(null)
  const painter = useRef<FogPainter | null>(null)
  const drawnAt = useRef(0)
  // The layer comes with the first picture, and needs its settings then.
  const [layersAdded, setLayersAdded] = useState(0)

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
      painter.current ??= new FogPainter(() => redraw.current?.(), variant === 'mini' ? MINI_FOG_SIDE : undefined, interiors(gameMap.areas))
      const changed = painter.current.paint(fog)
      if (showFogPicture(map, painter.current, changed, fogCorners(gameMap.projection, fog))) setLayersAdded((n) => n + 1)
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

  // Its pictures take tens of megabytes: none are kept while there's no fog. Another map
  // (an updated pack) may have other buildings to leave out of it.
  useEffect(() => {
    if (!map || enabled) return
    if (map.getLayer(FOG_LAYER)) map.removeLayer(FOG_LAYER)
    if (map.getSource(FOG_SOURCE)) map.removeSource(FOG_SOURCE)
    painter.current = null
    dropClouds()
  }, [map, enabled])
  useEffect(() => () => void (painter.current = null), [gameMap])

  // The buildings not explored yet, each covered in one piece; as one string, since exploring
  // hardly ever changes it.
  const inside = useMemo(() => interiors(gameMap?.areas), [gameMap])
  const covered = useFogStore((s) => {
    if (!enabled || !active || !s.settled || !inside.length) return null
    const fog = s.settled
    return inside.filter((area) => !exploredIn(fog, area)).map((area) => area.name).join('\n')
  })
  useEffect(() => {
    const source = map?.getSource<GeoJSONSource>(AREA_FOG)
    if (!source || !gameMap || covered === null) return
    const names = new Set(covered.split('\n'))
    source.setData({
      type: 'FeatureCollection',
      features: inside
        .filter((area) => names.has(area.name))
        .map((area) => {
          const [w, s, e, n] = mapBounds(gameMap.projection, area)
          return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }, properties: {} }
        }),
    })
  }, [map, gameMap, inside, covered])

  useEffect(() => {
    if (!map) return
    const shown = enabled && surface && !!map.getLayer(FOG_LAYER)
    placeBiomeNames(map, shown && !relief)
    // Covering hides what hasn't been explored; shading only marks it.
    const opacity = hideMap ? 1 : FOG_SHADE
    if (map.getLayer(AREA_FOG)) {
      map.setLayoutProperty(AREA_FOG, 'visibility', shown ? 'visible' : 'none')
      map.setPaintProperty(AREA_FOG, 'fill-opacity', opacity)
    }
    if (!map.getLayer(FOG_LAYER)) return
    map.setLayoutProperty(FOG_LAYER, 'visibility', shown ? 'visible' : 'none')
    if (map.getPaintProperty(FOG_LAYER, 'raster-opacity') === opacity) return
    map.setPaintProperty(FOG_LAYER, 'raster-opacity', opacity)
    // MapLibre would keep what it has draped over the terrain: it only looks at sources.
    const terrain = map.getTerrain()
    if (terrain) map.setTerrain(terrain)
  }, [map, enabled, hideMap, surface, layersAdded, relief])
}

/** Fog of war over the models of the 3D view, which stand above the fog's own layer. */
function useModelsFog(relief: Relief | null, active: boolean) {
  const enabled = useSettings((s) => s.ui.fogOfWar)
  const hideMap = useSettings((s) => s.ui.fogHideMap)
  useEffect(() => {
    if (!relief) return
    if (!enabled) return relief.models.setFog(null, false)
    if (!active) return
    const draw = () => relief.models.setFog(useFogStore.getState().fog, hideMap)
    let pending: ReturnType<typeof setTimeout> | null = null
    draw()
    const unsubscribe = useFogStore.subscribe((s, prev) => {
      if (s.fog !== prev.fog) draw()
      else if (s.version !== prev.version) {
        pending ??= setTimeout(() => {
          pending = null
          draw()
        }, FOG_REDRAW_MS)
      }
    })
    return () => {
      unsubscribe()
      if (pending) clearTimeout(pending)
    }
  }, [relief, active, enabled, hideMap])
}

/** Underground view: dims the surface imagery and shows the cave layouts on top. */
function useLayerShading(map: MlMap | null) {
  const underground = useStore(selectViewLayer) === 'caves'
  const clouded = useSettings((s) => s.ui.fogOfWar && s.ui.fogHideMap)
  useEffect(() => {
    if (!map) return
    for (const layer of baseLayers(map)) {
      map.setPaintProperty(layer, 'raster-brightness-max', underground ? 0.32 : 1)
      map.setPaintProperty(layer, 'raster-saturation', underground ? -0.7 : 0)
    }
    if (map.getLayer(CAVES_LAYER)) map.setLayoutProperty(CAVES_LAYER, 'visibility', underground ? 'visible' : 'none')
    const surface = clouded ? CLOUD_BACKGROUND : (useStore.getState().map?.background ?? '#000')
    map.setPaintProperty('background', 'background-color', underground ? '#11161c' : surface)
    // Tilted, the map ends before the horizon: the same colour goes on behind it.
    map.getCanvas().style.background = surface
  }, [map, underground, clouded])
}

/** Most often the line to the tracked target follows the player's steps. */
const TRACK_REDRAW_MS = 120
/** How far either end of it has to move to be drawn again. */
const TRACK_STEP_METERS = 0.5

function useTrackLine(map: MlMap | null, relief: Relief | null) {
  const gameMap = useStore((s) => s.map)

  // Subscribed rather than selected: re-rendering the map with every snapshot is wasted.
  useEffect(() => {
    if (!map || !gameMap) return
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
        if (last !== 'nothing') setMarks(map, 'track', [])
        last = 'nothing'
        return
      }
      // Less than a step can't be told apart, and each change sends the whole line again.
      const step = TRACK_STEP_METERS * (game?.unitsPerMeter ?? 1)
      const near = (a: Vec3, b: Vec3) => Math.abs(a.x - b.x) < step && Math.abs(a.z - b.z) < step && Math.abs(a.y - b.y) < step
      if (last && last !== 'nothing' && last.route === route && near(last.from, from) && near(last.to, to)) return
      last = { from, to, route }
      drawnAt = Date.now()
      const target: Feature = { type: 'Feature', geometry: { type: 'Point', coordinates: coords([to])[0] }, properties: { pin: tracked?.kind === 'pin', above: relief?.above(to) } }
      // In another region or building: no line leads there, only the target is marked.
      if (apart(gameMap.areas, gameMap.projection, from, to)) return setMarks(map, 'track', [target])
      const path = trackPath(from, to, route, game?.unitsPerMeter)
      const end = path.points.length - 1
      const features: Feature[] = []
      // A line per stretch walked, swum, climbed or ridden: each has its color.
      for (const run of moveRuns(path))
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: coords(path.points.slice(run.from, run.to + 1)) },
          properties: { walkable: true, color: MOVE_COLORS[run.move] },
        })
      if (path.walkable < end)
        features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords(path.points.slice(path.walkable)) }, properties: { walkable: false } })
      features.push(target)
      setMarks(map, 'track', features)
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
  }, [map, gameMap, relief])
}

/** Pixels a side of the biomes' colours for the 3D models. */
const BIOME_PICTURE = 1024

/** The map pack's biomes: tint, borders and names, while the setting is on. */
function useBiomeLayer(map: MlMap | null, active: boolean, relief: Relief | null) {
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
  const colors = useMemo(() => new Map((game?.biomes ?? []).flatMap((b) => (b.color ? [[b.id, b.color] as const] : []))), [game])
  // Sent once, the first time they're shown; toggling after that only flips the layers.
  useEffect(() => {
    if (!map || !gameMap || !outlines) return
    map.getSource<GeoJSONSource>('biomes')?.setData(biomeFeatures(outlines, gameMap.projection, colors))
  }, [map, revision, gameMap, outlines, colors])
  // In 3D the names lie over the fog: where that hides the map, only explored ones are there.
  const covered = useSettings((s) => s.ui.fogOfWar && s.ui.fogHideMap) && relief !== null
  const fog = useFogStore((s) => (covered && active ? s.settled : null))
  // As one string: exploring hardly ever changes it, and naming them draws the map again.
  const named = useMemo(() => {
    if (!covered || !outlines) return null
    const explored = Object.entries(outlines.biomes).filter(([, { label }]) => fog && exploredAt(fog, ...label))
    return explored.map(([id]) => id).join()
  }, [outlines, covered, fog])
  useEffect(() => {
    if (!map || !outlines || (covered && !active)) return
    nameBiomes(map, named === null ? null : named.split(','))
  }, [map, outlines, covered, active, named])
  // The models standing on tinted ground take its colour.
  useEffect(() => {
    if (!relief?.models.hasModels || !gameMap) return
    relief.models.setTint(shown && outlines ? biomePicture(outlines, gameMap.projection, colors, BIOME_PICTURE) : null, BIOME_TINT)
  }, [relief, gameMap, shown, outlines, colors])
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
      setMarks(
        map,
        'trail',
        lines.map((line) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: line.map((p) => projectedCoords(gameMap.projection, p)) }, properties: {} })),
      )
    }
    if (!shown) return draw([])
    draw(useTrailStore.getState().points)
    // Subscribed rather than selected, and only while shown: the trail grows every few meters.
    return useTrailStore.subscribe((s, prev) => {
      if (s.points !== prev.points) draw(s.points)
    })
  }, [map, gameMap, shown, layer])
}

/** A player's or companion's picture: their character's, else for a player the game's own marker. */
function portraitOf(character: string | null, player: 'you' | 'friend' | null): Portrait | null {
  const s = useStore.getState()
  const picked = player === 'you' ? gameSettings(useSettings.getState().ui, s.game?.id).playerMarker : null
  const icon = selectPortrait(character)(s) ?? (player ? selectPlayerMarker(player === 'you', picked)(s) : undefined)
  const url = s.game && icon ? iconUrl(s.game.id, icon) : null
  if (!icon || !url) return null
  return { url, look: iconStyle(icon), marker: isMarkerArt(icon), turns: !!s.game?.markerSet?.pointing.includes(icon) }
}

/** In 3D, people are where they are, which may be far above the ground: swimming or flying. */
const projectRaised = (relief: Relief, p: Projection) => (at: Vec3) => relief.models.project(at[p.east], at[p.up], at[p.north])

/** The player and the others on the mini-map. The full map has faces (see `MapPeople`). */
function useMiniPlayers(map: MlMap | null, active: boolean) {
  const gameMap = useStore((s) => s.map)
  // They can arrive after the first markers.
  const pictures = useStore((s) => s.creatureIcons)
  const markerSet = useStore((s) => s.game?.markerSet)
  const picked = useGameSetting(useStore((s) => s.game?.id), 'playerMarker')
  const markers = useRef<PlayerMarkers | null>(null)

  // Kept while the map is out of sight, so they're there the moment it's back.
  useEffect(() => {
    if (!map || !gameMap) return
    const pm = new PlayerMarkers(map, gameMap.projection, portraitOf)
    markers.current = pm
    return () => {
      pm.remove()
      markers.current = null
    }
  }, [map, gameMap, pictures, markerSet, picked])

  useEffect(() => {
    const pm = markers.current // made by the effect above for the same map
    if (!map || !gameMap || !pm || !active) return
    pm.update(useStore.getState().snapshot)
    return onSnapshotFrame(() => pm.update(useStore.getState().snapshot))
  }, [map, gameMap, active, pictures, markerSet, picked])
}

/** Space kept around a building's floor plan on the mini-map. */
const MINI_AREA_PADDING = 12

/**
 * Keeps the mini-map around the player, and the full map on whoever it follows. On a map of
 * areas, the full map goes along into the area the player moves into (see `followsIntoArea`),
 * also when that happened while it was out of sight; a building is shown whole, and the zoom
 * the region had comes back on the way out. The mini-map zooms in on a small building.
 */
function useFollowing(map: MlMap | null, active: boolean, covered: boolean, variant: 'full' | 'mini', fitPadding: React.RefObject<Insets>) {
  const gameMap = useStore((s) => s.map)
  const gameId = useStore((s) => s.game?.id)
  const matchGame = useGameSetting(gameId, 'gameOrientation')
  // The area the player was in when this map last looked, kept while it's out of sight.
  const seen = useRef<{ map: MlMap; area: MapArea } | null>(null)
  // The full map's zoom in the region the player last left for a building.
  const outside = useRef<number | null>(null)
  // Whether the 3D view of a cave or building lay over the map since it last looked. Where it
  // stopped following the player there ("Outside" looks at the land from inside), where they
  // are counts as seen, or the map would go along into the building at once. While it follows,
  // it catches up as usual: into the building, or out of it to the land's zoom.
  const coveredSince = useRef(false)
  useEffect(() => {
    if (covered) coveredSince.current = true
  }, [covered])
  useEffect(() => {
    if (!map || !gameMap || !active) return
    const p = gameMap.projection
    const areas = gameMap.areas
    if (coveredSince.current) {
      coveredSince.current = false
      const { snapshot, followPlayer } = useStore.getState()
      const here = snapshot?.local ? areaAt(areas, p, snapshot.local.position) : undefined
      if (here && !followPlayer) seen.current = { map, area: here }
    }
    // Where the mini-map last moved to: a camera move on the same spot, with the map not
    // turning with the player, isn't worth a repaint.
    let view = ''
    // The mini-map's zoom for the building the player is in, by what it was worked out for.
    let fitted = { key: '', zoom: 0 }
    const apply = () => {
      const { snapshot, followPlayer } = useStore.getState()
      const { hud } = useSettings.getState().ui
      const local = snapshot?.local
      const here = local ? areaAt(areas, p, local.position) : undefined
      if (variant === 'mini') {
        let zoom = miniBaseZoom(p) + hud.zoom
        if (!local) return map.jumpTo({ zoom, bearing: mapBearing(gameMap, matchGame) })
        const center = toLngLat(p, local.position)
        const bearing = miniBearing(gameMap, hud.rotateWithPlayer, local.forward, matchGame)
        if (here?.parent) {
          const key = `${here.name}:${Math.round(bearing)}:${map.getContainer().clientWidth}x${map.getContainer().clientHeight}`
          if (fitted.key !== key) fitted = { key, zoom: zoomToArea(map, gameMap, here, MINI_AREA_PADDING, bearing) }
          zoom = Math.max(zoom, fitted.zoom)
        }
        // Moves under half a pixel can't be seen, and each one would repaint the whole map.
        const halfPixel = 180 / (512 * 2 ** zoom)
        const next = `${Math.round(center.lng / halfPixel)},${Math.round(center.lat / halfPixel)},${zoom},${bearing.toFixed(1)}`
        if (next === view) return
        view = next
        map.jumpTo({ center: [center.lng, center.lat], zoom, bearing })
        return
      }
      // Still in the area they were in: nothing to go along with.
      if (local && here && !(seen.current?.map === map && seen.current.area === here)) {
        const shown = areaNear(areas, p, toWorld(p, map.getCenter()))
        // The first time, as if the map had been showing where the player was.
        const left = seen.current?.map === map ? seen.current.area : shown
        seen.current = { map, area: here }
        if (left !== here && followsIntoArea(followPlayer, shown, left, here)) {
          if (here.parent) {
            if (!left?.parent) outside.current = map.getZoom()
            fitIsland(map, gameMap, fitPadding.current, here)
          } else {
            const ll = toLngLat(p, local.position)
            // Out of a building the map was never outside of with this player: a part of the region.
            const out = left?.parent ? (outside.current ?? Math.min(map.getZoom(), zoomToArea(map, gameMap, here, fitPadding.current) + OUTSIDE_STEPS)) : map.getZoom()
            map.jumpTo({ center: [ll.lng, ll.lat], zoom: out })
          }
        }
      }
      const followed = useStore.getState().followId
      const target = followed ? findMover(snapshot, followed)?.position : followPlayer ? local?.position : undefined
      if (target) {
        const center = toLngLat(p, target)
        // Already there (to within what can be seen): each move would repaint the whole map.
        const at = map.project([center.lng, center.lat])
        const middle = map.project(map.getCenter())
        if (Math.hypot(at.x - middle.x, at.y - middle.y) < 0.5) return
        map.jumpTo({ center: [center.lng, center.lat] })
      }
    }
    apply()
    const unsubscribe = [
      onSnapshotFrame(apply),
      useStore.subscribe((s, prev) => {
        if (s.followPlayer !== prev.followPlayer || s.followId !== prev.followId) apply()
      }),
      useSettings.subscribe((s, prev) => {
        if (s.ui.hud !== prev.ui.hud) apply()
      }),
    ]
    return () => {
      for (const stop of unsubscribe) stop()
    }
  }, [map, gameMap, variant, active, matchGame, fitPadding])
}


/** The names of the map's regions (see `areaNamesBelow`), in the language shown. */
function useAreaNames(map: MlMap | null) {
  const revision = useLanguage()
  const gameMap = useStore((s) => s.map)
  useEffect(() => {
    const source = map?.getSource<GeoJSONSource>(AREA_NAMES)
    if (!source || !gameMap) return
    const p = gameMap.projection
    source.setData({
      type: 'FeatureCollection',
      features: regions(gameMap.areas).map((area) => {
        const [east, north] = areaMiddle(area)
        const middle = toLngLat(p, { x: 0, y: 0, z: 0, [p.east]: east, [p.north]: north })
        return { type: 'Feature', geometry: { type: 'Point', coordinates: [middle.lng, middle.lat] }, properties: { name: t(area.name) } }
      }),
    })
  }, [map, gameMap, revision])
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
/** Steepest tilt of the 3D surface view (degrees from looking straight down): close to the
 * horizon, to fly low and look ahead. */
const MAX_PITCH = 85
/** Zoom levels the 3D surface view goes closer than the map's pictures do: from the closest
 * the map shows to a few of the game's metres above the ground, to fly among its models. */
const CLOSER_IN_3D = 6
/** How far heights may be off before the terrain is made again at true scale, which draws the
 * whole map anew: rare at this much, and the models stay on the ground in the meantime. */
const EXAGGERATION_SLACK = 0.1
/** Source and layer with the pictures of the bare ground. */
const GROUND = 'ground'
/** And of the detail laid over them up close (`GroundInfo.detail`). */
const GROUND_DETAIL = 'ground-detail'
/** Pixels the 3D view is drawn in at most, as many as an ultrawide screen has: every one costs
 * the game's graphics card time, and more of them on a small sharp screen hardly show. */
const MOST_PIXELS = 3440 * 1440

/** The 3D surface view, once it's there. */
interface Relief {
  /** How far above the ground a spot is (metres): 0 under it, and where it isn't known. */
  above(position: Vec3): number
  /** Has what's marked on the map drawn that high. */
  raise(): void
  models: ModelsLayer
}

/** The height in the game's world that is the 3D view's zero. */
const terrainDatum = (terrain: TerrainInfo) => Math.floor(terrain.minHeight)

/** Puts the terrain, its pictures and the models on it on the map. */
function addRelief(map: MlMap, p: Projection, terrain: TerrainInfo, ground: GroundInfo | undefined, models: ModelsLayer) {
  const bounds = insetBounds(mapBounds(p))
  map.addSource(DEM_SOURCE, {
    type: 'raster-dem',
    tiles: [terrain.url],
    tileSize: terrain.tileSize,
    minzoom: terrain.minNativeZoom,
    maxzoom: terrain.maxNativeZoom,
    // The tiles' own encoding (`decodeTerrainRgb`), with the map's lowest ground at zero:
    // MapLibre loses track of what stands on ground far below that.
    encoding: 'custom',
    redFactor: 6553.6,
    greenFactor: 25.6,
    blueFactor: 0.1,
    baseShift: 10000 + terrainDatum(terrain),
    bounds,
  })
  if (ground) {
    const order = map.getLayersOrder()
    const pictures = baseLayers(map)
    const above = order[order.indexOf(pictures[pictures.length - 1]) + 1]
    // At their own size, unlike the flat map's (`rasterTileSize`): they're drawn into MapLibre's
    // textures of the ground first, which more tiles wouldn't make any sharper. The detail has
    // no tiles further out than its first zoom, so it's drawn only near the camera.
    const drape = (id: string, { url, tileSize, minNativeZoom, maxNativeZoom }: GroundInfo['pictures']) => {
      map.addSource(id, { type: 'raster', tiles: [url], tileSize, minzoom: minNativeZoom, maxzoom: maxNativeZoom, bounds })
      map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' } }, above)
    }
    drape(GROUND, ground.pictures)
    if (ground.detail) drape(GROUND_DETAIL, ground.detail)
    for (const layer of pictures) map.setLayoutProperty(layer, 'visibility', 'none')
    // Where there's no ground there's nothing (see `adaptTerrain`): the canvas has the colour.
    map.setPaintProperty('background', 'background-opacity', 0)
  }
  // Over everything draped on the terrain, which is drawn in one go, and under the pins.
  map.addLayer(models, 'pin-dots')
}

function removeRelief(map: MlMap) {
  if (!map.getSource(DEM_SOURCE)) return
  map.setTerrain(null)
  // The models are gone already after a lost graphics context: MapLibre can't put them back.
  for (const layer of [MODELS_LAYER, GROUND, GROUND_DETAIL]) if (map.getLayer(layer)) map.removeLayer(layer)
  for (const source of [DEM_SOURCE, GROUND, GROUND_DETAIL]) if (map.getSource(source)) map.removeSource(source)
  for (const layer of baseLayers(map)) map.setLayoutProperty(layer, 'visibility', 'visible')
  map.setPaintProperty('background', 'background-opacity', 1)
  raiseMarks(map, null)
}

/**
 * 3D surface view: the map draped over the terrain at true scale with the game's own models
 * standing on it, to fly around in (see `useSurfaceFlight`). Pins and players are at their real
 * height, routes on the ground. Off again, the map goes back to flat and the game's default
 * orientation.
 */
function useTerrain(map: MlMap | null, variant: 'full' | 'mini'): Relief | null {
  const mode = use3DMode()
  const data = useMap3D()
  const game = useStore((s) => s.game)
  const gameMap = useStore((s) => s.map)
  const matchGame = useGameSetting(game?.id, 'gameOrientation')
  const [relief, setRelief] = useState<Relief | null>(null)
  // Kept for when 3D is turned on again.
  const heights = useRef<{ terrain: TerrainInfo; map: ReturnType<typeof heightMap> } | null>(null)
  const surface = variant === 'full' && mode === 'surface' ? data : null
  const terrain = surface?.ground?.terrain ?? surface?.terrain
  useEffect(() => {
    if (!map || !game || !gameMap) return
    removeRelief(map)
    if (!surface || !terrain) return
    const p = gameMap.projection
    // MapLibre scales heights by the latitude in the middle of the view, which changes
    // across the map's Mercator tile: kept near true scale wherever the view settles.
    let exaggeration = 0
    const trueScale = () => trueScaleExaggeration(p, map.getCenter().lat)
    const water = waterOf(game.id, surface.water, surface.objects?.look.water, p)
    const models = new ModelsLayer(game.id, surface.ground && surface.objects, water, p, () => ({ heightScale: exaggeration / trueScale(), datum: terrainDatum(terrain) }))
    addRelief(map, p, terrain, surface.ground, models)
    // Until it's known how high the marks are, they're on the ground.
    let heightsKnown = false
    const applyScale = () => {
      const next = trueScale()
      if (Math.abs(next / exaggeration - 1) < EXAGGERATION_SLACK) return
      exaggeration = next
      map.setTerrain({ source: DEM_SOURCE, exaggeration })
      if (heightsKnown) raiseMarks(map, exaggeration)
    }
    applyScale()
    map.on('moveend', applyScale)
    let current = true
    if (heights.current?.terrain !== terrain) heights.current = { terrain, map: heightMap(terrain, p) }
    void heights.current.map.then((groundAt) => {
      if (!current) return
      heightsKnown = true
      setRelief({ models, above: (at) => Math.max(0, at[p.up] - (groundAt(at) ?? at[p.up])), raise: () => raiseMarks(map, exaggeration) })
    })
    map.touchPitch.enable()
    map.touchZoomRotate.enableRotation()
    map.setMaxZoom(gameMap.tiles.maxZoom + CLOSER_IN_3D)
    if (map.getPitch() < 5) map.easeTo({ pitch: START_PITCH, duration: 500 })
    return () => {
      current = false
      map.off('moveend', applyScale)
      models.dispose()
      setRelief(null)
    }
  }, [map, game, gameMap, surface, terrain])
  // Along with what else changes once there's relief (see `usePinDisplay`): each change of the
  // layers has MapLibre lay out every pin again, but those of one frame count as one.
  useEffect(() => relief?.raise(), [relief])

  const flat = !surface || !terrain
  useEffect(() => {
    if (!map) return
    const fit = () => {
      const { clientWidth, clientHeight } = map.getContainer()
      const most = flat ? Infinity : Math.sqrt(MOST_PIXELS / (clientWidth * clientHeight || 1))
      // Not below the page's own: pins and names are in the same picture.
      const ratio = Math.min(devicePixelRatio, Math.max(1, most))
      if (ratio !== map.getPixelRatio()) map.setPixelRatio(ratio)
    }
    fit()
    map.on('resize', fit)
    return () => void map.off('resize', fit)
  }, [map, flat])
  useEffect(() => {
    if (!map || !gameMap || !flat) return
    map.setMaxZoom(gameMap.tiles.maxZoom)
    map.touchPitch.disable()
    map.touchZoomRotate.disableRotation()
    const bearing = mapBearing(gameMap, matchGame)
    if (variant === 'full' && (map.getPitch() || map.getBearing() !== bearing)) map.easeTo({ pitch: 0, bearing, duration: 400 })
  }, [map, gameMap, flat, variant, matchGame])
  return relief
}
