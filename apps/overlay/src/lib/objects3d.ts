// The models that stand on the ground of the 3D view (`games/<id>/3d/objects.bin`): the
// file's format, which `scripts/pack-models.ts` writes, and reading it.

/** How a map pack describes its models (`objects` in `3d/index.json`). */
export interface ObjectsInfo {
  /** Model file, relative to the game folder. */
  file: string
  /** A sheet of square textures, in the order materials number them. */
  textures?: { file: string; tile: number; columns: number; count: number }
  look: ObjectsLook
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
  /** Side of the squares `groups` are made of (world units). */
  square: number
  /** Texture (-1: none), colour, the alpha below which it's a gap (0: there are none), share,
   * and whether only its front is drawn (1) or its back too (0). */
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
  /** Byte offsets into `Unpacked.vertices` and `Unpacked.indices`. */
  vertices: number
  indices: number
  count: number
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
  /** `first` and `count` of its groups, and how many `copies` those have. */
  models: { size: number; levels: MeshPart[]; first: number; count: number; copies: number }[]
  groups: Groups
  /** A box around all that stands on each square of the map. */
  squares: Float64Array<ArrayBuffer>
  merged: { levels: MeshPart[]; box: Float64Array<ArrayBuffer> }[]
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

export function unpackObjects(buffer: ArrayBuffer, decoder: Decoder): Unpacked {
  const { header, blocks } = readObjects(buffer)
  const all = [...header.models, ...header.merged].flatMap((m) => m.levels)
  const wide = (m: PackedMesh) => m.vertices[2] > NARROW_VERTICES
  const indexBytes = (m: PackedMesh) => (m.indices[2] * (wide(m) ? 4 : 2) + 3) & ~3
  const vertices = new Uint8Array(all.reduce((n, m) => n + m.vertices[2] * VERTEX_BYTES, 0))
  const indices = new Uint8Array(all.reduce((n, m) => n + indexBytes(m), 0))
  const source = ([offset, bytes]: Block) => blocks.subarray(offset, offset + bytes)
  let v = 0
  let i = 0
  const part = (m: PackedMesh): MeshPart => {
    const [, , vertexCount] = m.vertices
    const [, , count] = m.indices
    decoder.decodeVertexBuffer(vertices.subarray(v, v + vertexCount * VERTEX_BYTES), vertexCount, VERTEX_BYTES, source(m.vertices))
    decoder.decodeIndexBuffer(indices.subarray(i, i + count * (wide(m) ? 4 : 2)), count, wide(m) ? 4 : 2, source(m.indices))
    const out: MeshPart = {
      error: m.error,
      min: m.min,
      span: [m.max[0] - m.min[0], m.max[1] - m.min[1], m.max[2] - m.min[2]],
      vertices: v,
      indices: i,
      count,
      wide: wide(m),
    }
    v += vertexCount * VERTEX_BYTES
    i += indexBytes(m)
    return out
  }

  const [, , copyCount] = header.copies
  const rows = new Uint8Array(copyCount * COPY_BYTES)
  if (copyCount) decoder.decodeVertexBuffer(rows, copyCount, COPY_BYTES, source(header.copies))
  const copies = copyMatrices(rows, copyCount)
  copies.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], copyCount * 12)
  const spheres = new Float32Array(copyCount * 4)
  const scales = new Float32Array(copyCount)
  const groupCount = header.models.reduce((n, m) => n + m.groups.length / 4, 0)
  const groups: Groups = {
    copies: new Uint32Array(groupCount * 2),
    boxes: new Float64Array(groupCount * 6),
    largest: new Float32Array(groupCount),
    squares: new Uint32Array(groupCount),
  }
  const squares = new Map<string, { index: number; box: Float64Array }>()
  let g = 0
  const models = header.models.map((model) => {
    const levels = model.levels.map(part)
    const out = { size: model.size, levels, first: g, count: model.groups.length / 4, copies: 0 }
    for (let at = 0; at < model.groups.length; at += 4, g++) {
      const [x, z, first, count] = model.groups.slice(at, at + 4)
      out.copies += count
      groups.copies.set([first, count], g * 2)
      measureCopies(copies, first, count, levels[0], spheres, scales)
      for (let i = first; i < first + count; i++) groups.largest[g] = Math.max(groups.largest[g], scales[i])
      const box = groups.boxes.subarray(g * 6, g * 6 + 6)
      boxAround(copies, first, count, levels[0], box)
      const key = `${x},${z}`
      const square = squares.get(key) ?? { index: squares.size, box: box.slice() }
      squares.set(key, square)
      for (let k = 0; k < 3; k++) {
        square.box[k] = Math.min(square.box[k], box[k])
        square.box[3 + k] = Math.max(square.box[3 + k], box[3 + k])
      }
      groups.squares[g] = square.index
    }
    return out
  })
  const squareBoxes = new Float64Array(squares.size * 6)
  for (const { index, box } of squares.values()) squareBoxes.set(box, index * 6)
  return {
    vertices,
    indices,
    copies,
    spheres,
    scales,
    materials: header.materials,
    models,
    groups,
    squares: squareBoxes,
    merged: header.merged.map((square) => {
      const { min, max } = square.levels[0]
      return { levels: square.levels.map(part), box: new Float64Array([...min, ...max]) }
    }),
  }
}

