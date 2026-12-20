import { describe, expect, it } from 'vitest'
import type { Detection, GameEntry, PackStatus } from '../lib/backend'
import type { LinkStatus } from '../lib/protocol'
import { detectionText, formatSize, gamesFoundNote, gameView, launcherGames, orderGames, packView, playedText, matchesGame, shelfView, splitHidden, updateView } from './view'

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

  it('says where to set a map key when there is none', () => {
    const key = { action: 'toggle_map' as const, vk: 0x4b, ctrl: true }
    expect(gameView(game, status({ state: 'connected' }), 'auto', key).hint).toBeNull()
    expect(gameView(game, status({ state: 'connected' }), 'auto').hint).toContain('Set a key in Settings')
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

describe('orderGames', () => {
  const games = ['Valheim', 'Enshrouded', 'Sunkenland', 'Grounded 2'].map((name): GameEntry => ({ ...game, id: name, name }))
  const names = (lastPlayed: Record<string, number>, running: string | null) => orderGames(games, lastPlayed, running).map((g) => g.name)

  it('has the latest first, and those never played by name', () => {
    expect(names({ Sunkenland: 5, Valheim: 9 }, null)).toEqual(['Valheim', 'Sunkenland', 'Enshrouded', 'Grounded 2'])
  })

  it('has the running game before all', () => {
    expect(names({ Valheim: 9 }, 'Enshrouded')).toEqual(['Enshrouded', 'Valheim', 'Grounded 2', 'Sunkenland'])
  })
})

describe('playedText', () => {
  const now = new Date(2026, 11, 17, 9).getTime()
  const at = (...date: [number, number, number, number]) => playedText(new Date(...date).getTime(), now)

  it('counts days of the calendar, not 24 hours', () => {
    expect(at(2026, 11, 17, 1)).toBe('Played today')
    expect(at(2026, 11, 16, 23)).toBe('Played yesterday')
    expect(at(2026, 11, 14, 12)).toBe('Played 3 days ago')
  })

  it('goes on to weeks, months and years', () => {
    expect(at(2026, 11, 10, 12)).toBe('Played last week')
    expect(at(2026, 9, 10, 12)).toBe('Played 2 months ago')
    expect(at(2024, 5, 1, 12)).toBe('Played 2 years ago')
  })

  it('says when it never was', () => {
    expect(playedText(undefined, now)).toBe('Not played yet')
  })
})

describe('shelfView', () => {
  const remote = { version: '2', url: '', sha256: '', size: 13 * 1024 * 1024 }
  const pack = (p: Partial<PackStatus>): PackStatus => ({ game_id: 'sotf', installed: null, available: remote, downloading: null, error: null, extras: {}, ...p })
  const view = (p: Partial<PackStatus>, of = game) => shelfView(of, pack(p), undefined)

  it('says when it was played while the map needs nothing', () => {
    expect(view({ installed: '2' })).toMatchObject({ text: 'Not played yet', action: null, missing: false })
    expect(shelfView(game, null, undefined)).toMatchObject({ text: 'Not played yet', missing: false })
  })

  it('offers a map that is missing or old', () => {
    expect(view({})).toMatchObject({ text: 'No map yet, 13 MB', action: 'Get map', missing: true })
    expect(view({ available: null })).toMatchObject({ text: 'No map yet', action: null, missing: true })
    expect(view({ installed: '1' })).toMatchObject({ text: '13 MB', action: 'Update map', missing: false })
  })

  it('never misses the map of a game that draws its own', () => {
    expect(view({}, { ...game, worldMaps: true })).toMatchObject({ action: 'Download icons', missing: false })
  })

  it('shows progress and errors', () => {
    expect(view({ downloading: { received: 1, total: 4 } })).toMatchObject({ progress: 0.25, action: null })
    expect(view({ error: 'offline' })).toMatchObject({ tone: 'error', text: 'offline', action: 'Retry download' })
  })
})

describe('splitHidden', () => {
  const other: GameEntry = { ...game, id: 'valheim', name: 'Valheim' }
  it('leaves out hidden games, unless they are running', () => {
    expect(splitHidden([game, other], ['valheim'], null)).toEqual({ shown: [game], hidden: [other] })
    expect(splitHidden([game, other], ['valheim'], 'valheim')).toEqual({ shown: [game, other], hidden: [] })
    expect(splitHidden([game, other], [], null)).toEqual({ shown: [game, other], hidden: [] })
  })
})

describe('launcherGames', () => {
  const valheim: GameEntry = { ...game, id: 'valheim', name: 'Valheim' }
  const tld: GameEntry = { ...game, id: 'tld', name: 'The Long Dark' }
  const games = [game, valheim, tld]
  const found = (...ids: string[]): Detection => ({ installs: ids.map((game_id) => ({ game_id, store: 'steam', path: `D:\\SteamLibrary\\${game_id}`, offline: false })), missing_folders: [], millis: 12, failed: false })
  const view = (detection: Detection | null | undefined, more: { showAll?: boolean; hidden?: string[]; runningId?: string | null } = {}) =>
    launcherGames(games, { detection, showAll: false, hidden: [], runningId: null, ...more })

  it('shows only the installed games', () => {
    expect(view(found('sotf', 'tld'))).toEqual({ shown: [game, tld], hidden: [], notInstalled: 1, allBecause: null })
  })

  it('shows every game when the player asks', () => {
    expect(view(found('sotf'), { showAll: true })).toEqual({ shown: games, hidden: [], notInstalled: 0, allBecause: 'chosen' })
  })

  it('shows every game while nothing is known, or when looking went wrong', () => {
    expect(view(undefined)).toMatchObject({ shown: games, allBecause: 'unknown' })
    expect(view(null)).toMatchObject({ shown: games, allBecause: 'unknown' })
    expect(view({ ...found('sotf'), failed: true })).toMatchObject({ shown: games, allBecause: 'unknown' })
  })

  it('shows every game when none was found, rather than none', () => {
    expect(view(found())).toMatchObject({ shown: games, notInstalled: 0, allBecause: 'none-found' })
    // Only another game, which this app doesn't have.
    expect(view(found('other'))).toMatchObject({ shown: games, allBecause: 'none-found' })
  })

  it('always shows the running game', () => {
    expect(view(found('sotf'), { runningId: 'valheim' })).toMatchObject({ shown: [game, valheim], notInstalled: 1 })
  })

  it('counts a game on an unplugged drive, or in two stores, as installed', () => {
    const offline = found('tld')
    offline.installs = [{ ...offline.installs[0], offline: true }, { game_id: 'tld', store: 'epic', path: 'E:\\Epic\\TheLongDark', offline: false }]
    expect(view(offline).shown).toEqual([tld])
  })

  it('keeps hiding what the player hid, of the installed games', () => {
    expect(view(found('sotf', 'valheim'), { hidden: ['valheim', 'tld'] })).toEqual({ shown: [game], hidden: [valheim], notInstalled: 1, allBecause: null })
    expect(view(found('sotf', 'valheim'), { hidden: ['valheim'], runningId: 'valheim' })).toMatchObject({ shown: [game, valheim], hidden: [] })
    expect(view(found('sotf'), { hidden: ['valheim'], showAll: true })).toMatchObject({ shown: [game, tld], hidden: [valheim] })
  })

  it('says once how many it found, unless there is nothing to say', () => {
    expect(gamesFoundNote(games, found('sotf'), false)).toBe('We found 1 of the 3 games on this computer, so only those are shown. To see every game, turn on Show all games in Settings.')
    expect(gamesFoundNote(games, found(), false)).toMatch(/^We didn't find any of the 3 games/)
    expect(gamesFoundNote(games, found('sotf'), true)).toBeNull()
    expect(gamesFoundNote(games, found('sotf', 'valheim', 'tld'), false)).toBeNull()
    expect(gamesFoundNote(games, undefined, false)).toBeNull()
    expect(gamesFoundNote(games, { ...found('sotf'), failed: true }, false)).toBeNull()
  })

  it('says what it knows under the switch', () => {
    expect(detectionText(games, undefined)).toBe('Looking for installed games…')
    expect(detectionText(games, null)).toBe("Couldn't check which games are installed, so all are shown.")
    expect(detectionText(games, found())).toBe('None of the games were found on this computer, so all are shown.')
    expect(detectionText(games, found('sotf', 'tld'))).toBe('Found 2 of 3 games on this computer.')
  })
})

describe('matchesGame', () => {
  const named = (name: string): GameEntry => ({ ...game, name })
  it('finds a game by part of its name or its initials', () => {
    expect(matchesGame(named('Sons of the Forest'), 'forest')).toBe(true)
    expect(matchesGame(named('Sons of the Forest'), 'SOTF')).toBe(true)
    expect(matchesGame(named('Subnautica 2'), 's2')).toBe(true)
    expect(matchesGame(named('Grounded 2'), 'gr  2')).toBe(false)
    expect(matchesGame(named('Grounded 2'), 'grounded  2')).toBe(true)
    expect(matchesGame(named('Valheim'), 'forest')).toBe(false)
    expect(matchesGame(named('Valheim'), '  ')).toBe(true)
  })
})
