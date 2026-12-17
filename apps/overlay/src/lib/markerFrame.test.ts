import { describe, expect, it } from 'vitest'
import { measureFrame } from './markerFrame'

/** A teardrop on a `size` square: a disc with a tip on the side `tip` names. */
function teardrop(size: number, tip: 'up' | 'down' | 'left' | 'right') {
  const pixels = new Uint8ClampedArray(size * size * 4)
  const c = size / 2
  const r = size / 4
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      // Drawn with the tip up, then turned.
      const [u, v] = tip === 'up' ? [x, y] : tip === 'down' ? [x, size - 1 - y] : tip === 'left' ? [y, x] : [y, size - 1 - x]
      const inDisc = (u - c) ** 2 + (v - c - r / 2) ** 2 <= r * r
      const inTip = v >= 2 && v <= c && Math.abs(u - c) <= ((v - 2) / (c - 2)) * r
      if (inDisc || inTip) pixels[(y * size + x) * 4 + 3] = 255
    }
  return pixels
}

describe('measureFrame', () => {
  it('finds which way the tip points', () => {
    expect(measureFrame(teardrop(64, 'up'), 64, 64)?.turn).toBe(0)
    expect(measureFrame(teardrop(64, 'down'), 64, 64)?.turn).toBe(180)
    expect(measureFrame(teardrop(64, 'left'), 64, 64)?.turn).toBe(90)
    expect(measureFrame(teardrop(64, 'right'), 64, 64)?.turn).toBe(270)
  })

  it('boxes only what is solid', () => {
    const box = measureFrame(teardrop(64, 'up'), 64, 64)!.box
    expect(box.y).toBe(2)
    expect(box.w).toBeLessThan(64)
    expect(box.h).toBeLessThan(64)
  })

  it('has nothing to say about an empty picture', () => {
    expect(measureFrame(new Uint8ClampedArray(16 * 16 * 4), 16, 16)).toBeNull()
  })
})
