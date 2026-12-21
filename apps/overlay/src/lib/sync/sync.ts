// Playing together: copies of the app in the same multiplayer session connect (see
// `room.ts`) and share what their players track, map pings, custom pins and, if they
// choose, their progress. The overlay runs the connection; the map window mirrors its
// state and sends its actions over (see `useSyncMirror`).

import { errorText, t } from '../../i18n'
import { pinName } from '../../i18n/pins'
import { emit, listen } from '@tauri-apps/api/event'
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { findPin, movePlayers, moverDestination, pinDestination, travelTo, type Destination } from '../actions'
import { backend } from '../backend'
import { logUiError, logUiInfo } from '../errors'
import type { Pin } from '../game'
import type { RemotePlayer, Vec3, WorldLayer } from '../protocol'
import { pinById } from '../lookup'
import { travelWarning } from '../teleport'
import { peerOf } from '../together'
import { unlisten } from '../unlisten'
import { IS_MAP_WINDOW } from '../view'
import { gameSettings } from '../../settings/model'
import { useGameSetting, useSettings } from '../../settings/store'
import { currentFog, fogLoadedFor, mergeFriendFog, useFogStore } from '../../state/fog'
import { selectAllPins, selectCanTeleport, selectInShownWorld, selectMovesPlayers, useStore } from '../../state/store'
import { classifyFailure, probeNetwork, probeRelays, type ConnectionReport, type PeerFailure, type PeerProbe } from './connectionCheck'
import { hostPins, sharedLocations } from '../worldExtras'
import { friendPin, MAX_PINS, MAX_PLAYERS, sameLocations, SYNC_VERSION, toSharedPin, type Answer, type Location, type SharedPin, type SharedTarget, type SyncMessage } from './messages'
import { rejoinDelay, shouldRejoin } from './rejoin'
import type { SyncHandlers, SyncRoom } from './room'
import { isTrusted, ownPlayerId } from './trust'

export interface Peer {
  id: string
  name: string | null
  /** Said hello on our message version; nothing else from it counts until then. */
  ready: boolean
  /** Says it hosts this world. */
  host?: boolean
  /** Who they are in every session (see `lib/sync/trust`). */
  playerId?: string
  /** Can be asked to teleport. */
  teleports?: boolean
  /** Their game lets them move other players. */
  moves?: boolean
}

/** Something another player wants this one to do. */
export interface SyncRequest {
  id: number
  kind: 'track' | 'teleport'
  /** Who asked: names aren't unique, or known yet. */
  peerId: string
  from: string
  target: SharedTarget
  at: number
  /** A teleport to whoever asked, wherever they are by then. */
  toSender?: boolean
  /** A teleport from someone always accepted: when it happens, unless it's turned down. */
  goesAt?: number
  /** What to call it when answering. */
  ask?: string
}

export interface Ping {
  id: number
  /** Who pinged; null for your own pings. */
  from: string | null
  position: Vec3
  layer: WorldLayer
  at: number
}

/** What a notice is about, which sets its icon. */
export type NoticeKind = 'done' | 'failed' | 'friends' | 'tracking' | 'pin' | 'bag' | 'death' | 'timer'

/** Something to tell the player, shown briefly over the game. */
export interface Notice {
  id: number
  text: string
  kind: NoticeKind
  at: number
}

interface SyncState {
  /** The session whose room is joined, if any. */
  session: string | null
  peers: Record<string, Peer>
  peerPins: Record<string, SharedPin[]>
  requests: SyncRequest[]
  /** What others said to this player's teleports, by `ask`; nothing for those still waited for. */
  answers: Record<string, Answer | null>
  pings: Ping[]
  notices: Notice[]
  /** Peers found but not linked with (latest attempt each). */
  failures: PeerFailure[]
  checking: boolean
  /** The last connection check. */
  report: ConnectionReport | null
}

const EMPTY: SyncState = { session: null, peers: {}, peerPins: {}, requests: [], answers: {}, pings: [], notices: [], failures: [], checking: false, report: null }

export const useSyncStore = create<SyncState>(() => EMPTY)

/** How long a player has to turn down a teleport from someone they always accept. */
export const TELEPORT_COUNTDOWN_MS = 5_000
/** How long pings and notices show, and how long a request waits for an answer. */
export const PING_MS = 30_000
export const NOTICE_MS = 6_000
export const REQUEST_MS = 120_000
const MAX_PINGS = 20
/** One of each kind from everyone in the fullest game. */
const MAX_REQUESTS = 2 * MAX_PLAYERS
const MAX_NOTICES = 3
const MAX_FAILURES = 10
/** How often explored areas go out while sharing progress. */
const FOG_SHARE_MS = 30_000
/** How often to check whether the room has ended up connected to nobody. */
const ROOM_WATCH_MS = 5000

/**
 * Debugging without a multiplayer session: a room joined in its place (set
 * `localStorage['game-maps:sync-room']`; see docs/development.md).
 */
