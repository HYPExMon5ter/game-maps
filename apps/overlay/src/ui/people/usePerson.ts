// What changes about one person while they're shown, without a render per snapshot.

import { formatDistance } from '../../lib/compass'
import { findMover } from '../../lib/movers'
import { isThere, useParty, type Place } from '../../lib/party/party'
import type { Person } from '../../lib/party/people'
import { personStatus } from '../../lib/party/status'
import { useSettings } from '../../settings/store'
import { useStore } from '../../state/store'

/** How far away someone is, as text: only a change of that is a render. */
export function useDistanceTo(id: string): string | null {
  const units = useSettings((s) => s.ui.units)
  return useStore((s) => {
    const at = findMover(s.snapshot, id)?.position
    const here = s.snapshot?.local?.position
    return at && here ? formatDistance(Math.hypot(at.x - here.x, at.y - here.y, at.z - here.z) / (s.game?.unitsPerMeter ?? 1), units) : null
  })
}

/** Someone's last move, whether they're at `to` (or with the player), and what there is to do. */
export function usePersonStatus(person: Person, to: Place | null) {
  const move = useParty((s) => s.moves[person.id])
  const canReturn = useParty((s) => person.id in s.origins)
  const there = useStore(() => isThere(person.id, to))
  return { move, there, status: personStatus(person, move, { to: to?.destination.name ?? null, there, canReturn }) }
}
