// Plain-language launcher states, derived from backend status.

import { activeLocale, t } from '../i18n'
import { searchTerm } from '../i18n/search'
import type { Detection, GameEntry, HookMode, PackStatus, UpdateState } from '../lib/backend'
import type { Hotkey, LinkStatus } from '../lib/protocol'

export type Tone = 'idle' | 'busy' | 'ok' | 'error'

export interface GameView {
  running: boolean
  tone: Tone
  text: string
  hint: string | null
  canConnect: boolean
  canDisconnect: boolean
}

export function gameView(game: GameEntry, status: LinkStatus | null, hookMode: HookMode, mapKey: Hotkey | null = null): GameView {
  const base = { running: false, tone: 'idle' as Tone, hint: null, canConnect: false, canDisconnect: false }
  if (!status || status.game_id !== game.id || status.state === 'waiting_for_game') {
    return {
      ...base,
      text: t('Not running'),
      hint: hookMode === 'auto' ? null : t('Start the game, then click Connect.'),
    }
  }
  const running = { ...base, running: true }
  switch (status.state) {
    case 'ready':
      if (status.message === 'Disconnected') return { ...running, text: t('Running, disconnected'), canConnect: true }
      // Any other message is why Game Maps stays out of this game.
      if (status.message) return { ...running, text: t(status.message) }
      return { ...running, text: t('Running, not connected'), canConnect: true }
    case 'connecting':
      return { ...running, tone: 'busy', text: t('Connecting…'), hint: t('This can take a minute while the game loads.'), canDisconnect: true }
    case 'connected':
      return {
        ...running,
        tone: 'ok',
        text: t(status.message ?? 'Connected'),
        // Its key is on the button.
        hint: mapKey ? null : t('Set a key in Settings, under Keys, to open the map in the game.'),
        canDisconnect: true,
      }
    case 'error':
      return { ...running, tone: 'error', text: t(status.message ?? 'Could not connect'), canConnect: true }
  }
}

/** Whether a game's name has `query` in it, or starts with its letters: "sotf" finds Sons of the Forest. */
export function matchesGame(game: GameEntry, query: string): boolean {
  const q = searchTerm(query).trim().replace(/\s+/g, ' ')
  if (!q) return true
  const name = searchTerm(game.name)
  const initials = name.split(/[^\p{L}\p{N}]+/u).map((word) => word.slice(0, /^\p{N}/u.test(word) ? undefined : 1)).join('')
  return name.includes(q) || initials.startsWith(q.replace(/ /g, ''))
}

/** The games the launcher shows, and those the player hid: a running game is never hidden. */
export function splitHidden(games: GameEntry[], hidden: readonly string[], runningId: string | null): { shown: GameEntry[]; hidden: GameEntry[] } {
  const isHidden = (g: GameEntry) => hidden.includes(g.id) && g.id !== runningId
  return { shown: games.filter((g) => !isHidden(g)), hidden: games.filter(isHidden) }
}

/** Why the launcher shows every game, when it does: by default it shows those installed. */
export type AllGamesReason = 'chosen' | 'unknown' | 'none-found'

export interface LauncherGames {
  shown: GameEntry[]
  /** Hidden by the player (see `splitHidden`). */
  hidden: GameEntry[]
  /** How many are left out because they aren't installed. */
  notInstalled: number
  /** Why every game is there, if it is. */
  allBecause: AllGamesReason | null
}

/** The ids of the installed games; null when that isn't known (yet, or it went wrong). */
export function installedIds(detection: Detection | null | undefined): Set<string> | null {
  return detection && !detection.failed ? new Set(detection.installs.map((i) => i.game_id)) : null
}

/**
 * The games the launcher shows: those installed, unless the player wants them all, nothing is
 * known about what's installed, or none of them is. A running game is always there. Of those,
 * the ones the player hid are kept apart.
 */
export function launcherGames(games: GameEntry[], { detection, showAll, hidden, runningId }: { detection: Detection | null | undefined; showAll: boolean; hidden: readonly string[]; runningId: string | null }): LauncherGames {
  const installed = installedIds(detection)
  const allBecause: AllGamesReason | null = showAll ? 'chosen' : !installed ? 'unknown' : !games.some((g) => installed.has(g.id)) ? 'none-found' : null
  const kept = allBecause || !installed ? games : games.filter((g) => installed.has(g.id) || g.id === runningId)
  return { ...splitHidden(kept, hidden, runningId), notInstalled: games.length - kept.length, allBecause }
}

/**
 * What the launcher says once about the games it found; null when there's nothing to say (now),
 * as when every game is installed and so none is left out.
 */
export function gamesFoundNote(games: GameEntry[], detection: Detection | null | undefined, showAll: boolean): string | null {
  const installed = installedIds(detection)
  if (!installed || showAll || !games.length) return null
  const count = games.filter((g) => installed.has(g.id)).length
  if (count === games.length) return null
  if (!count) return t("We didn't find any of the {{total}} games on this computer, so all of them are shown. If one is installed somewhere else, add its folder in Settings.", { total: games.length })
  return t('We found {{count}} of the {{total}} games on this computer, so only those are shown. To see every game, turn on Show all games in Settings.', { count, total: games.length })
}

/** What the app knows about installed games, under the Show all games switch. */
export function detectionText(games: GameEntry[], detection: Detection | null | undefined): string {
  if (detection === undefined) return t('Looking for installed games…')
  const installed = installedIds(detection)
  if (!installed) return t("Couldn't check which games are installed, so all are shown.")
  const count = games.filter((g) => installed.has(g.id)).length
  if (!count) return t('None of the games were found on this computer, so all are shown.')
  return t('Found {{count}} of {{total}} games on this computer.', { count, total: games.length })
}

