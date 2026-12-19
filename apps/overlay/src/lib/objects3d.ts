// The models that stand on the ground of the 3D view (`games/<id>/3d/objects.bin`): the
// file's format, which `scripts/pack-models.ts` writes, and reading it.

/** How a map pack describes its models (`objects` in `3d/index.json`). */
export interface ObjectsInfo {
  /** Model file, relative to the game folder. */
  file: string
  /** Another one with the small models, which are only drawn close to the camera. */
  near?: string
  /** A sheet of square textures, in the order materials number them, and larger pictures of
   * the first ones. */
  textures?: TextureSheet & { sharp?: TextureSheet }
  look: ObjectsLook
}

export interface TextureSheet {
  file: string
  /** Pixels a side of each texture. */
  tile: number
  columns: number
  count: number
}

/** How the models are coloured, so they match the game's own map picture. */
export interface ObjectsLook {
  /** A texture's colour `c` (0..1) is shown as `gain * c ** gamma`. */
  gain: number
  gamma: number
  /** How strongly light and shade differ: the light is raised to this power. */
  contrast?: number
  /** Colours by height, `[height, r, g, b]` from the lowest: what a material's `share` goes over. */
  ramp?: [number, number, number, number][]
  /** Snow on what faces the sky, from the height `from` and whole `fade` metres above that. */
  snow?: { from: number; fade: number; color: [number, number, number] }
  /**
   * Models below `level` are seen through water: `shallow` near the top and `deep` from
   * `deepest` metres down. `most` of a thing shows just under it, and a third of that after
   * every `clear` metres.
   */
  water?: { level: number; shallow: [number, number, number]; deep: [number, number, number]; deepest: number; clear: number; most: number }
}

export const MAGIC = 0x314f_4d47 // "GMO1" little-endian
export const VERTEX_BYTES = 16
/** Where a vertex keeps its normal, two signed bytes (octahedral). */
export const NORMAL_OFFSET = 12
export const COPY_BYTES = 36
/** The most vertices 16-bit indices reach: their highest number means something else to WebGL. */
export const NARROW_VERTICES = 65535
/** Steps of a stored texture coordinate to one repeat of the texture. */
export const UV_STEPS = 512

/** Where a compressed block is: byte offset, byte length and how many it holds. */
export type Block = [offset: number, bytes: number, count: number]

export interface PackedMesh {
  /** How far its surface strays from the game's model (the model's own units). */
  error: number
  min: [number, number, number]
  max: [number, number, number]
  vertices: Block
  indices: Block
}

export interface ObjectsHeader {
  version: 1
  /** These are the small models: the longest side of the largest one (world units). */
  near?: number
  /** Side of the squares `groups` are made of (world units). */
  square: number
  /** Texture (-1: none), colour, the alpha below which it's a gap (0: there are none), share,
   * whether only its front is drawn (1) or its back too (0), and how much of it glows: shows
   * its colour whatever the light (left out: none). */
  materials: number[][]
  /** Models with many copies, finest level first. */
  models: {
    size: number
    levels: PackedMesh[]
    /** Where its copies are: square x, square z, first copy, count; and so on. */
    groups: number[]
  }[]
  copies: Block
  /** Squares of models put in place and merged, finest level first. */
  merged: { levels: PackedMesh[] }[]
}

/** The header of a model file, and the bytes its blocks are in. */
export function readObjects(buffer: ArrayBuffer): { header: ObjectsHeader; blocks: Uint8Array } {
  const view = new DataView(buffer)
  if (buffer.byteLength < 8 || view.getUint32(0, true) !== MAGIC) throw new Error('not a GMO1 model file')
  const length = view.getUint32(4, true)
  if (8 + length > buffer.byteLength) throw new Error('truncated model file')
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length))) as ObjectsHeader
  if (header.version !== 1) throw new Error(`model file version ${String(header.version)}`)
  return { header, blocks: new Uint8Array(buffer, 8 + length) }
}

/** A mesh in the unpacked buffers. */
export interface MeshPart {
  error: number
  min: [number, number, number]
  span: [number, number, number]
  /** Byte offsets into `Unpacked.vertices`, of the vertex its indices count from, and into
   * `Unpacked.indices`. As many meshes as 16 bits allow count from the same vertex: going from
   * one to another is slow for the graphics card. */
  vertices: number
  indices: number
  count: number
  /** Its first `solid` indices are of surfaces without a back, and the next `open` of ones
   * that show from both sides. The rest have gaps. */
  solid: number
  open: number
  /** Whether its indices are 32 bits wide. */
  wide: boolean
}

