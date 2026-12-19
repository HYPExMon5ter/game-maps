// MapLibre style for a game map: raster base, track line, and pin symbols.

import type { FeatureCollection } from 'geojson'
import type { ExpressionSpecification, GeoJSONSource, Map as MlMap, StyleSpecification } from 'maplibre-gl'
import { hasInteriors, regions } from '../lib/areas'
import { CLOUD_BACKGROUND } from '../lib/clouds'
import { tileUrl, type GameDefinition, type GameMap, type Pin } from '../lib/game'
import { mapBounds, mapZoom, zoomToFit } from '../lib/projection'
import { MOVE_COLORS } from '../lib/route'

/** Style layer with the underground imagery (see `GameMap.layerTiles`). */
export const CAVES_LAYER = 'caves'
/** Style layer with the fog of war, added with its first picture. */
export const FOG_LAYER = 'fog'
/** Opacity of the fog when it only shades unexplored areas. */
export const FOG_SHADE = 0.55
/** How much of the biomes' colours lies over the map. */
export const BIOME_TINT = 0.2
const BIOME_LABEL_LAYER = 'biome-label'

/**
 * Puts the names of biomes under the fog, or over everything on the ground. Never under it in
 * 3D: what's draped over the terrain has to stay together (see `BIOME_LABEL_LAYER` in the
 * style), so there `nameBiomes` leaves out what the fog hides.
 */
export function placeBiomeNames(ml: Pick<MlMap, 'moveLayer'>, underFog: boolean) {
  ml.moveLayer(BIOME_LABEL_LAYER, underFog ? FOG_LAYER : 'pin-dots')
}

/** Which biomes have their name on the map; null: all of them. */
export function nameBiomes(ml: Pick<MlMap, 'setFilter'>, ids: string[] | null) {
  ml.setFilter(BIOME_LABEL_LAYER, ids ? ['all', BIOME_NAMES, ['in', ['get', 'id'], ['literal', ids]]] : BIOME_NAMES)
}

const BIOME_NAMES: ExpressionSpecification = ['==', ['get', 'kind'], 'label']

/** Source and layer with the names of a map's regions, each over its middle (see `areaNamesBelow`). */
export const AREA_NAMES = 'area-names'
/** Source and layer covering the floor plans of buildings not explored yet, where the fog's
 * picture is too coarse for them (see `useFogLayer`). */
export const AREA_FOG = 'area-fog'
/** How wide a typical region is on the screen, at most, while their names show. */
const AREA_NAME_PX = 700

/**
 * The zoom under which the names of a map's regions show: zoomed out until a typical one is
 * `AREA_NAME_PX` wide, so several of them are in view. Null for a map without regions to name.
 */
export function areaNamesBelow(map: GameMap): number | null {
  const shown = regions(map.areas)
  if (shown.length < 2) return null
  const p = map.projection
  const widths = shown.map((a) => a.maxEast - a.minEast).sort((a, b) => a - b)
  return zoomToFit(p, (AREA_NAME_PX * (p.maxEast - p.minEast)) / widths[widths.length >> 1])
}

/** Sources of what's marked on the map. Most of them are empty most of the time. */
const MARKS = ['pins', 'selected-pin', 'track', 'trail', 'markers', 'creatures', 'pings'] as const
export type MarkSource = (typeof MARKS)[number]

/** Visible while there's something in its source, as the map's global state says. */
const whileFilled = (source: MarkSource): ExpressionSpecification => ['case', ['boolean', ['global-state', source], false], 'visible', 'none']

/**
 * Sets what's in one of the map's sources. While that's nothing its layers are hidden:
 * MapLibre would go on tiling, draping and placing them all the same.
 */
export function setMarks(ml: Pick<MlMap, 'getSource' | 'setGlobalStateProperty'>, source: MarkSource, features: FeatureCollection['features']) {
  ml.getSource<GeoJSONSource>(source)?.setData({ type: 'FeatureCollection', features })
  ml.setGlobalStateProperty(source, features.length > 0)
}

/** Relative zoom (see `mapZoom`) from which pin names are shown. */
export const LABEL_ZOOM = 2.5
const NEAR_LABEL_ZOOM = 5
const ALL_LABEL_ZOOM = 6.5

/** Choose a name once per area, then show it more often as the map grows.
 * Compute this with the pin data so panning and zooming never rebuild the source.
 * Personal pins, live markers and the focus layers keep their individual names. */
