import { afterEach, describe, expect, it } from 'vitest'
import grounded from '../../../../games/grounded-2/game.json'
import { useStore } from '../state/store'
import type { GameDefinition } from './game'
import { wayToBringAll, wayToMove } from './moving'
import type { Capabilities } from './protocol'
import { useSyncStore, type Peer } from './sync/sync'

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

describe('bringing everyone', () => {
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
})
