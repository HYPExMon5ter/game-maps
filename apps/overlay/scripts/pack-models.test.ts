import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MeshoptDecoder } from 'meshoptimizer/decoder'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { unpackObjects, VERTEX_BYTES, type MeshPart, type Unpacked } from '../src/lib/objects3d.ts'

type Triangle = [number, number, number][]

/** A ball of `rings` by `rings` quads, 2 m across, its fronts outside. */
function ball(rings: number): Triangle[] {
  const at = (i: number, j: number): [number, number, number] => {
    const [a, b] = [(i / rings) * Math.PI, (j / rings) * 2 * Math.PI]
    return [Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b)]
  }
  const out: Triangle[] = []
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < rings; j++) {
      out.push([at(i, j), at(i, j + 1), at(i + 1, j)], [at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)])
    }
  }
  return out
}

/** Loose needles all over a 10 m cube. */
function needles(count: number): Triangle[] {
  return Array.from({ length: count }, (_, i) => {
    const [x, y, z] = [0.618, 0.414, 0.732].map((step) => ((i * step) % 1) * 10)
    return [[x, y, z], [x + 0.1, y, z], [x, y + 0.3, z]]
  })
}

/** A frame of four 200 m beams, with a lot of loose 6 m plates along them. */
function frame(): Triangle[] {
  const at = (p: number[], turned: boolean) => (turned ? [p[2], p[1], p[0]] : p) as [number, number, number]
  const out: Triangle[] = []
  for (const turned of [false, true]) {
    for (const side of [0, 180]) {
      const corner = (i: number) => [i & 1 ? 200 : 0, i & 2 ? 20 : 0, side + (i & 4 ? 20 : 0)]
      for (const [a, b, c, d] of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) {
        out.push([a, b, c].map((i) => at(corner(i), turned)) as Triangle, [a, c, d].map((i) => at(corner(i), turned)) as Triangle)
      }
      for (let i = 0; i < 200; i++) out.push([[i * 0.9, 21, side], [i * 0.9 + 6, 21, side], [i * 0.9, 21, side + 6]].map((p) => at(p, turned)) as Triangle)
    }
  }
  return out
}

const cross = ([a, b, c]: Triangle) => {
  const e = b.map((v, k) => v - a[k])
  const f = c.map((v, k) => v - a[k])
  return [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]]
}
/** Positive where the fronts of a closed shape are on its outside. */
const volume = (triangles: Triangle[]) => triangles.reduce((sum, t) => sum + cross(t).reduce((n, v, k) => n + v * t[0][k], 0) / 6, 0)
const area = (triangles: Triangle[]) => triangles.reduce((sum, t) => sum + Math.hypot(...cross(t)) / 2, 0)

const folder = mkdtempSync(join(tmpdir(), 'pack-models-'))
let objects: Unpacked

/** The triangles of a mesh, read back. */
function read({ min, span, vertices, indices, count, wide }: MeshPart): Triangle[] {
  const v = new DataView(objects.vertices.buffer, vertices)
  const list = wide ? new Uint32Array(objects.indices.buffer, indices, count) : new Uint16Array(objects.indices.buffer, indices, count)
  const at = (i: number) => [0, 1, 2].map((k) => min[k] + (v.getUint16(i * VERTEX_BYTES + k * 2, true) / 65535) * span[k]) as [number, number, number]
  return Array.from({ length: count / 3 }, (_, t) => [at(list[t * 3]), at(list[t * 3 + 1]), at(list[t * 3 + 2])])
}

beforeAll(async () => {
  const bytes: Buffer[] = []
  let size = 0
  const put = (data: ArrayBufferView) => {
    bytes.push(Buffer.from(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength))
    size += data.byteLength
    return size - data.byteLength
  }
  const model = (triangles: Triangle[], material: number, copies: number[][]) => ({
    vertices: triangles.length * 3,
    positions: put(new Float32Array(triangles.flat(2))),
    uv: -1,
    parts: [{ material, indices: triangles.length * 3, offset: put(new Uint32Array(triangles.length * 3).map((_, i) => i)) }],
    copies: copies.length,
    matrices: put(new Float32Array(copies.flat())),
  })
  const standing = (x: number, z: number, side = 1) => [side, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, z]
  const materials = [0, 1].map((i) => ({ layer: -1, tint: [1, 1, 1], clip: 0, tiling: [1, 1, 0, 0], share: 1, solid: i === 0 }))
  const models = [
    model(ball(40), 0, Array.from({ length: 10 }, (_, i) => standing(i * 100, 0))),
    model(needles(4000), 1, Array.from({ length: 5 }, (_, i) => standing(0, i * 100))),
    // Once, mirrored: it's put in place.
    model(ball(12), 0, [standing(5000, 5000, -1)]),
    model(frame(), 1, [standing(9000, 9000)]),
  ]
  writeFileSync(join(folder, 'models.json'), JSON.stringify({ materials, models }))
  writeFileSync(join(folder, 'models.bin'), Buffer.concat(bytes))
  execFileSync('bun', [join(import.meta.dirname, 'pack-models.ts'), folder, join(folder, 'objects.bin')], { stdio: 'pipe' })
  await MeshoptDecoder.ready
  const file = readFileSync(join(folder, 'objects.bin'))
  objects = unpackObjects([file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer], MeshoptDecoder)
}, 60_000)

afterAll(() => rmSync(folder, { recursive: true, force: true }))

describe('pack-models', () => {
  it('keeps a shape at every level of detail, within its error', () => {
    const [{ levels, copies }] = objects.models
    expect(copies).toBe(10)
    expect(levels.length).toBeGreaterThan(1)
    expect(levels[0].count).toBeLessThan(ball(40).length * 3)
    expect(levels.at(-1)!.count).toBeLessThan(levels[0].count)
    for (const level of levels) {
      const off = Math.max(...read(level).flat().map((p) => Math.abs(Math.hypot(...p) - 1)))
      expect(off).toBeLessThan(level.error + 0.001)
      expect(volume(read(level))).toBeGreaterThan(3)
    }
  })

  it('thins needles out rather than lose them', () => {
    const [, { levels }] = objects.models
    const whole = area(needles(4000))
    expect(levels[0].count / 3).toBe(1600)
    expect(area(read(levels[0])) / whole).toBeCloseTo(1, 1)
    expect(levels.at(-1)!.count / 3).toBeLessThan(150)
  })

  it('puts what is there once in place, and its fronts stay its fronts when mirrored', () => {
    const [{ levels, box }] = objects.merged
    expect([...box].map(Math.round)).toEqual([4999, -1, 4999, 5001, 1, 5001])
    const middle = read(levels[0]).map((t) => t.map(([x, y, z]) => [x - 5000, y, z - 5000])) as Triangle[]
    expect(volume(middle)).toBeGreaterThan(3)
  })

  it("doesn't take the many parts of a structure for leaves", () => {
    const [, { levels }] = objects.merged
    for (const level of levels) {
      for (const k of [0, 2]) {
        const along = read(level).flat().map((p) => p[k] - 9000)
        expect(Math.abs(Math.min(...along))).toBeLessThan(level.error + 0.01)
        expect(Math.abs(Math.max(...along) - 200)).toBeLessThan(level.error + 0.01)
      }
    }
  })

  it('says which materials have no back', () => {
    expect(objects.materials.map((m) => m[6])).toEqual([1, 0])
  })
})
