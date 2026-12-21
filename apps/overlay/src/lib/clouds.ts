// How the fog of war looks: a bank of cloud over the map, thinning into wisps at the edge
// of what's been explored. Pure pixels, the same every time; `lib/fogCanvas` puts them
// together.

/** Dark gaps and bright tops of the clouds. */
const SHADOW: [number, number, number] = [62, 74, 90]
const LIGHT: [number, number, number] = [168, 178, 190]
/** What they come down to from afar. */
export const CLOUD_COLOR = SHADOW.map((v, i) => (v + LIGHT[i]) / 2) as [number, number, number]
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

/** Each octave of `fractalNoise` is twice as fine as the one before, and moved along by this. */
const SHIFT_X = 17
const SHIFT_Y = 31

/** Layered noise, 0..1: big shapes with finer detail on top. */
export function fractalNoise(x: number, y: number, octaves: number): number {
  let sum = 0
  let total = 0
  let amplitude = 1
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x, y) * amplitude
    total += amplitude
    amplitude *= 0.5
    x = x * 2 + SHIFT_X
    y = y * 2 + SHIFT_Y
  }
  return sum / total
}

interface Octave {
  /** The random value at each grid point, row by row from (`x0`, `y0`). */
  values: Float64Array
  x0: number
  y0: number
  width: number
}

/**
 * `fractalNoise` over a known area, with its random values worked out once: a grid square
 * spans many pixels, and hashing its corners again for each is most of the work.
 */
function noiseOver(minX: number, maxX: number, minY: number, maxY: number, octaves: number): (x: number, y: number) => number {
  const layers: Octave[] = []
  let total = 0
  for (let i = 0, scale = 1, shiftX = 0, shiftY = 0; i < octaves; i++) {
    const x0 = Math.floor(minX * scale + shiftX)
    const y0 = Math.floor(minY * scale + shiftY)
    const width = Math.floor(maxX * scale + shiftX) - x0 + 2
    const height = Math.floor(maxY * scale + shiftY) - y0 + 2
    const values = new Float64Array(width * height)
    for (let y = 0, at = 0; y < height; y++) for (let x = 0; x < width; x++) values[at++] = hash(x0 + x, y0 + y)
    layers.push({ values, x0, y0, width })
    total += 0.5 ** i
    scale *= 2
    shiftX = shiftX * 2 + SHIFT_X
    shiftY = shiftY * 2 + SHIFT_Y
  }
  return (x, y) => {
    let sum = 0
    let amplitude = 1
    for (let i = 0; i < octaves; i++) {
      const { values, x0, y0, width } = layers[i]
      const ix = Math.floor(x)
      const iy = Math.floor(y)
      const tx = x - ix
      const ty = y - iy
      const fx = tx * tx * (3 - 2 * tx)
      const at = (iy - y0) * width + ix - x0
      const h00 = values[at]
      const h01 = values[at + width]
      const top = h00 + (values[at + 1] - h00) * fx
      const bottom = h01 + (values[at + width + 1] - h01) * fx
      sum += (top + (bottom - top) * ty * ty * (3 - 2 * ty)) * amplitude
      amplitude *= 0.5
      x = x * 2 + SHIFT_X
      y = y * 2 + SHIFT_Y
    }
    return sum / total
  }
}

/** Noise at a pixel bends where the clouds are sampled by up to this, in clouds. */
const WARP = 0.55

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
  const warpNoise = noiseOver(7, wMax * invSize + 7, 3, hMax * invSize + 3, 3)
  const cloudNoise = noiseOver(0, wMax * invSize + WARP, -WARP, hMax * invSize, 6)
  let o = 0
  for (let y = 0; y < height; y++) {
    const sy = y * invSize
    const edgeY = y < hMax - y ? y : hMax - y
    for (let x = 0; x < width; x++) {
      const sx = x * invSize
      // Warping by more noise makes billows instead of even blobs.
      const warp = warpNoise(sx + 7, sy + 3) * WARP
      const n = cloudNoise(sx + warp, sy - warp)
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

/**
 * Turns a blurred fog mask (RGBA, alpha 255 = fog) into a ragged edge in place: noise moves
 * where the fog ends, so it breaks up into wisps. `size`: pixels per wisp. Solid fog and
 * clear ground stay as they are, and cost nothing. `left` and `top`: where the pixels are in
 * the whole mask, when they're only part of it.
 */
export function wispyEdge(mask: Uint8ClampedArray, width: number, height: number, size: number, left = 0, top = 0) {
  const invSize = 1 / size
  const noise = noiseOver(left * invSize, (left + width - 1) * invSize, top * invSize, (top + height - 1) * invSize, 4)
  let i = 3
  for (let y = 0; y < height; y++) {
    const sy = (top + y) * invSize
    for (let x = 0; x < width; x++, i += 4) {
      const raw = mask[i]
      if (raw === 0 || raw === 255) continue
      const shifted = raw / 255 + (noise((left + x) * invSize, sy) - 0.5) * 0.9
      const u = (shifted - 0.15) / 0.7
      mask[i] = u <= 0 ? 0 : u >= 1 ? 255 : smooth(u) * 255
    }
  }
}
