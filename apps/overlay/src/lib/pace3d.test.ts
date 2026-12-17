import { describe, expect, it } from 'vitest'
import { COARSEST, Pace } from './pace3d'

/** A machine that takes `base` milliseconds a frame, and one more for every `rate` triangles,
 * on a screen with a new picture every `screen` milliseconds. */
const machine = ({ base = 3, rate = Infinity, screen = 1000 / 60 }) => (triangles: number) => Math.max(screen, base + triangles / rate)

/** The same where a frame waits for the screen's next picture, of `hertz` a second, and for
 * `cap` milliseconds at least. */
const synced = (hertz: number, { cap = 0, ...rest }: { base?: number; rate?: number; cap?: number }) => {
  const cost = machine({ ...rest, screen: cap })
  return (triangles: number) => (Math.ceil((cost(triangles) * hertz) / 1000 - 1e-6) * 1000) / hertz
}

/** What's in view at some coarseness, as measured on the maps. */
const inView = (all: number) => (coarseness: number) => all * coarseness ** -0.66

/** Moves the camera for some frames. Says what each looked like. */
function move(pace: Pace, frames: number, time: (triangles: number) => number, view: (coarseness: number) => number) {
  return Array.from({ length: frames }, () => {
    const triangles = view(pace.coarseness)
    pace.drew(triangles)
    const took = time(triangles)
    pace.took(took)
    return { triangles, took, coarseness: pace.coarseness }
  })
}

const turns = (values: number[]) => values.filter((v, i) => i > 1 && (v - values[i - 1]) * (values[i - 1] - values[i - 2]) < 0).length

