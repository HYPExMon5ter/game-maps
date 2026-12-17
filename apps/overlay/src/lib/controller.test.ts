import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ControllerInput, stickDirection, type ControllerHandlers } from './controller'
import type { ControllerState } from './protocol'

const REST: ControllerState = { buttons: 0, left: [0, 0], right: [0, 0], triggers: [0, 0] }
const A = 0x1000
const DOWN = 0x2
const BOTH_STICKS = 0x40 | 0x80

describe('stickDirection', () => {
  it('needs a clear push', () => {
    expect(stickDirection([0.5, 0.1])).toBe(null)
    expect(stickDirection([0.8, 0.1])).toBe('right')
    expect(stickDirection([0.1, 0.8])).toBe('up')
    expect(stickDirection([-0.2, -0.8])).toBe('down')
  })
  it('keeps its way until the stick is nearly back', () => {
    expect(stickDirection([0.5, 0.5], 'right')).toBe('right')
    expect(stickDirection([0.3, 0], 'right')).toBe(null)
  })
})

describe('ControllerInput', () => {
  const frames: FrameRequestCallback[] = []
  /** Runs the frame that's due, if any. */
  const frame = (now: number) => frames.shift()?.(now)
  const handlers = () => ({ press: vi.fn(), step: vi.fn(), bothSticks: vi.fn(), move: vi.fn() }) satisfies ControllerHandlers

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
    vi.stubGlobal('cancelAnimationFrame', () => frames.splice(0))
  })
  afterEach(() => {
    frames.length = 0
    vi.unstubAllGlobals()
  })

  it('presses once, and needs no frames for it', () => {
    const on = handlers()
    const input = new ControllerInput(on)
    input.receive(REST, 0)
    input.receive({ ...REST, buttons: A }, 10)
    input.receive({ ...REST, buttons: A, left: [0, 0] }, 20)
    expect(on.press.mock.calls).toEqual([['a']])
    expect(frames).toHaveLength(0)
  })

  it('ignores what was held as the map opened, until it is let go', () => {
    const on = handlers()
    const input = new ControllerInput(on)
    input.receive({ ...REST, buttons: BOTH_STICKS | A }, 0)
    frame(1000)
    expect(on.bothSticks).not.toHaveBeenCalled()
    input.receive(REST, 1100)
    input.receive({ ...REST, buttons: A }, 1200)
    expect(on.press.mock.calls).toEqual([['a']])
  })

  it('repeats a direction that is held, and stops with it', () => {
    const on = handlers()
    const input = new ControllerInput(on)
    input.receive(REST, 0)
    input.receive({ ...REST, buttons: DOWN }, 0)
    frame(100)
    expect(on.step.mock.calls).toEqual([['down', false, false]])
    frame(400)
    expect(on.step.mock.lastCall).toEqual(['down', false, true])
    input.receive(REST, 410)
    frame(1000)
    expect(on.step).toHaveBeenCalledTimes(2)
    expect(frames).toHaveLength(0)
  })

  it('takes the left stick for a direction as well', () => {
    const on = handlers()
    const input = new ControllerInput(on)
    input.receive(REST, 0)
    input.receive({ ...REST, left: [0, -1] }, 0)
    expect(on.step.mock.calls).toEqual([['down', true, false]])
  })

  it('moves only while a stick or trigger is off its rest', () => {
    const on = handlers()
    const input = new ControllerInput(on)
    const pulled: ControllerState = { ...REST, triggers: [0, 0.5] }
    input.receive(REST, 0)
    expect(frames).toHaveLength(0)
    input.receive(pulled, 0)
    frame(16)
    expect(on.move.mock.calls).toEqual([[pulled, 16]])
    // A hiccup doesn't make it jump.
    frame(5000)
    expect(on.move.mock.lastCall).toEqual([pulled, 50])
    input.receive(REST, 5010)
    frame(5020)
    expect(on.move).toHaveBeenCalledTimes(2)
    expect(frames).toHaveLength(0)
  })

  it('closes the map once both sticks were held in', () => {
    const on = handlers()
    const input = new ControllerInput(on)
    input.receive(REST, 0)
    input.receive({ ...REST, buttons: BOTH_STICKS }, 0)
    frame(300)
    expect(on.bothSticks).not.toHaveBeenCalled()
    frame(450)
    frame(900)
    expect(on.bothSticks).toHaveBeenCalledTimes(1)
  })

  it('runs no frames after the map closed', () => {
    const on = handlers()
    const input = new ControllerInput(on)
    input.receive(REST, 0)
    input.receive({ ...REST, left: [1, 0] }, 0)
    input.reset()
    expect(frames).toHaveLength(0)
  })
})
