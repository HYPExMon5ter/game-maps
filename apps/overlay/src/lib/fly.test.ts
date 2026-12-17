import { describe, expect, it } from 'vitest'
import { alongView, bearingPitch, Flight, flySpeed, keepInside, lookedAround, NO_THRUST, thrustOf, viewDirection, type Thrust } from './fly'

/** Flies for `ms` in frames of `frame` milliseconds. Says how far it went forward. */
function fly(flight: Flight, thrust: Thrust, ms: number, frame: number): number {
  let gone = 0
  for (let t = 0; t < ms - 1e-9; t += frame) gone += flight.step(thrust, Math.min(frame, ms - t)).forward
  return gone
}

const FORWARD = { ...NO_THRUST, forward: 1 }

describe('thrustOf', () => {
  it('goes where the keys say, by where they are on the keyboard', () => {
    expect(thrustOf(['KeyW'])).toEqual({ forward: 1, right: 0, up: 0 })
    const both = thrustOf(['KeyA', 'KeyQ'])
    expect(both.forward).toBe(0)
    expect(both.right).toBeCloseTo(-Math.SQRT1_2)
    expect(both.up).toBeCloseTo(-Math.SQRT1_2)
    expect(thrustOf(['Space'])).toEqual(thrustOf(['KeyE']))
    expect(thrustOf(['ControlLeft'])).toEqual(thrustOf(['KeyQ']))
    expect(thrustOf(['KeyZ', 'Enter'])).toEqual(NO_THRUST)
  })

  it('goes no faster two ways at once, or with the same way twice', () => {
    const { forward, right } = thrustOf(['KeyW', 'KeyD'])
    expect(Math.hypot(forward, right)).toBeCloseTo(1)
    expect(thrustOf(['Space', 'KeyE'])).toEqual({ forward: 0, right: 0, up: 1 })
  })

  it('cancels out opposite ways', () => {
    expect(thrustOf(['KeyW', 'KeyS'])).toEqual(NO_THRUST)
  })

  it('goes faster with Shift', () => {
    expect(thrustOf(['KeyW', 'ShiftLeft']).forward).toBe(4)
    expect(thrustOf(['ShiftLeft'])).toEqual(NO_THRUST)
  })

  it('adds a controller, as far as its stick is pushed', () => {
    expect(thrustOf([], { forward: 0.5, right: 0, up: 0 })).toEqual({ forward: 0.5, right: 0, up: 0 })
    expect(thrustOf(['KeyW'], { forward: 0.5, right: 0, up: 0 }).forward).toBe(1)
  })
})

describe('Flight', () => {
  it('eases in, and is close to full speed within half a second', () => {
    const flight = new Flight()
    const first = flight.step(FORWARD, 16).forward
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(0.016 / 4)
    const late = (fly(flight, FORWARD, 500, 16), flight.step(FORWARD, 16).forward)
    expect(late).toBeGreaterThan(0.016 * 0.9)
    expect(late).toBeLessThanOrEqual(0.016)
  })

  it('eases out, then stops for good', () => {
    const flight = new Flight()
    fly(flight, FORWARD, 1000, 16)
    const coast = fly(flight, NO_THRUST, 2000, 16)
    expect(coast).toBeGreaterThan(0.1)
    expect(coast).toBeLessThan(0.3)
    expect(flight.moving).toBe(false)
    expect(flight.step(NO_THRUST, 16)).toEqual(NO_THRUST)
  })

  it('goes as far whatever the frame rate', () => {
    for (const thrust of [FORWARD, NO_THRUST]) {
      const slow = new Flight()
      const fast = new Flight()
      fly(slow, FORWARD, 200, 20)
      fly(fast, FORWARD, 200, 20)
      expect(fly(fast, thrust, 600, 4)).toBeCloseTo(fly(slow, thrust, 600, 33.3), 3)
    }
  })

  it('turns around smoothly', () => {
    const flight = new Flight()
    fly(flight, FORWARD, 1000, 16)
    const back = { ...NO_THRUST, forward: -1 }
    const steps = Array.from({ length: 40 }, () => flight.step(back, 16).forward)
    expect(steps[0]).toBeGreaterThan(0)
    expect(steps.at(-1)).toBeLessThan(0)
    // Never a jump of more than a fifth of full speed from one frame to the next.
    expect(steps.every((s, i) => i === 0 || Math.abs(s - steps[i - 1]) < 0.016 * 0.2)).toBe(true)
  })

  it('stops at once when asked', () => {
    const flight = new Flight()
    fly(flight, FORWARD, 300, 16)
    flight.stop()
    expect(flight.moving).toBe(false)
  })
})

