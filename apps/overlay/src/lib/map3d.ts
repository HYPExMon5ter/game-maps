// A game's 3D map data (`games/<id>/3d/index.json`, written by tools/mapgen/mesh3d.py):
// terrain elevation tiles for tilting the surface map, and meshes (caves, bunkers) or models
// for the underground 3D view. Every part is optional; a map pack without it has no 3D. A
// generated world has its terrain only, made when it loaded (`3d/terrain.json` in its folder).

import { ASSET_BASE, worldMapBase } from './game'
import type { ObjectsInfo } from './objects3d'
import type { Projection } from './projection'
import type { Vec3 } from './protocol'

export interface TerrainInfo {
  /** Tile URL template: relative to the game folder in the file, whole once loaded. */
  url: string
  tileSize: number
  minNativeZoom: number
  maxNativeZoom: number
  minHeight: number
  maxHeight: number
}

/** A cave, bunker or burrow. */
export interface AreaInfo {
  id: string
  name: string
  /** World bounds (game axes). */
  min: [number, number, number]
  max: [number, number, number]
  /** The boxes it's made of, if that's known: a middle, then half its extent along each of the
   * box's own axes (12 numbers, game axes). Without them it fills its bounds. */
  rooms?: number[][]
  /** The height of the floor its way in leads onto, which the view looks at first. */
  floor?: number
  /** Its own models, loaded only while it's in view, where the underground has no models shared
   * by all its places. */
  objects?: ObjectsInfo
  /** Where its floor is, for a cave whose floor rises and falls: the cut follows it. */
  floors?: FloorsInfo
}

/** A grid of floor heights: the lowest floor in each square, or in one beside it. The file is
 * int16 little-endian decimetres, row 0 south, `NO_FLOOR` where there's none. */
export interface FloorsInfo {
  file: string
  /** Map units: where the grid starts, and a square's side. */
  west: number
  south: number
  cell: number
  columns: number
  rows: number
}

/** A grid of floor heights, loaded (NaN: no floor there). */
export interface Floors extends Omit<FloorsInfo, 'file'> {
  heights: Float32Array
}

const NO_FLOOR = -32768

export interface MeshInfo extends AreaInfo {
  /** Mesh file, relative to the game folder. */
  file: string
  triangles: number
  /** The area's water surfaces (same mesh format), if it has any. */
  water?: string
}

/** The bare ground that the map's models stand on (see `objects3d.ts`). */
export interface GroundInfo {
  terrain: TerrainInfo
  /** What's laid over it, in place of the map's own imagery (URL as `TerrainInfo`'s). */
  pictures: GroundPictures
  /** Laid over the pictures up close, past their closest zoom: the grain they're too coarse
   * for (The Long Dark's snow), white and black lightening and darkening the ground. One
   * picture a zoom (`{z}` in the URL) that all its tiles show; none where the view would draw
   * tiles further out than `minNativeZoom`. */
  detail?: GroundPictures
}

interface GroundPictures {
  url: string
  tileSize: number
  minNativeZoom: number
  maxNativeZoom: number
}

/** Water of one kind, seen from above. */
export interface WaterInfo {
  /** Its surfaces, at their real height and wherever they are on the map (mesh format, axes
   * east, up, north). They may run on under the ground around them. */
  file: string
  color: [number, number, number]
  /** How much of what's under it it hides, seen from straight above (0..1). */
  cover: number
}

/** What's under the ground of a map, with the game's own models: shared by all its places, or
 * each place's own (`AreaInfo.objects`). */
export interface UndergroundInfo {
  areas: AreaInfo[]
  objects?: ObjectsInfo
  water?: WaterInfo[]
  /** The places are beside the map's land rather than under it, each a spot of its own on the
   * map (The Long Dark's buildings, caves and mines): where the map shows one, 3D shows it, and
   * there's no ground over them. */
  apart?: boolean
  /** How far above the player's feet, or where the camera looks, everything is cut away by
   * itself (metres). Without it, `AUTO_CLIP_ABOVE`. */
  headroom?: number
}