export function pinLabelZoom(map: GameMap) {
  const p = map.projection
  const areas = new Set<string>()
  const blocks = new Set<string>()
  return (pin: Pin) => {
    if (pin.custom || pin.category === 'friends') return LABEL_ZOOM
    const u = (pin.position[p.east] - p.minEast) / (p.maxEast - p.minEast)
    const v = (pin.position[p.north] - p.minNorth) / (p.maxNorth - p.minNorth)
    const name = pin.layer === 'caves' ? 'caves:' + pin.name : pin.name
    const block = Math.floor(u * 64) + ',' + Math.floor(v * 64) + ':' + name
    if (blocks.has(block)) return ALL_LABEL_ZOOM
    blocks.add(block)
    const area = Math.floor(u * 16) + ',' + Math.floor(v * 16) + ':' + name
    if (areas.has(area)) return NEAR_LABEL_ZOOM
    areas.add(area)
    return LABEL_ZOOM
  }
}

// MapLibre rasterizes the system font stack locally. This covers Cyrillic and
// Chinese offline, including player-supplied labels outside the chosen language.
const FONT = ['Segoe UI Semibold', 'Microsoft YaHei UI', 'sans-serif']
/** Around every name on the map: it's read against the ground, whatever the interface's colours. */
const LABEL_HALO = 'rgba(8,14,11,0.85)'

/** The route and what it leads to. */
const ROUTE_COLOR = MOVE_COLORS.walk
const IS_ROUTE: ExpressionSpecification = ['==', ['get', 'walkable'], true]
const ROUTE_EDGES = [
  { id: 'track-edge', color: 'rgba(40,4,24,0.6)', width: 7.5 },
  { id: 'track-rim', color: '#ffffff', width: 5.5 },
]

/** How pins are drawn; user settings (see `Settings.pinSize` / `declutter`). */
export interface PinDisplay {
  /** Multiplies the zoom-based badge size (1 = default). */
  size: number
  /** Overlapping badges give way to more important pins, which leave a dot behind. */
  declutter: boolean
  focusSize: number
  labels: boolean
  /** In the 3D view, where things are drawn at their own height (see `raisedTwin`). */
  raised: boolean
}

export const DEFAULT_PIN_DISPLAY: PinDisplay = { size: 1, declutter: true, focusSize: 1.35, labels: true, raised: false }

type Layers = StyleSpecification['layers']
type CircleLayer = Extract<Layers[number], { type: 'circle' }>
type SymbolLayer = Extract<Layers[number], { type: 'symbol' }>

/** Shapes drawn by `raisedTwin`, as distance fields (see `shapeImage`). */
export const DISC = 'shape:disc'
export const RING = 'shape:ring'
const SHAPE_RADIUS = { [DISC]: 12, [RING]: 24 }
/** Half the width of the ring's line. */
const RING_LINE = 1.5
/** MapLibre's distance fields reach this far around a shape's edge (pixels). */
const FIELD_REACH = 8

/** A disc or a ring that MapLibre can colour and scale. */
export function shapeImage(shape: typeof DISC | typeof RING): { width: number; height: number; data: Uint8ClampedArray } {
  const radius = SHAPE_RADIUS[shape]
  const side = 2 * (radius + FIELD_REACH)
  const data = new Uint8ClampedArray(side * side * 4)
  for (let i = 0; i < side * side; i++) {
    const from = Math.hypot((i % side) + 0.5 - side / 2, Math.floor(i / side) + 0.5 - side / 2) - radius
    const outside = shape === RING ? Math.abs(from) - RING_LINE : from
    data[i * 4 + 3] = 255 * (0.75 - outside / FIELD_REACH)
  }
  return { width: side, height: side, data }
}

/** A circle's radius as the size of the shape that stands in for it. */
function shapeSize(shape: typeof DISC | typeof RING, radius: unknown): number | ExpressionSpecification {
  const scale = 1 / SHAPE_RADIUS[shape]
  if (typeof radius === 'number') return radius * scale
  const [name, curve, input, ...stops] = radius as [string, unknown, unknown, ...number[]]
  return [name, curve, input, ...stops.map((v, i) => (i % 2 ? v * scale : v))] as ExpressionSpecification
}

export const twinId = (layer: string) => `${layer}-raised`

/** Where pins that gave way to others are drawn. */
export const DOT_LAYERS = ['pin-dots', twinId('pin-dots')]
/** What can be picked on the map, the topmost first. */
export const PIN_LAYERS = ['selected-pin', 'focus-markers', 'pins', ...DOT_LAYERS, 'markers']

