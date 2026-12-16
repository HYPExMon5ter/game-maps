import { describe, expect, it } from 'vitest'
import { COARSEST, Pace } from './pace3d'

/** A machine that takes `base` milliseconds a frame, and one more for every `rate` triangles,
 * on a screen with a new picture every `screen` milliseconds. */
const machine = ({ base = 3, rate = Infinity, screen = 1000 / 60 }) => (triangles: number) => Math.max(screen, base + triangles / rate)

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

  it('never changes by more than a little from one frame to the next', () => {
    const frames = move(new Pace(), 800, machine({ base: 6, rate: 60_000 }), inView(12_000_000))
    frames.slice(1).forEach((f, i) => expect(Math.max(f.coarseness / frames[i].coarseness, frames[i].coarseness / f.coarseness)).toBeLessThanOrEqual(1.2501))
    expect(Math.max(...frames.map((f) => f.coarseness))).toBe(COARSEST)
  })

  it('uses the room a fast machine has', () => {
    const frames = move(new Pace(), 1500, machine({ rate: 1_500_000 }), inView(12_000_000))
    expect(frames[20].coarseness).toBeGreaterThan(1.5)
    expect(frames.at(-1)!.coarseness).toBe(1)
  })

  it('gives back what it took when that was not why frames are late', () => {
    const frames = move(new Pace(), 600, machine({ screen: 25 }), inView(3_500_000))
    expect(frames.at(-1)!.coarseness).toBe(1)
    expect(frames.filter((f) => f.coarseness > 1).length).toBeLessThan(120)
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
