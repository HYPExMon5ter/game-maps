// Who the player always accepts requests from. People are known by an id their app made up
// the first time it ran: names in a game aren't unique, and anyone can change theirs.

import { useSettings } from '../../settings/store'
import type { TrustedPlayer } from '../../settings/model'

const ID_KEY = 'game-maps:player-id'
let ownId: string | null = null

/** This app's id, told to friends it connects with. */
export function ownPlayerId(): string {
  if (ownId) return ownId
  try {
    ownId = localStorage.getItem(ID_KEY)
    if (!ownId) localStorage.setItem(ID_KEY, (ownId = crypto.randomUUID()))
  } catch {
    // No storage: friends have to trust this one again next time.
    ownId = crypto.randomUUID()
  }
  return ownId
}

export function isTrusted(trusted: TrustedPlayer[], playerId: string | undefined): boolean {
  return !!playerId && trusted.some((p) => p.id === playerId)
}

export function setTrusted(player: TrustedPlayer, trust: boolean) {
  const { ui, setUi } = useSettings.getState()
  const others = ui.trustedPlayers.filter((p) => p.id !== player.id)
  setUi({ trustedPlayers: trust ? [...others, { id: player.id, name: player.name }] : others })
}