/** Copies in a row of the texture the graphics card reads them from. */
export const COPIES_PER_ROW = 512

/** A model file ready for the graphics card. Axes are east, up, north throughout, and a box is
 * six numbers: its lowest corner and its highest. */
export interface Unpacked {
  vertices: Uint8Array<ArrayBuffer>
  indices: Uint8Array<ArrayBuffer>
  /** 12 floats a copy, the rows of its 3x4 matrix, then one that leaves things in place, and
   * nothing up to a whole `COPIES_PER_ROW`. */
  copies: Float32Array<ArrayBuffer>
  /** A ball around each copy: its middle and radius. */
  spheres: Float32Array<ArrayBuffer>
  /** How much larger each copy is than its model. */
  scales: Float32Array<ArrayBuffer>
  materials: number[][]
  /** `first` and `count` of its groups, and how many `copies` those have. `mirrored`: all of
   * them are, so their fronts are the other way round. `near`: as in the header, or 0. */
  models: { size: number; levels: MeshPart[]; first: number; count: number; copies: number; mirrored: boolean; near: number }[]
  groups: Groups
  /** A box around all that stands on each square of the map. */
  squares: Float64Array<ArrayBuffer>
  merged: { levels: MeshPart[]; box: Float64Array<ArrayBuffer>; near: number }[]
}

/** The copies of one model on one square of the map make a group. */
export interface Groups {
  /** First copy and count. */
  copies: Uint32Array<ArrayBuffer>
  boxes: Float64Array<ArrayBuffer>
  /** The largest of their `scales`. */
  largest: Float32Array<ArrayBuffer>
  /** Which of `Unpacked.squares` they're on. */
  squares: Uint32Array<ArrayBuffer>
}

interface Decoder {
  decodeVertexBuffer(target: Uint8Array, count: number, size: number, source: Uint8Array): void
  decodeIndexBuffer(target: Uint8Array, count: number, size: number, source: Uint8Array): void
}