/** Works out `spheres` and `scales` for some copies of a model. */
function measureCopies(copies: Float32Array, first: number, count: number, { min, span }: MeshPart, spheres: Float32Array, scales: Float32Array) {
  const radius = Math.hypot(...span) / 2
  const middle = span.map((s, k) => min[k] + s / 2)
  for (let i = first; i < first + count; i++) {
    const at = i * 12
    for (let k = 0; k < 3; k++) scales[i] = Math.max(scales[i], Math.hypot(copies[at + k], copies[at + 4 + k], copies[at + 8 + k]))
    for (let row = 0; row < 3; row++) {
      const r = at + row * 4
      spheres[i * 4 + row] = copies[r] * middle[0] + copies[r + 1] * middle[1] + copies[r + 2] * middle[2] + copies[r + 3]
    }
    spheres[i * 4 + 3] = radius * scales[i]
  }
}

/** Makes `box` the one around some copies of a model. */
function boxAround(copies: Float32Array, first: number, count: number, { min, span }: MeshPart, box: Float64Array) {
  box.fill(Infinity, 0, 3).fill(-Infinity, 3, 6)
  for (let i = first; i < first + count; i++) {
    for (let row = 0; row < 3; row++) {
      let middle = copies[i * 12 + row * 4 + 3]
      let reach = 0
      for (let k = 0; k < 3; k++) {
        const m = copies[i * 12 + row * 4 + k]
        middle += m * (min[k] + span[k] / 2)
        reach += Math.abs(m) * (span[k] / 2)
      }
      box[row] = Math.min(box[row], middle - reach)
      box[3 + row] = Math.max(box[3 + row], middle + reach)
    }
  }
}

/** Copies as the graphics card reads them: 12 floats each, the rows of a 3x4 matrix, with room
 * for one more and up to a whole row of its texture. */
export function copyMatrices(rows: Uint8Array, count: number): Float32Array<ArrayBuffer> {
  const view = new DataView(rows.buffer, rows.byteOffset, rows.byteLength)
  const out = new Float32Array(Math.ceil((count + 1) / COPIES_PER_ROW) * COPIES_PER_ROW * 12)
  for (let i = 0; i < count; i++) {
    const at = i * COPY_BYTES
    const scale = view.getFloat32(at + 12, true) / 32767
    for (let row = 0; row < 3; row++) {
      for (let k = 0; k < 3; k++) out[i * 12 + row * 4 + k] = view.getInt16(at + 16 + (row * 3 + k) * 2, true) * scale
      out[i * 12 + row * 4 + 3] = view.getFloat32(at + row * 4, true)
    }
  }
  return out
}
