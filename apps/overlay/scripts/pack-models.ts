// Packs the models that stand on the 3D view's ground (trees, rocks, buildings) into one
// file the app can draw straight from: simplified into a few levels of detail, quantized
// and compressed with meshoptimizer. Run by `tools/mapgen/models3d.py`, which collects
// them from the game:
//
//   bun scripts/pack-models.ts <folder with models.json and models.bin> <objects.bin>
//
// A model the world is full of is stored once, with where each copy stands. One that's
// there a few times is put in place here and merged with its neighbours, so a town is a
// few draw calls rather than thousands.
//
// The small models, which are only drawn close to the camera, get a file of their own in the
// same format, `near.bin`: it has `near` in its header.
//
// `objects.bin` (little-endian): "GMO1", u32 length of a JSON header, the header (an
// `ObjectsHeader`, see `src/lib/objects3d.ts`) padded to 4 bytes, then the blocks it
// points at, each aligned to 4 bytes and compressed by meshoptimizer:
//   vertices   16 bytes: u16 x, y, z across the mesh's bounds, u16 material, i16 u, v
//              (`UV_STEPS` to one repeat of the texture), i8 the normal (octahedral, either
//              side of the surface), 2 unused
//   indices    u16, or u32 in a mesh with more than `NARROW_VERTICES`
//   copies     36 bytes: f32 x, y, z, f32 scale, i16 the 3x3 matrix over `scale` (rows),
//              2 unused; sorted by model, then by square of the map (`groups`)

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MeshoptEncoder } from 'meshoptimizer/encoder'
import { MeshoptSimplifier } from 'meshoptimizer/simplifier'
import { COPY_BYTES, MAGIC, NARROW_VERTICES, NORMAL_OFFSET, UV_STEPS, VERTEX_BYTES, type Block, type ObjectsHeader, type PackedMesh } from '../src/lib/objects3d.ts'

interface Material {
  layer: number
  tint: [number, number, number]
  clip: number
  tiling: [number, number, number, number]
  share: number
  solid: boolean
  /** How much of its colour shows whatever the light: 1 glows. Left out when it doesn't. */
  glow?: number
}

interface Model {
  vertices: number
  positions: number
  /** -1: no texture coordinates. */
  uv: number
  parts: { material: number; indices: number; offset: number }[]
  copies: number
  matrices: number
}

/** A mesh on its way through: 5 floats a vertex (x, y, z, u, v) and a material each. */
interface Soup {
  vertices: Float32Array
  materials: Uint16Array
  indices: Uint32Array
}

const STRIDE = 5
/** Up to this many triangles in all its copies, a model is merged with its neighbours. */
const MERGE_TRIANGLES = 6000
/** How far a surface may move at each level of detail, for merged models (metres). The first
 * is a pixel and a half where the map's zoom ends. */
const MERGED_ERRORS = [0.12, 0.4, 1.3, 4]
/** The same for copied ones: a share of the model's size, and at most so much (metres). */
const COPY_ERRORS = [
  { share: 1 / 250, most: 0.08 },
  { share: 1 / 90, most: 0.3 },
  { share: 1 / 35, most: 1.2 },
  { share: 1 / 14, most: 5 },
]
/** Triangles left of a tree's leaves at each level of detail. */
const LEAF_TRIANGLES = [320, 160, 70, 30]
/** The same for leaves that are shaped rather than cut out of a picture: each is less. */
const SHAPED_LEAF_TRIANGLES = [1600, 700, 270, 100]
/** This many pieces, of so many triangles on average, are leaves or needles. */
const LOOSE_PIECES = 40
const LOOSE_TRIANGLES = 16
/** Unless one is longer than any leaf (metres): that's a structure with many parts. Far over
 * the 20 m of the largest plants' stems, as Grounded 2's world is seen from an ant's height. */
const LONGEST_LEAF = 100
/** The most a leaf may grow to make up for those that were dropped. */
const LEAF_GROWTH = 3.2
/** A level of detail has to save this share of the triangles to be worth having. */
const WORTHWHILE = 0.75

const [folder, output] = process.argv.slice(2)
if (!folder || !output) throw new Error('usage: bun scripts/pack-models.ts <folder> <objects.bin>')

await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready])

