// MapLibre style for a game map: raster base, track line, and pin symbols.

import type { ExpressionSpecification, Map as MlMap, StyleSpecification } from 'maplibre-gl'
import { tileUrl, type GameDefinition, type GameMap, type Pin } from '../lib/game'
import { mapBounds, mapZoom } from '../lib/projection'

/** Style layer with the underground imagery (see `GameMap.layerTiles`). */
export const CAVES_LAYER = 'caves'
/** Style layer with the fog of war, added with its first picture. */
export const FOG_LAYER = 'fog'
const BIOME_LABEL_LAYER = 'biome-label'

/** Shows or hides the fog. While it's shown, the names of biomes are under it too. */
export function showFog(ml: Pick<MlMap, 'setLayoutProperty' | 'moveLayer'>, shown: boolean) {
  ml.setLayoutProperty(FOG_LAYER, 'visibility', shown ? 'visible' : 'none')
  ml.moveLayer(BIOME_LABEL_LAYER, shown ? FOG_LAYER : 'pin-dots')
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

/** How pins are drawn; user settings (see `Settings.pinSize` / `declutter`). */
export interface PinDisplay {
  /** Multiplies the zoom-based badge size (1 = default). */
  size: number
  /** Overlapping badges give way to more important pins, which leave a dot behind. */
  declutter: boolean
  focusSize: number
  labels: boolean
}

export const DEFAULT_PIN_DISPLAY: PinDisplay = { size: 1, declutter: true, focusSize: 1.35, labels: true }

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

/** `icon-size` for pins (and live markers) at the given user size. */
function pinIconSize(map: GameMap, size: number): ExpressionSpecification {
  const stops = BADGE_SCALE.flatMap(([zoom, scale]) => {
    const base = scale * size
    return [mapZoom(map.projection, zoom), base]
  })
  return ['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification
}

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

/** Whether a pin is found, as its feature state says (see `markFoundPins`). */
const IS_FOUND: ExpressionSpecification = ['boolean', ['feature-state', 'found'], false]

/**
 * Sets which pins are drawn as found. `marked`: the ones that are, kept up to date here, so
 * only those that changed are touched.
 */
export function markFoundPins(ml: Pick<MlMap, 'setFeatureState' | 'removeFeatureState'>, marked: Set<string>, found: ReadonlySet<string>) {
  for (const id of marked) {
    if (found.has(id)) continue
    ml.removeFeatureState({ source: 'pins', id }, 'found')
    marked.delete(id)
  }
  for (const id of found) {
    if (marked.has(id)) continue
    ml.setFeatureState({ source: 'pins', id }, { found: true })
    marked.add(id)
  }
}

/** Applies the user's pin size and declutter settings to a loaded map. */
export function applyPinDisplay(ml: MlMap, map: GameMap, display: PinDisplay) {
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
    ml.setPaintProperty(layer + '-ring', 'circle-radius', focusScale(map, display, true))
  }
  ml.setPaintProperty('track-target', 'circle-radius', 10 * display.size * display.focusSize)
  ml.setLayoutProperty('markers', 'icon-size', pinIconSize(map, display.size))
  ml.setLayoutProperty('pin-dots', 'visibility', display.declutter ? 'visible' : 'none')
  ml.setPaintProperty('pin-dots', 'circle-radius', dotRadius(map, display.size))
}

/**
 * `baseTiles` is where the map's own
 * imagery comes from, for games whose worlds each have theirs.
 */
export function buildStyle(game: GameDefinition, map: GameMap, baseTiles = tileUrl(game, map)): StyleSpecification {
  const z = (relative: number) => mapZoom(map.projection, relative)
  const caves = map.layerTiles?.caves
  return {
    version: 8,
    sources: {
      base: {
        type: 'raster',
        tiles: [baseTiles],
        tileSize: map.tiles.tileSize,
        minzoom: map.tiles.minNativeZoom,
        maxzoom: map.tiles.maxNativeZoom,
        bounds: insetBounds(mapBounds(map.projection)),
      },
      // By id, so marking one found changes that one (feature state) instead of sending
      // thousands of pins to be tiled again.
      pins: { type: 'geojson', promoteId: 'id', data: { type: 'FeatureCollection', features: [] } },
      'selected-pin': { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      track: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      trail: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      biomes: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      markers: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      creatures: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      pings: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      ...(caves && {
        caves: {
          type: 'raster',
          tiles: [tileUrl(game, map, caves)],
          tileSize: caves.tileSize,
          minzoom: caves.minNativeZoom,
          maxzoom: caves.maxNativeZoom,
          bounds: insetBounds(mapBounds(map.projection)),
        },
      }),
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': map.background } },
      { id: 'base', type: 'raster', source: 'base', paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' } },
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
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.2 },
      },
      {
        id: 'biome-line',
        type: 'line',
        source: 'biomes',
        filter: ['==', ['get', 'kind'], 'area'],
        layout: { 'line-join': 'round' },
        paint: { 'line-color': 'rgba(20,16,28,0.75)', 'line-width': ['interpolate', ['linear'], ['zoom'], z(0), 1, z(4), 2.2], 'line-dasharray': [3, 1.5] },
      },
      {
        id: 'trail-line',
        type: 'line',
        source: 'trail',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#7dd3fc', 'line-width': 2, 'line-opacity': 0.55 },
      },
      {
        id: 'track-line',
        type: 'line',
        source: 'track',
        filter: ['==', ['get', 'walkable'], true],
        // Colored by how each stretch is travelled (`MOVE_COLORS`).
        paint: { 'line-color': ['coalesce', ['get', 'color'], '#ffe08a'], 'line-width': 2.5, 'line-dasharray': [2, 1.5], 'line-opacity': 0.9 },
      },
      {
        // The rest of the way where there's no walking route: a straight, faint line.
        id: 'track-rest',
        type: 'line',
        source: 'track',
        filter: ['==', ['get', 'walkable'], false],
        layout: { 'line-cap': 'round' },
        paint: { 'line-color': '#ffe08a', 'line-width': 2, 'line-dasharray': [0.1, 2.2], 'line-opacity': 0.55 },
      },
      {
        // Biome names. Above the lines: 3D terrain is drawn once for every run of imagery,
        // fills and lines, and a name between them makes it two. Fog moves it (see `showFog`).
        id: BIOME_LABEL_LAYER,
        type: 'symbol',
        source: 'biomes',
        filter: ['==', ['get', 'kind'], 'label'],
        layout: {
          'text-field': ['get', 'name'],
          'text-font': FONT,
          'text-size': ['interpolate', ['linear'], ['zoom'], z(0), 11, z(3), 15],
          'text-letter-spacing': 0.12,
          'text-transform': 'uppercase',
          // A handful of names: always shown, and pins still place over them.
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: { 'text-color': 'rgba(255,248,230,0.92)', 'text-halo-color': 'rgba(20,16,28,0.85)', 'text-halo-width': 1.6 },
      },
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
          // Placed first (and so kept when badges collide): by category order (game.json
          // lists the important ones first); pins on the other layer last.
          'symbol-sort-key': ['+', ['get', 'rank'], ['case', ['get', 'otherLayer'], 1000, 0]],
          'symbol-z-order': 'source',
          'text-field': nameField(map, true, DEFAULT_PIN_DISPLAY.declutter),
          'text-font': FONT,
          'text-size': 12,
          'text-offset': [0, 1.5],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          // Pins on the other layer (underground vs. surface) stay visible but faded.
          'icon-opacity': ['*', ['case', IS_FOUND, 0.4, 1], ['case', ['get', 'otherLayer'], 0.4, 1]],
          'text-color': '#ffffff',
          'text-halo-color': 'rgba(0,0,0,0.75)',
          'text-halo-width': 1.4,
          'text-opacity': ['case', IS_FOUND, 0.5, 1],
        },
      },
      {
        // Creatures around the player: colored dots, named when zoomed in.
        id: 'creatures',
        type: 'circle',
        source: 'creatures',
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], z(0), 3, z(LABEL_ZOOM), 5],
          'circle-stroke-color': 'rgba(0,0,0,0.75)',
          'circle-stroke-width': 1.2,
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
          'text-offset': [0, 0.9],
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
        paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,0.8)', 'text-halo-width': 1.4, 'text-opacity': ['get', 'fade'] },
      },
      {
        // Live markers from the game's own GPS (placed locators, moved vehicles, …).
        id: 'markers',
        type: 'symbol',
        source: 'markers',
        filter: ['!', ['get', 'focus']],
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-size': pinIconSize(map, DEFAULT_PIN_DISPLAY.size),
          'icon-allow-overlap': false,
          'icon-ignore-placement': false,
          'text-field': nameField(map, true),
          'text-font': FONT,
          'text-size': 12,
          'text-offset': [0, 1.5],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,0.75)', 'text-halo-width': 1.4 },
      },
      {
        // What's tracked, ringed (a spot picked on the map has no pin of its own).
        id: 'track-target',
        type: 'circle',
        source: 'track',
        filter: ['all', ['==', ['geometry-type'], 'Point'], ['!', ['get', 'pin']]],
        paint: { 'circle-radius': 13.5, 'circle-color': 'rgba(255,224,138,0.18)', 'circle-stroke-color': '#ffe08a', 'circle-stroke-width': 2 },
      },
      ...focusLayers(map, 'focus-markers'),
      ...focusLayers(map, 'selected-pin'),
    ],
  }
}

