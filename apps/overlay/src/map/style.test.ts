import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec'
import { describe, expect, it } from 'vitest'
import type { GameDefinition, Pin } from '../lib/game'
import { buildStyle, FOG_LAYER, LABEL_ZOOM, pinLabelZoom, showFog } from './style'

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

describe('buildStyle', () => {
  it('produces a style MapLibre accepts', () => {
    const errors = validateStyleMin(buildStyle(game, game.maps[0]))
    expect(errors.map((e) => e.message)).toEqual([])
  })

  it('keeps what is draped over the 3D terrain in one run, and biome names under the fog', () => {
    const { layers } = buildStyle(game, game.maps[0])
    const draped = layers.map((l) => ['background', 'raster', 'fill', 'line'].includes(l.type))
    expect(draped.lastIndexOf(true)).toBe(draped.indexOf(false) - 1)

    const order = layers.map((l) => l.id)
    const move = (id: string, before?: string) => {
      order.splice(order.indexOf(id), 1)
      order.splice(order.indexOf(before!), 0, id)
    }
    const plain = [...order]
    const ml = { setLayoutProperty: () => ml, moveLayer: (id: string, before?: string) => (move(id, before), ml) } as unknown as Parameters<typeof showFog>[0]
    order.splice(order.indexOf('trail-line'), 0, FOG_LAYER)
    showFog(ml, true)
    expect(order.indexOf('biome-label')).toBe(order.indexOf(FOG_LAYER) - 1)
    showFog(ml, false)
    expect(order.filter((id) => id !== FOG_LAYER)).toEqual(plain)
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