export interface Map3D {
  /** The ground with everything on it, as high as a fall from the sky would end. */
  terrain?: TerrainInfo
  ground?: GroundInfo
  objects?: ObjectsInfo
  water?: WaterInfo[]
  /** The underground is one or the other: meshes of its own, or models. */
  meshes: MeshInfo[]
  underground?: UndergroundInfo
}

/** The places there are under the ground. */
export function undergroundAreas(map: Map3D): AreaInfo[] {
  return map.underground?.areas ?? map.meshes
}

const indexes = new Map<string, Promise<Record<string, Map3D>>>()
/** Generated worlds' 3D data, by folder. */
const worlds = new Map<string, Promise<Map3D | null>>()

export function gameAssetUrl(gameId: string, path: string): string {
  return `${ASSET_BASE}/games/${encodeURIComponent(gameId)}/${path}`
}

/** The 3D data of a game's map, or null when its map pack has none. `worldId`: the
 * generated world shown, whose 3D data is its own. */
export async function load3d(gameId: string, mapId: string, worldId: string | null): Promise<Map3D | null> {
  if (worldId !== null) {
    const base = worldMapBase(gameId, worldId)
    let world = worlds.get(base)
    if (!world) {
      world = loadWorld3d(base)
      worlds.set(base, world)
      // Asked again next time, unless there's none.
      world.catch(() => worlds.get(base) === world && worlds.delete(base))
    }
    return world.catch(() => null)
  }
  let index = indexes.get(gameId)
  if (!index) {
    const base = gameAssetUrl(gameId, '')
    index = fetch(`${base}3d/index.json`)
      .then((r) => (r.ok ? (r.json() as Promise<{ version: number; maps?: Record<string, Partial<Map3D>> }>) : null))
      .then((d) => {
        const out: Record<string, Map3D> = {}
        if (d?.version !== 1) return out
        for (const [id, m] of Object.entries(d.maps ?? {})) {
          const ground = m.ground && {
            terrain: withBase(base, m.ground.terrain),
            pictures: withBase(base, m.ground.pictures),
            detail: m.ground.detail && withBase(base, m.ground.detail),
          }
          out[id] = { terrain: m.terrain && withBase(base, m.terrain), ground, objects: m.objects, water: m.water, meshes: m.meshes ?? [], underground: m.underground }
        }
        return out
      })
      .catch(() => ({}))
    indexes.set(gameId, index)
  }
  const map = (await index)[mapId]
  return map && (map.terrain || map.meshes.length || map.underground) ? map : null
}

/** A generated world's terrain; null when it has none. Throws when that's not known. */
async function loadWorld3d(base: string): Promise<Map3D | null> {
  const r = await fetch(`${base}/3d/terrain.json`)
  if (r.status === 404) return null
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return { terrain: withBase(`${base}/`, (await r.json()) as TerrainInfo), meshes: [] }
}

/** Tiles whose URL is relative to `base` (ending in `/`), with a whole one. */
function withBase<T extends { url: string }>(base: string, tiles: T): T {
  return { ...tiles, url: base + tiles.url }
}

/** Forgets loaded indexes (a new map pack was installed). */
export function reset3d() {
  indexes.clear()
  worlds.clear()
}

/** Forgets a generated world's 3D data: its map was made again. */
export function forgetWorld3d(gameId: string, worldId: string) {
  worlds.delete(worldMapBase(gameId, worldId))
}

/** A decoded mesh file: positions quantized over `min`..`max`, as stored. */
export interface MeshData {
  /** 3 per vertex, 0..65535 across the bounds. */
  positions: Uint16Array
  /** Smooth unit normals, 2 per vertex (octahedral, -127..127), in the game's axes. */
  normals: Int8Array
  indices: Uint16Array | Uint32Array
  /** The surfaces' own colors, 3 per vertex (sRGB), when the mesh has them. */
  colors?: Uint8Array
  min: [number, number, number]
  max: [number, number, number]
}