function debugRoom(): string | null {
  try {
    return localStorage.getItem('game-maps:sync-room')
  } catch {
    return null
  }
}

let room: SyncRoom | null = null
/** The room being left: joining it again has to wait. */
let leaving: Promise<void> = Promise.resolve()
let seq = 0

/** Players connected and ready (on our message version). */
export function readyPeers(s: Pick<SyncState, 'peers'>): Peer[] {
  return Object.values(s.peers).filter((p) => p.ready)
}

/** Whether there's something to put in front of the player while they play. */
export function hasSyncNotice(s: Pick<SyncState, 'requests' | 'notices'>): boolean {
  return s.requests.length > 0 || s.notices.length > 0
}

const peerName = (peerId: string) => useSyncStore.getState().peers[peerId]?.name ?? t('A player')

/** What the player is called in the game, where it says so. */
export function myName(): string | null {
  return useStore.getState().snapshot?.session?.player_name ?? null
}

function hello(): SyncMessage {
  const state = useStore.getState()
  return { type: 'hello', version: SYNC_VERSION, name: myName(), host: state.snapshot?.world?.kind === 'hosted', player: ownPlayerId(), teleports: true, moves: selectMovesPlayers(state) }
}

function mySharedPins(): SharedPin[] {
  return useStore
    .getState()
    .user.customPins.filter((p) => p.shared)
    .slice(0, MAX_PINS)
    .map(toSharedPin)
}

function updateFriendPins() {
  const { peers, peerPins } = useSyncStore.getState()
  const pins = Object.entries(peerPins).flatMap(([peerId, list]) => list.map((p) => friendPin(peerId, peers[peerId]?.name ?? null, p)))
  useStore.getState().setFriendPins(pins)
}

function sharingProgress(): boolean {
  return gameSettings(useSettings.getState().ui, useStore.getState().game?.id).shareProgress
}

/** Tells `peerId` (or everyone) what the player has found and explored, when sharing. */
function sendProgress(peerId?: string) {
  if (!sharingProgress()) return
  const { found } = useStore.getState().user
  if (found.length) room?.send({ type: 'found', ids: found }, peerId)
  const fog = currentFog()
  if (fog) room?.send({ type: 'fog', fog }, peerId)
}

/** Tells the player something, whether they're on the map or in the game. */
export function announce(text: string, kind: NoticeKind) {
  useStore.getState().notify(text, kind === 'failed' ? 'error' : 'info')
  useSyncStore.setState((s) => ({ notices: [...s.notices, { id: ++seq, text, kind, at: Date.now() }].slice(-MAX_NOTICES) }))
}

