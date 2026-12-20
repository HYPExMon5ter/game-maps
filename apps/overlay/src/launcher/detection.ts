// Which games are installed, as the backend last found: one subscription for the window,
// whoever asks (the launcher's games, its note, the settings).

import { useSyncExternalStore } from 'react'
import { backend, events, type Detection } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { unlisten } from '../lib/unlisten'

/** How long the launcher waits for the first answer before it shows every game. */
export const DETECTION_WAIT_MS = 1500

/** Undefined until the backend answers or the wait is over; null when it couldn't say. */
let current: Detection | null | undefined
const readers = new Set<() => void>()
let stop: (() => void) | null = null

function set(next: Detection | null) {
  current = next
  for (const reader of readers) reader()
}

function start(): () => void {
  let stopped = false
  let announced = false
  const listening = events.installedGames((detection) => {
    announced = true
    if (!stopped) set(detection)
  })
  const waited = setTimeout(() => {
    if (!stopped && current === undefined) set(null)
  }, DETECTION_WAIT_MS)
  listening
    .then(backend.installedGames)
    .then((detection) => {
      if (!stopped && !announced) set(detection)
    })
    .catch((e: unknown) => {
      if (stopped) return
      logUiError(`could not ask which games are installed: ${String(e)}`)
      if (!announced) set(null)
    })
  return () => {
    stopped = true
    clearTimeout(waited)
    unlisten(listening)
  }
}

function subscribe(read: () => void) {
  readers.add(read)
  stop ??= start()
  return () => {
    readers.delete(read)
    if (!readers.size) {
      stop?.()
      stop = null
      current = undefined
    }
  }
}

/** Which games are installed: undefined while the app looks, null when it can't be known. */
export function useDetection(): Detection | null | undefined {
  return useSyncExternalStore(subscribe, () => current)
}
