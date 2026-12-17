// Moving people: one, several or everyone, to the player, to a place or back again, and what
// becomes of each. Friends with the app are asked and answer (see `lib/sync`); the others are
// moved by the game. Whoever can't say so has arrived when they're seen there.
//
// Runs in the window it's used in. Nothing here follows the game's snapshots: while someone
// is on the way, a timer looks twice a second.

import { create } from 'zustand'
import { t } from '../../i18n'
import { selectViewLayer, useStore, type Spot } from '../../state/store'
import { findPin, gatherPlayers, mapPointDestination, moverDestination, movePlayers, onceWarned, pinDestination, teleportBack, travelTo, worldDestination, type Destination, type MoveResult } from '../actions'
import type { Pin } from '../game'
import { eachMover, findMover } from '../movers'
import { wayToBringAll, wayToMove } from '../moving'
import type { Vec3, WorldSnapshot } from '../protocol'
import type { SharedTarget } from '../sync/messages'
import { bringToMe, cancelTeleport, REQUEST_MS, shareMove, shareTeleport, useSyncStore, WHERE_THEY_WERE } from '../sync/sync'
import { travelWarning } from '../teleport'
import { isPeerOnly, selectPeople, type Person } from './people'

/** Somewhere to send people: for this game, and as it's sent to friends. */
export interface Place {
  destination: Destination
  target: SharedTarget
}

export function pinPlace(pin: Pin): Place {
  return {
    destination: pinDestination(pin),
    target: { name: pin.name, position: pin.position, layer: pin.layer ?? 'surface', pinId: pin.id, ...(pin.snapToGround && { snapToGround: true }) },
  }
}

export function spotPlace({ lngLat, position, layer, exact }: Spot): Place {
  return {
    destination: exact ? worldDestination(position, layer) : { ...mapPointDestination(lngLat), position },
    target: { name: 'Marked spot', position, layer, ...(!exact && { snapToGround: true }) },
  }
}

/** Where someone is right now, in the game or on their way; `null` when the game doesn't say. */
export function personPlace(id: string): Place | null {
  const s = useStore.getState()
  const mover = findMover(s.snapshot, id)
  return mover ? { destination: moverDestination(id, mover.name), target: { name: mover.name, position: mover.position, layer: selectViewLayer(s) } } : null
}

/** A pin, someone or something live, or a spot, as a place. */
export function placeOf(target: { kind: 'pin' | 'live'; id: string } | { kind: 'spot'; spot: Spot }): Place | null {
  if (target.kind === 'spot') return spotPlace(target.spot)
  if (target.kind === 'live') return personPlace(target.id)
  const pin = findPin(target.id)
  return pin ? pinPlace(pin) : null
}

/** The place the open card is about; `null` for one that isn't somewhere to go, like the player's own. */
export function openPlace(): Place | null {
  const { selectedPinId, selectedLiveId, selectedSpot } = useStore.getState()
  if (selectedPinId) return placeOf({ kind: 'pin', id: selectedPinId })
  if (selectedSpot) return spotPlace(selectedSpot)
  return selectedLiveId ? personPlace(selectedLiveId) : null
}

export type MoveState =
  /** Waiting for their answer. */
  | 'asked'
  /** They always accept this player: they go in a few seconds, unless they say no. */
  | 'soon'
  /** On the way. */
  | 'going'
  | 'arrived'
  | 'declined'
  /** Never answered, or never got there. */
  | 'missed'
  | 'failed'
  /** Left the world meanwhile. */
  | 'left'

export interface Move {
  state: MoveState
  /** When it got that way (ms). */
  since: number
  /** What the place is called; `null`: to the player. */
  to: string | null
  /** Back to where they were. */
  back: boolean
  /** What went wrong, for `failed`. */
  error?: string
}