/** Message handlers for a joined room (exported for tests). */
export const handlers: SyncHandlers = {
  onPeerJoin(peerId) {
    logUiInfo(`play together: connected to peer ${peerId}`)
    void backend.countFeature('multiplayer').catch(() => {})
    // Its hello can get here first; don't forget it.
    useSyncStore.setState((s) => ({
      peers: { ...s.peers, [peerId]: s.peers[peerId] ?? { id: peerId, name: null, ready: false } },
      failures: s.failures.filter((f) => f.peerId !== peerId),
    }))
    room?.send(hello(), peerId)
    room?.send({ type: 'pins', pins: mySharedPins() }, peerId)
    // None yet (the world's map is still being read) says nothing: they follow once known.
    const locations = locationsToShare()
    if (locations?.length) room?.send({ type: 'locations', pins: locations }, peerId)
  },
  onPeerLeave(peerId) {
    logUiInfo(`play together: peer ${peerId} left`)
    // The host may come back as another peer (its app restarted).
    if (locationsFrom === peerId) locationsFrom = null
    useSyncStore.setState((s) => {
      const { [peerId]: _gone, ...peers } = s.peers
      const { [peerId]: _pins, ...peerPins } = s.peerPins
      return { peers, peerPins }
    })
    updateFriendPins()
  },
  onPeerFailed(peerId, error) {
    const failure = { peerId, kind: classifyFailure(error) }
    useSyncStore.setState((s) => ({ failures: [...s.failures.filter((f) => f.peerId !== peerId), failure].slice(-MAX_FAILURES) }))
  },
  onMessage(peerId, message) {
    const peer = useSyncStore.getState().peers[peerId]
    if (message.type === 'hello') {
      const ready = message.version === SYNC_VERSION
      logUiInfo(`play together: peer ${peerId} is ${message.name ?? 'unnamed'} on message version ${message.version} (ours ${SYNC_VERSION})`)
      useSyncStore.setState((s) => ({ peers: { ...s.peers, [peerId]: { id: peerId, name: message.name, ready, host: message.host, playerId: message.player, teleports: message.teleports, moves: message.moves } } }))
      updateFriendPins()
      // Only the first: a repeated hello doesn't need another round of everything.
      if (ready && !peer?.ready) {
        announce(t('{{name}} is using Game Maps with you', { name: peerName(peerId) }), 'friends')
        sendProgress(peerId)
      }
      return
    }
    if (!peer?.ready) return
    const now = Date.now()
    switch (message.type) {
      case 'track':
        logUiInfo(`play together: ${peerName(peerId)} asked to track ${message.target.name}`)
        if (isTrusted(useSettings.getState().ui.trustedPlayers, peer.playerId)) {
          trackTarget(message.target)
          announce(t('{{name}} has you tracking {{target}}', { name: peerName(peerId), target: sharedTargetName(message.target) }), 'tracking')
          break
        }
        addRequest({ id: ++seq, kind: 'track', peerId, from: peerName(peerId), target: message.target, at: now })
        useStore.getState().notify(t('{{name}} wants you to track {{target}}', { name: peerName(peerId), target: sharedTargetName(message.target) }))
        break
      case 'teleport':
        receiveTeleport(peer, message.target, message.toSender === true, message.ask)
        break
      case 'answer':
        // Only to what was asked, and not after it was taken back.
        useSyncStore.setState((s) => (message.ask in s.answers ? { answers: { ...s.answers, [message.ask]: message.answer } } : s))
        break
      case 'cancel':
        useSyncStore.setState((s) => ({ requests: s.requests.filter((r) => r.peerId !== peerId || r.ask !== message.ask) }))
        break
      case 'move':
        receiveMove(peer, message)
        break
      case 'ping':
        addPing({ id: ++seq, from: peerName(peerId), position: message.position, layer: message.layer, at: now })
        useStore.getState().notify(t('{{name}} pinged the map', { name: peerName(peerId) }))
        break
      case 'pins': {
        const known = new Set(useSyncStore.getState().peerPins[peerId]?.map((p) => p.id))
        const added = message.pins.filter((p) => !known.has(p.id))
        useSyncStore.setState((s) => ({ peerPins: { ...s.peerPins, [peerId]: message.pins } }))
        updateFriendPins()
        if (added.length === 1) announce(t('{{name}} shared {{pin}}', { name: peerName(peerId), pin: added[0].name }), 'friends')
        else if (added.length > 1) announce(t('{{name}} shared {{count}} pins', { name: peerName(peerId), count: added.length }), 'friends')
        break
      }
      case 'found':
      case 'fog':
        if (!sharingProgress()) break
        // Kept for when the map has switched: a friend sends everything once, on
        // connecting, and only what's new after that.
        if (canTake(message)) takeProgress(message)
        else heldProgress = [...heldProgress, message].slice(-MAX_HELD_PROGRESS)
        break
      case 'locations':
        keepHostLocations(peerId, message.pins)
        break
    }
  },
}

/** One request of a kind from each player: a new one replaces their last. */
function addRequest(request: SyncRequest) {
  useSyncStore.setState((s) => ({ requests: [...s.requests.filter((r) => r.peerId !== request.peerId || r.kind !== request.kind), request].slice(-MAX_REQUESTS) }))
}

/**
 * Another player wants this one somewhere else. From someone always accepted it happens
 * after a countdown; anyone else, and anywhere the map warns about, has to be accepted.
 */
function receiveTeleport(peer: Peer, target: SharedTarget, toSender: boolean, ask?: string) {
  const from = peerName(peer.id)
  const state = useStore.getState()
  const { teleport, trustedPlayers } = useSettings.getState().ui
  logUiInfo(`play together: ${from} asked for a teleport to ${toSender ? 'them' : target.name}`)
  if (!teleport || !selectCanTeleport(state)) {
    announce(t("{{name}} wanted to teleport you, but you can't teleport right now", { name: from }), 'failed')
    answer({ peerId: peer.id, ask }, 'cant')
    return
  }
  const asks = !isTrusted(trustedPlayers, peer.playerId) || !!travelWarning(state.map, state.snapshot?.local?.position, target.position)
  const at = Date.now()
  const request: SyncRequest = { id: ++seq, kind: 'teleport', peerId: peer.id, from, target, at, ...(toSender && { toSender }), ...(ask && { ask }), ...(!asks && { goesAt: at + TELEPORT_COUNTDOWN_MS }) }
  // Only one goes ahead by itself: the latest.
  if (!asks) useSyncStore.setState((s) => ({ requests: s.requests.filter((r) => r.goesAt === undefined) }))
  addRequest(request)
  if (asks) return state.notify(requestText(request))
  answer(request, 'soon')
  const { session } = useSyncStore.getState()
  setTimeout(() => {
    const now = useSyncStore.getState()
    if (!now.requests.some((r) => r.id === request.id)) return
    // Not into another world the player has gone to meanwhile.
    if (now.session === session) acceptRequest(request.id)
    else dropRequest(request.id)
  }, TELEPORT_COUNTDOWN_MS)
}

