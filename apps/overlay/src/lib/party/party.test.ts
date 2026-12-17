import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import sotf from '../../../../../games/sons-of-the-forest/game.json'
import { useStore } from '../../state/store'
import { movePlayers, travelTo } from '../actions'
import type { GameDefinition } from '../game'
import type { Capabilities, RemotePlayer } from '../protocol'
import { bringToMe, cancelTeleport, shareTeleport, useSyncStore, type Peer } from '../sync/sync'
import { askAgain, cancelMove, movePeople, sendTripBack, stopTrip, tally, tripLeftovers, useParty, WAIT_MS, type Place } from './party'
import { loadedOnlyNote, personStatus } from './status'

vi.mock('../actions', async (original) => ({ ...(await original<typeof import('../actions')>()), movePlayers: vi.fn(), travelTo: vi.fn(), teleportBack: vi.fn() }))
vi.mock('../sync/sync', async (original) => ({ ...(await original<typeof import('../sync/sync')>()), bringToMe: vi.fn(), shareTeleport: vi.fn(), cancelTeleport: vi.fn() }))

const game = sotf as unknown as GameDefinition
const FAR = 500
const other = (id: string, x = FAR): RemotePlayer => ({ id, name: id, color: null, position: { x, y: 0, z: 0 }, forward: null })
const peer = (name: string): Peer => ({ id: `peer-${name}`, name, ready: true, teleports: true })
const place: Place = { destination: { name: 'Camp', position: { x: -300, y: 0, z: 0 } } as Place['destination'], target: { name: 'Camp', position: { x: -300, y: 0, z: 0 }, layer: 'surface' } }

function play(others: RemotePlayer[], friends: string[], move_players: Capabilities['move_players'] = 'anyone') {
  useStore.setState({
    game, map: game.maps[0],
    status: { game_id: game.id, state: 'connected', capabilities: { teleport: true, live_location: true, hotkeys: true, other_players: true, move_players }, pid: 1, message: null },
  })
  useSyncStore.setState({ peers: Object.fromEntries(friends.map((n) => [`peer-${n}`, peer(n)])) })
  stand(others)
}

const stand = (others: RemotePlayer[]) =>
  useStore.setState({ snapshot: { frame: 1, world: { id: useStore.getState().world.id, name: null, kind: 'hosted' }, local: { position: { x: 0, y: 0, z: 0 }, forward: null, layer: 'surface' }, others } })

const party = () => useParty.getState()
const state = (id: string) => party().moves[id]?.state
/** The id of the last teleport `name`'s app was asked for. */
const askOf = (name: string) => vi.mocked(bringToMe).mock.calls.findLast(([peerId]) => peerId === `peer-${name}`)![1]!
const says = (name: string, answer: 'yes' | 'no' | 'cant' | 'soon') => {
  useSyncStore.setState((s) => ({ answers: { ...s.answers, [askOf(name)]: answer } }))
  vi.advanceTimersByTime(500)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})
afterEach(() => {
  // Everyone left: nothing stays underway for the next test.
  stand([])
  vi.advanceTimersByTime(300_000)
  useParty.setState(useParty.getInitialState(), true)
  useStore.setState(useStore.getInitialState(), true)
  useSyncStore.setState(useSyncStore.getInitialState(), true)
  vi.useRealTimers()
})

describe('moving people', () => {
  it('asks those with the app and has the game move the others', () => {
    play([other('Ana'), other('Bo')], ['Ana'])
    movePeople(['Ana', 'Bo'], null)
    expect(bringToMe).toHaveBeenCalledExactlyOnceWith('peer-Ana', expect.any(String))
    expect(vi.mocked(movePlayers).mock.calls[0][0]).toMatchObject([{ name: 'Bo' }])
    expect([state('Ana'), state('Bo')]).toEqual(['asked', 'going'])
  })

  it('leaves out those who are there already, unless it is only them', () => {
    play([other('Ana', 2), other('Bo')], ['Ana', 'Bo'])
    movePeople(['Ana', 'Bo'], null)
    expect(party().trip?.ids).toEqual(['Bo'])
  })

  it('waits a moment with more than eight, and can be stopped in it', () => {
    const many = Array.from({ length: 9 }, (_, i) => `P${i}`)
    play(many.map((n) => other(n)), many)
    movePeople(many, null)
    vi.advanceTimersByTime(WAIT_MS - 100)
    expect(bringToMe).not.toHaveBeenCalled()
    stopTrip()
    vi.advanceTimersByTime(1000)
    expect(bringToMe).not.toHaveBeenCalled()
    expect(party().trip).toBeNull()

    movePeople(many, null)
    vi.advanceTimersByTime(WAIT_MS)
    expect(bringToMe).toHaveBeenCalledTimes(9)
  })

  it('takes the player along when asked to', () => {
    play([other('Ana')], ['Ana'])
    movePeople(['Ana'], place, { self: true })
    expect(shareTeleport).toHaveBeenCalledWith(place.target, { peerId: 'peer-Ana', ask: expect.any(String) })
    expect(travelTo).toHaveBeenCalledWith(place.destination, { warned: true })
  })
})