/** The last move of several people, or of one, until it's closed. */
export interface Trip {
  id: number
  /** Who was to go, in the order they were asked. */
  ids: string[]
  to: string | null
  back: boolean
  /** The player went along. */
  self: boolean
  /** When everyone leaves, while it can still be stopped (ms); `null` once they have. */
  goesAt: number | null
}

interface PartyState {
  trip: Trip | null
  /** The last move of each person, by id. */
  moves: Record<string, Move>
  /** Where those who were moved were before, to send them back. */
  origins: Record<string, Place>
  /** Ids ticked to move together. */
  picked: string[]
  /** Ids of those moved lately, the last one first. This session only. */
  recent: string[]
}

const EMPTY: PartyState = { trip: null, moves: {}, origins: {}, picked: [], recent: [] }
export const useParty = create<PartyState>(() => EMPTY)

/** More people than this leave after a moment in which it can be stopped. */
export const MANY = 8
export const WAIT_MS = 3000
/** How long the result shows once everyone has answered. */
const RESULT_MS = 20_000
/** How long a player can take to get there, once they're on the way. */
const TRAVEL_MS = 45_000
/** How long someone can be missing from the game's list: it can lose them while they travel. */
const GONE_MS = 10_000
const LOOK_MS = 500
const MAX_RECENT = 12
/** Closer than this, they're there already. */
const THERE_METERS = 10
/** Arrived: this close, or a quarter of the way they had in games that travel to the nearest spot they know. */
const ARRIVED_METERS = 30
const ARRIVED_SHARE = 0.25

interface Leg {
  id: string
  to: Place | null
  back: boolean
}

/** What's behind each move that isn't over. */
interface Underway {
  leg: Leg
  /** How far they had to go, in meters; `null` when the game doesn't say where they are. */
  far: number | null
  started: number
  ask?: { id: string; peerId: string }
  /** Last seen in the game. */
  seen: number
}

const underway = new Map<string, Underway>()
/** The last way each person went, to ask again. */
const legs = new Map<string, Leg>()
let timer: ReturnType<typeof setInterval> | undefined
let folding: ReturnType<typeof setTimeout> | undefined
let tripId = 0

const OPEN: readonly MoveState[] = ['asked', 'soon', 'going']
export const isOpen = (move: Move | undefined): boolean => !!move && OPEN.includes(move.state)

const positions = new WeakMap<WorldSnapshot, Map<string, Vec3>>()

/** Where someone is in a snapshot. Everyone is looked up once a snapshot, not once a question. */
export function positionIn(snapshot: WorldSnapshot | null, id: string): Vec3 | undefined {
  if (!snapshot) return undefined
  let byId = positions.get(snapshot)
  if (!byId) {
    const found = new Map<string, Vec3>()
    // The first of several with one id, as `findMover` has it.
    eachMover(snapshot, (moverId, _name, _kind, _color, position) => void (found.has(moverId) || found.set(moverId, position)))
    positions.set(snapshot, (byId = found))
  }
  return byId.get(id) ?? findMover(snapshot, id)?.position
}

const positionOf = (id: string): Vec3 | undefined => positionIn(useStore.getState().snapshot, id)

function meters(a: Vec3 | undefined, b: Vec3 | undefined): number | null {
  if (!a || !b) return null
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) / (useStore.getState().game?.unitsPerMeter ?? 1)
}

const goal = (to: Place | null): Vec3 | undefined => (to ? to.destination.position : useStore.getState().snapshot?.local?.position)

/** Where someone on the way is headed; nothing when it's to the player. */
export const goalOf = (id: string): Vec3 | undefined => legs.get(id)?.to?.destination.position

/** Whether someone is at `to` already, or with the player. */
export function isThere(id: string, to: Place | null): boolean {
  const far = meters(positionOf(id), goal(to))
  return far !== null && far <= THERE_METERS
}

// Who goes ---------------------------------------------------------------------------

/**
 * Moves people to `to`, or to the player. `self`: the player goes there too. Those who can't
 * be moved stay, and so do those already there when it's for several. A place the map warns
 * about is confirmed once, for everyone.
 */
