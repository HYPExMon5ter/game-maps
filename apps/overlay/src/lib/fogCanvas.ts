// Draws the fog of war for the map: clouds, with what's been explored cut out of them. Each
// map keeps one picture and redraws only the part that changed.

import { CLOUD_BACKGROUND, cloudPixels } from './clouds'
import type { CloudRequest } from './clouds.worker'
import { logUiError } from './errors'
import { changedCells, type Fog } from './fog'
import { maskAreaOf, maskPixels, maskSize, MAX_MASK_SIDE, type PixelRect } from './fogMask'
import type { WorldBounds } from './projection'

/** Image pixels per fog cell. */
const SCALE = 2
/** One bank of cloud, in cells. */
const CLOUD_CELLS = 70
/** Largest side of the cloud texture: on huge maps it's stretched instead of redone. */
const MAX_CLOUD_SIDE = 1024
/** Largest side of the finished image. */
const MAX_IMAGE_SIDE = 2048
/** Stretching the mask to the image looks at this many mask pixels around each one. */
const SMOOTHING_REACH = 2

type Grid = Pick<Fog, 'width' | 'height'>

/** Image pixels per cell for a fog: fewer on huge maps, where cells are large anyway. */
export function imageScale(grid: Grid, maxSide = MAX_IMAGE_SIDE): number {
  return Math.min(SCALE, maxSide / Math.max(grid.width, grid.height))
}

/** The part of the image that shows a part of the mask. */
export function imageAreaOf(mask: PixelRect, maskImage: { width: number; height: number }, image: { width: number; height: number }): PixelRect {
  const sx = image.width / maskImage.width
  const sy = image.height / maskImage.height
  const left = Math.max(0, Math.floor((mask.left - SMOOTHING_REACH) * sx))
  const top = Math.max(0, Math.floor((mask.top - SMOOTHING_REACH) * sy))
  const right = Math.min(image.width, Math.ceil((mask.left + mask.width + SMOOTHING_REACH) * sx))
  const bottom = Math.min(image.height, Math.ceil((mask.top + mask.height + SMOOTHING_REACH) * sy))
  return { left, top, width: right - left, height: bottom - top }
}

