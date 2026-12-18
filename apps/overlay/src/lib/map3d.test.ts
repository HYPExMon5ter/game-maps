import { afterEach, describe, expect, it, vi } from 'vitest'
import { areaAt, areaContains, decodeMesh, load3d, reset3d, trueScaleExaggeration, type MeshInfo } from './map3d'
import type { Projection } from './projection'

const SOTF: Projection = { east: 'x', north: 'z', up: 'y', minEast: -2000, maxEast: 2000, minNorth: -2000, maxNorth: 2000, tileZoom: 3, tileX: 3, tileY: 3 }

/** A mesh file as tools/mapgen/mesh3d.py writes it. */
function meshFile(vertices: number[][], triangles: number[][], min: number[], max: number[], colors?: number[][]): ArrayBuffer {
  const big = vertices.length > 65536
  const pad = (n: number) => Math.ceil(n / 4) * 4
  const posBytes = pad(vertices.length * 6)
  const normalBytes = pad(vertices.length * 2)
  const indexEnd = 40 + posBytes + normalBytes + triangles.length * 3 * (big ? 4 : 2)
  const buf = new ArrayBuffer(colors ? pad(pad(indexEnd) + colors.length * 3) : indexEnd)
  if (colors) new Uint8Array(buf, pad(indexEnd), colors.length * 3).set(colors.flat())
  const v = new DataView(buf)
  ;[0x47, 0x4d, 0x33, 0x44].forEach((b, i) => v.setUint8(i, b))
  v.setUint32(4, 2, true)
  v.setUint32(8, vertices.length, true)
  v.setUint32(12, triangles.length, true)
  ;[...min, ...max].forEach((f, i) => v.setFloat32(16 + i * 4, f, true))
  vertices.flat().forEach((q, i) => v.setUint16(40 + i * 2, q, true))
  // Every normal straight up the oct map's z (0, 0).
  const at = 40 + posBytes + normalBytes
  triangles.flat().forEach((t, i) => (big ? v.setUint32(at + i * 4, t, true) : v.setUint16(at + i * 2, t, true)))
  return buf
}

describe('load3d', () => {
  afterEach(() => {
    reset3d()
    vi.unstubAllGlobals()
  })
  const serve = (index: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(index))))

  it('reads the ground and models of a map that has them, and the terrain alone of one that has not', async () => {
    const terrain = { url: '3d/dem/{z}/{x}/{y}.webp', tileSize: 256, minNativeZoom: 3, maxNativeZoom: 5, minHeight: 0, maxHeight: 9 }
    const ground = { terrain, pictures: { url: '3d/ground/{z}/{x}/{y}.webp', tileSize: 256, minNativeZoom: 3, maxNativeZoom: 8 } }
    const objects = { file: '3d/objects.bin', look: { gain: 1, gamma: 1 } }
    const water = [{ file: '3d/water-0.bin', color: [1, 2, 3], cover: 0.5 }]
    const underground = { areas: [], objects: { file: '3d/underground-objects.bin', look: { gain: 1, gamma: 1 } } }
    serve({ version: 1, maps: { new: { terrain, ground, objects, water, underground }, old: { terrain } } })
    expect(await load3d('test', 'new')).toEqual({ terrain, ground, objects, water, meshes: [], underground })
    expect(await load3d('test', 'old')).toEqual({ terrain, meshes: [] })
    expect(await load3d('test', 'none')).toBeNull()
  })

  it('leaves out a format it does not know', async () => {
    serve({ version: 2, maps: { new: { meshes: [{}] } } })
    expect(await load3d('test', 'new')).toBeNull()
  })
})

describe('decodeMesh', () => {
  it('reads positions, indices and bounds without copying', () => {
    const buf = meshFile(
      [
        [0, 0, 0],
        [65535, 0, 0],
        [0, 65535, 65535],
      ],
      [[0, 1, 2]],
      [-10, 0, 5],
      [10, 4, 6],
    )
    const m = decodeMesh(buf)
    expect(m.positions.buffer).toBe(buf)
    expect([...m.positions]).toEqual([0, 0, 0, 65535, 0, 0, 0, 65535, 65535])
    expect([...m.indices]).toEqual([0, 1, 2])
    expect(m.normals.length).toBe(6)
    expect(m.min).toEqual([-10, 0, 5])
    expect(m.max).toEqual([10, 4, 6])
    expect(m.colors).toBeUndefined()
  })

  it('reads the colors after the indices when there are', () => {
    const colors = [
      [200, 180, 150],
      [10, 20, 30],
      [255, 0, 128],
    ]
    const buf = meshFile([[0, 0, 0], [65535, 0, 0], [0, 65535, 65535]], [[0, 1, 2]], [0, 0, 0], [1, 1, 1], colors)
    expect([...(decodeMesh(buf).colors ?? [])]).toEqual(colors.flat())
  })

  it('rejects other files', () => {
    expect(() => decodeMesh(new ArrayBuffer(64))).toThrow()
    expect(() => decodeMesh(meshFile([[0, 0, 0]], [[0, 0, 0]], [0, 0, 0], [1, 1, 1]).slice(0, 44))).toThrow()
  })
})