export function movePeople(ids: string[], to: Place | null, { self = false } = {}) {
  const people = selectPeople(useStore.getState())
  const named = ids.map((id) => people.find((p) => p.id === id)).filter((p): p is Person => !!p)
  // Where the game only brings everyone at once, those it can't move alone come too.
  const gather = to === null && ids.length > 1 && wayToBringAll(useStore.getState(), useSyncStore.getState().peers) === 'gather' && people.every((p) => p.kind === 'companion' || ids.includes(p.id))
  const able = named.filter((p) => p.kind === 'player' && (p.way || gather))
  const going = able.length > 1 ? able.filter((p) => !isThere(p.id, to)) : able
  start(going.map((p) => ({ id: p.id, to, back: false })), { to, self, gather })
}

/** Sends people back to where they were before they were last moved; with `self`, the player too. */
export function sendBack(ids: string[], { self = false } = {}) {
  const { origins } = useParty.getState()
  start(ids.filter((id) => origins[id]).map((id) => ({ id, to: origins[id], back: true })), { to: null, self, back: true })
}

/** Undoes the last trip, for everyone who went. */
export function sendTripBack() {
  const { trip, moves } = useParty.getState()
  if (!trip || trip.back) return
  const waiting = trip.ids.filter((id) => isOpen(moves[id]) && moves[id].state !== 'going')
  waiting.forEach(cancelMove)
  sendBack(trip.ids.filter((id) => !waiting.includes(id) && ['arrived', 'going'].includes(moves[id]?.state)), { self: trip.self })
}

function start(going: Leg[], { to, self, back = false, gather = false }: { to: Place | null; self: boolean; back?: boolean; gather?: boolean }) {
  if (!going.length && !self) return
  const state = useStore.getState()
  const people = selectPeople(state)
  const asksAll = !self && going.every((leg) => people.find((p) => p.id === leg.id)?.way === 'ask')
  const alone = going.length + Number(self) === 1
  const here = alone ? (self ? state.snapshot?.local?.position : positionOf(going[0].id)) : undefined
  const go = () => {
    const wait = going.length > MANY
    const trip: Trip = { id: ++tripId, ids: going.map((leg) => leg.id), to: to?.destination.name ?? null, back, self, goesAt: wait ? Date.now() + WAIT_MS : null }
    clearTimeout(folding)
    useParty.setState((s) => ({
      trip,
      picked: s.picked.filter((id) => !trip.ids.includes(id)),
      ...(!back && !wait && { recent: [...trip.ids, ...s.recent.filter((id) => !trip.ids.includes(id))].slice(0, MAX_RECENT) }),
    }))
    const leave = () => {
      if (useParty.getState().trip?.id !== trip.id) return
      useParty.setState({ trip: { ...trip, goesAt: null } })
      launch(going, gather)
      if (self) void (back ? teleportBack() : to && travelTo(to.destination, { warned: true }))
    }
    if (wait) setTimeout(leave, WAIT_MS)
    else leave()
  }
  // Friends who are asked get the map's warning themselves.
  if (asksAll) return go()
  const spots = going.length ? going.map((leg) => goal(leg.to)) : [goal(to)]
  void onceWarned(here, spots.find((at) => travelWarning(state.map, here, at)), go)
}

/** Before they've left: nobody goes. */
export function stopTrip() {
  if (useParty.getState().trip?.goesAt) useParty.setState({ trip: null })
}

export function closeTrip() {
  clearTimeout(folding)
  if (!useParty.getState().trip?.goesAt) useParty.setState({ trip: null })
}

// On the way -------------------------------------------------------------------------