/** The running game, then the last played one first, then the rest by name. */
export function orderGames(games: GameEntry[], lastPlayed: Record<string, number>, runningId: string | null): GameEntry[] {
  const when = (g: GameEntry) => (g.id === runningId ? Infinity : (lastPlayed[g.id] ?? 0))
  return games.toSorted((a, b) => (when(a) === when(b) ? a.name.localeCompare(b.name) : when(b) - when(a)))
}

const DAY_MS = 24 * 60 * 60 * 1000

/** "Played yesterday", in whole days of the calendar, then weeks, months and years. */
export function playedText(at: number | undefined, now = Date.now()): string {
  if (!at) return t('Not played yet')
  const days = Math.max(0, Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY_MS))
  const [count, unit]: [number, Intl.RelativeTimeFormatUnit] = days < 7 ? [days, 'day'] : days < 30 ? [Math.floor(days / 7), 'week'] : days < 365 ? [Math.floor(days / 30), 'month'] : [Math.floor(days / 365), 'year']
  return t('Played {{when}}', { when: new Intl.RelativeTimeFormat(activeLocale(), { numeric: 'auto' }).format(-count, unit) })
}

export interface PackView {
  tone: 'idle' | 'error'
  text: string
  /** 0..1 while downloading. */
  progress: number | null
  /** Button label, when the user can download or update. */
  action: string | null
}

export interface ShelfView {
  tone: 'idle' | 'error'
  text: string
  progress: number | null
  /** What to do about the map data, and whether the game has no map without it. */
  action: string | null
  missing: boolean
}

/** A game's line under its cover: what its map data needs, else when it was played. */
export function shelfView(game: GameEntry, pack: PackStatus | null, lastPlayed: number | undefined, now = Date.now()): ShelfView {
  const played = { tone: 'idle' as const, text: playedText(lastPlayed, now), progress: null, action: null, missing: false }
  if (!pack) return played
  const { tone, text, progress, action } = packView(pack, game.worldMaps)
  const missing = !pack.installed && !game.worldMaps
  if (progress !== null || tone === 'error') return { tone, text, progress, action, missing }
  const size = pack.available ? formatSize(pack.available.size) : null
  if (missing) return { ...played, text: size ? t('No map yet, {{size}}', { size }) : t('No map yet'), action: action && t('Get map'), missing }
  return action && size ? { ...played, text: size, action } : played
}

export function formatSize(bytes: number): string {
  const megabytes = bytes >= 1024 * 1024
  const value = Math.max(1, Math.round(bytes / (megabytes ? 1024 * 1024 : 1024)))
  const size = value.toLocaleString(activeLocale())
  return megabytes ? t('{{size}} MB', { size }) : t('{{size}} KB', { size })
}

export function packView(pack: PackStatus, iconsOnly = false): PackView {
  if (pack.downloading) {
    const { received, total } = pack.downloading
    const progress = total > 0 ? Math.min(1, received / total) : 0
    return { tone: 'idle', text: t('Downloading… {{progress}}%', { progress: Math.round(progress * 100) }), progress, action: null }
  }
  const retry = pack.available ? (pack.installed ? t('Retry update') : t('Retry download')) : null
  if (pack.error) return { tone: 'error', text: t(pack.error), progress: null, action: retry }
  if (pack.installed === 'development') return { tone: 'idle', text: t('Using local development data'), progress: null, action: null }
  if (pack.installed && pack.available && pack.available.version !== pack.installed) {
    return { tone: 'idle', text: t('Update available ({{size}})', { size: formatSize(pack.available.size) }), progress: null, action: iconsOnly ? t('Update icons') : t('Update map') }
  }
  if (iconsOnly) {
    if (pack.installed) return { tone: 'idle', text: t('Game icons installed ({{version}})', { version: pack.installed }), progress: null, action: null }
    if (!pack.available) return { tone: 'idle', text: t('Using built-in icons. The game generates your map.'), progress: null, action: null }
    return {
      tone: 'idle',
      text: t('Your game draws the map. Item pictures download separately ({{size}}).', { size: formatSize(pack.available.size) }),
      progress: null,
      action: t('Download icons'),
    }
  }
  if (pack.installed) return { tone: 'idle', text: t('Ready (version {{version}})', { version: pack.installed }), progress: null, action: null }
  if (pack.available) {
    return { tone: 'idle', text: t('Not downloaded ({{size}}). It downloads when you play, or now', { size: formatSize(pack.available.size) }), progress: null, action: t('Download now') }
  }
  return { tone: 'idle', text: t('No map published yet, or you are offline. Game Maps keeps checking.'), progress: null, action: null }
}

export interface UpdateView {
  tone: 'info' | 'error'
  text: string
  busy: boolean
  canInstall: boolean
}

/** Banner for app updates; null when there is nothing to say. */
export function updateView(update: UpdateState, autoUpdate: boolean): UpdateView | null {
  switch (update.state) {
    case 'available':
      return {
        tone: 'info',
        text: autoUpdate
          ? t('Version {{version}} is ready. It installs when no game is running.', { version: update.version })
          : t('Version {{version}} is available.', { version: update.version }),
        busy: false,
        canInstall: true,
      }
    case 'downloading': {
      const pct = update.total ? ` ${Math.round((update.received / update.total) * 100)}%` : ''
      return { tone: 'info', text: t('Downloading update…{{progress}}', { progress: pct }), busy: true, canInstall: false }
    }
    case 'installing':
      return { tone: 'info', text: t('Installing update. Game Maps will restart.'), busy: true, canInstall: false }
    case 'checking':
      return { tone: 'info', text: t('Checking for updates…'), busy: true, canInstall: false }
    case 'error':
      return { tone: 'error', text: t(update.message), busy: false, canInstall: false }
    default:
      return null
  }
}