const mesh = (id: string, min: [number, number, number], max: [number, number, number]): MeshInfo => ({ id, name: id, file: `${id}.bin`, min, max, triangles: 1 })

describe('areaAt', () => {
  const bigCave = mesh('cave', [0, 0, 0], [1000, 100, 1000])
  const bunker = mesh('bunker', [400, 40, 400], [500, 60, 500])
  const other = mesh('other', [2000, 0, 2000], [2100, 50, 2100])
  const all = [bigCave, bunker, other]

  it('picks the smallest model around a position', () => {
    expect(areaAt(all, { x: 450, y: 50, z: 450 }, SOTF)?.id).toBe('bunker')
    expect(areaAt(all, { x: 100, y: 50, z: 100 }, SOTF)?.id).toBe('cave')
  })

  it('takes height into account only when asked', () => {
    expect(areaAt(all, { x: 450, y: 90, z: 450 }, SOTF)?.id).toBe('cave')
    expect(areaAt(all, { x: 450, y: 0, z: 450 }, SOTF, false)?.id).toBe('bunker')
  })

  it('falls back to the nearest model', () => {
    expect(areaAt(all, { x: 1900, y: 0, z: 1900 }, SOTF, false)?.id).toBe('other')
  })
})

describe('an area of rooms', () => {
  // A level corridor from corner to corner, 100 long and 10 wide, 10 high.
  const d = Math.SQRT1_2
  const corridor = { ...mesh('corridor', [0, 0, 0], [80, 10, 80]), rooms: [[40, 5, 40, 50 * d, 0, 50 * d, 5 * d, 0, -5 * d, 0, 5, 0]] }
  const cave = mesh('cave', [0, 0, 0], [200, 100, 200])

  it('is only where its rooms are', () => {
    expect(areaContains(corridor, { x: 60, y: 5, z: 60 }, 0)).toBe(true)
    expect(areaContains(corridor, { x: 60, y: 5, z: 20 }, 0)).toBe(false)
    expect(areaContains(corridor, { x: 46, y: 5, z: 40 }, 0)).toBe(true)
    expect(areaContains(corridor, { x: 49, y: 5, z: 40 }, 0)).toBe(false)
    expect(areaContains(corridor, { x: 49, y: 5, z: 40 }, 2)).toBe(true)
  })

  it('is the one a position is in, or not', () => {
    expect(areaAt([cave, corridor], { x: 60, y: 5, z: 60 }, SOTF)?.id).toBe('corridor')
    expect(areaAt([cave, corridor], { x: 60, y: 5, z: 20 }, SOTF)?.id).toBe('cave')
    expect(areaAt([cave, corridor], { x: 60, y: 900, z: 60 }, SOTF, false)?.id).toBe('corridor')
  })

  it('has nothing in a room without thickness', () => {
    // A small place far off, with a sheet of a room as older packs have them.
    const sheet = { ...mesh('sheet', [500, 0, 500], [510, 10, 510]), rooms: [[505, 5, 505, 5, 0, 0, 0, 0, 0, 0, 5, 0], [505, 5, 505, 5, 0, 0, 0, 0, 5, 0, 5, 0]] }
    expect(areaContains(sheet, { x: 505, y: 5, z: 600 }, 0)).toBe(false)
    expect(areaAt([corridor, sheet], { x: 60, y: 5, z: 60 }, SOTF)?.id).toBe('corridor')
    expect(areaAt([corridor, sheet], { x: 60, y: 5, z: 60 }, SOTF, false)?.id).toBe('corridor')
  })
})

describe('trueScaleExaggeration', () => {
  it('scales meters to the size of a world unit on the map tile', () => {
    // A 4 km world on one zoom-3 tile: each unit spans 1/32000 of the Mercator world.
    expect(trueScaleExaggeration(SOTF, 0)).toBeCloseTo(40_075_016.686 / 32_000, 3)
    expect(trueScaleExaggeration(SOTF, 60)).toBeCloseTo(40_075_016.686 / 64_000, 3)
  })
})
