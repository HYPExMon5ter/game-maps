import { describe, expect, it } from 'vitest'
import type { GameEntry, PackStatus } from '../lib/backend'
import type { LinkStatus } from '../lib/protocol'
import { filterGames, formatSize, gameView, movePinned, packView, splitPinned, updateView } from './view'

const game: GameEntry = { id: 'sotf', name: 'Sons of the Forest', process: 'x.exe', steamAppId: 1, defaultHotkeys: [], liveFeatures: true }
const status = (s: Partial<LinkStatus>): LinkStatus => ({
  state: 'waiting_for_game',
  game_id: 'sotf',
  pid: 1,
  capabilities: null,
  message: null,
  ...s,
})

describe('gameView', () => {
  it('is not running when another or no game is detected', () => {
    expect(gameView(game, null, 'auto').running).toBe(false)
    expect(gameView(game, status({ state: 'connected', game_id: 'other' }), 'auto').running).toBe(false)
  })

  it('offers connect when ready or failed, disconnect when connected', () => {
    expect(gameView(game, status({ state: 'ready' }), 'manual')).toMatchObject({ running: true, canConnect: true, canDisconnect: false })
    expect(gameView(game, status({ state: 'error', message: 'boom' }), 'auto')).toMatchObject({ canConnect: true, text: 'boom' })
    expect(gameView(game, status({ state: 'connected' }), 'auto')).toMatchObject({ tone: 'ok', canDisconnect: true, canConnect: false })
  })

  it('names the map key when connected', () => {
    const key = { action: 'toggle_map' as const, vk: 0x4b, ctrl: true }
    expect(gameView(game, status({ state: 'connected' }), 'auto', key).hint).toBe('Press Ctrl + K in the game to open the map.')
  })

  it('explains a user disconnect', () => {
    expect(gameView(game, status({ state: 'ready', message: 'Disconnected' }), 'auto').text).toBe('Running, disconnected')
  })

  it('says why it stays out of a game, without offering to connect', () => {
    const message = "EasyAntiCheat found, so Game Maps won't connect to this game. The map still works by itself."
    expect(gameView(game, status({ state: 'ready', message }), 'auto')).toMatchObject({ running: true, text: message, canConnect: false })
  })
})

describe('packView', () => {
  it('keeps generated worlds usable independently of their optional icons', () => {
    expect(packView(pack({}), true).text).toContain('built-in icons')
    expect(packView(pack({ available: remote }), true).action).toBe('Download icons')
    expect(packView(pack({ installed: '1', available: remote }), true).action).toBe('Update icons')
    expect(packView(pack({ installed: '2', available: remote }), true).text).toContain('Game icons installed')
  })

  const remote = { version: '2', url: '', sha256: '', size: 13 * 1024 * 1024 }
  const pack = (p: Partial<PackStatus>): PackStatus => ({ game_id: 'sotf', installed: null, available: null, downloading: null, error: null, extras: {}, ...p })

  it('offers a download before the first install', () => {
    expect(packView(pack({ available: remote }))).toMatchObject({ action: 'Download now' })
  })

  it('shows progress while downloading', () => {
    expect(packView(pack({ available: remote, downloading: { received: 50, total: 200 } }))).toMatchObject({ progress: 0.25, action: null })
  })

  it('offers updates only for a different version', () => {
    expect(packView(pack({ installed: '1', available: remote })).action).toBe('Update map')
    expect(packView(pack({ installed: '2', available: remote })).action).toBeNull()
    expect(packView(pack({ installed: 'development', available: remote })).action).toBeNull()
  })

  it('lets the user retry after an error', () => {
    expect(packView(pack({ available: remote, error: 'offline' }))).toMatchObject({ tone: 'error', action: 'Retry download' })
  })
})

describe('updateView', () => {
  it('hides quiet states', () => {
    expect(updateView({ state: 'up_to_date' }, true)).toBeNull()
    expect(updateView({ state: 'disabled' }, true)).toBeNull()
  })

  it('offers install when available', () => {
    expect(updateView({ state: 'available', version: '1.2.0', notes: null }, false)).toMatchObject({ canInstall: true })
  })
})

it('formats sizes', () => {
  expect(formatSize(13 * 1024 * 1024)).toBe('13 MB')
  expect(formatSize(100)).toBe('1 KB')
})

describe('filterGames', () => {
  const games: GameEntry[] = [game, { ...game, id: 'x', name: 'Another Island', liveFeatures: false }]
  const ids = (q: string, f: Parameters<typeof filterGames>[2]) => filterGames(games, q, f).map((g) => g.id)

  it('filters by live features', () => {
    expect(ids('', 'all')).toEqual(['sotf', 'x'])
    expect(ids('', 'live')).toEqual(['sotf'])
    expect(ids('', 'map')).toEqual(['x'])
  })

  it('searches names, ignoring case and spaces around the query', () => {
    expect(ids(' FOREST ', 'all')).toEqual(['sotf'])
    expect(ids('island', 'live')).toEqual([])
  })
})

describe('pinned games', () => {
  const games = ['a', 'b', 'c', 'd'].map((id): GameEntry => ({ ...game, id }))

  it('come first in the player’s order, without ones the app no longer has', () => {
    const { pinned, others } = splitPinned(games, ['c', 'gone', 'a'])
    expect(pinned.map((g) => g.id)).toEqual(['c', 'a'])
    expect(others.map((g) => g.id)).toEqual(['b', 'd'])
  })

  it('move up and down', () => {
    const all = ['a', 'b', 'c']
    expect(movePinned(all, all, 0, 2)).toEqual(['b', 'c', 'a'])
    expect(movePinned(all, all, 2, 0)).toEqual(['c', 'a', 'b'])
  })

  it('move among the ones shown while the rest keep their places', () => {
    expect(movePinned(['a', 'b', 'c', 'd'], ['a', 'c', 'd'], 2, 0)).toEqual(['d', 'b', 'a', 'c'])
  })
})
