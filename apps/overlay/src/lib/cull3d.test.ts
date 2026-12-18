import { describe, expect, it } from 'vitest'
import { CopyChooser, eyeOf, GROWN, type View } from './cull3d'
import { Matrix4, PerspectiveCamera } from 'three'
import type { MeshPart, Unpacked } from './objects3d'

/** Numbers from 0 to 1, the same ones every time. */
function numbers(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
}

const SIDE = 256

/** A map of `models` on `squares` by `squares` of its squares, with copies all over it. */
function randomMap(random: () => number, models: number, squares: number): Unpacked {
  const mesh = (error: number): MeshPart => ({ error, min: [0, 0, 0], span: [1, 1, 1], vertices: 0, indices: 0, count: 3, solid: 3, open: 0, wide: false })
  const spheres: number[] = []
  const scales: number[] = []
  const boxes: number[] = []
  const groupCopies: number[] = []
  const largest: number[] = []
  const groupSquares: number[] = []
  const around = (box: number[], other: number[]) => box.map((v, k) => (k < 3 ? Math.min(v, other[k]) : Math.max(v, other[k])))
  const nothing = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  const squareBoxes = Array.from({ length: squares * squares }, () => nothing)
  // Every third one is small, and some are mirrored.
  const made = Array.from({ length: models }, (_, i) => {
    const size = 0.5 + random() * 30
    const levels = [0.05, 0.4, 2].slice(0, 1 + Math.floor(random() * 3)).map(mesh)
    const first = largest.length
    const before = scales.length
    for (let square = 0; square < squares * squares; square++) {
      const count = Math.floor(random() * 12) - 2
      if (count <= 0) continue
      let box = nothing
      groupCopies.push(scales.length, count)
      const scaled = Array.from({ length: count }, () => {
        const scale = Math.fround(0.2 + random() * 3)
        const at = [((square % squares) + random()) * SIDE, random() * 80, (Math.floor(square / squares) + random()) * SIDE].map(Math.fround)
        const radius = Math.fround(size * scale)
        spheres.push(...at, radius)
        scales.push(scale)
        box = around(box, [...at.map((v) => v - radius / 2), ...at.map((v) => v + radius / 2)])
        return scale
      })
      boxes.push(...box)
      largest.push(Math.max(...scaled))
      groupSquares.push(square)
      squareBoxes[square] = around(squareBoxes[square], box)
    }
    return { size, levels, first, count: largest.length - first, copies: scales.length - before, mirrored: i % 4 === 0, near: i % 3 === 0 ? 8 : 0 }
  })
  return {
    vertices: new Uint8Array(0),
    indices: new Uint8Array(0),
    copies: new Float32Array(0),
    spheres: new Float32Array(spheres),
    scales: new Float32Array(scales),
    materials: [],
    models: made,
    groups: { copies: new Uint32Array(groupCopies), boxes: new Float64Array(boxes), largest: new Float32Array(largest), squares: new Uint32Array(groupSquares) },
    squares: new Float64Array(squareBoxes.flat()),
    merged: Array.from({ length: 40 }, (_, i) => {
      const at = [random() * SIDE * squares, 0, random() * SIDE * squares]
      return { levels: [0.1, 0.5].map(mesh), box: new Float64Array([...at, ...at.map((v, k) => v + [128, 40, 128][k])]), near: i % 2 ? 8 : 0 }
    }),
  }
}

/** A tilted look at a spot of the map from `distance` away. */
function lookAt([x, y, z]: number[], distance: number, turn: number, tilt: number): View {
  const forward = [Math.sin(turn) * Math.sin(tilt), -Math.cos(tilt), Math.cos(turn) * Math.sin(tilt)]
  const right = [Math.cos(turn), 0, -Math.sin(turn)]
  const up = [forward[1] * right[2] - forward[2] * right[1], forward[2] * right[0] - forward[0] * right[2], forward[0] * right[1] - forward[1] * right[0]]
  const eye = [x, y, z].map((v, k) => v - forward[k] * distance)
  const [near, far] = [distance / 50, distance * 4]
  const row = (axis: number[], scale: number) => [...axis.map((v) => v * scale), -scale * axis.reduce((sum, v, k) => sum + v * eye[k], 0)]
  const depth = row(forward, 1)
  const rows = [row(right, 1.5), row(up, 3), depth.map((v, k) => (v * (far + near) - (k === 3 ? 2 * far * near : 0)) / (far - near)), depth]
  return { clip: new Float64Array([0, 1, 2, 3].flatMap((column) => rows.map((r) => r[column]))), width: 1600, smallest: 9, near: 24, error: 1.2, ceiling: Infinity }
}