const { near, leaves, materials, models } = JSON.parse(readFileSync(join(folder, 'models.json'), 'utf8')) as {
  /** Given if these are the small models, which are only drawn close to the camera: the most
   * one measures (metres). */
  near?: number
  /** Given for a game whose trees are few cards: what's left of them at each level, in place
   * of `LEAF_TRIANGLES`. */
  leaves?: number[]
  materials: Material[]
  models: Model[]
}
/** Side of the squares copies are grouped by, and merged models are cut into (metres). */
const COPY_SQUARE = near ? 128 : 256
const MERGE_SQUARE = near ? 64 : 128
const file = readFileSync(join(folder, 'models.bin'))
const source = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer

// --- simplifying ---------------------------------------------------------------------

/** A part of a model on its own: vertices that differ in nothing the map shows are one. */
function part(model: Model, { material, indices: count, offset }: Model['parts'][number]): Soup {
  const positions = new Float32Array(source, model.positions, model.vertices * 3)
  const uv = model.uv < 0 || materials[material].layer < 0 ? null : new Float32Array(source, model.uv, model.vertices * 2)
  const [su, sv, ou, ov] = materials[material].tiling
  const from = new Uint32Array(source, offset, count)
  const seen = new Map<string, number>()
  const known = new Map<number, number>()
  const vertices: number[] = []
  const indices = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const at = from[i]
    let to = known.get(at)
    if (to === undefined) {
      const [x, y, z] = [positions[at * 3], positions[at * 3 + 1], positions[at * 3 + 2]]
      const u = uv ? uv[at * 2] * su + ou : 0
      const v = uv ? uv[at * 2 + 1] * sv + ov : 0
      const key = `${Math.round(x * 2000)},${Math.round(y * 2000)},${Math.round(z * 2000)},${Math.round(u * 256)},${Math.round(v * 256)}`
      to = seen.get(key)
      if (to === undefined) {
        to = vertices.length / STRIDE
        vertices.push(x, y, z, u, v)
        seen.set(key, to)
      }
      known.set(at, to)
    }
    indices[i] = to
  }
  return { vertices: new Float32Array(vertices), materials: new Uint16Array(vertices.length / STRIDE).fill(material), indices: withoutSlivers(indices) }
}

function withoutSlivers(indices: Uint32Array): Uint32Array {
  let n = 0
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]]
    if (a === b || b === c || a === c) continue
    indices[n++] = a
    indices[n++] = b
    indices[n++] = c
  }
  return indices.slice(0, n)
}

/** Keeps the vertices the triangles still use. */
function compact({ vertices, materials, indices }: Soup): Soup {
  if (!indices.length) return { vertices: new Float32Array(0), materials: new Uint16Array(0), indices }
  const [remap, count] = MeshoptSimplifier.compactMesh(indices)
  const out: Soup = { vertices: new Float32Array(count * STRIDE), materials: new Uint16Array(count), indices }
  for (let i = 0; i < remap.length; i++) {
    const to = remap[i]
    if (to === 0xffffffff) continue
    out.vertices.set(vertices.subarray(i * STRIDE, (i + 1) * STRIDE), to * STRIDE)
    out.materials[to] = materials[i]
  }
  return out
}

/** `level`: which level of detail it's for. From the second on, seams between two pieces of
 * a texture may close: that shifts the texture a little, and half of a building's vertices
 * are there for nothing else. */
function simplified(soup: Soup, error: number, level: number): Soup {
  if (!soup.indices.length) return soup
  const [indices] = MeshoptSimplifier.simplify(soup.indices, soup.vertices, STRIDE, 0, error, ['ErrorAbsolute', 'Prune', ...(level ? ['Permissive' as const] : [])])
  return compact({ ...soup, indices })
}

/** The pieces of a part that hang together, by where their vertices are: where each of
 * their triangles starts. */
function pieces({ vertices, indices }: Soup): number[][] {
  const count = vertices.length / STRIDE
  const parent = new Uint32Array(count).map((_, i) => i)
  const root = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  const places = new Map<string, number>()
  for (let i = 0; i < count; i++) {
    const key = `${vertices[i * STRIDE].toFixed(3)},${vertices[i * STRIDE + 1].toFixed(3)},${vertices[i * STRIDE + 2].toFixed(3)}`
    const first = places.get(key)
    if (first === undefined) places.set(key, i)
    else parent[root(i)] = root(first)
  }
  for (let i = 0; i < indices.length; i += 3) {
    parent[root(indices[i + 1])] = root(indices[i])
    parent[root(indices[i + 2])] = root(indices[i])
  }
  const cards = new Map<number, number[]>()
  for (let i = 0; i < indices.length; i += 3) {
    const r = root(indices[i])
    const card = cards.get(r)
    if (card) card.push(i)
    else cards.set(r, [i])
  }
  return [...cards.values()]
}

