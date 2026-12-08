// How the fog of war looks: a bank of cloud over the map, thinning into wisps at the edge
// of what's been explored. Pure pixels, the same every time; `map/MapView` puts them
// together on a canvas.

/** Dark gaps and bright tops of the clouds. */
const SHADOW: [number, number, number] = [62, 74, 90]
const LIGHT: [number, number, number] = [168, 178, 190]
/** How far in from the edge the clouds fade out, as a share of the map. */
const EDGE_FADE = 0.12
/** Around the map, so the clouds don't stop at a hard edge. */
export const CLOUD_BACKGROUND = `rgb(${SHADOW.join(',')})`

/** A repeatable random value in 0..1 for a grid point. */
function hash(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 0xffffffff
}

const smooth = (t: number) => t * t * (3 - 2 * t)

function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = smooth(x - ix)
  const fy = smooth(y - iy)
  const h00 = hash(ix, iy)
  const h01 = hash(ix, iy + 1)
  const top = h00 + (hash(ix + 1, iy) - h00) * fx
  const bottom = h01 + (hash(ix + 1, iy + 1) - h01) * fx
  return top + (bottom - top) * fy
}

/** Layered noise, 0..1: big shapes with finer detail on top. */
export function fractalNoise(x: number, y: number, octaves: number): number {
  let sum = 0
  let total = 0
  let amplitude = 1
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x, y) * amplitude
    total += amplitude
    amplitude *= 0.5
    x = x * 2 + 17
    y = y * 2 + 31
  }
  return sum / total
}

/** Opaque cloud as RGBA pixels, so nothing under it shows. `size`: pixels per cloud. */
export function cloudPixels(width: number, height: number, size: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(new ArrayBuffer(width * height * 4))
  const invSize = 1 / size
  const invEdge = 1 / (Math.min(width, height) * EDGE_FADE)
  const s0 = SHADOW[0]
  const s1 = SHADOW[1]
  const s2 = SHADOW[2]
  const d0 = LIGHT[0] - s0
  const d1 = LIGHT[1] - s1
  const d2 = LIGHT[2] - s2
  const wMax = width - 1
  const hMax = height - 1
  let o = 0
  for (let y = 0; y < height; y++) {
    const sy = y * invSize
    const edgeY = y < hMax - y ? y : hMax - y
    for (let x = 0; x < width; x++) {
      const sx = x * invSize
      // Warping by more noise makes billows instead of even blobs.
      const warp = fractalNoise(sx + 7, sy + 3, 3) * 0.55
      const n = fractalNoise(sx + warp, sy - warp, 6)
      // Toward the shadow color at the edges, to meet what's around the map.
      const edgeX = x < wMax - x ? x : wMax - x
      const rawEdge = (edgeX < edgeY ? edgeX : edgeY) * invEdge
      const edge = rawEdge >= 1 ? 1 : rawEdge
      const rawN = (n - 0.28) / 0.44
      const clampedN = rawN <= 0 ? 0 : rawN >= 1 ? 1 : rawN
      const t = smooth(clampedN) * smooth(edge)
      out[o] = s0 + d0 * t
      out[o + 1] = s1 + d1 * t
      out[o + 2] = s2 + d2 * t
      out[o + 3] = 255
      o += 4
    }
  }
  return out
}

const wispFieldCache = new Map<string, Float32Array>()

function wispField(width: number, height: number, size: number): Float32Array {
  const key = `${width}x${height}x${size}`
  let field = wispFieldCache.get(key)
  if (!field) {
    // Keep at most 2 cached fields (e.g. full + mini or map switch) to bound memory.
    if (wispFieldCache.size >= 2) {
      const oldest = wispFieldCache.keys().next().value
      if (oldest !== undefined) wispFieldCache.delete(oldest)
    }
    field = new Float32Array(width * height)
    const invSize = 1 / size
    let idx = 0
    for (let y = 0; y < height; y++) {
      const sy = y * invSize
      for (let x = 0; x < width; x++) {
        field[idx++] = (fractalNoise(x * invSize, sy, 4) - 0.5) * 0.9
      }
    }
    wispFieldCache.set(key, field)
  }
  return field
}

/**
 * Turns a blurred fog mask (RGBA, alpha 255 = fog) into a ragged edge in place: noise moves
 * where the fog ends, so it breaks up into wisps. `size`: pixels per wisp. Solid fog and
 * clear ground stay as they are.
 */
export function wispyEdge(mask: Uint8ClampedArray, width: number, height: number, size: number) {
  const field = wispField(width, height, size)
  const total = width * height
  for (let p = 0; p < total; p++) {
    const i = p * 4 + 3
    const raw = mask[i]
    if (raw === 0 || raw === 255) continue
    const shifted = raw / 255 + field[p]
    const u = (shifted - 0.15) / 0.7
    mask[i] = u <= 0 ? 0 : u >= 1 ? 255 : smooth(u) * 255
  }
}
