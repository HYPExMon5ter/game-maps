// Where the fog of war stays, as a soft ragged mask over the map. Any part of it can be
// worked out on its own and comes out exactly as it does in the whole: a step while
// exploring redraws the few hundred pixels around it, not the map. Whole numbers
// throughout, so there's no rounding that depends on where a part starts.

import { wispyEdge } from './clouds'
import type { CellRect, Fog } from './fog'

/** How far the fog's edge is blurred before it's broken up, in cells. */
const EDGE_BLUR = 6
/** One wisp at the edge, in cells. */
const WISP_CELLS = 14
/** Largest side of the mask: blurring and breaking up its edge is most of a redraw. */
export const MAX_MASK_SIDE = 1024

/** Part of an image, in its pixels (row 0 is the top). */
export interface PixelRect {
  left: number
  top: number
  width: number
  height: number
}

type Grid = Pick<Fog, 'width' | 'height'>

/** Mask pixels per cell: fewer than one on huge maps, where a cell's edge can't be seen. */
export function maskScale(grid: Grid, maxSide = MAX_MASK_SIDE): number {
  return Math.min(1, maxSide / Math.max(grid.width, grid.height))
}

export function maskSize(grid: Grid, maxSide = MAX_MASK_SIDE): { width: number; height: number } {
  const scale = maskScale(grid, maxSide)
  return { width: Math.round(grid.width * scale), height: Math.round(grid.height * scale) }
}

/**
 * Widths of three box blurs that together look like a Gaussian one (as the SVG filter
 * specification describes it, which is what browsers' own `blur()` follows).
 */
function boxSizes(sigma: number): [number, number, number] {
  const d = Math.max(1, Math.floor((sigma * 3 * Math.sqrt(2 * Math.PI)) / 4 + 0.5))
  return d % 2 === 1 ? [d, d, d] : [d, d, d + 1]
}

const blurOf = (scale: number) => boxSizes(EDGE_BLUR * scale)

/** How many pixels away a cell can still make a difference. */
const reachOf = (sizes: number[]) => sizes.reduce((n, d) => n + d - 1, 0) / 2

/** The part of the mask that changes when `cells` do. */
export function maskAreaOf(grid: Grid, cells: CellRect, maxSide = MAX_MASK_SIDE): PixelRect {
  const { width, height } = maskSize(grid, maxSide)
  const reach = reachOf(blurOf(maskScale(grid, maxSide)))
  const sx = width / grid.width
  const sy = height / grid.height
  const left = Math.max(0, Math.floor(cells.left * sx) - reach)
  const right = Math.min(width, Math.ceil(cells.right * sx) + reach)
  // North up: the bitmap's first row is the mask's last.
  const top = Math.max(0, Math.floor((grid.height - cells.bottom) * sy) - reach)
  const bottom = Math.min(height, Math.ceil((grid.height - cells.top) * sy) + reach)
  return { left, top, width: right - left, height: bottom - top }
}

/** Which cells each pixel of a row or column covers, and how much of each (0..`WEIGHT`). */
const WEIGHT = 64

interface Cover {
  /** For each pixel, the first of its entries in `cells` and `weights` (one more at the end). */
  start: Int32Array
  cells: Int32Array
  weights: Int32Array
}

function coverOf(from: number, count: number, pixels: number, cells: number): Cover {
  const perPixel = cells / pixels
  const start = new Int32Array(count + 1)
  const covered: number[] = []
  const weights: number[] = []
  for (let i = 0; i < count; i++) {
    const a = (from + i) * perPixel
    const b = Math.min(cells, a + perPixel)
    let left = WEIGHT
    const last = Math.ceil(b) - 1
    for (let cell = Math.floor(a); cell <= last; cell++) {
      // The last one takes what rounding leaves, so a pixel's weights always add up.
      const weight = cell === last ? left : Math.round(((Math.min(b, cell + 1) - Math.max(a, cell)) / perPixel) * WEIGHT)
      left -= weight
      covered.push(cell)
      weights.push(weight)
    }
    start[i + 1] = covered.length
  }
  return { start, cells: Int32Array.from(covered), weights: Int32Array.from(weights) }
}

/**
 * Adds how much of each pixel of a mask row the explored cells of one bitmap row cover.
 * Goes by cell rather than by pixel, so land nobody has been to costs next to nothing.
 */
function addExplored(out: Int32Array, bits: Uint8Array, row: number, across: Spread, weight: number) {
  const { first, last, pixel, weights, spill } = across
  for (let cell = first; cell <= last; cell++) {
    const i = row + cell
    const byte = bits[i >> 3]
    if (byte === 0) {
      cell += 7 - (i & 7) // the rest of the byte
      continue
    }
    if (!(byte & (1 << (i & 7)))) continue
    const c = cell - first
    const px = pixel[c]
    out[px] += weight * weights[c]
    if (spill[c]) out[px + 1] += weight * spill[c]
  }
}