/** Tells whoever asked for a teleport what becomes of it, if their app listens for that. */
function answer({ peerId, ask }: Pick<SyncRequest, 'peerId' | 'ask'>, said: Answer) {
  if (ask) room?.send({ type: 'answer', ask, answer: said }, peerId)
}

/**
 * Another player wants someone who doesn't use the app moved, which only this one's game
 * can do. Nobody is asked: the one to ask couldn't answer. The sender has been warned
 * about the place, if the map warns about it.
 */
function receiveMove(peer: Peer, { players, target, toSender }: Extract<SyncMessage, { type: 'move' }>) {
  const from = peerName(peer.id)
  const state = useStore.getState()
  const names = players.join(', ')
  logUiInfo(`play together: ${from} asked for ${players.length} player(s) to be moved to ${toSender ? 'them' : target.name}`)
  const asked = teleportPeers(useSyncStore.getState())
  const found = players.map(onlyOther).filter((o): o is RemotePlayer => !!o && !peerOf(o, asked))
  if (found.length < players.length || !useSettings.getState().ui.teleport || !selectCanTeleport(state) || !selectMovesPlayers(state)) {
    announce(t("{{name}} wanted to teleport {{players}}, but that isn't possible right now", { name: from, players: names }), 'failed')
    return
  }
  announce(t('{{name}} is teleporting {{players}}', { name: from, players: names }), 'friends')
  void movePlayers(found, destinationOf(from, target, toSender))
}

/** The other player called `name`, unless two are. */
function onlyOther(name: string): RemotePlayer | undefined {
  const named = useStore.getState().snapshot?.others.filter((o) => o.name === name) ?? []
  return named.length === 1 ? named[0] : undefined
}

/** Where another player's message leads: to `target`, or to them. */
function destinationOf(from: string, target: SharedTarget, toSender?: boolean): Destination {
  // Two players can have one name: then it's where the one who asked was.
  const sender = toSender ? onlyOther(from) : undefined
  if (sender) return moverDestination(sender.id, from)
  const pin = target.pinId ? findPin(target.pinId) : undefined
  return pinDestination(pin ?? { id: 'shared-target', category: 'custom', custom: true, name: sharedTargetName(target), position: target.position, layer: target.layer, snapToGround: target.snapToGround })
}

/** What a request asks for, in words. */
export function requestText({ kind, from: name, target, toSender, goesAt }: SyncRequest): string {
  if (kind === 'track') return t('{{name}} wants you to track {{target}}', { name, target: sharedTargetName(target) })
  if (toSender) return goesAt ? t('{{name}} is teleporting you to them', { name }) : t('{{name}} wants to teleport you to them', { name })
  const values = { name, target: sharedTargetName(target) }
  return goesAt ? t('{{name}} is teleporting you to {{target}}', values) : t('{{name}} wants to teleport you to {{target}}', values)
}

/**
 * Whether the map shows the world the game is in. While it's still switching, a friend's
 * progress would be kept under the world being left.
 */
function inSharedWorld(): boolean {
  const { snapshot, world } = useStore.getState()
  return !snapshot?.world || snapshot.world.id === world.id
}

type ProgressMessage = Extract<SyncMessage, { type: 'found' | 'fog' }>

/** Friends' progress that came while the map was between worlds (see `inSharedWorld`). */
let heldProgress: ProgressMessage[] = []
const MAX_HELD_PROGRESS = 16

/** Whether a friend's progress can go in now: into the game's world, and for explored areas once that world's are loaded. */
function canTake(message: ProgressMessage): boolean {
  const { game, world } = useStore.getState()
  return inSharedWorld() && (message.type !== 'fog' || (!!game && fogLoadedFor(game.id, world.id)))
}

/**
 * Adds what a friend found or explored to this world's. It comes from someone else's app:
 * something wrong with it is logged, and costs nothing else of what they sent.
 */
function takeProgress(message: ProgressMessage) {
  try {
    if (message.type === 'fog') return mergeFriendFog(message.fog)
    // Only this map's pins: what's kept is saved.
    const { gamePins, markFound } = useStore.getState()
    markFound(message.ids.filter((id) => pinById(gamePins, id)))
  } catch (e) {
    logUiError(`play together: could not add a friend's progress: ${String(e)}`)
  }
}

/** The map has caught up with the game: what friends sent meanwhile goes in. Exported for tests. */
export function takeHeldProgress() {
  if (heldProgress.length === 0) return
  const held = heldProgress
  heldProgress = held.filter((m) => !canTake(m))
  if (sharingProgress()) held.filter(canTake).forEach(takeProgress)
}

function addPing(ping: Ping) {
  useSyncStore.setState((s) => ({ pings: [...s.pings, ping].slice(-MAX_PINGS) }))
}