/**
 * MapLibre draws circles on the ground, whatever is under the thing they mark. In the 3D
 * view this layer takes the place of one, with a symbol that can be raised. A `RING` takes
 * the circle's outline only.
 */
function raisedTwin({ id, source, minzoom, filter, paint = {} }: CircleLayer, shape: typeof DISC | typeof RING): SymbolLayer {
  const line = shape === RING
  return {
    id: twinId(id),
    type: 'symbol',
    source,
    ...(minzoom !== undefined && { minzoom }),
    ...(filter && { filter }),
    layout: {
      visibility: 'none',
      'icon-image': shape,
      'icon-size': shapeSize(shape, paint['circle-radius']),
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      // In the order circles have: by where they are on screen, each turn would sort them.
      'symbol-z-order': 'source',
    },
    paint: line
      ? { 'icon-color': paint['circle-stroke-color'], 'icon-opacity': paint['circle-stroke-opacity'] ?? 1 }
      : {
          'icon-color': paint['circle-color'],
          'icon-opacity': paint['circle-opacity'] ?? 1,
          'icon-halo-color': paint['circle-stroke-color'],
          'icon-halo-width': paint['circle-stroke-width'],
        },
  }
}

const withTwins = (layers: Layers): Layers => layers.flatMap<Layers[number]>((l) => (l.type === 'circle' ? [l, raisedTwin(l, FILLED.has(l.id) ? DISC : RING)] : [l]))
const FILLED = new Set(['pin-dots', 'creatures'])

/** The circles, and what they mark. */
const CIRCLES: Record<string, MarkSource> = {
  'pin-dots': 'pins',
  creatures: 'creatures',
  pings: 'pings',
  'track-target': 'track',
  'selected-pin-ring': 'selected-pin',
  'focus-markers-ring': 'markers',
}

/** Has the layers of `MARKS` show only while there's something in them. */
const withMarksHidden = (layers: Layers): Layers =>
  layers.map((l) => {
    const source = MARKS.find((s) => 'source' in l && l.source === s)
    return source && !l.layout?.visibility ? ({ ...l, layout: { ...l.layout, visibility: whileFilled(source) } } as Layers[number]) : l
  })

/**
 * Raises everything that marks a spot to its height above the ground (its `above`, in
 * metres); `exaggeration` is how tall the terrain is drawn, null without any.
 */
export function raiseMarks(ml: Pick<MlMap, 'getLayersOrder' | 'getLayer' | 'setLayoutProperty'>, exaggeration: number | null) {
  for (const id of ml.getLayersOrder()) {
    if (ml.getLayer(id)?.type !== 'symbol' || id === BIOME_LABEL_LAYER) continue
    ml.setLayoutProperty(id, 'symbol-height-offset', exaggeration === null ? undefined : ['*', ['coalesce', ['get', 'above'], 0], exaggeration])
  }
}

/**
 * Badge scale by zoom (the badge image is 44 px): small when the whole map is in view,
 * growing as you zoom in. Relative zoom stops, see `mapZoom`.
 */
const BADGE_SCALE: [number, number][] = [
  [-1, 0.38],
  [1, 0.5],
  [3, 0.7],
  [5, 0.94],
]