/** Whether a part is leaves: cut out of a picture, or a lot of loose little pieces.
 * `scale`: how large its copies are. */
function isFoliage(soup: Soup, clip: number, scale: number): boolean {
  if (clip > 0) return true
  const triangles = soup.indices.length / 3
  if (triangles < LOOSE_PIECES) return false
  const list = pieces(soup)
  if (list.length < LOOSE_PIECES || triangles / list.length > LOOSE_TRIANGLES) return false
  return list.every((at) => {
    const { min, max } = bounds(compact({ ...soup, indices: new Uint32Array(at.flatMap((t) => [...soup.indices.subarray(t, t + 3)])) }))
    return Math.max(...max.map((v, k) => v - min[k])) * scale <= LONGEST_LEAF
  })
}

/**
 * Leaves are loose cards: no edge to collapse without losing the card. Some of them are
 * dropped instead, the same ones every time, and the rest grow to cover for them.
 */
function thinned(soup: Soup, triangles: number, error: number, level: number): Soup {
  if (soup.indices.length / 3 <= triangles) return soup
  const { vertices, indices } = soup
  const area = (at: number) => {
    const p = [0, 1, 2].map((k) => indices[at + k] * STRIDE)
    const e = [1, 2].map((k) => [0, 1, 2].map((axis) => vertices[p[k] + axis] - vertices[p[0] + axis]))
    return Math.hypot(e[0][1] * e[1][2] - e[0][2] * e[1][1], e[0][2] * e[1][0] - e[0][0] * e[1][2], e[0][0] * e[1][1] - e[0][1] * e[1][0]) / 2
  }
  const list = pieces(soup).map((at, i) => ({ at, area: at.reduce((sum, t) => sum + area(t), 0), order: Math.imul(i + 1, 0x9e3779b1) >>> 0 }))
  // A few big pieces: an ordinary surface with holes in it.
  if (list.length < 12 || indices.length / 3 / list.length > triangles / 4) return simplified(soup, error, level)
  list.sort((a, b) => a.order - b.order)
  const total = list.reduce((sum, c) => sum + c.area, 0)
  const kept: typeof list = []
  let left = triangles
  for (const card of list) {
    if (card.at.length > left) continue
    kept.push(card)
    left -= card.at.length
  }
  const grow = Math.min(Math.sqrt(total / Math.max(kept.reduce((sum, c) => sum + c.area, 0), 1e-9)), LEAF_GROWTH)
  const out = new Uint32Array(kept.reduce((sum, c) => sum + c.at.length, 0) * 3)
  const moved = vertices.slice()
  let n = 0
  for (const card of kept) {
    const own = new Set(card.at.flatMap((t) => [indices[t], indices[t + 1], indices[t + 2]]))
    const middle = [0, 0, 0]
    for (const v of own) for (let k = 0; k < 3; k++) middle[k] += vertices[v * STRIDE + k] / own.size
    for (const v of own) for (let k = 0; k < 3; k++) moved[v * STRIDE + k] = middle[k] + (vertices[v * STRIDE + k] - middle[k]) * grow
    for (const t of card.at) for (let k = 0; k < 3; k++) out[n++] = indices[t + k]
  }
  return compact({ ...soup, vertices: moved, indices: out })
}

function joined(soups: Soup[]): Soup {
  const out: Soup = {
    vertices: new Float32Array(soups.reduce((n, s) => n + s.vertices.length, 0)),
    materials: new Uint16Array(soups.reduce((n, s) => n + s.materials.length, 0)),
    indices: new Uint32Array(soups.reduce((n, s) => n + s.indices.length, 0)),
  }
  let v = 0
  let i = 0
  for (const s of soups) {
    out.vertices.set(s.vertices, v * STRIDE)
    out.materials.set(s.materials, v)
    for (let k = 0; k < s.indices.length; k++) out.indices[i + k] = s.indices[k] + v
    v += s.materials.length
    i += s.indices.length
  }
  return out
}

