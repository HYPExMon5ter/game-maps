// The file map data and settings are saved in (the Tauri store plugin). Changes go through
// `setKey` and `deleteKey`, which write the file a moment later: the plugin's own autosave
// doesn't say when a write fails.
//
// On its own, away from the map's state: the launcher window saves settings and nothing else.

import { load, type Store } from '@tauri-apps/plugin-store'
import { logUiError } from '../lib/errors'
import { createSaver } from './saver'

let storePromise: Promise<Store> | null = null

/** The store, for reading. Change it with `setKey` and `deleteKey`. */
export function getStore(): Promise<Store> {
  if (!storePromise) {
    storePromise = load('user-data.json', { defaults: {}, autoSave: false }).then(
      (s) => {
        // A window that was closed or reloaded a moment after a change never wrote it: the
        // store still has it, so it's written now.
        saver.touch()
        return s
      },
      (e) => {
        storePromise = null
        throw e
      },
    )
  }
  return storePromise
}

let tellUser: (() => void) | null = null

/** What to do when a save fails, besides logging it (there's one map to say it on). */
export function onSaveFailure(tell: () => void) {
  tellUser = tell
}

export function reportSaveFailure(e: unknown) {
  logUiError(`could not save: ${String(e)}`)
  tellUser?.()
}

const saver = createSaver(async () => (await getStore()).save(), { delayMs: 400, retryMs: 5000, onFailure: reportSaveFailure })

// The file is written once the store has the change: a save before that would miss it.
export async function setKey(key: string, value: unknown): Promise<void> {
  await (await getStore()).set(key, value)
  saver.touch()
}

export async function deleteKey(key: string): Promise<void> {
  await (await getStore()).delete(key)
  saver.touch()
}
