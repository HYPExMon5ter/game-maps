// Which of a map's 3D models are in view, and in how much detail (see `map/models3d.ts`).
//
// This runs for every frame the camera moves in, over up to half a million copies: plain
// numbers and arrays made once, so it neither waits on memory nor leaves any to clean up.

import type { MeshPart, Unpacked } from './objects3d'
import type { Projection } from './projection'

export interface View {
  /** Column-major, from the models' world (east, up, north) to clip space. */
  clip: Float64Array
  /** Of the picture, in its own pixels. */
  width: number
  /** Copies smaller than this many pixels are left out, and the same for the models that are
   * only drawn close to the camera. */
  smallest: number
  near: number
  /** How far a surface may be off, in pixels, for a level of detail to do. */
  error: number
  /** What's wholly above this height is cut away, and left out. */
  ceiling: number
}

/** A thing this many times as large on screen as the smallest that's drawn is all there. Up to
 * then it grows, rather than appear at once. */
export const GROWN = 1.75

export interface Draw {
  mesh: MeshPart
  /** Its longest side in its own units; 0 for models merged in place. */
  size: number
  /** The size on screen (pixels) it starts to show at. */
  smallest: number
  /** How much of it shows, for models merged in place. */
  shown: number
  /** Whether its copies are mirrored. */
  mirrored: boolean
  /** How near its nearest copy comes, as clip space has it. */
  distance: number
  /** Where its copies are in the list of those in view. */
  first: number
  count: number
}

/** How MapLibre is drawing the terrain. */
export interface TerrainScale {
  /** How tall, 1 being true to scale. */
  heightScale: number
  /** The height in the game's world that is MapLibre's zero. */
  datum: number
}

/**
 * MapLibre's matrix takes Mercator coordinates (0..1, height at the same scale). This makes
 * `out` one that takes the game's world instead.
 */
export function worldToClip(mercator: ArrayLike<number>, p: Projection, { heightScale, datum }: TerrainScale, out = new Float64Array(16)): Float64Array {
  const side = 1 / 2 ** (p.tileZoom ?? 0)
  const east = side / (p.maxEast - p.minEast)
  const north = -side / (p.maxNorth - p.minNorth)
  const west = side * (p.tileX ?? 0) - p.minEast * east
  const top = side * (p.tileY ?? 0) - p.maxNorth * north
  for (let row = 0; row < 4; row++) {
    const x = mercator[row]
    const y = mercator[4 + row]
    out[row] = x * east
    out[4 + row] = mercator[8 + row] * east * heightScale
    out[8 + row] = y * north
    out[12 + row] = x * west + y * top + mercator[12 + row] - out[4 + row] * datum
  }
  return out
}

/** Where the camera is, by its matrix: what's there is neither left nor right, up nor down, and
 * at no distance. */
export function eyeOf(m: ArrayLike<number>): [number, number, number] {
  const row = (i: number) => [m[i], m[4 + i], m[8 + i]]
  const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const [x, y, w] = [row(0), row(1), row(3)]
  const [yw, wx, xy] = [cross(y, w), cross(w, x), cross(x, y)]
  const volume = x[0] * yw[0] + x[1] * yw[1] + x[2] * yw[2]
  const at = (i: number) => -(m[12] * yw[i] + m[13] * wx[i] + m[15] * xy[i]) / volume
  return [at(0), at(1), at(2)]
}

/** The sides of the view and its near and far ends: four numbers each, positive inside. */
function frustum(m: Float64Array, out: Float64Array) {
  for (let i = 0; i < 6; i++) {
    const axis = i >> 1
    const sign = i % 2 ? -1 : 1
    for (let k = 0; k < 4; k++) out[i * 4 + k] = m[k * 4 + 3] + sign * m[k * 4 + axis]
    const length = Math.hypot(out[i * 4], out[i * 4 + 1], out[i * 4 + 2]) || 1
    for (let k = 0; k < 4; k++) out[i * 4 + k] /= length
  }
}

