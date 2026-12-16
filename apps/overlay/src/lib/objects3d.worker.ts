// Loads and unpacks a map's 3D models off the UI thread (see `objects3d.ts`).

import { MeshoptDecoder } from 'meshoptimizer/decoder'
import { unpackObjects, type Unpacked } from './objects3d'

export interface ObjectsRequest {
  file: string
  textures?: { url: string; tile: number; columns: number; count: number }
}

export type ObjectsReply = { objects: Unpacked; textures: Uint8Array<ArrayBuffer> | null } | { error: string }

self.onmessage = async ({ data }: MessageEvent<ObjectsRequest>) => {
  try {
    const [file, textures] = await Promise.all([load(data.file), data.textures ? readTextures(data.textures) : null, MeshoptDecoder.ready])
    const objects = unpackObjects(await file.arrayBuffer(), MeshoptDecoder)
    const reply: ObjectsReply = { objects, textures }
    const { vertices, indices, copies, spheres, scales, groups, squares } = objects
    const arrays = [vertices, indices, copies, spheres, scales, squares, ...Object.values(groups), ...(textures ? [textures] : [])]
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

/** The sheet's textures one after the other, as a texture array takes them. Colours are
 * times their alpha: whatever is in the gaps of a leaf would otherwise end up in its edges,
 * and in all of it from far away. */
async function readTextures({ url, tile, columns, count }: NonNullable<ObjectsRequest['textures']>): Promise<Uint8Array<ArrayBuffer>> {
  const bitmap = await createImageBitmap(await (await load(url)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const ctx = new OffscreenCanvas(columns * tile, tile).getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('no 2d canvas')
  const out = new Uint8Array(count * tile * tile * 4)
  for (let first = 0; first < count; first += columns) {
    ctx.clearRect(0, 0, columns * tile, tile)
    ctx.drawImage(bitmap, 0, -(first / columns) * tile)
    const row = ctx.getImageData(0, 0, columns * tile, tile).data
    for (let i = first; i < Math.min(first + columns, count); i++) {
      for (let y = 0; y < tile; y++) {
        const from = (y * columns + (i - first)) * tile * 4
        let to = (i * tile + y) * tile * 4
        for (let at = from; at < from + tile * 4; at += 4) {
          const alpha = row[at + 3]
          for (let k = 0; k < 3; k++) out[to++] = (row[at + k] * alpha) / 255 + 0.5
          out[to++] = alpha
        }
      }
    }
  }
  bitmap.close()
  return out
}