/** The same choice as `CopyChooser` makes, one copy after the other and with no shortcuts. */
function plainly({ models, groups, spheres, scales, merged }: Unpacked, { clip: m, width, smallest, near, error, ceiling }: View) {
  const planes = [0, 1, 2, 3, 4, 5].map((i) => {
    const plane = [0, 1, 2, 3].map((k) => m[k * 4 + 3] + (i % 2 ? -1 : 1) * m[k * 4 + (i >> 1)])
    return plane.map((v) => v / Math.hypot(plane[0], plane[1], plane[2]))
  })
  const corners = (box: ArrayLike<number>) => Array.from({ length: 8 }, (_, i) => [box[i & 1 ? 3 : 0], box[i & 2 ? 4 : 1], box[i & 4 ? 5 : 2]])
  const over = (plane: number[], at: number[]) => plane[0] * at[0] + plane[1] * at[1] + plane[2] * at[2] + plane[3]
  const inView = (box: ArrayLike<number>) => planes.every((p) => corners(box).some((c) => over(p, c) >= 0))
  const whollyInView = (box: ArrayLike<number>) => planes.every((p) => corners(box).every((c) => over(p, c) >= 0))
  const distance = (at: number[]) => m[3] * at[0] + m[7] * at[1] + m[11] * at[2] + m[15]
  const nearest = (box: ArrayLike<number>) => Math.max(Math.min(...corners(box).map(distance)), 1e-12)
  const scale = (Math.hypot(m[0], m[4], m[8]) * width) / 2
  const levelFor = (levels: MeshPart[], pixels: number) => Math.max(0, levels.findLastIndex((l) => l.error * pixels <= error))

  const out: { mesh: MeshPart; size: number; mirrored: boolean; shown: number; copies: number[] }[] = []
  for (const { size, levels, first, count, mirrored, near: small } of models) {
    const least = small ? near : smallest
    const found: number[][] = levels.map(() => [])
    for (let g = first; g < first + count; g++) {
      const box = groups.boxes.slice(g * 6, g * 6 + 6)
      if (box[1] > ceiling || !inView(box) || (size * groups.largest[g] * scale) / nearest(box) < least) continue
      for (let i = groups.copies[g * 2]; i < groups.copies[g * 2] + groups.copies[g * 2 + 1]; i++) {
        const at = [...spheres.slice(i * 4, i * 4 + 3)]
        if (at[1] - spheres[i * 4 + 3] > ceiling) continue
        const pixels = (scales[i] * scale) / Math.max(distance(at), 1e-12)
        if (size * pixels < least) continue
        if (!whollyInView(box) && planes.some((p) => over(p, at) < -spheres[i * 4 + 3])) continue
        found[levelFor(levels, pixels)].push(i)
      }
    }
    levels.forEach((mesh, level) => found[level].length && out.push({ mesh, size, mirrored, shown: 1, copies: found[level] }))
  }
  for (const { levels, box, near: small } of merged) {
    const pixels = scale / nearest(box)
    const larger = small ? (small * pixels) / near : ((box[3] - box[0] + box[5] - box[2]) * pixels) / 2 / smallest
    const shown = small ? Math.min(1, (larger - 1) / (GROWN - 1)) : 1
    if (box[1] <= ceiling && inView(box) && larger >= 1) out.push({ mesh: levels[levelFor(levels, pixels)], size: 0, mirrored: false, shown, copies: [scales.length] })
  }
  return out
}

describe('CopyChooser', () => {
  it('chooses what looking at every copy would, wherever the camera goes', () => {
    const random = numbers(7)
    const map = randomMap(random, 12, 8)
    const chooser = new CopyChooser(map)
    let drawn = 0
    let left = 0
    // One chooser throughout: nothing of one view may be left in the next.
    for (let i = 0; i < 60; i++) {
      const spot = [random() * SIDE * 8, 20, random() * SIDE * 8]
      const view = lookAt(spot, 30 * 60 ** random(), random() * 2 * Math.PI, random() * 1.25)
      // Half the time with what's above a height cut away.
      if (i % 2) view.ceiling = random() * 80
      const count = chooser.choose(view)
      const chosen = chooser.draws.map(({ mesh, size, mirrored, shown, first, count }) => ({ mesh, size, mirrored, shown: expect.closeTo(shown, 6), copies: [...chooser.ids.slice(first, first + count)] }))
      const all = plainly(map, view)
      // In what order is another matter.
      expect(chosen).toHaveLength(all.length)
      expect(all).toEqual(expect.arrayContaining(chosen))
      expect(chooser.triangles).toBe(all.reduce((n, d) => n + d.copies.length, 0))
      const distances = chooser.draws.map((d) => d.distance)
      expect(distances).toEqual([...distances].sort((a, b) => a - b))
      drawn += count - 1
      left += map.scales.length - (count - 1)
    }
    // The views are ones that put it to the test: some of the map in them, and some not.
    expect(drawn).toBeGreaterThan(map.scales.length * 3)
    expect(left).toBeGreaterThan(map.scales.length * 3)
  })
})

describe('eyeOf', () => {
  it('finds the camera in its matrix', () => {
    const camera = new PerspectiveCamera(45, 1.6, 0.5, 12000)
    camera.position.set(120, 340, -56)
    camera.lookAt(3, -20, 40)
    camera.updateMatrixWorld()
    const eye = eyeOf(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements)
    expect(eye.map((v) => Math.round(v * 1000) / 1000)).toEqual([120, 340, -56])
  })
})
