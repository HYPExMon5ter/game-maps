// What the backend knows and announces as it changes: the game connection, map packs, updates.

import type { UnlistenFn } from '@tauri-apps/api/event'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useShallow } from 'zustand/react/shallow'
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

// All map views in a window share one stream. A download emits many progress
// events, but a consumer of an installed version only redraws when that changes.
let packs: PackStatus[] = []
const readers = new Set<() => void>()
let stopReading: (() => void) | null = null

function subscribePacks(read: () => void) {
  readers.add(read)
  stopReading ??= follow(events.mapPacks, backend.mapPacks, (next) => {
    packs = next
    for (const reader of readers) reader()
  })
  return () => {
    readers.delete(read)
    if (!readers.size) {
      stopReading?.()
      stopReading = null
      packs = []
    }
  }
}

/** Every game's map pack: here, on its way, or ready to download. */
export function useMapPacks(): PackStatus[] {
  return useSyncExternalStore(subscribePacks, () => packs)
}

/** What `select` makes of the map packs, kept up to date. It's redrawn only when that changes
 * (compared key by key): not with each step of a download it doesn't show. */
export function useMapPacksValue<T>(select: (packs: PackStatus[]) => T): T {
  const pick = useShallow(select)
  return useSyncExternalStore(subscribePacks, () => pick(packs))
}

/** A game's map pack as last announced, outside React: only known while something reads the
 * packs (a `useMapPacks…` hook is mounted). */
export const currentPack = (gameId: string): PackStatus | undefined => packs.find((p) => p.game_id === gameId)

export function installedPack(gameId: string | undefined) {
  return packs.find((p) => p.game_id === gameId)?.installed ?? null
}

export function useInstalledPack(gameId: string | undefined) {
  return useSyncExternalStore(subscribePacks, () => installedPack(gameId))
}

/** Where an optional part of a map is (see `PackStatus.extras`): here, ready to download, on
 * its way, or none published. */
export type PartState =
  | { state: 'none' }
  | { state: 'installed' }
  | { state: 'available'; size: number; error: string | null }
  | { state: 'downloading'; progress: number; total: number }

export function partState(pack: PackStatus | undefined, part: string): PartState {
  const local = pack?.extras?.[part]
  if (local?.downloading) {
    const { received, total } = local.downloading
    return { state: 'downloading', progress: total > 0 ? Math.min(1, received / total) : 0, total }
  }
  if (local?.installed) return { state: 'installed' }
  const remote = pack?.available?.extras?.[part]
  return remote ? { state: 'available', size: remote.size, error: local?.error ?? null } : { state: 'none' }
}

/** `partState` of a game's map, kept up to date. */
export function usePartState(gameId: string | null | undefined, part: string): PartState {
  return useMapPacksValue((all) => partState(all.find((p) => p.game_id === gameId), part))
}

export function useInstalledExtra(gameId: string | undefined, extra: string) {
  return useSyncExternalStore(subscribePacks, () => packs.find((p) => p.game_id === gameId)?.extras[extra]?.installed ?? null)
}
