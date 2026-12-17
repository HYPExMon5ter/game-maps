import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import grounded from '../../../../games/grounded-2/game.json'
import { useStore } from '../state/store'
import { gatherPlayers, movePlayers, pinDestination } from './actions'
import type { GameDefinition } from './game'
import { bringEveryone, bringPlayer, sendablePlayers, sendPlayer, wayToBringAll, wayToMove } from './moving'
import type { Capabilities } from './protocol'
import { bringToMe, shareMove, useSyncStore, type Peer } from './sync/sync'

vi.mock('./actions', async (original) => ({ ...(await original<typeof import('./actions')>()), movePlayers: vi.fn(), gatherPlayers: vi.fn() }))
vi.mock('./sync/sync', async (original) => ({ ...(await original<typeof import('./sync/sync')>()), bringToMe: vi.fn(), shareMove: vi.fn() }))

const game = grounded as GameDefinition
const at = { x: 0, y: 0, z: 0 }
const other = (name: string) => ({ id: `live-${name}`, name, color: null, position: at, forward: null })
const [ana, bo, cy] = ['Ana', 'Bo', 'Cy'].map(other)
const peer = (name: string, more: Partial<Peer> = {}): Peer => ({ id: `peer-${name}`, name, ready: true, teleports: true, ...more })

function play(move_players: Capabilities['move_players'], kind: 'hosted' | 'joined', others: ReturnType<typeof other>[], peers: Peer[] = [], gather_players = false) {
  useStore.setState({
    game, map: game.maps[0],
    status: { game_id: game.id, state: 'connected', capabilities: { teleport: true, live_location: true, hotkeys: true, other_players: true, move_players, gather_players }, pid: 1, message: null },
    snapshot: { frame: 1, world: { id: useStore.getState().world.id, name: null, kind }, local: { position: at, forward: null, layer: 'surface' }, others },
  })
  useSyncStore.setState({ peers: Object.fromEntries(peers.map((p) => [p.id, p])) })
}

const way = (name: string) => wayToMove(useStore.getState(), useSyncStore.getState().peers, { name })
const all = () => wayToBringAll(useStore.getState(), useSyncStore.getState().peers)

beforeEach(() => vi.clearAllMocks())
afterEach(() => {
  useStore.setState(useStore.getInitialState(), true)
  useSyncStore.setState(useSyncStore.getInitialState(), true)
})

describe('the way to move a player', () => {
  it('asks those with the app, and has the game move the others', () => {
    play('anyone', 'joined', [ana, bo], [peer('Ana')])
    expect(way('Ana')).toEqual({ kind: 'ask', peerId: 'peer-Ana' })
    expect(way('Bo')).toEqual({ kind: 'move' })
  })

  it('goes through a friend who can, when this game cannot', () => {
    play('host', 'joined', [ana, bo], [peer('Ana', { moves: true })])
    expect(way('Bo')).toEqual({ kind: 'relay', peerId: 'peer-Ana' })
    play('host', 'joined', [ana, bo], [peer('Ana')])
    expect(way('Bo')).toBeNull()
  })

  it('brings everyone when there is only one to bring', () => {
    play('host', 'joined', [bo], [], true)
    expect(way('Bo')).toEqual({ kind: 'gather' })
    play('host', 'joined', [bo, cy], [], true)
    expect(way('Bo')).toBeNull()
    play('host', 'hosted', [bo], [], true)
    expect(way('Bo')).toEqual({ kind: 'move' })
  })

  it('is none where the game leaves every player to their own copy', () => {
    play('nobody', 'hosted', [bo])
    expect(way('Bo')).toBeNull()
  })
})

describe('bringing players', () => {
  it('does it in the way there is', () => {
    play('anyone', 'joined', [ana, bo], [peer('Ana')])
    bringPlayer(ana.id)
    expect(bringToMe).toHaveBeenCalledExactlyOnceWith('peer-Ana')
    bringPlayer(bo.id)
    expect(movePlayers).toHaveBeenCalledExactlyOnceWith([bo])
    play('host', 'joined', [ana, bo], [peer('Ana', { moves: true })])
    bringPlayer(bo.id)
    expect(shareMove).toHaveBeenCalledExactlyOnceWith('peer-Ana', ['Bo'], null)
    play('host', 'joined', [bo], [], true)
    bringPlayer(bo.id)
    expect(gatherPlayers).toHaveBeenCalledTimes(1)
  })

  it('offers everyone at once from two', () => {
    play('anyone', 'joined', [bo])
    expect(all()).toBeNull()
    play('anyone', 'joined', [ana, bo], [peer('Ana')])
    expect(all()).toBe('each')
    play('host', 'joined', [ana, bo], [peer('Ana')])
    expect(all()).toBeNull()
    play('host', 'joined', [ana, bo], [peer('Ana')], true)
    expect(all()).toBe('gather')
    play('host', 'joined', [ana, bo], [peer('Ana', { moves: true })], true)
    expect(all()).toBe('each')
  })

  it('asks friends with the app and moves the others', () => {
    play('anyone', 'joined', [ana, bo, cy], [peer('Ana')])
    bringEveryone()
    expect(bringToMe).toHaveBeenCalledExactlyOnceWith()
    expect(movePlayers).toHaveBeenCalledExactlyOnceWith([bo, cy])
    play('host', 'joined', [ana, bo, cy], [peer('Ana', { moves: true })])
    bringEveryone()
    expect(shareMove).toHaveBeenCalledExactlyOnceWith('peer-Ana', ['Bo', 'Cy'], null)
  })

  it('brings the only one listed while a friend with the app is not yet', () => {
    play('host', 'joined', [bo], [peer('Ana')], true)
    expect(all()).toBe('each')
    bringEveryone()
    expect(bringToMe).toHaveBeenCalledExactlyOnceWith()
    expect(gatherPlayers).toHaveBeenCalledTimes(1)
  })

  it('confirms a place the map warns about first', () => {
    play('anyone', 'joined', [bo, cy])
    const abyss = { x: 1947.14, y: -144.3, z: 1923.25 }
    const { snapshot } = useStore.getState()
    useStore.setState({ snapshot: { ...snapshot!, local: { ...snapshot!.local!, position: abyss } } })
    bringEveryone()
    expect(movePlayers).not.toHaveBeenCalled()
    useStore.getState().travelPrompt!.proceed()
    expect(movePlayers).toHaveBeenCalledExactlyOnceWith([bo, cy])
  })
})

describe('sending players to a spot', () => {
  const pin = { id: 'p', category: 'custom', name: 'Base', position: at, custom: true }
  const target = { name: 'Base', position: at, layer: 'surface' } as const

  it('is for those without the app, when there is a way to one spot', () => {
    const names = () => sendablePlayers(useStore.getState(), useSyncStore.getState().peers).map((o) => o.name)
    play('host', 'hosted', [ana, bo], [peer('Ana')])
    expect(names()).toEqual(['Bo'])
    play('host', 'joined', [bo], [], true)
    expect(names()).toEqual([])
  })

  it('uses this game, or a friend’s', () => {
    play('host', 'hosted', [bo])
    const to = pinDestination(pin)
    sendPlayer(bo, to, target)
    expect(movePlayers).toHaveBeenCalledExactlyOnceWith([bo], to)
    play('host', 'joined', [ana, bo], [peer('Ana', { moves: true })])
    sendPlayer(bo, to, target)
    expect(shareMove).toHaveBeenCalledExactlyOnceWith('peer-Ana', ['Bo'], target)
  })
})
