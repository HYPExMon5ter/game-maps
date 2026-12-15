// Path history: records where the player walks while the app runs (see `lib/trail`).

import { emit, listen } from '@tauri-apps/api/event'
import { useEffect } from 'react'
import { create } from 'zustand'
import { logUiError } from '../lib/errors'
import { extendTrail, type TrailPoint } from '../lib/trail'
import { unlisten } from '../lib/unlisten'
import { useStore } from './store'

interface TrailState {
  /** The world the trail was walked in. */
  worldId: string | null
  points: TrailPoint[]
}

export const useTrailStore = create<TrailState>(() => ({ worldId: null, points: [] }))

/** The path so far is forgotten, in every window: each records its own. */
const CLEARED = 'trail-cleared'

export function clearTrail() {
  emit(CLEARED).catch((e: unknown) => logUiError(`could not clear the path history: ${String(e)}`))
}

/** Records the player's path, starting over in each world. */
export function useTrail() {
  useEffect(() => {
    const stop = useStore.subscribe((s, prev) => {
      const local = s.snapshot?.local
      if (s.snapshot === prev.snapshot || !local || !s.map || !s.game) return
      const trail = useTrailStore.getState()
      const points = trail.worldId === s.world.id ? trail.points : []
      const next = extendTrail(points, local, s.map.projection, s.game.unitsPerMeter)
      if (next !== trail.points) useTrailStore.setState({ worldId: s.world.id, points: next })
    })
    const cleared = listen(CLEARED, () => useTrailStore.setState({ points: [] }))
    return () => {
      stop()
      unlisten(cleared)
    }
  }, [])
}
