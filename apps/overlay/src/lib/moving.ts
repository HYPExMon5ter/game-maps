// How other players can be got somewhere (the moving itself is `lib/party`). Those who use the
// app are asked (see `lib/sync`). The others can't be, so the game moves them right away: this
// player's game where it can, or that of a friend with the app.

import { selectGathersPlayers, selectMovesPlayers, type AppState } from '../state/store'
import type { RemotePlayer } from './protocol'
import { readyPeers, teleportPeers, type Peer } from './sync/sync'
import { peerOf } from './together'

export type Way =
  /** They use the app: they're asked. */
  | { kind: 'ask'; peerId: string }
  /** The game moves them. */
  | { kind: 'move' }
  /** The game of a friend with the app moves them. */
  | { kind: 'relay'; peerId: string }
  /** The game only brings everyone at once, and they're the only other player. */
  | { kind: 'gather' }

type Peers = Record<string, Peer>

/** How the player can get another one somewhere, if at all. */
export function wayToMove(s: Pick<AppState, 'status' | 'snapshot'>, peers: Peers, player: Pick<RemotePlayer, 'name'>): Way | null {
  const asked = peerOf(player, teleportPeers({ peers }))
  if (asked) return { kind: 'ask', peerId: asked.id }
  if (selectMovesPlayers(s)) return { kind: 'move' }
  const mover = readyPeers({ peers }).find((p) => p.moves)
  if (mover) return { kind: 'relay', peerId: mover.id }
  return selectGathersPlayers(s) && s.snapshot?.others.length === 1 ? { kind: 'gather' } : null
}

/**
 * How everyone can be brought to the player, when that's more than one of them: `each` in
 * their own way, or `gather` when the game has to bring some and only takes them all,
 * friends with the app too.
 */
export function wayToBringAll(s: Pick<AppState, 'status' | 'snapshot'>, peers: Peers): 'each' | 'gather' | null {
  const others = s.snapshot?.others ?? []
  const ways = others.map((o) => wayToMove(s, peers, o))
  if (selectGathersPlayers(s) && others.length > 1 && ways.includes(null)) return 'gather'
  // Friends with the app can be asked before the game lists them.
  const asked = teleportPeers({ peers }).length
  return asked + ways.filter((w) => w !== null && w.kind !== 'ask').length > 1 ? 'each' : null
}
