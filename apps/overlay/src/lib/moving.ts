// Getting other players somewhere. Those who use the app are asked (see `lib/sync`). The
// others can't be, so the game moves them right away: this player's game where it can, or
// that of a friend with the app.

import { selectGathersPlayers, selectMovesPlayers, useStore, type AppState } from '../state/store'
import { gatherPlayers, movePlayers, onceWarned, type Destination } from './actions'
import type { RemotePlayer } from './protocol'
import type { SharedTarget } from './sync/messages'
import { bringToMe, readyPeers, shareMove, teleportPeers, useSyncStore, type Peer } from './sync/sync'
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

/** The way to get `player` (a player's name) somewhere, for showing it. */
export function useWayToMove(name: string | null): Way['kind'] | null {
  const peers = useSyncStore((s) => s.peers)
  return useStore((s) => (name === null ? null : (wayToMove(s, peers, { name })?.kind ?? null)))
}

/** Brings another player to where this one is. */
export function bringPlayer(id: string) {
  const state = useStore.getState()
  const player = state.snapshot?.others.find((o) => o.id === id)
  const way = player && wayToMove(state, useSyncStore.getState().peers, player)
  if (!way) return
  if (way.kind === 'ask') return bringToMe(way.peerId)
  void onceWarned(player.position, state.snapshot?.local?.position, () => {
    if (way.kind === 'move') return movePlayers([player])
    if (way.kind === 'gather') return gatherPlayers()
    shareMove(way.peerId, [player.name], null)
  })
}

/** The players who can be sent to a spot without asking them: they don't use the app. */
export function sendablePlayers(s: Pick<AppState, 'status' | 'snapshot'>, peers: Peers): RemotePlayer[] {
  return (s.snapshot?.others ?? []).filter((o) => ['move', 'relay'].includes(wayToMove(s, peers, o)?.kind ?? ''))
}

/** Sends a player who doesn't use the app to a spot: `to` for this game, `target` for a friend's. */
export function sendPlayer(player: RemotePlayer, to: Destination, target: SharedTarget) {
  const way = wayToMove(useStore.getState(), useSyncStore.getState().peers, player)
  if (way?.kind !== 'move' && way?.kind !== 'relay') return
  void onceWarned(player.position, to.position, () => {
    if (way.kind === 'move') return movePlayers([player], to)
    shareMove(way.peerId, [player.name], target)
  })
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

/** Brings everyone to where this player is (see `wayToBringAll`). */
export function bringEveryone() {
  const state = useStore.getState()
  const { peers } = useSyncStore.getState()
  const others = state.snapshot?.others ?? []
  const here = state.snapshot?.local?.position
  // They come from all over: a place the map warns about is always confirmed.
  if (wayToBringAll(state, peers) === 'gather') return void onceWarned(undefined, here, gatherPlayers)
  if (teleportPeers({ peers }).length > 0) bringToMe()
  const rest = others.filter((o) => !peerOf(o, teleportPeers({ peers })))
  const way = rest.length > 0 ? wayToMove(state, peers, rest[0]) : null
  if (!way || way.kind === 'ask') return
  void onceWarned(undefined, here, () => {
    if (way.kind === 'move') return movePlayers(rest)
    if (way.kind === 'gather') return gatherPlayers()
    shareMove(way.peerId, rest.map((o) => o.name), null)
  })
}