/** Starts using `next` as the room (or none); exported for tests. */
export function attachRoom(next: SyncRoom | null, session: string | null) {
  if (room) leaving = room.leave()
  room = next
  locationsFrom = null
  heldProgress = []
  // What's on screen stays through a reconnect, and runs out by itself.
  useSyncStore.setState((s) => ({ ...EMPTY, session, requests: s.requests, pings: s.pings, notices: s.notices, report: s.report }))
  updateFriendPins()
}

function send(message: SyncMessage): number {
  const peers = readyPeers(useSyncStore.getState())
  if (!room || peers.length === 0) return 0
  room.send(message)
  return peers.length
}

/** Players who can be asked to teleport: connected, on a version that knows how. */
export function teleportPeers(s: Pick<SyncState, 'peers'>): Peer[] {
  return readyPeers(s).filter((p) => p.teleports)
}

/** What the map window asks the overlay to do. */
type SyncAction = { kind: 'track'; target: SharedTarget } | { kind: 'teleport'; target: SharedTarget; toSender: boolean; peerId?: string; ask?: string } | { kind: 'cancel'; peerId: string; ask: string } | { kind: 'move'; peerId: string; players: string[]; target: SharedTarget | null } | { kind: 'ping'; position: Vec3; layer: WorldLayer } | { kind: 'accept'; id: number } | { kind: 'dismiss'; id: number } | { kind: 'check' }

/** From the overlay to the map window: what its connection knows, once a map window asked. */
const STATE_EVENT = 'sync-state'
const STATE_WANTED_EVENT = 'sync-state-wanted'
/** The overlay is here to be asked. */
const STATE_OFFERED_EVENT = 'sync-state-offered'
const ACTION_EVENT = 'sync-action'

/** In the map window: hands `action` to the overlay. */
function forwarded(action: SyncAction): boolean {
  if (IS_MAP_WINDOW) void emit(ACTION_EVENT, action)
  return IS_MAP_WINDOW
}

/** The name of the spot a player is sent back to, as sent: each app says it in its own language. */
export const WHERE_THEY_WERE = 'where you were'

/** Translate known map items on the receiving computer. Keep a friend's wording
 * for their own pin and for targets missing from the local map pack. */
export function sharedTargetName(target: SharedTarget): string {
  const pin = target.pinId && pinById(useStore.getState().gamePins, target.pinId)
  if (pin) return pinName(pin)
  return target.name === 'Marked spot' || target.name === WHERE_THEY_WERE ? t(target.name) : target.name
}

/** Asks everyone in the session to track `target` too. */
export function shareTrack(target: SharedTarget) {
  if (forwarded({ kind: 'track', target })) return
  const sent = send({ type: 'track', target })
  logUiInfo(`play together: asked ${sent} player(s) to track ${target.name}`)
  useStore.getState().notify(sent ? t('Tracking request for {{target}} sent to {{count}}', { target: sharedTargetName(target), count: sent }) : t('Nobody else is connected. See the connection check in Settings, Friends'), sent ? 'info' : 'error')
}

/**
 * Asks one player, or everyone, to teleport to `target`. With `ask` their answer goes into
 * `answers` under it, and whoever asks shows how it goes (see `lib/party`).
 */
export function shareTeleport(target: SharedTarget, { toSender = false, peerId, ask }: { toSender?: boolean; peerId?: string; ask?: string } = {}) {
  if (forwarded({ kind: 'teleport', target, toSender, peerId, ask })) return
  const peers = teleportPeers(useSyncStore.getState()).filter((p) => !peerId || p.id === peerId)
  if (ask) useSyncStore.setState((s) => ({ answers: { ...s.answers, [ask]: null } }))
  for (const p of peers) room?.send({ type: 'teleport', target, ...(toSender && { toSender }), ...(ask && { ask }) }, p.id)
  logUiInfo(`play together: asked ${peers.length} player(s) to teleport to ${toSender ? 'this one' : target.name}`)
  if (ask && peers.length) return
  const text = peers.length === 1 ? t('Asked {{name}} to teleport', { name: peerName(peers[0].id) }) : t('Asked {{count}} players to teleport', { count: peers.length })
  useStore.getState().notify(peers.length ? text : t('Nobody else is connected. See the connection check in Settings, Friends'), peers.length ? 'info' : 'error')
}

/** Takes back a teleport `peerId` was asked for. */
export function cancelTeleport(peerId: string, ask: string) {
  if (forwarded({ kind: 'cancel', peerId, ask })) return
  useSyncStore.setState((s) => {
    const { [ask]: _cancelled, ...answers } = s.answers
    return { answers }
  })
  room?.send({ type: 'cancel', ask }, peerId)
}

/** Whether there's anyone to teleport along. */
export const useTeleportsTogether = () => useSyncStore((s) => teleportPeers(s).length > 0)

/** Where this player is, as something to send. */
function myTarget(): SharedTarget | null {
  const local = useStore.getState().snapshot?.local
  return local ? { name: myName() ?? t('A player'), position: local.position, layer: local.layer === 'caves' ? 'caves' : 'surface' } : null
}

