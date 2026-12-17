import { createExpression, createVisibilityExpression, featureFilter, validateStyleMin, type FilterSpecification, type VisibilitySpecification } from '@maplibre/maplibre-gl-style-spec'
import { describe, expect, it } from 'vitest'
import type { GameDefinition, Pin } from '../lib/game'
import {
  applyPinDisplay,
  buildStyle,
  DEFAULT_PIN_DISPLAY,
  DISC,
  FOG_LAYER,
  LABEL_ZOOM,
  nameBiomes,
  pinLabelZoom,
  placeBiomeNames,
  raiseMarks,
  rasterTileSize,
  RING,
  setMarks,
  shapeImage,
  twinId,
  type PinDisplay,
} from './style'

const game: GameDefinition = {
  id: 'test',
  name: 'Test',
  process: 'test.exe',
  unitsPerMeter: 1,
  defaultHotkeys: [],
  categories: [],
  maps: [
    {
      id: 'surface',
      name: 'Surface',
      layers: ['surface', 'caves'],
      background: '#2e5c80',
      tiles: { url: 'tiles/{z}/{x}/{y}.webp', tileSize: 256, minNativeZoom: 2, maxNativeZoom: 7, maxZoom: 10 },
      projection: { east: 'x', north: 'z', up: 'y', minEast: -2000, maxEast: 2000, minNorth: -2000, maxNorth: 2000, tileZoom: 2, tileX: 1, tileY: 1 },
    },
  ],
}

/** What a layer's `visibility` comes to when the map's global state is this. */
const isShown = (visibility: VisibilitySpecification | undefined, state: Record<string, unknown>) =>
  createVisibilityExpression(visibility ?? 'visible', 'visibility', state).evaluate() === 'visible'

describe('repeated names', () => {
  const item = (x: number, name = 'Raw Science'): Pin => ({
    id: String(x), name, category: 'science', layer: 'surface', position: { x, y: 0, z: 1 },
  })
  it('keeps distinct nearby names and spaces repetitions until close zoom', () => {
    const zoom = pinLabelZoom(game.maps[0])
    expect(zoom(item(1))).toBe(LABEL_ZOOM)
    expect(zoom(item(1, 'Milk Nugget'))).toBe(LABEL_ZOOM)
    expect(zoom(item(800))).toBe(LABEL_ZOOM)
    const near = zoom(item(100))
    expect(near).toBeGreaterThan(LABEL_ZOOM)
    expect(zoom(item(3))).toBeGreaterThan(near)
    expect(zoom({ ...item(3), custom: true })).toBe(LABEL_ZOOM)
    expect(zoom({ ...item(3), category: 'friends' })).toBe(LABEL_ZOOM)
    expect(zoom({ ...item(3), layer: 'caves' })).toBe(LABEL_ZOOM)
  })
})

describe('rasterTileSize', () => {
  it('enlarges a map picture by at most a fifth, on any screen', () => {
    for (const ratio of [1, 1.25, 1.5, 2]) {
      // MapLibre uses the level nearest to the zoom, counted for tiles of this size.
      const steps = Array.from({ length: 100 }, (_, i) => 5 + i / 100)
      const enlarged = steps.map((zoom) => {
        const level = Math.round(zoom + Math.log2(512 / rasterTileSize(256, ratio)))
        return (2 ** (zoom - level) * 512 * ratio) / 256
      })
      expect(Math.max(...enlarged)).toBeLessThan(1.2)
      expect(Math.min(...enlarged)).toBeGreaterThan(0.55)
    }
  })

  it('never asks for more than twice the pixels, however the screen is scaled', () => {
    expect(rasterTileSize(256, 4)).toBe(rasterTileSize(256, 2))
    expect(rasterTileSize(256, 0.5)).toBe(rasterTileSize(256, 1))
  })
})