const MAGIC = 0x4433_4d47 // "GM3D" little-endian
const VERSION = 2
const HEADER_BYTES = 40

/** Parses the `.bin` mesh format (see tools/mapgen/mesh3d.py). No copies are made. */
export function decodeMesh(buffer: ArrayBuffer): MeshData {
  const view = new DataView(buffer)
  if (buffer.byteLength < HEADER_BYTES || view.getUint32(0, true) !== MAGIC || view.getUint32(4, true) !== VERSION) {
    throw new Error(`not a GM3D v${VERSION} mesh`)
  }
  const vertices = view.getUint32(8, true)
  const triangles = view.getUint32(12, true)
  const f = (o: number) => view.getFloat32(o, true)
  const min: [number, number, number] = [f(16), f(20), f(24)]
  const max: [number, number, number] = [f(28), f(32), f(36)]
  const pad = (n: number) => Math.ceil(n / 4) * 4
  const normalOffset = HEADER_BYTES + pad(vertices * 6)
  const indexOffset = normalOffset + pad(vertices * 2)
  const Indices = vertices <= 65536 ? Uint16Array : Uint32Array
  const indexEnd = indexOffset + triangles * 3 * Indices.BYTES_PER_ELEMENT
  if (indexEnd > buffer.byteLength) throw new Error('truncated mesh')
  // Colors are optional, after the indices: files without them end there.
  const colorOffset = pad(indexEnd)
  const hasColors = vertices > 0 && colorOffset + vertices * 3 <= buffer.byteLength
  return {
    positions: new Uint16Array(buffer, HEADER_BYTES, vertices * 3),
    normals: new Int8Array(buffer, normalOffset, vertices * 2),
    indices: new Indices(buffer, indexOffset, triangles * 3),
    ...(hasColors && { colors: new Uint8Array(buffer, colorOffset, vertices * 3) }),
    min,
    max,
  }
}