/** What `crossed` says of a box that's out of view. */
const OUTSIDE = -1
/** All six planes of the view, a bit each. */
const ALL = 63

/** Which of `planes` go through a box (six numbers from `at`), or `OUTSIDE`. Only those in
 * `among` are looked at: the box is inside the others. */
function crossed(planes: Float64Array, boxes: Float64Array, at: number, among: number): number {
  let out = 0
  for (let i = 0; i < 6; i++) {
    if (!(among & (1 << i))) continue
    const a = planes[i * 4]
    const b = planes[i * 4 + 1]
    const c = planes[i * 4 + 2]
    const d = planes[i * 4 + 3]
    // The corner furthest inside, and then the one furthest out.
    const x = a > 0 ? 3 : 0
    const y = b > 0 ? 3 : 0
    const z = c > 0 ? 3 : 0
    if (d + a * boxes[at + x] + b * boxes[at + 1 + y] + c * boxes[at + 2 + z] < 0) return OUTSIDE
    if (d + a * boxes[at + 3 - x] + b * boxes[at + 4 - y] + c * boxes[at + 5 - z] < 0) out |= 1 << i
  }
  return out
}

/** The distance (as clip space has it) of the nearest point of a box. */
function nearest(m: Float64Array, boxes: Float64Array, at: number): number {
  return m[15] + m[3] * boxes[at + (m[3] > 0 ? 0 : 3)] + m[7] * boxes[at + (m[7] > 0 ? 1 : 4)] + m[11] * boxes[at + (m[11] > 0 ? 2 : 5)]
}

/** Nothing is nearer than this, so that sizes behind the camera come out as huge. */
const NEAREST = 1e-12

/** Works out what to draw of a map's models, over and over as the camera moves. */
export class CopyChooser {
  /** What to draw, as of the last `choose`, from the nearest to the furthest. */
  readonly draws: Draw[] = []
  /** How many triangles that is. */
  triangles = 0
  /** The copies they draw. */
  readonly ids: Uint32Array

  #objects: Unpacked
  /** All the `draws` there ever were, to use again. */
  #made: Draw[] = []
  #planes = new Float64Array(24)
  /** For each square of the map, what `crossed` says. */
  #squares: Int8Array
  /** One model's copies in view, and the level of detail of each. */
  #found: Uint32Array
  #levels: Uint8Array
  /** And how many there are at each level, and how near the nearest is. */
  #counts: Uint32Array
  #nearest: Float64Array

  /** `row`: `ids` has room for a whole number of rows of this many. */
  constructor(objects: Unpacked, row = 1) {
    this.#objects = objects
    const levels = objects.models.reduce((n, m) => Math.max(n, m.levels.length), 0)
    this.#counts = new Uint32Array(levels)
    this.#nearest = new Float64Array(levels)
    // And the one that leaves things where they are.
    this.ids = new Uint32Array(Math.ceil((objects.scales.length + 1) / row) * row)
    this.#squares = new Int8Array(objects.squares.length / 6)
    const most = objects.models.reduce((n, m) => Math.max(n, m.copies), 0)
    this.#found = new Uint32Array(most)
    this.#levels = new Uint8Array(most)
  }

