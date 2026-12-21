// Work that follows the game's snapshots, but is too much to do with each: at once when it's
// been a while, and otherwise once the time is up, with whatever is true by then.

export interface Throttled {
  /** Something changed: runs now, or as soon as the last run is `ms` ago. */
  soon(): void
  /** Runs now, whenever the last one was. */
  now(): void
  /** Forgets a run that's still to come. */
  cancel(): void
}

/** `run` at most every `ms`. It reads what it needs itself, so the last change is never missed. */
export function throttled(run: () => void, ms: number): Throttled {
  let timer: ReturnType<typeof setTimeout> | undefined
  let ranAt = -Infinity
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const now = () => {
    cancel()
    ranAt = performance.now()
    run()
  }
  return {
    now,
    cancel,
    soon() {
      if (timer !== undefined) return
      const wait = ranAt + ms - performance.now()
      if (wait <= 0) now()
      else timer = setTimeout(now, wait)
    },
  }
}
