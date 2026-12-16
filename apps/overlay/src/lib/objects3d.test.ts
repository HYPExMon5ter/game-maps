import { MeshoptDecoder } from 'meshoptimizer/decoder'
import { MeshoptEncoder } from 'meshoptimizer/encoder'
import { beforeAll, describe, expect, it } from 'vitest'
import { CopyChooser, worldToClip, type View } from './cull3d'
import { COPIES_PER_ROW, COPY_BYTES, MAGIC, readObjects, unpackObjects, VERTEX_BYTES, type Block, type ObjectsHeader, type PackedMesh, type Unpacked } from './objects3d'
import type { Projection } from './projection'

/** A file with one model, a triangle 2 m wide, at two levels of detail, copied to `places`,
 * and one merged square. */
function modelFile(places: { at: [number, number, number]; scale: number; square: [number, number] }[]): ArrayBuffer {
  const blocks: Uint8Array[] = []
  let written = 0
  const block = (bytes: Uint8Array, count: number): Block => {
    const at = written
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4)
    padded.set(bytes)
    blocks.push(padded)
    written += padded.length
    return [at, bytes.length, count]
  }
  const triangle = (error: number, min: [number, number, number], max: [number, number, number]): PackedMesh => {
    const vertices = new DataView(new ArrayBuffer(3 * VERTEX_BYTES))
    for (const [i, [x, y, z]] of [[0, 0, 0], [65535, 0, 65535], [0, 65535, 0]].entries()) {
      for (const [k, v] of [x, y, z, 7].entries()) vertices.setUint16(i * VERTEX_BYTES + k * 2, v, true)
    }
    return {
      error,
      min,
      max,
      vertices: block(MeshoptEncoder.encodeVertexBuffer(new Uint8Array(vertices.buffer), 3, VERTEX_BYTES), 3),
      indices: block(MeshoptEncoder.encodeIndexBuffer(new Uint8Array(new Uint16Array([0, 1, 2]).buffer), 3, 2), 3),
    }
  }
  const levels = [triangle(0.01, [-1, 0, -1], [1, 2, 1]), triangle(0.5, [-1, 0, -1], [1, 2, 1])]
  const merged = [{ levels: [triangle(0.1, [500, 0, 500], [510, 5, 510])] }]
  const rows = new DataView(new ArrayBuffer(places.length * COPY_BYTES))
  const groups: number[] = []
  places.forEach(({ at, scale, square }, i) => {
    at.forEach((v, k) => rows.setFloat32(i * COPY_BYTES + k * 4, v, true))
    rows.setFloat32(i * COPY_BYTES + 12, scale, true)
    for (const diagonal of [0, 4, 8]) rows.setInt16(i * COPY_BYTES + 16 + diagonal * 2, 32767, true)
    if (groups.at(-4) !== square[0] || groups.at(-3) !== square[1]) groups.push(...square, i, 0)
    groups[groups.length - 1]++
  })
  const header: ObjectsHeader = {
    version: 1,
    square: 256,
    materials: [[-1, 1, 1, 1, 0, 1, 0]],
    models: [{ size: 2, levels, groups }],
    copies: block(MeshoptEncoder.encodeVertexBuffer(new Uint8Array(rows.buffer), places.length, COPY_BYTES), places.length),
    merged,
  }
  let json = JSON.stringify(header)
  json += ' '.repeat((4 - (json.length % 4)) % 4)
  const out = new Uint8Array(8 + json.length + written)
  new DataView(out.buffer).setUint32(0, MAGIC, true)
  new DataView(out.buffer).setUint32(4, json.length, true)
  out.set(new TextEncoder().encode(json), 8)
  let at = 8 + json.length
  for (const b of blocks) {
    out.set(b, at)
    at += b.length
  }
  return out.buffer
}

const PLACES: Parameters<typeof modelFile>[0] = [
  { at: [10, 5, 20], scale: 1, square: [0, 0] },
  { at: [30, 5, 20], scale: 3, square: [0, 0] },
  { at: [-300, 0, 0], scale: 1, square: [-2, 0] },
]

beforeAll(async () => {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready])
})