  /** Looks at the map from somewhere else. Says how many of `ids` are in use. */
  choose({ clip: m, width, smallest, near, error, ceiling }: View): number {
    const { models, groups, squares, spheres, scales, merged } = this.#objects
    const planes = this.#planes
    const inSquare = this.#squares
    const found = this.#found
    const foundLevel = this.#levels
    const counts = this.#counts
    const ids = this.ids
    frustum(m, planes)
    for (let i = 0; i < inSquare.length; i++) inSquare[i] = squares[i * 6 + 1] > ceiling ? OUTSIDE : crossed(planes, squares, i * 6, ALL)
    const [wx, wy, wz, w0] = [m[3], m[7], m[11], m[15]]
    /** Pixels a world unit spans at a distance of 1. */
    const scale = (Math.hypot(m[0], m[4], m[8]) * width) / 2
    /** How much further away a world unit towards the camera's back is. */
    const away = Math.hypot(wx, wy, wz)
    const nearestAt = this.#nearest
    this.draws.length = 0
    this.triangles = 0
    let total = 0

    // What's a size on screen over a distance is compared times that, which saves dividing.
    const fine = error / scale
    for (const { size, levels, first, count, mirrored, near: small } of models) {
      const least = small ? near : smallest
      const large = (size * scale) / least
      const coarsest = levels.length - 1
      let n = 0
      for (let g = first; g < first + count; g++) {
        const around = inSquare[groups.squares[g]]
        if (around === OUTSIDE || groups.boxes[g * 6 + 1] > ceiling) continue
        const closest = nearest(m, groups.boxes, g * 6)
        if (large * groups.largest[g] < closest) continue
        const cut = around && crossed(planes, groups.boxes, g * 6, around)
        if (cut === OUTSIDE) continue
        copies: for (let i = groups.copies[g * 2], end = i + groups.copies[g * 2 + 1]; i < end; i++) {
          const x = spheres[i * 4]
          const y = spheres[i * 4 + 1]
          const z = spheres[i * 4 + 2]
          if (y - spheres[i * 4 + 3] > ceiling) continue
          const distance = Math.max(wx * x + wy * y + wz * z + w0, NEAREST)
          if (large * scales[i] < distance) continue
          if (cut) {
            const reach = -spheres[i * 4 + 3]
            for (let k = 0; k < 6; k++) {
              if (cut & (1 << k) && planes[k * 4] * x + planes[k * 4 + 1] * y + planes[k * 4 + 2] * z + planes[k * 4 + 3] < reach) continue copies
            }
          }
          const allowed = fine * distance
          let level = coarsest
          while (level > 0 && levels[level].error * scales[i] > allowed) level--
          found[n] = i
          foundLevel[n++] = level
          const front = distance - spheres[i * 4 + 3] * away
          if (!counts[level]++ || front < nearestAt[level]) nearestAt[level] = front
        }
      }
      if (!n) continue
      for (let level = 0; level <= coarsest; level++) {
        const of = counts[level]
        if (of) this.#draw(levels[level], size, least, 1, mirrored, nearestAt[level], total, of)
        // From here on, where the level's next copy goes.
        counts[level] = total
        total += of
      }
      for (let i = 0; i < n; i++) ids[counts[foundLevel[i]]++] = found[i]
      counts.fill(0)
    }

    // The last copy of all leaves things where they are, as these already are in place.
    const inPlace = total
    ids[total++] = scales.length
    for (const { levels, box, near: small } of merged) {
      if (box[1] > ceiling || crossed(planes, box, 0, ALL) === OUTSIDE) continue
      const distance = Math.max(nearest(m, box, 0), NEAREST)
      // Small things by how large they are themselves, and others by the square they're on.
      const least = small ? near : smallest
      const pixels = ((small || (box[3] - box[0] + box[5] - box[2]) / 2) * scale) / distance
      if (pixels < least) continue
      let level = levels.length - 1
      while (level > 0 && levels[level].error > fine * distance) level--
      const shown = small ? Math.min(1, (pixels / least - 1) / (GROWN - 1)) : 1
      this.#draw(levels[level], 0, least, shown, false, distance, inPlace, 1)
    }
    // What's in front hides what's behind it, which then costs next to nothing.
    this.draws.sort((a, b) => a.distance - b.distance)
    return total
  }

  #draw(mesh: MeshPart, size: number, smallest: number, shown: number, mirrored: boolean, distance: number, first: number, count: number) {
    const at = this.draws.length
    const draw = (this.#made[at] ??= { mesh, size, smallest, shown, mirrored, distance, first, count })
    draw.mesh = mesh
    draw.size = size
    draw.smallest = smallest
    draw.shown = shown
    draw.mirrored = mirrored
    draw.distance = distance
    draw.first = first
    draw.count = count
    this.draws.push(draw)
    this.triangles += (mesh.count / 3) * count
  }
}