/** The pixels of a fog's picture (north up) that show a rectangle of the world, whole pixels around it. */
export function holeRect(fog: Fog, hole: WorldBounds, image: { width: number; height: number }): PixelRect {
  const sx = image.width / (fog.width * fog.cell)
  const sy = image.height / (fog.height * fog.cell)
  const left = Math.max(0, Math.floor((hole.minEast - fog.minEast) * sx))
  const right = Math.min(image.width, Math.ceil((hole.maxEast - fog.minEast) * sx))
  const top = Math.max(0, Math.floor((fog.minNorth + fog.height * fog.cell - hole.maxNorth) * sy))
  const bottom = Math.min(image.height, Math.ceil((fog.minNorth + fog.height * fog.cell - hole.minNorth) * sy))
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

const overlaps = (a: PixelRect, b: PixelRect) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height

interface Surface {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
}

function surface(width: number, height: number): Surface {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d canvas')
  return { canvas, ctx }
}

/**
 * The clouds for a size of map, shared by the maps: they never change, so they're only
 * made once, in a worker.
 */
interface Clouds {
  key: string
  canvas: HTMLCanvasElement | null
  ready: Promise<void>
}

let clouds: Clouds | null = null

function cloudsFor(grid: Grid): Clouds {
  const key = `${grid.width}x${grid.height}`
  if (clouds?.key === key) return clouds
  const shrink = Math.min(1, MAX_CLOUD_SIDE / (Math.max(grid.width, grid.height) * SCALE))
  const request: CloudRequest = {
    width: Math.round(grid.width * SCALE * shrink),
    height: Math.round(grid.height * SCALE * shrink),
    size: CLOUD_CELLS * SCALE * shrink,
  }
  const made: Clouds = { key, canvas: null, ready: Promise.resolve() }
  made.ready = paintClouds(request)
    .catch((e: unknown) => {
      logUiError(`cloud worker failed: ${String(e)}`)
      return cloudPixels(request.width, request.height, request.size)
    })
    .then((pixels) => {
      const { canvas, ctx } = surface(request.width, request.height)
      ctx.putImageData(new ImageData(pixels, request.width, request.height), 0, 0)
      made.canvas = canvas
    })
  clouds = made
  return made
}

/** Lets go of the clouds, for when no map shows fog any more. */
export function dropClouds() {
  clouds = null
}

function paintClouds(request: CloudRequest): Promise<Uint8ClampedArray<ArrayBuffer>> {
  return new Promise<Uint8ClampedArray<ArrayBuffer>>((resolve, reject) => {
    const worker = new Worker(new URL('./clouds.worker.ts', import.meta.url), { type: 'module' })
    // Asked once per size of map: nothing is gained by keeping it around.
    const done = () => worker.terminate()
    worker.onmessage = ({ data }: MessageEvent<Uint8ClampedArray<ArrayBuffer>>) => {
      done()
      resolve(data)
    }
    worker.onerror = (e) => {
      done()
      reject(new Error(e.message))
    }
    worker.postMessage(request)
  })
}

/** One map's picture of the fog, north up. */
export class FogPainter {
  #maxSide: number
  #onClouds: () => void
  #image: Surface | null = null
  #mask: Surface | null = null
  #patch: Surface | null = null
  /** What the picture shows: the grid, its explored cells, and whether it has its clouds yet. */
  #grid: { width: number; height: number } | null = null
  #bits: Uint8Array | null = null
  #clouded = false

  /** Parts of the world left out of the picture: they're covered another way. */
  #holes: readonly WorldBounds[]

  /**
   * `maxSide`: largest side of the picture. `onClouds`: called once the clouds have been
   * made, when the fog was drawn without them. `holes`: parts of the world the picture leaves
   * clear, such as floor plans of buildings too small for its cells.
   */
  constructor(onClouds: () => void, maxSide = MAX_IMAGE_SIDE, holes: readonly WorldBounds[] = []) {
    this.#onClouds = onClouds
    this.#maxSide = maxSide
    this.#holes = holes
  }

  /** The whole picture, once there is one. */
  get canvas(): HTMLCanvasElement | null {
    return this.#image?.canvas ?? null
  }

  /** Brings the picture up to date with `fog`. Returns the part that changed, if any did. */
  paint(fog: Fog): PixelRect | null {
    const maskSide = Math.min(MAX_MASK_SIDE, this.#maxSide)
    const { width, height, bits } = fog
    let area: PixelRect | undefined
    const same = this.#grid?.width === width && this.#grid.height === height
    if (!same || !this.#bits || !this.#mask || !this.#image) {
      const scale = imageScale(fog, this.#maxSide)
      const mask = maskSize(fog, maskSide)
      this.#image = surface(Math.round(width * scale), Math.round(height * scale))
      this.#image.ctx.imageSmoothingQuality = 'high'
      this.#mask = surface(mask.width, mask.height)
      this.#grid = { width, height }
      this.#bits = bits.slice()
      this.#clouded = false
    } else {
      const changed = changedCells(this.#bits, bits, width, height)
      const waiting = !this.#clouded && cloudsFor(fog).canvas !== null
      if (!changed && !waiting) return null
      this.#bits.set(bits)
      // Nothing new to cut out, but the clouds have arrived: all of it is drawn again.
      area = changed ? maskAreaOf(fog, changed, maskSide) : { left: 0, top: 0, width: 0, height: 0 }
    }
    const { canvas: mask, ctx: maskCtx } = this.#mask
    const { left, top, width: w, height: h } = area ?? { left: 0, top: 0, width: mask.width, height: mask.height }
    if (w > 0 && h > 0) maskCtx.putImageData(new ImageData(maskPixels(fog, { left, top, width: w, height: h }, maskSide), w, h), left, top)

    const { canvas, ctx } = this.#image
    const sky = this.#sky(fog)
    const whole = !area || (sky !== null && !this.#clouded)
    this.#clouded = sky !== null
    const drawn = whole ? { left: 0, top: 0, width: canvas.width, height: canvas.height } : imageAreaOf({ left, top, width: w, height: h }, mask, canvas)
    ctx.save()
    ctx.beginPath()
    ctx.rect(drawn.left, drawn.top, drawn.width, drawn.height)
    ctx.clip()
    ctx.clearRect(drawn.left, drawn.top, drawn.width, drawn.height)
    if (sky) {
      ctx.drawImage(sky, 0, 0, canvas.width, canvas.height)
    } else {
      // Covered all the same until they're made: nothing unexplored may show through.
      ctx.fillStyle = CLOUD_BACKGROUND
      ctx.fillRect(drawn.left, drawn.top, drawn.width, drawn.height)
    }
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(mask, 0, 0, canvas.width, canvas.height)
    for (const hole of this.#holes) {
      const r = holeRect(fog, hole, canvas)
      if (overlaps(r, drawn)) ctx.clearRect(r.left, r.top, r.width, r.height)
    }
    ctx.restore()
    return drawn
  }

  /** A copy of part of the picture, good until the next one. */
  patch(area: PixelRect): HTMLCanvasElement | null {
    if (!this.#image) return null
    this.#patch ??= surface(area.width, area.height)
    const { canvas, ctx } = this.#patch
    // Setting a size clears it, but with new memory each time: the same size included.
    if (canvas.width === area.width && canvas.height === area.height) ctx.clearRect(0, 0, area.width, area.height)
    else {
      canvas.width = area.width
      canvas.height = area.height
    }
    ctx.drawImage(this.#image.canvas, -area.left, -area.top)
    return canvas
  }

  #sky(fog: Fog): HTMLCanvasElement | null {
    const sky = cloudsFor(fog)
    if (!sky.canvas) void sky.ready.then(this.#onClouds)
    return sky.canvas
  }
}