describe('unpackObjects', () => {
  it('reads meshes, and where their copies stand', () => {
    const o = unpackObjects(modelFile(PLACES), MeshoptDecoder)
    expect(o.vertices.length).toBe(3 * 3 * VERTEX_BYTES)
    const { levels, ...model } = o.models[0]
    expect(levels[0]).toMatchObject({ min: [-1, 0, -1], span: [2, 2, 2], count: 3, wide: false, vertices: 0, indices: 0 })
    // Each mesh starts at a multiple of four, whatever size its indices are.
    expect(levels[1]).toMatchObject({ vertices: 3 * VERTEX_BYTES, indices: 8 })
    const vertex = new DataView(o.vertices.buffer, levels[1].vertices + VERTEX_BYTES)
    expect([0, 2, 4, 6].map((at) => vertex.getUint16(at, true))).toEqual([65535, 0, 65535, 7])

    expect(model).toEqual({ size: 2, first: 0, count: 2, copies: 3 })
    expect([...o.groups.copies]).toEqual([0, 2, 2, 1])
    expect([...o.groups.largest]).toEqual([3, 1])
    expect([...o.groups.boxes.slice(0, 6)]).toEqual([9, 5, 17, 33, 11, 23])
    expect([...o.spheres.slice(4, 7)]).toEqual([30, 8, 20])
    expect(o.spheres[7]).toBeCloseTo(3 * Math.sqrt(3), 5)
    // The one past the last leaves things in place.
    expect([...o.copies.slice(36, 48)]).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])
    expect(o.copies.length).toBe(COPIES_PER_ROW * 12)
  })

  it('puts the models that stand on one square of the map in one box', () => {
    const file = modelFile(PLACES)
    const { header, blocks } = readObjects(file)
    // Another model that's where the first one has its large copy.
    header.models.push({ ...header.models[0], groups: [0, 0, 1, 1] })
    const json = new TextEncoder().encode(JSON.stringify(header))
    const out = new Uint8Array(8 + json.length + blocks.length)
    out.set(new Uint8Array(file, 0, 8))
    new DataView(out.buffer).setUint32(4, json.length, true)
    out.set(json, 8)
    out.set(blocks, 8 + json.length)
    const o = unpackObjects(out.buffer, MeshoptDecoder)
    expect([...o.groups.squares]).toEqual([0, 1, 0])
    expect([...o.squares.slice(0, 6)]).toEqual([9, 5, 17, 33, 11, 23])
    expect([...o.squares.slice(6)]).toEqual([...o.groups.boxes.slice(6, 12)])
  })

  it('refuses a file that is something else, or cut short', () => {
    expect(() => unpackObjects(new ArrayBuffer(20), MeshoptDecoder)).toThrow('not a GMO1')
    expect(() => unpackObjects(modelFile(PLACES).slice(0, 40), MeshoptDecoder)).toThrow('truncated')
  })
})

describe('worldToClip', () => {
  it('places the world on its Mercator tile, as tall as it is wide', () => {
    const p: Projection = { east: 'x', north: 'z', up: 'y', minEast: -2000, maxEast: 2000, minNorth: -2000, maxNorth: 2000, tileZoom: 2, tileX: 1, tileY: 1 }
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    const at = (m: Float64Array, x: number, y: number, z: number) => [0, 1, 2].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r])
    const m = worldToClip(identity, p, { heightScale: 1, datum: 0 })
    expect(at(m, -2000, 0, 2000)).toEqual([0.25, 0.25, 0])
    expect(at(m, 2000, 4000, -2000)).toEqual([0.5, 0.5, 0.25])
    // Twice as tall, from a thousand metres under the sea.
    expect(at(worldToClip(identity, p, { heightScale: 2, datum: -1000 }), 2000, 1000, -2000)).toEqual([0.5, 0.5, 0.25])
  })
})

describe('CopyChooser', () => {
  let objects: Unpacked
  beforeAll(() => {
    objects = unpackObjects(modelFile(PLACES), MeshoptDecoder)
  })

  /** Looking straight down from `height` over a spot, 90 degrees wide, 1000 pixels. */
  const from = (east: number, north: number, height: number): View => {
    const clip = new Float64Array(16)
    clip[0] = 1 // x = east
    clip[9] = 1 // y = north
    clip[6] = -1 // z = w = height - up
    clip[7] = -1
    clip[12] = -east
    clip[13] = -north
    clip[14] = height - 0.2
    clip[15] = height
    return { clip, width: 1000, smallest: 9, error: 1 }
  }
  const choose = (view: View) => {
    const chooser = new CopyChooser(objects)
    chooser.choose(view)
    return chooser.draws.map(({ mesh, size, first, count }) => ({ level: objects.models[0].levels.indexOf(mesh), size, copies: [...chooser.ids.slice(first, first + count)] }))
  }

  it('leaves out what is out of view, and draws the rest as finely as it shows', () => {
    // 60 m up, half a metre is 4 pixels: the finest level.
    expect(choose(from(20, 20, 60))).toEqual([{ level: 0, size: 2, copies: [0, 1] }])
    expect(choose(from(-300, 0, 60))).toEqual([{ level: 0, size: 2, copies: [2] }])
  })

  it('takes a coarser level far away, and then none at all', () => {
    // The large copy's coarse level is 1.5 m off, the small one's half a metre.
    expect(choose(from(20, 20, 90)).map((d) => d.copies)).toEqual([[0, 1]])
    expect(choose(from(20, 20, 300))).toEqual([{ level: 0, size: 2, copies: [1] }])
    expect(choose(from(20, 20, 2000))).toEqual([])
  })

  it('draws merged squares in place', () => {
    const [square] = choose(from(505, 505, 60))
    expect(square).toEqual({ level: -1, size: 0, copies: [PLACES.length] })
  })
})