/** Unpacks a map's model files as one. They number the same materials. */
export function unpackObjects(buffers: ArrayBuffer[], decoder: Decoder): Unpacked {
  const files = buffers.map(readObjects)
  const { materials } = files[0].header
  // Those of one level of detail together, as they're drawn together.
  const all = files
    .flatMap(({ header, blocks }) => [...header.models, ...header.merged].flatMap(({ levels }) => levels.map((mesh, level) => ({ mesh, level, blocks }))))
    .sort((a, b) => a.level - b.level)
  const wide = (m: PackedMesh) => m.vertices[2] > NARROW_VERTICES
  const indexBytes = (m: PackedMesh) => (m.indices[2] * (wide(m) ? 4 : 2) + 3) & ~3
  const vertices = new Uint8Array(all.reduce((n, { mesh }) => n + mesh.vertices[2] * VERTEX_BYTES, 0))
  const indices = new Uint8Array(all.reduce((n, { mesh }) => n + indexBytes(mesh), 0))
  const materialOf = new Uint16Array(vertices.buffer)
  const kinds = Uint8Array.from(materials, kindOf)
  let v = 0
  let i = 0
  let from = 0
  const part = (m: PackedMesh, blocks: Uint8Array): MeshPart => {
    const source = ([offset, bytes]: Block) => blocks.subarray(offset, offset + bytes)
    const [, , vertexCount] = m.vertices
    const [, , count] = m.indices
    const size = wide(m) ? 4 : 2
    decoder.decodeVertexBuffer(vertices.subarray(v, v + vertexCount * VERTEX_BYTES), vertexCount, VERTEX_BYTES, source(m.vertices))
    decoder.decodeIndexBuffer(indices.subarray(i, i + count * size), count, size, source(m.indices))
    const list = wide(m) ? new Uint32Array(indices.buffer, i, count) : new Uint16Array(indices.buffer, i, count)
    const [solid, open] = sortByKind(list, materialOf.subarray(v / 2, (v + vertexCount * VERTEX_BYTES) / 2), kinds)
    if ((v - from) / VERTEX_BYTES + vertexCount > NARROW_VERTICES) from = v
    const before = (v - from) / VERTEX_BYTES
    if (before) for (let k = 0; k < count; k++) list[k] += before
    const out: MeshPart = {
      error: m.error,
      min: m.min,
      span: [m.max[0] - m.min[0], m.max[1] - m.min[1], m.max[2] - m.min[2]],
      vertices: from,
      indices: i,
      count,
      solid,
      open,
      wide: wide(m),
    }
    v += vertexCount * VERTEX_BYTES
    i += indexBytes(m)
    return out
  }
  const parts = new Map(all.map(({ mesh, blocks }) => [mesh, part(mesh, blocks)]))
  const partsOf = (levels: PackedMesh[]) => levels.map((m) => parts.get(m)!)

  const copyCount = files.reduce((n, { header }) => n + header.copies[2], 0)
  const copies = new Float32Array(Math.ceil((copyCount + 1) / COPIES_PER_ROW) * COPIES_PER_ROW * 12)
  copies.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], copyCount * 12)
  const spheres = new Float32Array(copyCount * 4)
  const scales = new Float32Array(copyCount)
  const models: Unpacked['models'] = []
  const merged: Unpacked['merged'] = []
  const groups = { copies: [] as number[], boxes: [] as number[], largest: [] as number[], squares: [] as number[] }
  const squares = new Map<string, { index: number; box: Float64Array }>()
  let start = 0
  files.forEach(({ header, blocks }, file) => {
    const near = header.near ?? 0
    const [offset, bytes, count] = header.copies
    const rows = new Uint8Array(count * COPY_BYTES)
    if (count) decoder.decodeVertexBuffer(rows, count, COPY_BYTES, blocks.subarray(offset, offset + bytes))
    readCopies(rows, count, copies, start)
    for (const { size, levels: packed, groups: placed } of header.models) {
      const levels = partsOf(packed)
      const halves = [false, true].map((mirrored) => ({ mirrored, groups: [] as { key: string; first: number; count: number }[] }))
      for (let at = 0; at < placed.length; at += 4) {
        const first = start + placed[at + 2]
        const plain = mirroredLast(copies, first, placed[at + 3])
        const key = `${file},${placed[at]},${placed[at + 1]}`
        if (plain) halves[0].groups.push({ key, first, count: plain })
        if (plain < placed[at + 3]) halves[1].groups.push({ key, first: first + plain, count: placed[at + 3] - plain })
      }
      for (const { mirrored, groups: own } of halves) {
        if (!own.length) continue
        models.push({ size, levels, first: groups.largest.length, count: own.length, copies: own.reduce((n, g) => n + g.count, 0), mirrored, near })
        for (const { key, first, count } of own) {
          groups.largest.push(measureCopies(copies, first, count, levels[0], spheres, scales))
          const box = boxAround(copies, first, count, levels[0])
          const square = squares.get(key) ?? { index: squares.size, box: box.slice() }
          squares.set(key, square)
          for (let k = 0; k < 3; k++) {
            square.box[k] = Math.min(square.box[k], box[k])
            square.box[3 + k] = Math.max(square.box[3 + k], box[3 + k])
          }
          groups.copies.push(first, count)
          groups.boxes.push(...box)
          groups.squares.push(square.index)
        }
      }
    }
    for (const { levels } of header.merged) {
      const { min, max } = levels[0]
      merged.push({ levels: partsOf(levels), box: new Float64Array([...min, ...max]), near })
    }
    start += count
  })
  const squareBoxes = new Float64Array(squares.size * 6)
  for (const { index, box } of squares.values()) squareBoxes.set(box, index * 6)
  return {
    vertices,
    indices,
    copies,
    spheres,
    scales,
    materials,
    models,
    groups: {
      copies: new Uint32Array(groups.copies),
      boxes: new Float64Array(groups.boxes),
      largest: new Float32Array(groups.largest),
      squares: new Uint32Array(groups.squares),
    },
    squares: squareBoxes,
    merged,
  }
}

/** What a material's surfaces are, as `MeshPart` has them in order: 0 solid, 1 open, 2 with gaps. */
const kindOf = ([, , , , clip, , solid]: number[]) => (clip > 0 ? 2 : solid ? 0 : 1)

/** Puts a mesh's triangles in the order of their materials' kinds, and otherwise leaves them in
 * theirs. `materialOf`: its vertices, two bytes at a time. Says how many indices are of the first
 * two kinds. */