// Keep objectives, selections and tracked pins above the dense map. Highlighting
// depends on the target, not the order the game sends its actors or the pin's rank.
function focusLayers(map: GameMap, id: 'focus-markers' | 'selected-pin'): StyleSpecification['layers'] {
  const live = id === 'focus-markers'
  const source = live ? 'markers' : 'selected-pin'
  const onlyFocus = live ? { filter: ['==', ['get', 'focus'], true] as ExpressionSpecification } : {}
  const accent: ExpressionSpecification = ['case', ['get', 'tracked'], '#ffda76', ['boolean', ['get', 'objective'], false], '#78f2e1', '#ffffff']
  return [
    {
      id: id + '-ring',
      type: 'circle',
      source,
      ...onlyFocus,
      paint: {
        'circle-radius': focusScale(map, DEFAULT_PIN_DISPLAY, true),
        'circle-color': accent,
        'circle-opacity': 0.15,
        'circle-stroke-color': accent,
        'circle-stroke-width': 2,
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
      paint: { 'text-color': accent, 'text-halo-color': '#10161f', 'text-halo-width': 2 },
    },
  ]
}

/** Shrinks bounds slightly so MapLibre doesn't request neighbor tiles that only touch the edge. */
export function insetBounds([w, s, e, n]: [number, number, number, number]): [number, number, number, number] {
  const dx = (e - w) * 1e-4
  const dy = (n - s) * 1e-4
  return [w + dx, s + dy, e - dx, n - dy]
}