export async function loadMesh(gameId: string, file: string, signal?: AbortSignal): Promise<MeshData> {
  const r = await fetch(gameAssetUrl(gameId, file), { signal })
  if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`)
  return decodeMesh(await r.arrayBuffer())
}

export function decodeFloors({ west, south, cell, columns, rows }: FloorsInfo, buffer: ArrayBuffer): Floors {
  const raw = new Int16Array(buffer, 0, columns * rows)
  const heights = new Float32Array(raw.length)
  for (let i = 0; i < raw.length; i++) heights[i] = raw[i] === NO_FLOOR ? NaN : raw[i] / 10
  return { west, south, cell, columns, rows, heights }
}

export async function loadFloors(gameId: string, info: FloorsInfo, signal?: AbortSignal): Promise<Floors> {
  const r = await fetch(gameAssetUrl(gameId, info.file), { signal })
  if (!r.ok) throw new Error(`${info.file}: HTTP ${r.status}`)
  return decodeFloors(info, await r.arrayBuffer())
}

/** The floor height at a place on the map (NaN: none known there). */
export function floorAt(floors: Floors, east: number, north: number): number {
  const x = Math.floor((east - floors.west) / floors.cell)
  const z = Math.floor((north - floors.south) / floors.cell)
  if (x < 0 || z < 0 || x >= floors.columns || z >= floors.rows) return NaN
  return floors.heights[z * floors.columns + x]
}

/** Whether a world position is inside an area (grown by `margin`). */
export function areaContains(a: AreaInfo, p: Vec3, margin = 4): boolean {
  const inside =
    p.x >= a.min[0] - margin &&
    p.x <= a.max[0] + margin &&
    p.y >= a.min[1] - margin &&
    p.y <= a.max[1] + margin &&
    p.z >= a.min[2] - margin &&
    p.z <= a.max[2] + margin
  return inside && (!a.rooms || a.rooms.some((room) => roomContains(room, p, margin)))
}

function roomContains(room: number[], p: Vec3, margin: number): boolean {
  return outsideRoom(room, p.x - room[0], p.y - room[1], p.z - room[2]) <= margin
}

/**
 * How far a spot, as seen from a room's middle, is outside of it. A room with no thickness
 * holds nothing (older packs rounded some thin ones flat).
 */
function outsideRoom(room: number[], x: number, y: number, z: number): number {
  let furthest = 0
  for (let i = 3; i < 12; i += 3) {
    const half = Math.hypot(room[i], room[i + 1], room[i + 2])
    if (half === 0) return Infinity
    furthest = Math.max(furthest, Math.abs(x * room[i] + y * room[i + 1] + z * room[i + 2]) / half - half)
  }
  return furthest
}

/** Areas by how far a position is outside of each (0: inside), nearest first, the smaller first
 * where that's about the same. `withHeight: false` compares only map positions. */
function byDistance<A extends AreaInfo>(areas: A[], p: Vec3, pr: Projection, withHeight: boolean): { area: A; gap: number }[] {
  const axis = { x: 0, y: 1, z: 2 } as const
  const e = axis[pr.east]
  const n = axis[pr.north]
  const u = axis[pr.up]
  const outside = (a: A, i: number, v: number) => Math.max(a.min[i] - v, 0, v - a.max[i])
  const toRoom = (room: number[]) => {
    const away = [p.x - room[0], p.y - room[1], p.z - room[2]]
    if (!withHeight) away[u] = 0
    return outsideRoom(room, away[0], away[1], away[2])
  }
  const toBounds = (a: A) => Math.hypot(outside(a, e, p[pr.east]), outside(a, n, p[pr.north]), withHeight ? outside(a, u, p[pr.up]) : 0)
  const ranked = areas.map((area) => ({
    area,
    gap: Math.max(0, area.rooms ? Math.min(...area.rooms.map(toRoom)) : toBounds(area)),
    size: (area.max[e] - area.min[e]) * (area.max[n] - area.min[n]),
  }))
  const slack = (gap: number) => Math.max(0, gap - CONTAIN_MARGIN)
  return ranked.sort((a, b) => slack(a.gap) - slack(b.gap) || a.size - b.size)
}

/**
 * The area a position is in, or else the nearest one. Where bounds overlap (a bunker
 * inside a big cave's box) the smaller one wins. `withHeight: false` compares only
 * map positions (a point picked on the 2D map has no height).
 */
export function areaAt<A extends AreaInfo>(areas: A[], p: Vec3, pr: Projection, withHeight = true): A | undefined {
  return byDistance(areas, p, pr, withHeight)[0]?.area
}

/** The area a spot of the map is in, at whatever height, if it's in one. */
export function areaOnMap<A extends AreaInfo>(areas: A[], p: Vec3, pr: Projection): A | undefined {
  return byDistance(areas, p, pr, false).find((a) => a.gap === 0)?.area
}

/** Slack around an area's bounds when finding the one a position is in (world units). */
const CONTAIN_MARGIN = 4

/** Equator circumference of MapLibre's Web Mercator world, in meters. */
const EARTH_CIRCUMFERENCE = 40_075_016.686

/**
 * Terrain exaggeration that shows the map's elevation at true scale. The map places
 * the whole world square on one Mercator tile, so a world unit spans far more than a
 * meter there; MapLibre scales elevation by meters at the latitude in the middle of
 * the view, so this is exact for a view centered at `centerLat`.
 */
export function trueScaleExaggeration(p: Projection, centerLat: number): number {
  const tileSize = 1 / 2 ** (p.tileZoom ?? 0)
  const perUnit = tileSize / (p.maxEast - p.minEast)
  return perUnit * EARTH_CIRCUMFERENCE * Math.cos((centerLat * Math.PI) / 180)
}