// --- normals -------------------------------------------------------------------------

/** Steps a direction is rounded to: a few degrees, which the light doesn't show but the
 * size of the file does. */
const NORMAL_STEP = 4

/** A direction as two signed bytes. */
function octahedral([x, y, z]: ArrayLike<number> & Iterable<number>): [number, number] {
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1
  let [u, v] = [x / sum, y / sum]
  if (z < 0) [u, v] = [(1 - Math.abs(v)) * (u < 0 ? -1 : 1), (1 - Math.abs(u)) * (v < 0 ? -1 : 1)]
  const rounded = (c: number) => Math.round((c * 124) / NORMAL_STEP) * NORMAL_STEP
  return [rounded(u), rounded(v)]
}

/** A normal for every vertex: the average of all faces around it. At an edge that's neither
 * side's; there, the app goes by the face itself. */
function normalsOf({ vertices, materials, indices }: Soup): Int8Array {
  // Vertices that only differ in their texture are one place.
  const places = new Map<string, number>()
  const placeOf = new Uint32Array(materials.length)
  for (let i = 0; i < materials.length; i++) {
    const key = `${vertices[i * STRIDE]},${vertices[i * STRIDE + 1]},${vertices[i * STRIDE + 2]}`
    let place = places.get(key)
    if (place === undefined) places.set(key, (place = places.size))
    placeOf[i] = place
  }
  // The cross product of a face's edges is as long as it's large: large faces count for more.
  const sums = new Float64Array(places.size * 3)
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => indices[i + k] * STRIDE)
    const e = [0, 1, 2].map((k) => vertices[b + k] - vertices[a + k])
    const g = [0, 1, 2].map((k) => vertices[c + k] - vertices[a + k])
    const n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]]
    for (let k = 0; k < 3; k++) for (let axis = 0; axis < 3; axis++) sums[placeOf[indices[i + k]] * 3 + axis] += n[axis]
  }
  const normals = new Int8Array(materials.length * 2)
  for (let i = 0; i < materials.length; i++) normals.set(octahedral(sums.subarray(placeOf[i] * 3, placeOf[i] * 3 + 3)), i * 2)
  return normals
}

// --- writing -------------------------------------------------------------------------

const blocks: Uint8Array[] = []
let written = 0
function put(bytes: Uint8Array): number {
  const at = written
  const padding = (4 - (bytes.length % 4)) % 4
  blocks.push(bytes, new Uint8Array(padding))
  written += bytes.length + padding
  return at
}

const bounds = (soup: Soup) => {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < soup.vertices.length; i += STRIDE) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], soup.vertices[i + k])
      max[k] = Math.max(max[k], soup.vertices[i + k])
    }
  }
  return { min, max }
}

let trianglesWritten = 0

function mesh(soup: Soup, error: number): PackedMesh {
  const normals = normalsOf(soup)
  const { min, max } = bounds(soup)
  const indices = soup.indices.slice()
  const [remap, count] = MeshoptEncoder.reorderMesh(indices, true, true)
  const vertices = new DataView(new ArrayBuffer(count * VERTEX_BYTES))
  // Texture coordinates far from zero don't fit their 16 bits: each triangle soup can be
  // moved by whole repeats.
  const shift = repeats(soup)
  for (let i = 0; i < remap.length; i++) {
    const to = remap[i]
    if (to === 0xffffffff) continue
    const at = to * VERTEX_BYTES
    for (let k = 0; k < 3; k++) vertices.setUint16(at + k * 2, Math.round(((soup.vertices[i * STRIDE + k] - min[k]) / Math.max(max[k] - min[k], 1e-6)) * 65535), true)
    vertices.setUint16(at + 6, soup.materials[i], true)
    for (let k = 0; k < 2; k++) vertices.setInt16(at + 8 + k * 2, Math.max(-32768, Math.min(32767, Math.round((soup.vertices[i * STRIDE + 3 + k] - shift[k]) * UV_STEPS))), true)
    for (let k = 0; k < 2; k++) vertices.setInt8(at + NORMAL_OFFSET + k, normals[i * 2 + k])
  }
  const wide = count > NARROW_VERTICES
  const encodedVertices = MeshoptEncoder.encodeVertexBuffer(new Uint8Array(vertices.buffer), count, VERTEX_BYTES)
  const narrow = wide ? indices : new Uint16Array(indices)
  const encodedIndices = MeshoptEncoder.encodeIndexBuffer(new Uint8Array(narrow.buffer, narrow.byteOffset, narrow.byteLength), indices.length, wide ? 4 : 2)
  trianglesWritten += indices.length / 3
  return {
    error: round(error),
    min: min.map(round) as PackedMesh['min'],
    max: max.map(round) as PackedMesh['max'],
    vertices: block(encodedVertices, count),
    indices: block(encodedIndices, indices.length),
  }
}