/** Asks one player, or everyone, to come to where this one is. */
export function bringToMe(peerId?: string, ask?: string) {
  const target = myTarget()
  if (target) shareTeleport(target, { toSender: true, peerId, ask })
}

/** Has `peerId`'s game move `players` (names) to `target`, or to this player (`null`). */
export function shareMove(peerId: string, players: string[], target: SharedTarget | null) {
  if (forwarded({ kind: 'move', peerId, players, target })) return
  const to = target ?? myTarget()
  if (!to) return
  room?.send({ type: 'move', players, target: to, ...(!target && { toSender: true }) }, peerId)
  logUiInfo(`play together: asked for ${players.length} player(s) to be moved to ${target ? target.name : 'this one'}`)
  useStore.getState().notify(t("Teleporting {{name}} through {{peer}}'s game…", { name: players.join(', '), peer: peerName(peerId) }))
}

/** Measures what's between the player and their friends (see `connectionCheck`). */
export async function runConnectionCheck() {
  if (forwarded({ kind: 'check' }) || useSyncStore.getState().checking) return
  useSyncStore.setState({ checking: true })
  try {
    const probePeers = Object.keys(useSyncStore.getState().peers).map(
      async (id): Promise<[string, PeerProbe]> => [id, (await room?.probe(id).catch(() => null)) ?? { route: null, ms: null }],
    )
    const [relays, network, peers] = await Promise.all([
      probeRelays().catch(() => ({ reached: 0, tried: 0 })),
      probeNetwork().catch(() => 'blocked' as const),
      Promise.all(probePeers),
    ])
    const report: ConnectionReport = { relays, network, peers: Object.fromEntries(peers) }
    logUiInfo(`play together: check: ${relays.reached}/${relays.tried} servers, network ${network}, ${peers.length} peer(s) ${JSON.stringify(report.peers)}, ${useSyncStore.getState().failures.length} failed`)
    useSyncStore.setState({ report })
  } finally {
    useSyncStore.setState({ checking: false })
  }
}

/** A hosted world's locations for someone joining, if this player shares them. */
function locationsToShare(): Location[] | null {
  const { game, gamePins, snapshot } = useStore.getState()
  if (!game?.worldMaps || snapshot?.world?.kind !== 'hosted' || !gameSettings(useSettings.getState().ui, game.id).shareLocations) return null
  // The pins on the map are another world's until the map has switched to the hosted one.
  if (!inSharedWorld()) return null
  return sharedLocations(gamePins, game.categories)
}

/** Who sends this room's locations: one host, or anyone in the room could send some. */
let locationsFrom: string | null = null

/** Keeps what the world's host sent. Only a joining player needs it. */
function keepHostLocations(peerId: string, locations: Location[]) {
  const { game, map, snapshot } = useStore.getState()
  if (!game?.worldMaps || !map || snapshot?.world?.kind !== 'joined' || !useSyncStore.getState().peers[peerId]?.host) return
  if (locationsFrom && locationsFrom !== peerId) return
  locationsFrom = peerId
  backend.saveHostPins(hostPins(locations, game.categories, map.projection)).catch((e: unknown) => logUiError(`could not keep the host's locations: ${String(e)}`))
}

/** Only offer a native ping in the loaded world, with the game's map enabled.
 * The overlay checks again on receipt in case the map window was a frame behind. */
export function canPingGame(s: ReturnType<typeof useStore.getState>, enabled: boolean): boolean {
  return enabled && s.status?.state === 'connected' && !!s.status.capabilities?.game_pings && !!s.snapshot?.local && !s.snapshot.dying && selectInShownWorld(s)
}

export function useGamePings() {
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'gameMap')
  return useStore((s) => canPingGame(s, enabled))
}

/** Pings a spot on everyone's map (yours included). */
export function sendPing(position: Vec3, layer: WorldLayer) {
  if (forwarded({ kind: 'ping', position, layer })) return
  addPing({ id: ++seq, from: null, position, layer, at: Date.now() })
  send({ type: 'ping', position, layer })
  const state = useStore.getState()
  if (canPingGame(state, gameSettings(useSettings.getState().ui, state.game?.id).gameMap)) {
    void backend.gamePing(position).catch((e: unknown) => {
      logUiError(`could not ping in the game: ${String(e)}`)
      useStore.getState().notify(t('In-game ping failed: {{error}}', { error: errorText(e) }), 'error')
    })
  }
}

/** Tracks what a friend does: the map pin when this map has it, else the spot. */
function trackTarget(target: SharedTarget) {
  const pin = target.pinId ? findPin(target.pinId) : undefined
  useStore.getState().setTracked(pin ? { kind: 'pin', id: pin.id } : { kind: 'point', name: target.name, position: target.position, layer: target.layer })
}