/** A `Cover` the other way around: the pixel each cell is in, and what's in the next one. */
interface Spread {
  first: number
  last: number
  pixel: Int32Array
  weights: Int32Array
  spill: Int32Array
}

function spreadOf({ start, cells, weights }: Cover): Spread {
  const first = cells[0]
  const last = cells[cells.length - 1]
  const spread: Spread = { first, last, pixel: new Int32Array(last - first + 1).fill(-1), weights: new Int32Array(last - first + 1), spill: new Int32Array(last - first + 1) }
  for (let px = 0; px < start.length - 1; px++) {
    for (let i = start[px]; i < start[px + 1]; i++) {
      const c = cells[i] - first
      if (spread.pixel[c] < 0) {
        spread.pixel[c] = px
        spread.weights[c] = weights[i]
      } else {
        spread.spill[c] = weights[i]
      }
    }
  }
  return spread
}

/** Sums of `size` neighbours along each row, in place; rows come out `size - 1` shorter. */
function sumRows(buf: Int32Array, stride: number, width: number, height: number, size: number) {
  const out = width - size + 1
  for (let y = 0; y < height; y++) {
    const row = y * stride
    let sum = 0
    for (let x = 0; x < size; x++) sum += buf[row + x]
    for (let x = 0; x < out; x++) {
      const drop = buf[row + x]
      buf[row + x] = sum
      sum += (x + size < width ? buf[row + x + size] : 0) - drop
    }
  }
}

/** The same down each column. */
function sumColumns(buf: Int32Array, stride: number, width: number, height: number, size: number) {
  const out = height - size + 1
  const sums = new Int32Array(width)
  for (let y = 0; y < size; y++) for (let x = 0; x < width; x++) sums[x] += buf[y * stride + x]
  for (let y = 0; y < out; y++) {
    const row = y * stride
    const ahead = (y + size) * stride
    const more = y + size < height
    for (let x = 0; x < width; x++) {
      const drop = buf[row + x]
      buf[row + x] = sums[x]
      sums[x] += (more ? buf[ahead + x] : 0) - drop
    }
  }
}

/** Fog where nothing is known: outside the map too, so blurring doesn't thin it along the rim. */
const FOG = 255

/**
 * Part of the mask as RGBA pixels, north up: alpha 255 where fog stays, 0 where it's
 * cleared, with ragged edges in between.
 */
export function maskPixels(fog: Fog, area?: PixelRect, maxSide = MAX_MASK_SIDE): Uint8ClampedArray<ArrayBuffer> {
  const size = maskSize(fog, maxSide)
  const { left, top, width, height } = area ?? { left: 0, top: 0, ...size }
  const scale = maskScale(fog, maxSide)
  const boxes = blurOf(scale)
  const reach = reachOf(boxes)
  const stride = width + reach * 2
  const rows = height + reach * 2
  const buf = new Int32Array(stride * rows).fill(FOG)

  // What's explored, as far around the area as the blur reaches.
  const x0 = Math.max(0, left - reach)
  const x1 = Math.min(size.width, left + width + reach)
  const y0 = Math.max(0, top - reach)
  const y1 = Math.min(size.height, top + height + reach)
  const across = spreadOf(coverOf(x0, x1 - x0, size.width, fog.width))
  const down = coverOf(y0, y1 - y0, size.height, fog.height)
  const explored = new Int32Array(x1 - x0)
  for (let y = y0; y < y1; y++) {
    explored.fill(0)
    for (let v = down.start[y - y0]; v < down.start[y - y0 + 1]; v++) {
      addExplored(explored, fog.bits, (fog.height - 1 - down.cells[v]) * fog.width, across, down.weights[v])
    }
    const row = (y - top + reach) * stride + (x0 - left + reach)
    for (let x = 0; x < explored.length; x++) {
      if (explored[x] !== 0) buf[row + x] = FOG - Math.round((explored[x] * FOG) / (WEIGHT * WEIGHT))
    }
  }

  let w = stride
  let h = rows
  for (const d of boxes) {
    sumRows(buf, stride, w, h, d)
    w -= d - 1
  }
  for (const d of boxes) {
    sumColumns(buf, stride, w, h, d)
    h -= d - 1
  }

  const total = boxes.reduce((n, d) => n * d * d, 1)
  const out = new Uint8ClampedArray(new ArrayBuffer(width * height * 4))
  for (let y = 0, i = 3; y < height; y++) {
    const row = y * stride
    for (let x = 0; x < width; x++, i += 4) out[i] = buf[row + x] / total
  }
  wispyEdge(out, width, height, WISP_CELLS * scale, left, top)
  return out
}
