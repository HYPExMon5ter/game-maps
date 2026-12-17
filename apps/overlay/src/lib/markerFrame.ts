// The frame a game's HUD draws its markers in (`MarkerArt.frame`), to stand in for the drop the
// app draws. A pack names only the picture, so it's measured once when it loads: where in it the
// teardrop is, and which way its tip points.

/** Where the teardrop is in its picture (pixels), and how far it's turned clockwise to point up. */
export interface FrameShape {
  url: string
  width: number
  height: number
  box: { x: number; y: number; w: number; h: number }
  turn: 0 | 90 | 180 | 270
}

/** A pixel counts as the frame's from this alpha on. */
const SOLID = 64

/**
 * The teardrop in RGBA `pixels`: the box around what's solid, and the turn that puts its tip at
 * the top. The tip is the end of the box with the least of the frame in it. Null for an empty picture.
 */
export function measureFrame(pixels: Uint8ClampedArray, width: number, height: number): Omit<FrameShape, 'url' | 'width' | 'height'> | null {
  let [left, top, right, bottom] = [width, height, -1, -1]
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < SOLID) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  if (right < 0) return null
  const box = { x: left, y: top, w: right - left + 1, h: bottom - top + 1 }
  const solid = (x0: number, y0: number, x1: number, y1: number) => {
    let n = 0
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (pixels[(y * width + x) * 4 + 3] >= SOLID) n++
    return n
  }
  // The outer quarter at each end, along the box's long side.
  const [qw, qh] = [Math.max(1, Math.floor(box.w / 4)), Math.max(1, Math.floor(box.h / 4))]
  const ends: [number, FrameShape['turn']][] =
    box.h >= box.w
      ? [
          [solid(left, top, right + 1, top + qh), 0],
          [solid(left, bottom + 1 - qh, right + 1, bottom + 1), 180],
        ]
      : [
          [solid(right + 1 - qw, top, right + 1, bottom + 1), 270],
          [solid(left, top, left + qw, bottom + 1), 90],
        ]
  return { box, turn: ends[0][0] <= ends[1][0] ? ends[0][1] : ends[1][1] }
}

const shapes = new Map<string, FrameShape | null>()
const loading = new Map<string, Promise<FrameShape | null>>()

/** The shape of the frame at `url` if it's been measured; undefined while it hasn't. */
export function knownFrame(url: string): FrameShape | null | undefined {
  return shapes.get(url)
}

/** Measures the frame at `url` once. Null if it can't be loaded or has nothing in it. */
export function loadFrame(url: string): Promise<FrameShape | null> {
  if (shapes.has(url)) return Promise.resolve(shapes.get(url)!)
  let p = loading.get(url)
  if (!p) {
    p = new Promise<FrameShape | null>((resolve) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        const { naturalWidth: width, naturalHeight: height } = img
        const ctx = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { willReadFrequently: true })
        if (!ctx || !width || !height) return resolve(null)
        ctx.drawImage(img, 0, 0)
        const shape = measureFrame(ctx.getImageData(0, 0, width, height).data, width, height)
        resolve(shape && { url, width, height, ...shape })
      }
      img.onerror = () => resolve(null)
      img.src = url
    }).then((shape) => {
      shapes.set(url, shape)
      loading.delete(url)
      return shape
    })
    loading.set(url, p)
  }
  return p
}