function teleportTo({ from, target, toSender }: SyncRequest) {
  void travelTo(destinationOf(from, target, toSender))
  // Somewhere the map warns about: that's asked on the map.
  const { travelPrompt, mode } = useStore.getState()
  if (travelPrompt && mode !== 'open') announce(t('Open the map to confirm the teleport'), 'friends')
}

/** Does what a request asked for. */
export function acceptRequest(id: number) {
  if (forwarded({ kind: 'accept', id })) return
  const request = useSyncStore.getState().requests.find((r) => r.id === id)
  if (!request) return
  dropRequest(id)
  if (request.kind === 'track') return trackTarget(request.target)
  answer(request, 'yes')
  teleportTo(request)
}

const dropRequest = (id: number) => useSyncStore.setState((s) => ({ requests: s.requests.filter((r) => r.id !== id) }))

/** Turns a request down. */
export function dismissRequest(id: number) {
  if (forwarded({ kind: 'dismiss', id })) return
  const request = useSyncStore.getState().requests.find((r) => r.id === id)
  if (!request) return
  dropRequest(id)
  answer(request, 'no')
}

/** Turns down everything that's waiting. */
export const dismissAllRequests = () => useSyncStore.getState().requests.forEach((r) => dismissRequest(r.id))

/**
 * The request to show, which the keys answer: a teleport about to happen, else the oldest.
 * The others wait behind it, so a new one is never answered by a key meant for the last.
 */
export function keyRequest(requests: SyncRequest[]): SyncRequest | undefined {
  return requests.find((r) => r.goesAt !== undefined) ?? requests[0]
}

/** Accepts a request with the accept key; false when none is waiting. */
export function acceptLatestRequest(): boolean {
  const latest = keyRequest(useSyncStore.getState().requests)
  if (!latest) return false
  acceptRequest(latest.id)
  if (latest.kind === 'track') announce(t('Tracking {{target}}', { target: sharedTargetName(latest.target) }), 'tracking')
  return true
}

/** Turns a request down with the cancel key; false when none is waiting. */
export function dismissLatestRequest(): boolean {
  const latest = keyRequest(useSyncStore.getState().requests)
  if (!latest) return false
  dismissRequest(latest.id)
  announce(latest.goesAt ? t('Teleport cancelled') : t('Request ignored'), 'done')
  return true
}

/** Drops pings, requests and notices that have run their time. */
export function expire(now = Date.now()) {
  const s = useSyncStore.getState()
  const pings = s.pings.filter((p) => now - p.at < PING_MS)
  const requests = s.requests.filter((r) => now - r.at < REQUEST_MS)
  const notices = s.notices.filter((n) => now - n.at < NOTICE_MS)
  if (pings.length !== s.pings.length || requests.length !== s.requests.length || notices.length !== s.notices.length) useSyncStore.setState({ pings, requests, notices })
}

/**
 * Keeps the room joined while playing together is on and the game reports a
 * multiplayer session, and tells the others when shared pins change.
 */
