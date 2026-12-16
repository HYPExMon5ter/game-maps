// Plain-language launcher states, derived from backend status.

import { activeLocale, t } from '../i18n'
import type { GameEntry, HookMode, PackStatus, UpdateState } from '../lib/backend'
import { hotkeyLabel } from '../lib/keys'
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
      hint: hookMode === 'auto' ? t('Start the game and Game Maps connects on its own.') : t('Start the game, then click Connect.'),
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
        hint: mapKey ? t('Press {{key}} in the game to open the map.', { key: hotkeyLabel(mapKey) }) : t('Set a key in Settings, under Keys, to open the map in the game.'),
        canDisconnect: true,
      }
    case 'error':
      return { ...running, tone: 'error', text: t(status.message ?? 'Could not connect'), canConnect: true }
  }
}

export type GameFilter = 'all' | 'live' | 'map'

/** Games matching a search and a filter (`live`: live location and teleport, `map`: map only). */
export function filterGames(games: GameEntry[], query: string, filter: GameFilter): GameEntry[] {
  const q = query.trim().toLowerCase()
  return games.filter(
    (g) => (filter === 'all' || g.liveFeatures === (filter === 'live')) && (!q || g.name.toLowerCase().includes(q)),
  )
}

/** The pinned games in the player's order, and the others in their own. */
export function splitPinned(games: GameEntry[], pinnedIds: string[]): { pinned: GameEntry[]; others: GameEntry[] } {
  return {
    pinned: pinnedIds.flatMap((id) => games.find((g) => g.id === id) ?? []),
    others: games.filter((g) => !pinnedIds.includes(g.id)),
  }
}

/**
 * The pinned ids after moving one of the `shown` ones to another place among them. The ones a
 * search or filter leaves out keep their places.
 */
export function movePinned(pinnedIds: string[], shown: string[], from: number, to: number): string[] {
  const moved = shown.toSpliced(from, 1).toSpliced(to, 0, shown[from])
  let next = 0
  return pinnedIds.map((id) => (shown.includes(id) ? moved[next++] : id))
}

export interface PackView {
  tone: 'idle' | 'error'
  text: string
  /** 0..1 while downloading. */
  progress: number | null
  /** Button label, when the user can download or update. */
  action: string | null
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
