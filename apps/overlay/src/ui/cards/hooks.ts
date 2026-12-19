// What cards on the map read from the game, each a render only when it changes.

import { apart } from '../../lib/areas'
import { formatDistance } from '../../lib/compass'
import { groundDistance } from '../../lib/projection'
import type { Vec3 } from '../../lib/protocol'
import { useGamePings, useSyncStore } from '../../lib/sync/sync'
import { useSettings } from '../../settings/store'
import { useStore } from '../../state/store'

/** How far it is from the player, as text; only a change of that is a render. Nothing in
 * another of the map's areas, which are only drawn beside each other. */
export function useDistance(position: Vec3 | undefined): string | null {
  const units = useSettings((s) => s.ui.units)
  return useStore((s) => {
    const local = s.snapshot?.local
    if (!local || !position || !s.map || !s.game || apart(s.map.areas, s.map.projection, local.position, position)) return null
    return formatDistance(groundDistance(s.map.projection, local.position, position) / s.game.unitsPerMeter, units)
  })
}

/** Pinging: for those in the game, or friends with the app. */
export function usePings(): boolean {
  const gamePings = useGamePings()
  const together = useSyncStore((s) => Object.values(s.peers).some((p) => p.ready))
  return gamePings || together
}
