// Who in the game is connected through Game Maps, for the players list.

import type { RemotePlayer } from './protocol'
import type { Peer } from './sync/sync'

export type Connection =
  /** Connected and on the same message version. */
  | 'connected'
  /** Connected, but on a version we can't talk to: they need to update. */
  | 'outdated'
  /** In the game, not connected to us. */
  | 'not-connected'

/** The copy of the app `player` runs, matched on the name both report. */
export const peerOf = (player: Pick<RemotePlayer, 'name'>, peers: Peer[]): Peer | undefined => peers.find((p) => p.name === player.name)

/** How the app is connected to a player, by their copy of it. */
export function connectionOf(peer: Peer | undefined): Connection {
  if (!peer) return 'not-connected'
  return peer.ready ? 'connected' : 'outdated'
}

export const CONNECTION_LABELS: Record<Connection, string> = {
  connected: 'Connected',
  outdated: 'Needs to update Game Maps',
  'not-connected': 'Not connected',
}