function launch(going: Leg[], gather: boolean) {
  const state = useStore.getState()
  const { peers } = useSyncStore.getState()
  const people = selectPeople(state)
  const now = Date.now()
  /** One ask for each app, also where two players have its player's name. */
  const asks = new Map<string, string>()
  const direct: { to: Place | null; players: Person[] }[] = []
  const relayed: { to: Place | null; peerId: string; names: string[] }[] = []
  const gathered: string[] = []
  const origins: Record<string, Place> = {}
  const moves: Record<string, Move> = {}

  for (const leg of going) {
    const { id, to, back } = leg
    const person = people.find((p) => p.id === id)
    const way = gather ? ({ kind: 'gather' } as const) : person?.way === 'ask' && person.peerId ? ({ kind: 'ask', peerId: person.peerId } as const) : person && wayToMove(state, peers, person)
    legs.set(id, leg)
    const move: Move = { state: way?.kind === 'ask' ? 'asked' : 'going', since: now, to: to?.destination.name ?? null, back }
    moves[id] = move
    if (!person || !way) {
      moves[id] = { ...move, ...(person ? { state: 'failed', error: t("They can't teleport right now") } : { state: 'left' }) }
      continue
    }
    const at = positionOf(id)
    if (at && !back) origins[id] = { destination: { ...worldDestination(at, 'surface'), name: t(WHERE_THEY_WERE) }, target: { name: WHERE_THEY_WERE, position: at, layer: 'surface' } }
    const entry: Underway = { leg, far: meters(at, goal(to)), started: now, seen: now }
    underway.set(id, entry)
    if (way.kind === 'ask') {
      const known = asks.get(way.peerId)
      const ask = known ?? crypto.randomUUID()
      entry.ask = { id: ask, peerId: way.peerId }
      asks.set(way.peerId, ask)
      if (known) continue
      if (to) shareTeleport(to.target, { peerId: way.peerId, ask })
      else bringToMe(way.peerId, ask)
    } else if (way.kind === 'move') {
      const group = direct.find((g) => g.to === to)
      if (group) group.players.push(person)
      else direct.push({ to, players: [person] })
    } else if (way.kind === 'relay') {
      const group = relayed.find((g) => g.to === to && g.peerId === way.peerId)
      if (group) group.names.push(person.name)
      else relayed.push({ to, peerId: way.peerId, names: [person.name] })
    } else gathered.push(id)
  }

  useParty.setState((s) => ({ moves: { ...s.moves, ...moves }, origins: { ...s.origins, ...origins } }))
  for (const { to, peerId, names } of relayed) shareMove(peerId, names, to?.target ?? null)
  if (gathered.length) void gatherPlayers((result) => gathered.forEach((id) => report(id, result)))
  void (async () => {
    for (const { to, players } of direct) await movePlayers(players, to?.destination, report)
  })()
  follow()
}

/** What the game said about a player it moved. */
function report(id: string, result: MoveResult) {
  if ('error' in result) settle(id, 'failed', result.error)
  else if (result.arrived) settle(id, 'arrived')
}

function setState(id: string, state: MoveState, error?: string) {
  useParty.setState((s) => {
    const move = s.moves[id]
    if (!move || move.state === state) return s
    return { moves: { ...s.moves, [id]: { ...move, state, since: Date.now(), ...(error && { error }) } } }
  })
}

/** This move is over. */
function settle(id: string, state: MoveState, error?: string) {
  const entry = underway.get(id)
  if (!entry) return
  underway.delete(id)
  if (entry.leg.back && state === 'arrived') {
    const { [id]: _used, ...origins } = useParty.getState().origins
    useParty.setState({ origins })
  }
  setState(id, state, error)
}

/** Looks how everyone on the way is doing, until nobody is. */
function follow() {
  timer ??= setInterval(look, LOOK_MS)
  look()
}