export function useSync() {
  const gameId = useStore((s) => s.game?.id ?? null)
  const enabled = useGameSetting(gameId, 'playTogether')
  const session = useStore((s) => s.snapshot?.session?.id ?? null) ?? debugRoom()
  // Bumped to leave the room and join it again.
  const [attempt, setAttempt] = useState(0)
  const rejoins = useRef(0)
  useEffect(() => {
    rejoins.current = 0
    // Where they lead is in the world being left.
    useSyncStore.setState({ requests: [] })
  }, [session])
  useEffect(() => {
    if (!enabled || !gameId || !session) return
    let active = true
    let retry: ReturnType<typeof setTimeout> | undefined
    const joinedAt = Date.now()
    const rejoin = () => setAttempt((a) => a + 1)
    void leaving.then(async () => {
      if (!active) return
      // Never the session id: it's the room's password, and logs get shared.
      logUiInfo(`play together: joining the ${gameId} session`)
      try {
        const { joinSyncRoom } = await import('./room')
        if (!active) return
        attachRoom(joinSyncRoom(gameId, session, handlers), session)
      } catch (e) {
        logUiError(`play together: could not join: ${String(e)}`)
        if (active) retry = setTimeout(rejoin, rejoinDelay(rejoins.current++))
      }
    })
    // Connected to nobody with friends around: a link failed or they were missed.
    const watchdog = setInterval(() => {
      const s = useSyncStore.getState()
      const peers = Object.keys(s.peers).length
      if (peers > 0) rejoins.current = 0
      const players = useStore.getState().snapshot?.others.length ?? 0
      if (!shouldRejoin({ peers, players, failures: s.failures.length, waitedMs: Date.now() - joinedAt, attempts: rejoins.current })) return
      rejoins.current++
      logUiInfo(`play together: nobody connected (${players} in the game, ${s.failures.length} failed); joining again (attempt ${rejoins.current})`)
      rejoin()
    }, ROOM_WATCH_MS)
    const onOnline = () => {
      if (Object.keys(useSyncStore.getState().peers).length > 0) return
      logUiInfo('play together: back online; joining again')
      rejoin()
    }
    window.addEventListener('online', onOnline)
    // The locations last sent to everyone: the pins change for other reasons too.
    let sentLocations: Location[] = []
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.world.id !== prev.world.id || s.snapshot?.world !== prev.snapshot?.world || s.gamePins !== prev.gamePins) takeHeldProgress()
      // Whether the game lets this player move others can be known after friends have connected.
      if (selectMovesPlayers(s) !== selectMovesPlayers(prev)) send(hello())
      if (s.user.customPins !== prev.user.customPins) send({ type: 'pins', pins: mySharedPins() })
      // A world's locations can be read after friends have connected.
      if (s.gamePins !== prev.gamePins && readyPeers(useSyncStore.getState()).length > 0) {
        const locations = locationsToShare()
        if (locations?.length && !sameLocations(locations, sentLocations) && send({ type: 'locations', pins: locations })) sentLocations = locations
      }
      // Not a world change: those are that world's finds, not new ones.
      if (s.user.found !== prev.user.found && s.world.id === prev.world.id && sharingProgress()) {
        const before = new Set(prev.user.found)
        const ids = s.user.found.filter((id) => !before.has(id))
        if (ids.length) send({ type: 'found', ids })
      }
    })
    const stopFog = useFogStore.subscribe((s, prev) => {
      if (s.key !== prev.key) takeHeldProgress()
    })
    // The version of the explored areas last sent: writing them out to compare them is work.
    let sentFog: number | null = null
    const fogTimer = setInterval(() => {
      const { version } = useFogStore.getState()
      if (version === sentFog || !sharingProgress() || readyPeers(useSyncStore.getState()).length === 0) return
      const fog = currentFog()
      if (fog && send({ type: 'fog', fog })) sentFog = version
    }, FOG_SHARE_MS)
    return () => {
      active = false
      clearTimeout(retry)
      clearInterval(watchdog)
      window.removeEventListener('online', onOnline)
      unsubscribe()
      stopFog()
      clearInterval(fogTimer)
      logUiInfo('play together: left the room')
      attachRoom(null, null)
    }
  }, [enabled, gameId, session, attempt])

  // Not tied to a room: notices show in single player too.
  useEffect(() => {
    const timer = setInterval(() => expire(), 1000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    // Nobody listens until a map window asks for it, and most players never open one.
    let asked = false
    const publish = () => {
      if (asked) void emit(STATE_EVENT, { sync: useSyncStore.getState(), friendPins: useStore.getState().friendPins })
    }
    const stop = useSyncStore.subscribe(publish)
    const stopPins = useStore.subscribe((s, prev) => {
      if (s.friendPins !== prev.friendPins) publish()
    })
    const actions = listen<SyncAction>(ACTION_EVENT, ({ payload: a }) => {
      if (a.kind === 'track') shareTrack(a.target)
      else if (a.kind === 'teleport') shareTeleport(a.target, { toSender: a.toSender, peerId: a.peerId, ask: a.ask })
      else if (a.kind === 'cancel') cancelTeleport(a.peerId, a.ask)
      else if (a.kind === 'move') shareMove(a.peerId, a.players, a.target)
      else if (a.kind === 'ping') sendPing(a.position, a.layer)
      else if (a.kind === 'accept') acceptRequest(a.id)
      else if (a.kind === 'check') void runConnectionCheck()
      else dismissRequest(a.id)
    })
    const wanted = listen(STATE_WANTED_EVENT, () => {
      asked = true
      publish()
    })
    // A map window that was open before this one (which may have been reloaded) asks again.
    wanted.then(() => emit(STATE_OFFERED_EVENT)).catch((e: unknown) => logUiError(`play together: could not offer the map window its state: ${String(e)}`))
    return () => {
      stop()
      stopPins()
      unlisten(actions, wanted)
    }
  }, [])
}

/** The map window: shows what the overlay's connection knows. */
export function useSyncMirror() {
  useEffect(() => {
    const state = listen<{ sync: SyncState; friendPins: Pin[] }>(STATE_EVENT, ({ payload }) => {
      useSyncStore.setState(payload.sync)
      useStore.getState().setFriendPins(payload.friendPins)
    })
    const ask = () => emit(STATE_WANTED_EVENT)
    const offered = listen(STATE_OFFERED_EVENT, () => void ask())
    state.then(ask).catch((e: unknown) => logUiError(`play together: could not follow the overlay: ${String(e)}`))
    return () => unlisten(state, offered)
  }, [])
}

/** A pin's details as something to track together. */
export function targetOfPin(pinId: string): SharedTarget | null {
  const pin = selectAllPins(useStore.getState()).find((p) => p.id === pinId)
  return pin ? { name: pin.name, position: pin.position, layer: pin.layer ?? 'surface', pinId: pin.id, ...(pin.snapToGround && { snapToGround: true }) } : null
}
