// Loads and unpacks a map's 3D models off the UI thread (see `objects3d.ts`).

import { MeshoptDecoder } from 'meshoptimizer/decoder'
import { unpackObjects, type TextureSheet, type Unpacked } from './objects3d'

export interface ObjectsRequest {
  files: string[]
  textures?: TextureSheet & { sharp?: TextureSheet }
}

/** Textures of one size, one after the other. */
export interface Pictures {
  data: Uint8Array<ArrayBuffer>
  tile: number
  count: number
}

/** `sharp` has the first textures, and `plain` the ones after those. */
export type ObjectsReply = { objects: Unpacked; plain: Pictures | null; sharp: Pictures | null } | { error: string }

self.onmessage = async ({ data }: MessageEvent<ObjectsRequest>) => {
  try {
    const { textures } = data
    const [files, [plain, sharp]] = await Promise.all([
      Promise.all(data.files.map(async (file) => (await load(file)).arrayBuffer())),
      readSheets(textures),
      MeshoptDecoder.ready,
    ])
    const objects = unpackObjects(files, MeshoptDecoder)
    const reply: ObjectsReply = { objects, plain, sharp }
    const { vertices, indices, copies, spheres, scales, groups, squares } = objects
    const arrays = [vertices, indices, copies, spheres, scales, squares, ...Object.values(groups), ...[plain, sharp].flatMap((p) => (p ? [p.data] : []))]
    self.postMessage(reply, { transfer: arrays.map((a) => a.buffer) })
  } catch (e) {
    self.postMessage({ error: String(e) } satisfies ObjectsReply)
  }
}

async function load(url: string): Promise<Response> {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`)
  return r
}

/** One sheet after the other: each takes tens of megabytes, and as much again while it's cut up. */
async function readSheets(textures: ObjectsRequest['textures']): Promise<[plain: Pictures | null, sharp: Pictures | null]> {
  if (!textures) return [null, null]
  const sharp = textures.sharp ? await readTextures(textures.sharp, 0) : null
  return [await readTextures(textures, sharp?.count ?? 0), sharp]
}

/** The textures of a sheet, from the number `from` on, one after the other as a texture array
 * takes them. Colours are times their alpha: whatever is in the gaps of a leaf would otherwise
 * end up in its edges, and in all of it from far away. */
async function readTextures({ file, tile, columns, count }: TextureSheet, from: number): Promise<Pictures | null> {
  if (from >= count) return null
  const bitmap = await createImageBitmap(await (await load(file)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const ctx = new OffscreenCanvas(columns * tile, tile).getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('no 2d canvas')
  const data = new Uint8Array((count - from) * tile * tile * 4)
  const out = new Uint32Array(data.buffer)
  for (let row = Math.floor(from / columns); row * columns < count; row++) {
    ctx.clearRect(0, 0, columns * tile, tile)
    ctx.drawImage(bitmap, 0, -row * tile)
    const pixels = new Uint32Array(ctx.getImageData(0, 0, columns * tile, tile).data.buffer)
    for (let i = Math.max(from, row * columns); i < Math.min((row + 1) * columns, count); i++) {
      for (let y = 0; y < tile; y++) {
        const at = (y * columns + (i - row * columns)) * tile
        out.set(pixels.subarray(at, at + tile), ((i - from) * tile + y) * tile)
      }
    }
  }
  bitmap.close()
  for (let i = 3; i < data.length; i += 4) {
    const alpha = data[i]
    if (alpha < 255) for (let k = i - 3; k < i; k++) data[k] = (data[k] * alpha) / 255 + 0.5
  }
  return { data, tile, count: count - from }
}