function block(bytes: Uint8Array, count: number): Block {
  return [put(bytes), bytes.length, count]
}

function repeats(soup: Soup): [number, number] {
  const sum = [0, 0]
  for (let i = 0; i < soup.vertices.length; i += STRIDE) for (let k = 0; k < 2; k++) sum[k] += soup.vertices[i + 3 + k]
  const n = soup.vertices.length / STRIDE || 1
  return [Math.floor(sum[0] / n), Math.floor(sum[1] / n)]
}

const round = (v: number) => Math.round(v * 1000) / 1000

/** The levels that are worth having: each clearly lighter than the one before. */
function worthwhile(levels: { soup: Soup; error: number }[]): typeof levels {
  const out: typeof levels = []
  for (const level of levels) {
    if (!level.soup.indices.length) continue
    const last = out.at(-1)
    if (last && level.soup.indices.length > last.soup.indices.length * WORTHWHILE) continue
    out.push(level)
  }
  return out
}

// --- all of them ---------------------------------------------------------------------

const header: ObjectsHeader = {
  version: 1,
  near,
  square: COPY_SQUARE,
  materials: materials.map((m) => [m.layer, ...m.tint, m.clip, m.share, m.solid ? 1 : 0, ...(m.glow ? [m.glow] : [])]),
  models: [],
  copies: [0, 0, 0],
  merged: [],
}
const copyRows: Uint8Array[] = []
let copyCount = 0
const merged = new Map<string, Soup[][]>()

for (const model of models) {
  const matrices = new Float32Array(source, model.matrices, model.copies * 12)
  const scales = new Float32Array(model.copies)
  for (let i = 0; i < model.copies; i++) {
    for (let k = 0; k < 3; k++) scales[i] = Math.max(scales[i], Math.hypot(matrices[i * 12 + k], matrices[i * 12 + 4 + k], matrices[i * 12 + 8 + k]))
  }
  const scale = scales.slice().sort()[model.copies >> 1] || 1
  const parts = model.parts.map((p) => {
    const { clip } = materials[p.material]
    const soup = part(model, p)
    return { soup, leaves: isFoliage(soup, clip, scale) ? (clip > 0 ? (leaves ?? LEAF_TRIANGLES) : SHAPED_LEAF_TRIANGLES) : null }
  })
  const whole = bounds(joined(parts.map((p) => p.soup)))
  const size = Math.max(...whole.max.map((v, k) => v - whole.min[k])) * scale
  const at = (error: number, level: number) => ({
    error,
    soup: joined(parts.map((p) => (p.leaves ? thinned(p.soup, p.leaves[level], error / scale, level) : simplified(p.soup, error / scale, level)))),
  })

  const errors = COPY_ERRORS.map(({ share, most }) => Math.min(size * share, most))
  const finest = at(errors[0], 0)
  if (!finest.soup.indices.length) continue
  if (model.copies <= 2 || (finest.soup.indices.length / 3) * model.copies <= MERGE_TRIANGLES) {
    const levels = MERGED_ERRORS.map(at)
    for (let i = 0; i < model.copies; i++) {
      const m = matrices.subarray(i * 12, i * 12 + 12)
      const placed = levels.map(({ soup }) => transformed(soup, m))
      const b = placed[0].indices.length ? bounds(placed[0]) : null
      if (!b) continue
      const key = `${Math.floor((b.min[0] + b.max[0]) / 2 / MERGE_SQUARE)},${Math.floor((b.min[2] + b.max[2]) / 2 / MERGE_SQUARE)}`
      let square = merged.get(key)
      if (!square) merged.set(key, (square = MERGED_ERRORS.map(() => [])))
      placed.forEach((soup, level) => soup.indices.length && square[level].push(soup))
    }
    continue
  }

  const levels = worthwhile([finest, ...errors.slice(1).map((error, i) => at(error, i + 1))])
  // Copies by square of the map, so whole squares out of view are skipped.
  const order = Array.from({ length: model.copies }, (_, i) => {
    const x = Math.floor(matrices[i * 12 + 3] / COPY_SQUARE)
    const z = Math.floor(matrices[i * 12 + 11] / COPY_SQUARE)
    return { i, x, z, along: matrices[i * 12 + 3] }
  }).sort((a, b) => a.x - b.x || a.z - b.z || a.along - b.along)
  const groups: number[] = []
  const rows = new DataView(new ArrayBuffer(model.copies * COPY_BYTES))
  order.forEach(({ i, x, z }, to) => {
    if (!groups.length || groups.at(-4) !== x || groups.at(-3) !== z) groups.push(x, z, copyCount + to, 0)
    groups[groups.length - 1]++
    const m = matrices.subarray(i * 12, i * 12 + 12)
    const base = to * COPY_BYTES
    for (let k = 0; k < 3; k++) rows.setFloat32(base + k * 4, m[k * 4 + 3], true)
    const most = Math.max(...[0, 1, 2, 4, 5, 6, 8, 9, 10].map((k) => Math.abs(m[k])), 1e-6)
    rows.setFloat32(base + 12, most, true)
    for (let row = 0; row < 3; row++) for (let k = 0; k < 3; k++) rows.setInt16(base + 16 + (row * 3 + k) * 2, Math.round((m[row * 4 + k] / most) * 32767), true)
  })
  copyRows.push(new Uint8Array(rows.buffer))
  copyCount += model.copies
  header.models.push({ size: round(size / scale), levels: levels.map(({ soup, error }) => mesh(soup, error / scale)), groups })
}

