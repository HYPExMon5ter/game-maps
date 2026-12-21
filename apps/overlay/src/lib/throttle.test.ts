import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { throttled } from './throttle'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('throttled', () => {
  it('runs the first change at once, and the last of those that follow', () => {
    let value = 0
    const seen: number[] = []
    const t = throttled(() => seen.push(value), 150)
    for (value = 1; value <= 4; value++) t.soon()
    expect(seen).toEqual([1])
    vi.advanceTimersByTime(149)
    expect(seen).toEqual([1])
    vi.advanceTimersByTime(1)
    expect(seen).toEqual([1, 5])
    vi.advanceTimersByTime(1000)
    expect(seen).toEqual([1, 5])
  })

  it('runs no more often than asked while changes keep coming', () => {
    const run = vi.fn()
    const t = throttled(run, 150)
    // 30 a second, for 3 seconds.
    for (let i = 0; i < 90; i++) {
      t.soon()
      vi.advanceTimersByTime(1000 / 30)
    }
    expect(run.mock.calls.length).toBeGreaterThan(15)
    expect(run.mock.calls.length).toBeLessThanOrEqual(21)
  })

  it('runs at once when told to, in place of the one to come', () => {
    const run = vi.fn()
    const t = throttled(run, 150)
    t.soon()
    t.soon()
    t.now()
    expect(run).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(150)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('runs nothing after it was cancelled', () => {
    const run = vi.fn()
    const t = throttled(run, 150)
    t.soon()
    t.soon()
    t.cancel()
    vi.advanceTimersByTime(1000)
    expect(run).toHaveBeenCalledTimes(1)
  })
})