/** `icon-size` for live markers and creatures at the given user size. */
function badgeSize(map: GameMap, size: number, ofStop: (px: number) => unknown = (px) => px): ExpressionSpecification {
  const stops = BADGE_SCALE.flatMap(([zoom, scale]) => [mapZoom(map.projection, zoom), ofStop(scale * size)])
  return ['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification
}

/** The same for pins, whose categories can be larger or smaller (see `ShownPin.scale`). Only
 * for them: MapLibre works a size that's each feature's own out for every one of them. */
const pinIconSize = (map: GameMap, size: number) => badgeSize(map, size, (px) => ['*', px, ['get', 'scale']])

function focusScale(map: GameMap, display: PinDisplay, ring = false): ExpressionSpecification {
  const stops = BADGE_SCALE.flatMap(([zoom, scale]) => {
    const badge = Math.min(1.85, Math.max(0.5, scale * display.size * display.focusSize))
    return [mapZoom(map.projection, zoom), ring ? badge * 19 + 3 : badge]
  })
  return ['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification
}

function nameField(map: GameMap, labels: boolean, declutter = false): ExpressionSpecification | string {
  if (!labels) return ''
  const field: ExpressionSpecification = ['case', ['boolean', ['get', 'otherLayer'], false], '', ['get', 'name']]
  const z = (relative: number) => mapZoom(map.projection, relative)
  if (!declutter) return ['step', ['zoom'], '', z(LABEL_ZOOM), field]
  const available = (level: number): ExpressionSpecification => ['case', ['<=', ['get', 'nameZoom'], level], field, '']
  return ['step', ['zoom'], '', z(LABEL_ZOOM), available(LABEL_ZOOM), z(NEAR_LABEL_ZOOM), available(NEAR_LABEL_ZOOM), z(ALL_LABEL_ZOOM), field]
}

/** Radius of the dot left by a pin whose badge gave way to a more important one. */
function dotRadius(map: GameMap, size: number): ExpressionSpecification {
  const z = (r: number) => mapZoom(map.projection, r)
  return ['interpolate', ['linear'], ['zoom'], z(2), 1.5 * size, z(3), 2.5 * size, z(5), 4 * size]
}

/** Creatures against pins: many move about at once, around where the player already looks. */
const CREATURE_SCALE = 0.85

const ICON_ANCHOR: ExpressionSpecification = ['coalesce', ['get', 'anchor'], 'center']

/** Whether a pin is found, as its feature state says (see `markPins`). */
const IS_FOUND: ExpressionSpecification = ['boolean', ['feature-state', 'found'], false]
/** Whether a person's face or name is on a pin, which then has no name of its own. */
const IS_COVERED: ExpressionSpecification = ['boolean', ['feature-state', 'covered'], false]

/**
 * Sets which pins have `state`: those in `ids`. `marked`: the ones that have it, kept up to
 * date here, so only those that changed are touched.
 */
export function markPins(ml: Pick<MlMap, 'setFeatureState' | 'removeFeatureState'>, state: 'found' | 'covered', marked: Set<string>, ids: ReadonlySet<string>) {
  for (const id of marked) {
    if (ids.has(id)) continue
    ml.removeFeatureState({ source: 'pins', id }, state)
    marked.delete(id)
  }
  for (const id of ids) {
    if (marked.has(id)) continue
    ml.setFeatureState({ source: 'pins', id }, { [state]: true })
    marked.add(id)
  }
}

/** Applies the user's pin size and declutter settings to a loaded map. */
export function applyPinDisplay(ml: MlMap, map: GameMap, display: PinDisplay) {
  const circle = (id: string, shape: typeof DISC | typeof RING, radius: number | ExpressionSpecification) => {
    ml.setPaintProperty(id, 'circle-radius', radius)
    ml.setLayoutProperty(twinId(id), 'icon-size', shapeSize(shape, radius))
  }
  if (display.raised) for (const shape of [DISC, RING] as const) if (!ml.hasImage(shape)) ml.addImage(shape, shapeImage(shape), { sdf: true })
  ml.setLayoutProperty('pins', 'icon-size', pinIconSize(map, display.size))
  ml.setLayoutProperty('pins', 'icon-allow-overlap', !display.declutter)
  ml.setLayoutProperty('pins', 'icon-ignore-placement', !display.declutter)
  ml.setLayoutProperty('pins', 'text-field', nameField(map, display.labels, display.declutter))
  ml.setLayoutProperty('markers', 'text-field', nameField(map, display.labels))
  ml.setLayoutProperty('markers', 'icon-allow-overlap', !display.declutter)
  ml.setLayoutProperty('markers', 'icon-ignore-placement', !display.declutter)
  for (const layer of ['selected-pin', 'focus-markers']) {
    ml.setLayoutProperty(layer, 'icon-size', focusScale(map, display))
    ml.setLayoutProperty(layer, 'text-offset', [0, 1.55 * display.size * display.focusSize])
    circle(layer + '-ring', RING, focusScale(map, display, true))
  }
  circle('track-target', RING, 10 * display.size * display.focusSize)
  ml.setLayoutProperty('markers', 'icon-size', badgeSize(map, display.size))
  ml.setLayoutProperty('creature-icons', 'icon-size', badgeSize(map, display.size * CREATURE_SCALE))
  circle('pin-dots', DISC, dotRadius(map, display.size))
  for (const [layer, source] of Object.entries(CIRCLES)) {
    const shown = layer !== 'pin-dots' || display.declutter
    ml.setLayoutProperty(layer, 'visibility', shown && !display.raised ? whileFilled(source) : 'none')
    ml.setLayoutProperty(twinId(layer), 'visibility', shown && display.raised ? whileFilled(source) : 'none')
  }
}

/**
 * The size to give MapLibre for map pictures of `pixels` a side. It would enlarge them by up
 * to 1.41 between two zoom levels, and not look at the screen's scaling at all. Asking for a
 * smaller size brings in the next level sooner, so the picture is enlarged by at most 1.19,
 * for about 40% more tiles in view.
 */
export function rasterTileSize(pixels: number, pixelRatio = globalThis.devicePixelRatio ?? 1): number {
  return Math.round((pixels * 0.84) / Math.min(Math.max(pixelRatio, 1), 2))
}

/**
 * Zoom levels short of the map's deepest to which marks are cut into tiles. From there on the
 * tiles are only enlarged, which places things to within half a pixel (a tile is 8192 steps
 * wide), and there are a lot fewer of them.
 */
const MARK_TILE_LEVELS = 3

/** The raster layer, and source, of the map's own pictures. */
const BASE = 'base'
const partLayer = (index: number) => `${BASE}-part-${index}`

/** The layers with the map's own pictures: the base, then one for each part of it that goes
 * deeper (see `TileSource.parts`), each a source of its own. */
export const baseLayers = (ml: Pick<MlMap, 'getLayersOrder'>): string[] =>
  ml.getLayersOrder().filter((id) => id === BASE || id.startsWith(`${BASE}-part-`))

/**
 * `baseTiles` is where the map's own
 * imagery comes from, for games whose worlds each have theirs.
 *
 * A map whose pictures go deeper in some parts than in the rest (see `TileSource.parts`) has
 * the base stop at the rest's deepest level, from where MapLibre enlarges it, and a source over
 * it for each part, from the level after that. One source to the deepest level would ask for
 * tiles of the rest that aren't there, and have nothing to show in their place.
 *
 * The mini-map takes the pictures at their own size: it's small, and at its usual zoom a
 * smaller one would have it load four times the tiles as the player walks.
 */
export function buildStyle(game: GameDefinition, map: GameMap, baseTiles = tileUrl(game, map), variant: 'full' | 'mini' = 'full'): StyleSpecification {
  const z = (relative: number) => mapZoom(map.projection, relative)
  const tileSize = (pixels: number) => (variant === 'mini' ? pixels : rasterTileSize(pixels))
  const caves = map.layerTiles?.caves
  const names = areaNamesBelow(map)
  const interiors = hasInteriors(map.areas)
  const empty = { type: 'geojson' as const, data: { type: 'FeatureCollection' as const, features: [] } }
  const parts = map.tiles.parts ?? []
  const picture = { 'raster-fade-duration': 0, 'raster-resampling': 'linear' as const }
  const marks = (options?: { promoteId: string }) => ({
    type: 'geojson' as const,
    maxzoom: map.tiles.maxZoom - MARK_TILE_LEVELS,
    data: { type: 'FeatureCollection' as const, features: [] },
    ...options,
  })
  return {
    version: 8,
    sources: {
      [BASE]: {
        type: 'raster',
        tiles: [baseTiles],
        tileSize: tileSize(map.tiles.tileSize),
        minzoom: map.tiles.minNativeZoom,
        maxzoom: map.tiles.maxNativeZoom,
        bounds: insetBounds(mapBounds(map.projection)),
      },
      ...Object.fromEntries(parts.map((part, i) => [partLayer(i), {
        type: 'raster' as const,
        tiles: [baseTiles],
        tileSize: tileSize(map.tiles.tileSize),
        minzoom: map.tiles.maxNativeZoom + 1,
        maxzoom: part.maxNativeZoom,
        bounds: insetBounds(mapBounds(map.projection, part)),
      }])),
      // By id, so marking one found changes that one (feature state) instead of sending
      // thousands of pins to be tiled again.
      pins: marks({ promoteId: 'id' }),
      'selected-pin': marks(),
      track: marks(),
      trail: marks(),
      biomes: marks(),
      markers: marks(),
      creatures: marks(),
      pings: marks(),
      ...(names !== null && { [AREA_NAMES]: empty }),
      ...(interiors && { [AREA_FOG]: empty }),
      ...(caves && {
        caves: {
          type: 'raster',
          tiles: [tileUrl(game, map, caves)],
          tileSize: tileSize(caves.tileSize),
          minzoom: caves.minNativeZoom,
          maxzoom: caves.maxNativeZoom,
          bounds: insetBounds(mapBounds(map.projection)),
        },
      }),
    },
    layers: withMarksHidden(withTwins([
      { id: 'background', type: 'background', paint: { 'background-color': map.background, 'background-opacity-transition': { duration: 0, delay: 0 } } },
      { id: BASE, type: 'raster', source: BASE, paint: picture },
      ...parts.map((_, i) => ({ id: partLayer(i), type: 'raster' as const, source: partLayer(i), paint: picture })),
      // Cave layouts, shown only while viewing the underground layer.
      ...(caves
        ? [
            {
              id: CAVES_LAYER,
              type: 'raster' as const,
              source: 'caves',
              layout: { visibility: 'none' as const },
              paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' as const },
            },
          ]
        : []),
      // Biomes over the terrain, under everything else: a light tint and a border.
      {
        id: 'biome-fill',
        type: 'fill',
        source: 'biomes',
        filter: ['==', ['get', 'kind'], 'area'],
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': BIOME_TINT },
      },
      {
        id: 'biome-line',
        type: 'line',
        source: 'biomes',
        filter: ['==', ['get', 'kind'], 'area'],
        layout: { 'line-join': 'round' },
        paint: { 'line-color': 'rgba(20,16,28,0.75)', 'line-width': ['interpolate', ['linear'], ['zoom'], z(0), 1, z(4), 2.2], 'line-dasharray': [3, 1.5] },
      },
      // Where the fog's own layer goes too, once it has a picture.
      ...(interiors
        ? [{ id: AREA_FOG, type: 'fill' as const, source: AREA_FOG, layout: { visibility: 'none' as const }, paint: { 'fill-color': CLOUD_BACKGROUND, 'fill-opacity': FOG_SHADE } }]
        : []),
      {
        id: 'trail-line',
        type: 'line',
        source: 'trail',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#9ad0ff', 'line-width': 2.5, 'line-opacity': 0.7 },
      },
      // The route: white with a dark edge around its colour, so it stands out on any ground.
      ...ROUTE_EDGES.map(({ id, color, width }) => ({
        id,
        type: 'line' as const,
        source: 'track',
        filter: IS_ROUTE,
        layout: { 'line-cap': 'round' as const, 'line-join': 'round' as const },
        paint: { 'line-color': color, 'line-width': width },
      })),
      {
        id: 'track-line',
        type: 'line',
        source: 'track',
        filter: IS_ROUTE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        // Colored by how each stretch is travelled (`MOVE_COLORS`).
        paint: { 'line-color': ['coalesce', ['get', 'color'], ROUTE_COLOR], 'line-width': 3 },
      },
      {
        // The rest of the way where there's no walking route: a straight, dotted line.
        id: 'track-rest',
        type: 'line',
        source: 'track',
        filter: ['==', ['get', 'walkable'], false],
        layout: { 'line-cap': 'round' },
        paint: { 'line-color': ROUTE_COLOR, 'line-width': 3, 'line-dasharray': [0.1, 2.2] },
      },
      {
        // Biome names. Above the lines: 3D terrain is drawn once for every run of imagery,
        // fills and lines, and a name between them makes it two. Fog moves it on the flat map
        // (see `placeBiomeNames`).
        id: BIOME_LABEL_LAYER,
        type: 'symbol',
        source: 'biomes',
        filter: BIOME_NAMES,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': FONT,
          'text-size': ['interpolate', ['linear'], ['zoom'], z(0), 11, z(3), 15],
          'text-letter-spacing': 0.12,
          'text-transform': 'uppercase',
          // A handful of names: always shown, and pins still place over them.
          'text-allow-overlap': true,
          'text-ignore-placement': true,
          'symbol-z-order': 'source',
        },
        paint: { 'text-color': 'rgba(255,248,230,0.92)', 'text-halo-color': 'rgba(20,16,28,0.85)', 'text-halo-width': 1.6 },
      },
      ...(names !== null
        ? [
            {
              // The regions' names, zoomed out: they fade as one region fills more of the map.
              id: AREA_NAMES,
              type: 'symbol' as const,
              source: AREA_NAMES,
              maxzoom: names,
              layout: {
                'text-field': ['get', 'name'] as ExpressionSpecification,
                'text-font': FONT,
                'text-size': 15,
                'text-max-width': 9,
                'text-letter-spacing': 0.12,
                'text-transform': 'uppercase' as const,
                // Pins and names place over each other: the names only say where on the map
                // a region is, and would otherwise give way to the pins in its middle.
                'text-allow-overlap': true,
                'text-ignore-placement': true,
              },
              paint: {
                'text-color': 'rgba(255,248,230,0.95)',
                'text-halo-color': 'rgba(20,16,28,0.85)',
                'text-halo-width': 1.8,
                'text-opacity': ['interpolate', ['linear'], ['zoom'], names - 0.6, 1, names, 0] as ExpressionSpecification,
              },
            },
          ]
        : []),
      {
        // At overview scale thousands of overlapping dots can hide the terrain.
        // Use a layer threshold so hidden dots are also absent from hit testing.
        id: 'pin-dots',
        type: 'circle',
        minzoom: mapZoom(map.projection, LABEL_ZOOM),
        source: 'pins',
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': dotRadius(map, DEFAULT_PIN_DISPLAY.size),
          'circle-stroke-color': 'rgba(0,0,0,0.6)',
          'circle-stroke-width': 1,
          'circle-opacity': ['*', ['case', IS_FOUND, 0.4, 1], ['case', ['get', 'otherLayer'], 0.4, 1]],
          'circle-stroke-opacity': ['*', ['case', IS_FOUND, 0.4, 1], ['case', ['get', 'otherLayer'], 0.4, 1]],
        },
      },
      {
        id: 'pins',
        type: 'symbol',
        source: 'pins',
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-size': pinIconSize(map, DEFAULT_PIN_DISPLAY.size),
          'icon-allow-overlap': !DEFAULT_PIN_DISPLAY.declutter,
          'icon-ignore-placement': !DEFAULT_PIN_DISPLAY.declutter,
          'icon-padding': ['interpolate', ['linear'], ['zoom'], mapZoom(map.projection, 0), 10, mapZoom(map.projection, 2), 5, mapZoom(map.projection, 4), 1],
          // Placed first (and so kept when badges collide): see `pinRanks`; pins on the
          // other layer last.
          'symbol-sort-key': ['+', ['get', 'rank'], ['case', ['get', 'otherLayer'], 1000, 0]],
          'symbol-z-order': 'source',
          'text-field': nameField(map, true, DEFAULT_PIN_DISPLAY.declutter),
          'text-font': FONT,
          'text-size': 13,
          'text-offset': [0, 1.5],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          // Pins on the other layer (underground vs. surface) stay visible but faded.
          'icon-opacity': ['*', ['case', IS_FOUND, 0.4, 1], ['case', ['get', 'otherLayer'], 0.4, 1]],
          'text-color': '#ffffff',
          'text-halo-color': LABEL_HALO,
          'text-halo-width': 1.6,
          'text-opacity': ['case', IS_COVERED, 0, IS_FOUND, 0.5, 1],
        },
      },
      {
        // Creatures around the player: colored dots, named when zoomed in.
        id: 'creatures',
        type: 'circle',
        source: 'creatures',
        filter: ['!', ['has', 'icon']],
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], z(0), 3, z(LABEL_ZOOM), 5],
          'circle-stroke-color': 'rgba(0,0,0,0.75)',
          'circle-stroke-width': 1.2,
        },
      },
      {
        // Those the map pack has a picture of, ringed in the color of their dot.
        id: 'creature-icons',
        type: 'symbol',
        source: 'creatures',
        filter: ['has', 'icon'],
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-size': badgeSize(map, DEFAULT_PIN_DISPLAY.size * CREATURE_SCALE),
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'symbol-z-order': 'source',
        },
      },
      {
        id: 'creature-labels',
        type: 'symbol',
        source: 'creatures',
        minzoom: z(LABEL_ZOOM),
        layout: {
          'text-field': ['get', 'name'],
          'text-font': FONT,
          'text-size': 11,
          'text-offset': ['case', ['has', 'icon'], ['literal', [0, 1.4]], ['literal', [0, 0.9]]],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: { 'text-color': ['get', 'color'], 'text-halo-color': 'rgba(0,0,0,0.8)', 'text-halo-width': 1.3 },
      },
      {
        // Spots players pinged (see lib/sync): rings that fade as the ping ages.
        id: 'pings',
        type: 'circle',
        source: 'pings',
        paint: {
          'circle-radius': 11,
          'circle-color': 'rgba(157, 78, 221, 0.25)',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2.5,
          'circle-opacity': ['get', 'fade'],
          'circle-stroke-opacity': ['get', 'fade'],
        },
      },
      {
        id: 'ping-labels',
        type: 'symbol',
        source: 'pings',
        layout: {
          'text-field': ['get', 'label'],
          'text-font': FONT,
          'text-size': 12,
          // The tracked target already has its name below the badge.
          'text-offset': [0, -2.6],
          'text-anchor': 'bottom',
          'text-allow-overlap': false,
        },
        paint: { 'text-color': '#ffffff', 'text-halo-color': LABEL_HALO, 'text-halo-width': 1.6, 'text-opacity': ['get', 'fade'] },
      },
      {
        // Live markers from the game's own GPS (placed locators, moved vehicles, …).
        id: 'markers',
        type: 'symbol',
        source: 'markers',
        filter: ['!', ['get', 'focus']],
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-size': badgeSize(map, DEFAULT_PIN_DISPLAY.size),
          // A waypoint's tip is its spot; everything else is centred on its own.
          'icon-anchor': ICON_ANCHOR,
          'icon-allow-overlap': false,
          'icon-ignore-placement': false,
          'text-field': nameField(map, true),
          'text-font': FONT,
          'text-size': 12,
          'text-offset': [0, 1.5],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: { 'text-color': '#ffffff', 'text-halo-color': LABEL_HALO, 'text-halo-width': 1.6 },
      },
      {
        // What's tracked, ringed (a spot picked on the map has no pin of its own).
        id: 'track-target',
        type: 'circle',
        source: 'track',
        filter: ['all', ['==', ['geometry-type'], 'Point'], ['!', ['get', 'pin']]],
        paint: { 'circle-radius': 13.5, 'circle-color': 'rgba(227,15,118,0.2)', 'circle-stroke-color': ROUTE_COLOR, 'circle-stroke-width': 3 },
      },
      ...focusLayers(map, 'focus-markers'),
      ...focusLayers(map, 'selected-pin'),
    ])),
  }
}