describe('what becomes of it', () => {
  it('counts the answers, and asks those left over again', () => {
    play([other('Ana'), other('Bo'), other('Cy')], ['Ana', 'Bo', 'Cy'])
    movePeople(['Ana', 'Bo', 'Cy'], null)
    says('Ana', 'yes')
    says('Bo', 'no')
    expect([state('Ana'), state('Bo'), state('Cy')]).toEqual(['going', 'declined', 'asked'])
    stand([other('Ana', 3), other('Bo'), other('Cy')])
    vi.advanceTimersByTime(500)
    expect(tally(party())).toMatchObject({ arrived: 1, declined: 1, waiting: 1 })
    expect(tripLeftovers(party())).toEqual(['Bo'])
    askAgain()
    expect(state('Bo')).toBe('asked')
    expect(bringToMe).toHaveBeenCalledTimes(4)
  })

  it('sees someone arrive whose app never says anything', () => {
    play([other('Ana')], ['Ana'])
    movePeople(['Ana'], null)
    stand([other('Ana', 4)])
    vi.advanceTimersByTime(500)
    expect(state('Ana')).toBe('arrived')
  })

  it('gives up on those who never answer', () => {
    play([other('Ana')], ['Ana'])
    movePeople(['Ana'], null)
    vi.advanceTimersByTime(130_000)
    expect(state('Ana')).toBe('missed')
  })

  it('takes back what was asked', () => {
    play([other('Ana')], ['Ana'])
    movePeople(['Ana'], null)
    cancelMove('Ana')
    expect(cancelTeleport).toHaveBeenCalledWith('peer-Ana', askOf('Ana'))
    expect(state('Ana')).toBeUndefined()
  })

  it('sends those who came back to where they were', () => {
    play([other('Ana'), other('Bo')], ['Ana', 'Bo'])
    movePeople(['Ana', 'Bo'], null)
    says('Ana', 'yes')
    stand([other('Ana', 3), other('Bo')])
    vi.advanceTimersByTime(500)
    sendTripBack()
    expect(cancelTeleport).toHaveBeenCalledWith('peer-Bo', askOf('Bo'))
    expect(shareTeleport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ position: { x: FAR, y: 0, z: 0 } }), { peerId: 'peer-Ana', ask: expect.any(String) })
    expect(party().trip).toMatchObject({ ids: ['Ana'], back: true })
  })
})

describe('what it says about a person', () => {
  const here = { to: null, there: false, canReturn: false }
  const player = { kind: 'player', way: 'ask' } as const
  const move = { since: 0, to: null, back: false }

  it('offers what fits', () => {
    expect(personStatus(player, undefined, here)).toMatchObject({ text: null, action: 'bring' })
    expect(personStatus(player, undefined, { ...here, to: 'Camp' })).toMatchObject({ action: 'send' })
    expect(personStatus(player, undefined, { ...here, there: true })).toMatchObject({ text: 'With you', action: 'bring', off: true })
    expect(personStatus({ ...player, way: null }, undefined, here)).toMatchObject({ text: "Can't be moved", action: null })
    expect(personStatus(player, { ...move, state: 'asked' }, here)).toMatchObject({ action: 'cancel' })
    expect(personStatus(player, { ...move, state: 'declined' }, here)).toMatchObject({ tone: 'bad', action: 'again' })
    expect(personStatus(player, { ...move, state: 'arrived' }, { to: null, there: true, canReturn: true })).toMatchObject({ action: 'back' })
  })

  it('does not mix up two places', () => {
    expect(personStatus(player, { ...move, to: 'Cave', state: 'declined' }, { ...here, to: 'Camp' })).toMatchObject({ text: null, action: 'send' })
  })

  it('says where players without the app cannot go', () => {
    expect(loadedOnlyNote('grounded-2', [{ way: 'move' }])).not.toBeNull()
    expect(loadedOnlyNote('grounded-2', [{ way: 'ask' }])).toBeNull()
    expect(loadedOnlyNote('valheim', [{ way: 'move' }])).toBeNull()
  })
})
