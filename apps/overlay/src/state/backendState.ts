// What the backend knows and announces as it changes: the game connection, map packs, updates.

import type { UnlistenFn } from '@tauri-apps/api/event'
import { useEffect, useState } from 'react'
import { backend, events, type PackStatus } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { unlisten } from '../lib/unlisten'

/**
 * Hands `show` the current value, then every change. The question is asked once changes are
 * being listened for, so none is missed, and its answer is dropped when a change got here
 * first: that one is newer. Returns a function that stops it.
 */
export function follow<T>(listen: (cb: (value: T) => void) => Promise<UnlistenFn>, ask: () => Promise<T>, show: (value: T) => void): () => void {
  let stopped = false
  let announced = false
  const listening = listen((value) => {
    announced = true
    if (!stopped) show(value)
  })
  listening
    .then(ask)
    .then((value) => {
      if (!stopped && !announced) show(value)
    })
    .catch((e: unknown) => {
      if (!stopped) logUiError(`could not ask the app: ${String(e)}`)
    })
  return () => {
    stopped = true
    unlisten(listening)
  }
}

/** `follow` as a value: null until it's known. Both functions must stay the same ones. */
export function useBackendState<T>(listen: (cb: (value: T) => void) => Promise<UnlistenFn>, ask: () => Promise<T>): T | null {
  const [value, setValue] = useState<T | null>(null)
  useEffect(() => follow<T>(listen, ask, (next) => setValue(() => next)), [listen, ask])
  return value
}

const NO_PACKS: PackStatus[] = []

/** Every game's map pack: here, on its way, or ready to download. */
export function useMapPacks(): PackStatus[] {
  return useBackendState(events.mapPacks, backend.mapPacks) ?? NO_PACKS
}