describe('flySpeed', () => {
  it('goes by the height above the ground', () => {
    expect(flySpeed(1000, 2) / flySpeed(10, 2)).toBeCloseTo(100)
  })

  it('never stops right above the ground', () => {
    expect(flySpeed(0, 2)).toBe(flySpeed(2, 2))
    expect(flySpeed(0, 2)).toBeGreaterThan(0)
  })
})

describe('views', () => {
  it('look where bearing and pitch say', () => {
    const near = (o: { east: number; north: number; up: number }, east: number, north: number, up: number) => {
      expect(o.east).toBeCloseTo(east)
      expect(o.north).toBeCloseTo(north)
      expect(o.up).toBeCloseTo(up)
    }
    near(viewDirection(0, 0), 0, 0, -1)
    near(viewDirection(0, 90), 0, 1, 0)
    near(viewDirection(90, 90), 1, 0, 0)
    near(viewDirection(180, 135), 0, -Math.SQRT1_2, Math.SQRT1_2)
  })

  it('find bearing and pitch again from where they look', () => {
    for (const [bearing, pitch] of [[0, 30], [90, 60], [-120, 85], [45, 150]]) {
      const back = bearingPitch(viewDirection(bearing, pitch))
      expect(back.bearing).toBeCloseTo(bearing)
      expect(back.pitch).toBeCloseTo(pitch)
    }
    expect(bearingPitch({ east: 0, north: 0, up: -3 })).toEqual({ bearing: 0, pitch: 0 })
  })

  it('fly forward where they look, down too, and sideways level with the ground', () => {
    const down = alongView(0, 45, { forward: 1, right: 0, up: 0 })
    expect(down.north).toBeCloseTo(Math.SQRT1_2)
    expect(down.up).toBeCloseTo(-Math.SQRT1_2)
    const right = alongView(90, 80, { forward: 0, right: 2, up: 1 })
    expect(right.east).toBeCloseTo(0)
    expect(right.north).toBeCloseTo(-2)
    expect(right.up).toBeCloseTo(1)
    // Straight down, sideways still goes somewhere.
    expect(alongView(0, 0, { forward: 0, right: 1, up: 0 }).east).toBeCloseTo(1)
  })

  it('turn all the way round, and tilt only so far', () => {
    expect(lookedAround(170, 50, 20, 0, 0, 85).bearing).toBeCloseTo(-170)
    expect(lookedAround(-170, 50, -20, 0, 0, 85).bearing).toBeCloseTo(170)
    expect(lookedAround(0, 80, 0, 10, 0, 85).pitch).toBe(85)
    expect(lookedAround(0, 5, 0, -10, 0, 85).pitch).toBe(0)
  })
})

describe('keepInside', () => {
  const min = [0, 0, 0]
  const max = [10, 10, 10]

  it('moves freely inside', () => {
    expect(keepInside([5, 5, 5], [1, -1, 2], min, max)).toEqual([6, 4, 7])
  })

  it('stops at the edge, and slides along it', () => {
    expect(keepInside([9, 5, 5], [3, 1, 0], min, max)).toEqual([10, 6, 5])
    expect(keepInside([1, 5, 5], [-3, 0, 0], min, max)).toEqual([0, 5, 5])
  })

  it('goes no further out from outside, but comes back', () => {
    expect(keepInside([15, 5, 5], [1, 0, 0], min, max)).toEqual([15, 5, 5])
    expect(keepInside([15, 5, 5], [-1, 0, 0], min, max)).toEqual([14, 5, 5])
  })
})