describe('Pace', () => {
  it('leaves what a machine can draw as it is', () => {
    const frames = move(new Pace(), 600, machine({ rate: 1_000_000 }), inView(3_500_000))
    expect(frames.every((f) => f.coarseness === 1)).toBe(true)
  })

  it('finds what a slow machine keeps up with, and stays there', () => {
    // Nine million triangles a second: 3 million take 24 frames a second.
    const frames = move(new Pace(), 1500, machine({ base: 6, rate: 90_000 }), inView(3_000_000))
    expect(frames[0].took).toBeGreaterThan(35)
    const settled = frames.slice(400)
    expect(Math.max(...settled.map((f) => f.took))).toBeLessThan(24)
    expect(turns(settled.map((f) => f.coarseness))).toBeLessThanOrEqual(2)
  })

  it('finds it just as well coming from where there is little to draw', () => {
    for (let before = 20; before < 60; before++) {
      const pace = new Pace()
      const slow = machine({ base: 6, rate: 90_000 })
      move(pace, before, slow, inView(200_000))
      const settled = move(pace, 1500, slow, inView(3_000_000)).slice(400)
      expect(Math.max(...settled.map((f) => f.took))).toBeLessThan(24)
    }
  })

  it('finds it when frames come in bursts, as they do with the graphics card behind', () => {
    const slow = machine({ base: 6, rate: 90_000 })
    let n = 0
    const bursts = (triangles: number) => (slow(triangles) > 1000 / 60 ? (n++ % 8 ? 8 : slow(triangles) * 8 - 56) : 1000 / 60)
    const settled = move(new Pace(), 2000, bursts, inView(3_000_000)).slice(600)
    expect(settled.reduce((sum, f) => sum + f.took, 0) / settled.length).toBeLessThan(24)
  })

  it('never changes by more than a little from one frame to the next', () => {
    const frames = move(new Pace(), 800, machine({ base: 6, rate: 60_000 }), inView(12_000_000))
    frames.slice(1).forEach((f, i) => expect(Math.max(f.coarseness / frames[i].coarseness, frames[i].coarseness / f.coarseness)).toBeLessThanOrEqual(1.2501))
    expect(Math.max(...frames.map((f) => f.coarseness))).toBe(COARSEST)
  })

  it('uses the room a fast machine has within seconds', () => {
    const frames = move(new Pace(), 1500, machine({ rate: 1_500_000 }), inView(12_000_000))
    expect(frames[20].coarseness).toBeGreaterThan(1.5)
    expect(frames.slice(300).every((f) => f.coarseness === 1)).toBe(true)
  })

  it('gives back what it took when that was not why frames are late', () => {
    const frames = move(new Pace(), 600, machine({ screen: 25 }), inView(3_500_000))
    expect(frames.at(-1)!.coarseness).toBe(1)
    expect(frames.filter((f) => f.coarseness > 1).length).toBeLessThan(160)
  })

  // A screen at 60, 40 or 90, and a game held at 30 frames a second.
  for (const [name, screen] of [
    ['60 Hz', (m: object) => synced(60, m)],
    ['40 Hz', (m: object) => synced(40, m)],
    ['90 Hz', (m: object) => synced(90, m)],
    ['30 frames', (m: object) => synced(60, { ...m, cap: 1000 / 30 })],
  ] as const) {
    describe(`at ${name}`, () => {
      const best = screen({})(0)

      it('has all the detail on a fast machine, after looking once at most', () => {
        const frames = move(new Pace(), 6000, screen({ rate: 1_000_000 }), inView(3_500_000))
        expect(frames.filter((f) => f.coarseness > 1).length).toBeLessThan(160)
        expect(frames.slice(300).every((f) => f.coarseness === 1)).toBe(true)
      })

      it('gets all of it back from a view that had too much', () => {
        const pace = new Pace()
        const time = screen({ rate: 400_000 })
        expect(move(pace, 60, time, inView(12_000_000)).at(-1)!.coarseness).toBeGreaterThan(1.5)
        expect(move(pace, 3000, time, inView(3_000_000)).at(-1)!.coarseness).toBe(1)
      })

      it('finds what a slow machine keeps up with, though frames only get faster by whole steps', () => {
        // Full detail takes 63 milliseconds, and two steps or more.
        const time = screen({ base: 3, rate: 50_000 })
        const frames = move(new Pace(), 4000, time, inView(3_000_000))
        expect(frames[0].took).toBeGreaterThan(best * 1.9)
        const settled = frames.slice(400)
        const mean = settled.reduce((sum, f) => sum + f.took, 0) / settled.length
        // The least there can be takes 32 milliseconds.
        expect(mean).toBeLessThan(Math.max(time(3_000_000 * COARSEST ** -0.66), best) * 1.08)
        expect(turns(settled.map((f) => f.coarseness))).toBeLessThanOrEqual(6)
      })

      it('is none the worse for a light view', () => {
        const pace = new Pace()
        const time = screen({ rate: 1_000_000 })
        const light = move(pace, 3000, time, inView(600_000))
        expect(light.every((f) => f.coarseness === 1)).toBe(true)
        expect(move(pace, 1000, time, inView(3_500_000)).slice(600).every((f) => f.coarseness === 1)).toBe(true)
      })
    })
  }

  it('gives it all back when the view got heavier while it was cutting', () => {
    const pace = new Pace()
    const time = machine({ screen: 25 })
    move(pace, 60, time, inView(1_000_000))
    const frames = move(pace, 3000, time, inView(3_900_000))
    expect(frames.slice(600).every((f) => f.coarseness === 1)).toBe(true)
  })

  it('keeps its detail where many copies change their level at once', () => {
    // Nothing between the steps: each has a quarter fewer triangles.
    const inSteps = (coarseness: number) => 3_000_000 * 0.76 ** Math.floor(Math.log(coarseness) / Math.log(1.3))
    const settled = move(new Pace(), 1500, machine({ base: 6, rate: 90_000 }), inSteps).slice(400)
    expect(settled.filter((f, i) => i > 0 && f.triangles !== settled[i - 1].triangles).length).toBeLessThanOrEqual(2)
  })

  it('goes back to all the detail at rest, a step at a time', () => {
    const pace = new Pace()
    move(pace, 100, machine({ rate: 50_000 }), inView(12_000_000))
    let steps = 1
    while (pace.rest()) steps++
    expect(steps).toBeGreaterThan(3)
    expect(steps).toBeLessThan(10)
    expect(pace.coarseness).toBe(1)
  })
})