/** A model where a copy of it stands. */
function transformed(soup: Soup, m: Float32Array): Soup {
  const vertices = soup.vertices.slice()
  for (let i = 0; i < vertices.length; i += STRIDE) {
    const [x, y, z] = [soup.vertices[i], soup.vertices[i + 1], soup.vertices[i + 2]]
    for (let k = 0; k < 3; k++) vertices[i + k] = m[k * 4] * x + m[k * 4 + 1] * y + m[k * 4 + 2] * z + m[k * 4 + 3]
  }
  // Its own repeats, so a square full of models keeps within 16 bits.
  const shift = repeats(soup)
  for (let i = 0; i < vertices.length; i += STRIDE) for (let k = 0; k < 2; k++) vertices[i + 3 + k] -= shift[k]
  // Mirrored, its fronts would be its backs.
  const turn = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8])
  return { vertices, materials: soup.materials, indices: turn < 0 ? soup.indices.slice().reverse() : soup.indices }
}

for (const square of merged.values()) {
  const levels = worthwhile(square.map((soups, i) => ({ soup: joined(soups), error: MERGED_ERRORS[i] })))
  if (levels.length) header.merged.push({ levels: levels.map(({ soup, error }) => mesh(soup, error)) })
}

if (copyCount) {
  const rows = new Uint8Array(copyCount * COPY_BYTES)
  let at = 0
  for (const r of copyRows) {
    rows.set(r, at)
    at += r.length
  }
  header.copies = block(MeshoptEncoder.encodeVertexBuffer(rows, copyCount, COPY_BYTES), copyCount)
}

const json = new TextEncoder().encode(JSON.stringify(header))
const jsonBytes = Math.ceil(json.length / 4) * 4
const out = new Uint8Array(8 + jsonBytes + written)
new DataView(out.buffer).setUint32(0, MAGIC, true)
new DataView(out.buffer).setUint32(4, jsonBytes, true)
out.fill(32, 8, 8 + jsonBytes)
out.set(json, 8)
let at = 8 + jsonBytes
for (const b of blocks) {
  out.set(b, at)
  at += b.length
}
writeFileSync(output, out)
console.log(`packed ${header.models.length} models in ${copyCount} places and ${header.merged.length} squares of others: ${trianglesWritten} triangles, ${(out.length / 1e6).toFixed(1)} MB`)
