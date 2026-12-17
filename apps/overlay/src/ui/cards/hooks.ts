// What cards on the map read from the game, each a render only when it changes.

import { formatDistance } from '../../lib/compass'
import { groundDistance } from '../../lib/projection'
import type { Vec3 } from '../../lib/protocol'
import { useGamePings, useSyncStore } from '../../lib/sync/sync'
import { useSettings } from '../../settings/store'
import { useStore } from '../../state/store'

/** How far it is from the player, as text; only a change of that is a render. */
export function useDistance(position: Vec3 | undefined): string | null {
  const units = useSettings((s) => s.ui.units)
  return useStore((s) => {
    const local = s.snapshot?.local
    return local && position && s.map && s.game ? formatDistance(groundDistance(s.map.projection, local.position, position) / s.game.unitsPerMeter, units) : null
  })
}

/** Pinging: for those in the game, or friends with the app. */
export function usePings(): boolean {
  const gamePings = useGamePings()
  const together = useSyncStore((s) => Object.values(s.peers).some((p) => p.ready))
  return gamePings || together
}