describe('buildStyle', () => {
  it('gives the mini-map the pictures at their own size', () => {
    const size = (variant: 'full' | 'mini') => (buildStyle(game, game.maps[0], undefined, variant).sources.base as { tileSize: number }).tileSize
    expect(size('mini')).toBe(256)
    expect(size('full')).toBe(rasterTileSize(256))
  })

  it('produces a style MapLibre accepts', () => {
    const errors = validateStyleMin(buildStyle(game, game.maps[0]))
    expect(errors.map((e) => e.message)).toEqual([])
  })

  it('keeps what is draped over the 3D terrain in one run, and biome names under the fog of the flat map', () => {
    const { layers } = buildStyle(game, game.maps[0])
    const draped = layers.map((l) => ['background', 'raster', 'fill', 'line'].includes(l.type))
    expect(draped.lastIndexOf(true)).toBe(draped.indexOf(false) - 1)

    const order = layers.map((l) => l.id)
    const move = (id: string, before?: string) => {
      order.splice(order.indexOf(id), 1)
      order.splice(order.indexOf(before!), 0, id)
    }
    const plain = [...order]
    const ml = { moveLayer: (id: string, before?: string) => (move(id, before), ml) } as unknown as Parameters<typeof placeBiomeNames>[0]
    order.splice(order.indexOf('trail-line'), 0, FOG_LAYER)
    placeBiomeNames(ml, true)
    expect(order.indexOf('biome-label')).toBe(order.indexOf(FOG_LAYER) - 1)
    placeBiomeNames(ml, false)
    expect(order.filter((id) => id !== FOG_LAYER)).toEqual(plain)
  })

  it('names all biomes, or only some', () => {
    const names = (ids: string[] | null) => {
      const set: { filter?: FilterSpecification } = {}
      nameBiomes({ setFilter: (_: string, filter: FilterSpecification) => (set.filter = filter) } as unknown as Parameters<typeof nameBiomes>[0], ids)
      const { filter } = featureFilter(set.filter!, 'filter')
      return ['swamp', 'reef'].filter((id) => filter({ zoom: 5 }, { type: 1, properties: { kind: 'label', id } }))
    }
    expect(names(null)).toEqual(['swamp', 'reef'])
    expect(names(['reef'])).toEqual(['reef'])
    expect(names([])).toEqual([])
  })
})

/** What a size comes to at zoom 4, for a feature drawn at `scale`, or any. */
const sizeOf = (value: unknown, scale?: number) => {
  const size = createExpression(value, 'size')
  if (size.result !== 'success') throw new Error(JSON.stringify(size.value))
  return size.value.evaluate({ zoom: 4 }, { type: 'Point', properties: { scale } }) as number
}

describe('badge sizes', () => {
  it('are each pin’s own, and the same for everything else', () => {
    const size = (id: string) => buildStyle(game, game.maps[0]).layers.find((l) => l.id === id)!.layout as Record<string, unknown>
    expect(sizeOf(size('pins')['icon-size'], 1.2)).toBeCloseTo(sizeOf(size('pins')['icon-size'], 1) * 1.2)
    expect(sizeOf(size('markers')['icon-size'])).toBeCloseTo(sizeOf(size('pins')['icon-size'], 1))
    // One that has to be worked out per feature is, for thousands of them.
    const perFeature = buildStyle(game, game.maps[0]).layers.filter((l) => JSON.stringify([(l.layout as Record<string, unknown>)?.['icon-size'], (l.paint as Record<string, unknown>)?.['circle-radius']]).includes('"get"'))
    expect(perFeature.map((l) => l.id)).toEqual(['pins'])
  })
})

describe('layers of marks', () => {
  it('are hidden until there is something in them', () => {
    const { layers } = buildStyle(game, game.maps[0])
    const state: Record<string, unknown> = {}
    const ml = { getSource: () => undefined, setGlobalStateProperty: (name: string, value: unknown) => (state[name] = value) } as unknown as Parameters<typeof setMarks>[0]
    const shown = () => layers.filter((l) => 'source' in l && l.source === 'track' && isShown(l.layout?.visibility, state)).map((l) => l.id)
    expect(shown()).toEqual([])
    setMarks(ml, 'track', [{ type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} }])
    expect(shown()).toEqual(['track-edge', 'track-rim', 'track-line', 'track-rest', 'track-target'])
    setMarks(ml, 'track', [])
    expect(shown()).toEqual([])
  })
})

