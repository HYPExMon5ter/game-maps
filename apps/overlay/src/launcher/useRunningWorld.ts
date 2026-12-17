// The world that's being played, for the launcher: who's in it, what time it is there, and the
// game's colours. It's asked for now and then, since the stream of positions is for the map.

import { useEffect } from 'react'
import { backend } from '../lib/backend'
import type { LinkStatus } from '../lib/protocol'
import { useStore } from '../state/store'

const EVERY_MS = 3000

/** Keeps the shared store's status and snapshot current while the launcher is looked at. */
export function useRunningWorld(status: LinkStatus | null) {
  useEffect(() => {
    if (status) useStore.getState().setStatus(status)
    if (status?.state !== 'connected') return
    let stopped = false
    const ask = () => {
      if (document.hidden) return
      // It fails while the app closes.
      backend.lastSnapshot().then(
        (snapshot) => {
          if (!stopped) useStore.getState().setSnapshot(snapshot)
        },
        () => {},
      )
    }
    ask()
    const id = setInterval(ask, EVERY_MS)
    document.addEventListener('visibilitychange', ask)
    return () => {
      stopped = true
      clearInterval(id)
      document.removeEventListener('visibilitychange', ask)
      useStore.getState().setSnapshot(null)
    }
  }, [status])
}