function sortByKind(indices: Uint16Array | Uint32Array, materialOf: Uint16Array, kinds: Uint8Array): [solid: number, open: number] {
  const step = VERTEX_BYTES / 2
  const kind = (index: number) => kinds[materialOf[index * step + 3]]
  const counts = [0, 0, 0]
  for (let i = 0; i < indices.length; i += 3) counts[kind(indices[i])] += 3
  if (!counts.includes(indices.length)) {
    const from = indices.slice()
    const to = [0, counts[0], counts[0] + counts[1]]
    for (let i = 0; i < from.length; i += 3) {
      const k = kind(from[i])
      indices[to[k]] = from[i]
      indices[to[k] + 1] = from[i + 1]
      indices[to[k] + 2] = from[i + 2]
      to[k] += 3
    }
  }
  return [counts[0], counts[1]]
}

/** Moves the mirrored ones among some copies to their end. Says how many others there are. */
function mirroredLast(copies: Float32Array, first: number, count: number): number {
  let end = first + count
  for (let i = first; i < end; ) {
    const m = copies.subarray(i * 12, i * 12 + 12)
    if (m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]) >= 0) {
      i++
      continue
    }
    const mirrored = m.slice()
    copies.copyWithin(i * 12, --end * 12, end * 12 + 12)
    copies.set(mirrored, end * 12)
  }
  return end - first
}

// These go over every copy, up to half a million of them: plain numbers, and nothing made on
// the way.

/** Works out `spheres` and `scales` for some copies of a model. Says the largest scale. */
function measureCopies(copies: Float32Array, first: number, count: number, { min, span }: MeshPart, spheres: Float32Array, scales: Float32Array): number {
  const radius = Math.hypot(...span) / 2
  const [x, y, z] = span.map((s, k) => min[k] + s / 2)
  let largest = 0
  for (let i = first, at = first * 12; i < first + count; i++, at += 12) {
    let most = 0
    for (let k = at; k < at + 3; k++) most = Math.max(most, copies[k] * copies[k] + copies[k + 4] * copies[k + 4] + copies[k + 8] * copies[k + 8])
    const scale = Math.sqrt(most)
    scales[i] = scale
    largest = Math.max(largest, scale)
    for (let row = 0; row < 3; row++) {
      const r = at + row * 4
      spheres[i * 4 + row] = copies[r] * x + copies[r + 1] * y + copies[r + 2] * z + copies[r + 3]
    }
    spheres[i * 4 + 3] = radius * scale
  }
  return Math.fround(largest)
}

/** The box around some copies of a model. */
function boxAround(copies: Float32Array, first: number, count: number, { min, span }: MeshPart): Float64Array {
  const box = new Float64Array(6).fill(Infinity, 0, 3).fill(-Infinity, 3)
  const [rx, ry, rz] = span.map((s) => s / 2)
  const [x, y, z] = [min[0] + rx, min[1] + ry, min[2] + rz]
  for (let row = 0; row < 3; row++) {
    for (let i = 0, at = first * 12 + row * 4; i < count; i++, at += 12) {
      const middle = copies[at] * x + copies[at + 1] * y + copies[at + 2] * z + copies[at + 3]
      const reach = Math.abs(copies[at]) * rx + Math.abs(copies[at + 1]) * ry + Math.abs(copies[at + 2]) * rz
      box[row] = Math.min(box[row], middle - reach)
      box[3 + row] = Math.max(box[3 + row], middle + reach)
    }
  }
  return box
}

/** Puts a file's copies, from the number `start` on, as the graphics card reads them: 12
 * floats each, the rows of a 3x4 matrix. */
function readCopies(rows: Uint8Array<ArrayBuffer>, count: number, out: Float32Array, start: number) {
  const floats = new Float32Array(rows.buffer)
  const shorts = new Int16Array(rows.buffer)
  for (let i = 0; i < count; i++) {
    const from = (i * COPY_BYTES) / 4
    const to = (start + i) * 12
    const scale = floats[from + 3] / 32767
    for (let row = 0; row < 3; row++) {
      for (let k = 0; k < 3; k++) out[to + row * 4 + k] = shorts[from * 2 + 8 + row * 3 + k] * scale
      out[to + row * 4 + 3] = floats[from + row]
    }
  }
}