/** The open pin's ring and name, until the game's own accent is known (see `paintFocus`). */
const OPEN = '#ffffff'
/** Tracked in the route's colour, an objective in the game's, and open in `open`. */
const focusColor = (tracked: string, open: string): ExpressionSpecification => ['case', ['get', 'tracked'], tracked, ['boolean', ['get', 'objective'], false], '#78f2e1', open]

/** Rings and names open pins, and markers in focus, in `open`: white, or a game's accent. */
export function paintFocus(ml: Pick<MlMap, 'setPaintProperty'>, open: string) {
  for (const id of ['selected-pin', 'focus-markers']) {
    const ring = focusColor(ROUTE_COLOR, open)
    ml.setPaintProperty(id + '-ring', 'circle-color', ring)
    ml.setPaintProperty(id + '-ring', 'circle-stroke-color', ring)
    ml.setPaintProperty(twinId(id + '-ring'), 'icon-color', ring)
    ml.setPaintProperty(id, 'text-color', focusColor('#ffffff', open))
  }
}

// Keep objectives, selections and tracked pins above the dense map. Highlighting
// depends on the target, not the order the game sends its actors or the pin's rank.
function focusLayers(map: GameMap, id: 'focus-markers' | 'selected-pin'): StyleSpecification['layers'] {
  const live = id === 'focus-markers'
  const source = live ? 'markers' : 'selected-pin'
  const onlyFocus = live ? { filter: ['==', ['get', 'focus'], true] as ExpressionSpecification } : {}
  const accent = (tracked: string) => focusColor(tracked, OPEN)
  return [
    {
      id: id + '-ring',
      type: 'circle',
      source,
      ...onlyFocus,
      paint: {
        'circle-radius': focusScale(map, DEFAULT_PIN_DISPLAY, true),
        'circle-color': accent(ROUTE_COLOR),
        'circle-opacity': 0.2,
        'circle-stroke-color': accent(ROUTE_COLOR),
        'circle-stroke-width': 3,
      },
    },
    {
      id,
      type: 'symbol',
      source,
      ...onlyFocus,
      layout: {
        'icon-image': ['get', 'icon'],
        'icon-size': focusScale(map, DEFAULT_PIN_DISPLAY),
        'icon-anchor': ICON_ANCHOR,
        'icon-allow-overlap': true,
        'icon-ignore-placement': false,
        'text-field': ['get', 'name'],
        'text-font': FONT,
        'text-size': 13,
        'text-offset': [0, 2],
        'text-anchor': 'top',
        'text-optional': true,
        'text-allow-overlap': false,
        'symbol-sort-key': ['case', ['get', 'tracked'], 2, 1],
      },
      paint: { 'text-color': accent('#ffffff'), 'text-halo-color': LABEL_HALO, 'text-halo-width': 2 },
    },
  ]
}

/** Shrinks bounds slightly so MapLibre doesn't request neighbor tiles that only touch the edge. */
export function insetBounds([w, s, e, n]: [number, number, number, number]): [number, number, number, number] {
  const dx = (e - w) * 1e-4
  const dy = (n - s) * 1e-4
  return [w + dx, s + dy, e - dx, n - dy]
}