function look() {
  const now = Date.now()
  const { answers } = useSyncStore.getState()
  const people = selectPeople(useStore.getState())
  for (const [id, entry] of underway) {
    const { leg, ask, far } = entry
    if (people.some((p) => p.id === id)) entry.seen = now
    else if (now - entry.seen > GONE_MS) {
      settle(id, 'left')
      continue
    }
    const state = useParty.getState().moves[id]?.state
    if (ask && (state === 'asked' || state === 'soon')) {
      const answer = answers[ask.id]
      if (answer === 'no') {
        settle(id, 'declined')
        continue
      }
      if (answer === 'cant') {
        settle(id, 'failed', t("They can't teleport right now"))
        continue
      }
      // Where they are can't be seen: their word for it.
      if (answer === 'yes' && isPeerOnly(id)) {
        settle(id, 'arrived')
        continue
      }
      if (answer === 'yes') {
        entry.started = now
        setState(id, 'going')
      } else if (answer === 'soon') setState(id, 'soon')
    }
    const left = meters(positionOf(id), goal(leg.to))
    if (left !== null && far !== null && left <= Math.max(Math.min(ARRIVED_METERS, far / 2), far * ARRIVED_SHARE)) settle(id, 'arrived')
    else if (now - entry.started > (useParty.getState().moves[id]?.state === 'going' ? TRAVEL_MS : REQUEST_MS)) settle(id, 'missed')
  }
  if (underway.size) return
  clearInterval(timer)
  timer = undefined
  clearTimeout(folding)
  folding = setTimeout(closeTrip, RESULT_MS)
}

/** Takes back what someone was asked, before they've answered. */
export function cancelMove(id: string) {
  const entry = underway.get(id)
  if (!entry?.ask || useParty.getState().moves[id]?.state === 'going') return
  underway.delete(id)
  cancelTeleport(entry.ask.peerId, entry.ask.id)
  useParty.setState((s) => {
    const { trip } = s
    const { [id]: _cancelled, ...moves } = s.moves
    const ids = trip?.ids.filter((other) => other !== id) ?? []
    return { moves, trip: trip && ids.length ? { ...trip, ids } : null }
  })
}

/** Those of the last trip who said no, didn't answer or didn't get there. */
export const tripLeftovers = ({ trip, moves }: Pick<PartyState, 'trip' | 'moves'>): string[] =>
  trip?.ids.filter((id) => ['declined', 'missed', 'failed'].includes(moves[id]?.state)) ?? []

/** Asks people again, for the same place as the last time. */
export function askAgain(ids = tripLeftovers(useParty.getState())) {
  clearTimeout(folding)
  launch(ids.map((id) => legs.get(id)).filter((leg): leg is Leg => !!leg), false)
}

export type Tally = Record<'arrived' | 'waiting' | 'declined' | 'missed' | 'failed' | 'left', number>

/** How the last trip is going, counted. */
export function tally({ trip, moves }: Pick<PartyState, 'trip' | 'moves'>): Tally {
  const counted: Tally = { arrived: 0, waiting: 0, declined: 0, missed: 0, failed: 0, left: 0 }
  for (const id of trip?.ids ?? []) {
    const state = moves[id]?.state
    if (!state || OPEN.includes(state)) counted.waiting++
    else counted[state as keyof Tally]++
  }
  return counted
}

// Picking ----------------------------------------------------------------------------

export function togglePicked(id: string) {
  useParty.setState((s) => ({ picked: s.picked.includes(id) ? s.picked.filter((other) => other !== id) : [...s.picked, id] }))
}

export const setPicked = (picked: string[]) => useParty.setState({ picked })

// Another game or world: nobody here was in it, and where they were isn't in it either.
useStore.subscribe((s, prev) => {
  if (s.world.id === prev.world.id && s.status?.pid === prev.status?.pid) return
  underway.clear()
  legs.clear()
  clearInterval(timer)
  timer = undefined
  clearTimeout(folding)
  useParty.setState(EMPTY)
})
// An answer shows at once, not at the next look.
useSyncStore.subscribe((s, prev) => {
  if (s.answers !== prev.answers && underway.size) look()
})