describe('marks at their own height, for the 3D view', () => {
  const style = buildStyle(game, game.maps[0])
  const layer = (id: string) => style.layers.find((l) => l.id === id)!

  it('has a symbol in wait for every circle, drawn right over it and as large', () => {
    const circles = style.layers.filter((l) => l.type === 'circle')
    expect(circles.length).toBeGreaterThan(0)
    for (const circle of circles) {
      const twin = style.layers[style.layers.indexOf(circle) + 1]
      expect(twin).toMatchObject({ id: twinId(circle.id), type: 'symbol', source: circle.source, layout: { visibility: 'none' } })
      expect(twin.minzoom).toBe(circle.minzoom)
      expect('filter' in twin ? twin.filter : undefined).toEqual(circle.filter)
    }
    const ring = layer('pings-raised') as { layout: Record<string, unknown>; paint: Record<string, unknown> }
    expect(ring.layout['icon-size']).toBeCloseTo(11 / 24)
    expect(ring.paint['icon-color']).toBe('#ffffff')
    const circle = layer('pin-dots') as { paint: Record<string, unknown> }
    const dots = layer('pin-dots-raised') as { layout: Record<string, unknown> }
    expect(sizeOf(circle.paint['circle-radius'])).toBeCloseTo(1.5)
    expect(sizeOf(dots.layout['icon-size'])).toBeCloseTo(1.5 / 12)
  })

  it('swaps circles for symbols, and leaves out the dots when nothing is hidden', () => {
    const visibility = (display: Partial<PinDisplay>) => {
      const seen: Record<string, boolean> = {}
      const images: string[] = []
      const ml = {
        setPaintProperty: () => ml,
        setLayoutProperty: (id: string, name: string, value: VisibilitySpecification) => {
          if (name === 'visibility') seen[id] = isShown(value, { pins: true, pings: true })
        },
        hasImage: () => false,
        addImage: (id: string) => images.push(id),
      }
      applyPinDisplay(ml as unknown as Parameters<typeof applyPinDisplay>[0], game.maps[0], { ...DEFAULT_PIN_DISPLAY, ...display })
      return { seen, images }
    }
    expect(visibility({}).seen).toMatchObject({ 'pin-dots': true, 'pin-dots-raised': false, pings: true, 'pings-raised': false, creatures: false })
    expect(visibility({}).images).toEqual([])
    const raised = visibility({ raised: true, declutter: false })
    expect(raised.seen).toMatchObject({ 'pin-dots': false, 'pin-dots-raised': false, pings: false, 'pings-raised': true, 'creatures-raised': false })
    expect(raised.images).toEqual([DISC, RING])
  })

  it('raises every mark but the names of biomes', () => {
    const set = new Map<string, unknown>()
    const ml = { getLayersOrder: () => style.layers.map((l) => l.id), getLayer: layer, setLayoutProperty: (id: string, _: string, value: unknown) => set.set(id, value) }
    raiseMarks(ml as unknown as Parameters<typeof raiseMarks>[0], 12)
    expect(set.get('pins')).toEqual(['*', ['coalesce', ['get', 'above'], 0], 12])
    expect(set.has('pin-dots')).toBe(false)
    expect(set.has('pin-dots-raised')).toBe(true)
    expect(set.has('biome-label')).toBe(false)
    raiseMarks(ml as unknown as Parameters<typeof raiseMarks>[0], null)
    expect(set.get('pins')).toBeUndefined()
  })

  it('draws a disc and a ring with their edge where the circle has it', () => {
    const at = (shape: typeof DISC | typeof RING, from: number) => {
      const { width, data } = shapeImage(shape)
      return data[(Math.floor(width / 2) * width + width / 2 + from) * 4 + 3] / 255
    }
    expect(at(DISC, 0)).toBe(1)
    expect(at(DISC, 11)).toBeGreaterThan(0.75)
    expect(at(DISC, 12)).toBeLessThan(0.75)
    expect(at(RING, 0)).toBe(0)
    expect(at(RING, 24)).toBeGreaterThan(0.75)
    expect(at(RING, 27)).toBeLessThan(0.75)
  })
})

describe('buildStyle with cave imagery', () => {
  it('adds a hidden cave raster layer that MapLibre accepts', () => {
    const map = { ...game.maps[0], layerTiles: { caves: { ...game.maps[0].tiles, url: 'tiles/caves/{z}/{x}/{y}.webp' } } }
    const style = buildStyle(game, map)
    expect(validateStyleMin(style).map((e) => e.message)).toEqual([])
    expect(style.layers.find((l) => l.id === 'caves')?.layout).toEqual({ visibility: 'none' })
  })
})
