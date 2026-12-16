// A map pack's biome outlines (`biomes.json`, written by the map generator): each biome's
// smoothed outline in world units and a spot for its name, as GeoJSON for the map's biome
// layer (a light tint, the borders and the names).

import { t } from '../i18n'
import type { FeatureCollection, Geometry } from 'geojson'
import { gameAssetUrl } from './map3d'
import { toLngLat, type Projection } from './projection'
import type { Vec3 } from './protocol'

export interface BiomeOutlines {
  version: number
  /** World units per cell of the grid the outlines were traced on. */
  cell: number
  /** By biome id: polygons (rings of [east, north], the outer ring first) and a label spot. */
  biomes: Record<string, { name: string; polygons: number[][][][]; label: [number, number] }>
}

/** Shown when a game names no colour for a biome. */
const FALLBACK_COLOR = '#c8b88a'

const loaded = new Map<string, Promise<BiomeOutlines | null>>()

/** A game's biome outlines, or null if its map pack has none. Fetched once for both maps. */
export function loadBiomeOutlines(gameId: string): Promise<BiomeOutlines | null> {
  let outlines = loaded.get(gameId)
  if (!outlines) {
    outlines = fetchOutlines(gameId)
    loaded.set(gameId, outlines)
    outlines.catch(() => loaded.delete(gameId))
  }
  return outlines
}

async function fetchOutlines(gameId: string): Promise<BiomeOutlines | null> {
  const res = await fetch(gameAssetUrl(gameId, 'biomes.json'))
  if (!res.ok) return null
  const outlines = (await res.json()) as BiomeOutlines
  return outlines.version === 1 && outlines.biomes ? outlines : null
}

function lngLat(p: Projection, east: number, north: number): [number, number] {
  const at: Vec3 = { x: 0, y: 0, z: 0 }
  at[p.east] = east
  at[p.north] = north
  const ll = toLngLat(p, at)
  return [ll.lng, ll.lat]
}

/** The biomes' colours over the map's square, north up: what the map's tint is, for the 3D models. */
export function biomePicture(outlines: BiomeOutlines, p: Projection, colors: Map<number, string>, side: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = side
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  ctx.scale(side / (p.maxEast - p.minEast), -side / (p.maxNorth - p.minNorth))
  ctx.translate(-p.minEast, -p.maxNorth)
  for (const [id, { polygons }] of Object.entries(outlines.biomes)) {
    ctx.fillStyle = colors.get(Number(id)) ?? FALLBACK_COLOR
    ctx.beginPath()
    for (const ring of polygons.flat()) {
      ring.forEach(([east, north], i) => (i ? ctx.lineTo(east, north) : ctx.moveTo(east, north)))
      ctx.closePath()
    }
    ctx.fill('evenodd')
  }
  return canvas
}

type BiomeFeatures = FeatureCollection<Geometry, { id: string; name: string; color: string; kind: 'area' | 'label' }>

/** The outlines as map features: a polygon per biome piece, and a point per name. */
export function biomeFeatures(outlines: BiomeOutlines, p: Projection, colors: Map<number, string>): BiomeFeatures {
  const features: BiomeFeatures['features'] = []
  for (const [id, biome] of Object.entries(outlines.biomes)) {
    const color = colors.get(Number(id)) ?? FALLBACK_COLOR
    const properties = { id, name: t(biome.name), color }
    features.push({
      type: 'Feature',
      geometry: { type: 'MultiPolygon', coordinates: biome.polygons.map((rings) => rings.map((ring) => ring.map(([e, n]) => lngLat(p, e, n)))) },
      properties: { ...properties, kind: 'area' },
    })
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: lngLat(p, biome.label[0], biome.label[1]) }, properties: { ...properties, kind: 'label' } })
  }
  return { type: 'FeatureCollection', features }
}
