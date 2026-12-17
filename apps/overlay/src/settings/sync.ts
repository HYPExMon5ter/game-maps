// Loads the settings into `useSettings`, saves the UI settings when they change, and
// keeps both windows in step: a change in one window is sent to the other, and the
// backend announces changes to its own settings.

import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { backend, events, type AppSettings } from '../lib/backend'
import type { Hotkey, LinkStatus } from '../lib/protocol'
import { logUiError } from '../lib/errors'
import { unlisten } from '../lib/unlisten'
import { follow } from '../state/backendState'
import { getStore, setKey } from '../state/kv'
import { readSettings, type SavedSettings, type Settings } from './model'
import { useSettings } from './store'
import { LANGUAGE_PACK_KEY, readLanguagePack, selectLanguage, t, type LanguagePack } from '../i18n'

/** Window to window: the UI settings someone changed. */
const EVENT = 'ui-settings'
const STORE_KEY = 'settings'

interface Changed {
  from: string
  settings: Settings
}

/** `value` as text with object keys in order: what's saved doesn't keep theirs. */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v))
}

function sameJson(a: unknown, b: unknown): boolean {
  return sortedJson(a) === sortedJson(b)
}

function save(settings: Settings) {
  setKey(STORE_KEY, settings).catch((e: unknown) => logUiError(`could not save the settings: ${String(e)}`))
}

/** What's saved and what the backend has, all at once. */
async function load() {
  const store = await getStore()
  return Promise.all([
    store.get<SavedSettings>(STORE_KEY),
    store.get<unknown>(LANGUAGE_PACK_KEY),
    backend.systemLocale().catch(() => null),
    backend.appSettings(),
    backend.listGames(),
    // One switch, which stays off limits without it: no reason to go without the rest.
    backend.autostart().catch(() => null),
  ])
}

/** Starts loading and syncing; resolves to a function that stops it. */
export async function startSettings(): Promise<() => void> {
  const self = getCurrentWebviewWindow().label
  // Settings arriving from the other window are already saved; don't send them back.
  let applyingRemote = false
  // Newer than what's being loaded, if they come in meanwhile.
  let received: Settings | null = null
  let receivedApp: AppSettings | null = null
  const listeners = [
    events.appSettings((app) => {
      receivedApp = app
      useSettings.getState().setApp(app)
    }),
    listen<Changed>(EVENT, ({ payload }) => {
      if (payload.from === self) return
      received = payload.settings
      applyingRemote = true
      useSettings.setState({ ui: payload.settings })
      applyingRemote = false
    }),
  ]

  let loaded: Awaited<ReturnType<typeof load>>
  try {
    await Promise.all(listeners)
    loaded = await load()
  } catch (e) {
    unlisten(...listeners)
    throw e
  }
  const [saved, pack, locale, app, games, autostart] = loaded
  const { settings, legacyHotkey } = readSettings(saved, games.map((g) => g.id), locale ?? navigator.language)
  const language = async (ui: Settings, imported?: LanguagePack | null) => {
    try {
      await selectLanguage(ui.language, imported)
    } catch (e) {
      logUiError(`could not load the language: ${String(e)}`)
    }
    // The one window that's always there.
    if (self !== 'overlay') return
    void backend.setNativeText({
      launcher: t('Open Game Maps'), map: t('Open map'), quit: t('Quit Game Maps'),
      update: t('Update available'), now: t('Update now'), later: t('Later'),
      prompt: t("Game Maps {{version}} is available. Install it now? Game Maps restarts when it's done.", { version: '{version}' }),
      recovery: t('Game Maps keeps crashing and stopped restarting itself. Close it from the tray and start it again. If this keeps happening, please report it with the log files.'),
    }).catch((e: unknown) => logUiError(`could not update desktop language: ${String(e)}`))
  }
  const checked = async (value: unknown) => {
    if (value == null) return null
    try {
      return await readLanguagePack(value)
    } catch (e) {
      logUiError(`invalid saved language file: ${String(e)}`)
      return null
    }
  }
  // Imported messages live in their own key. A map resize or hotkey change
  // should never broadcast an entire translation dictionary.
  const store = await getStore()
  const watchLanguage = store.onKeyChange<unknown>(LANGUAGE_PACK_KEY, (value) => void checked(value).then((imported) => language(useSettings.getState().ui, imported)))
  listeners.push(watchLanguage)
  // Before the settings, so nothing that waits for them is shown in English first. Again if
  // the other window chose one meanwhile.
  const imported = await checked(pack)
  let shown: Settings
  do {
    shown = received ?? settings
    await language(shown, imported)
  } while (shown !== (received ?? settings))
  useSettings.setState({ ui: shown, app: receivedApp ?? app, games, autostart })

  const stop = useSettings.subscribe((s, prev) => {
    if (s.ui.language !== prev.ui.language) void language(s.ui)
    if (s.ui === prev.ui || applyingRemote) return
    save(s.ui)
    void emit(EVENT, { from: self, settings: s.ui } satisfies Changed)
  })
  const stopRecording = self === 'overlay' ? recordPlayed() : null
  // Older versions saved them differently (see `readSettings`).
  if (saved && !received && !sameJson(saved, settings)) save(settings)
  if (legacyHotkey) applyLegacyHotkey(legacyHotkey).catch((e: unknown) => logUiError(`could not keep the map key: ${String(e)}`))
  return () => {
    stop()
    stopRecording?.()
    unlisten(...listeners)
  }
}

/** Keeps when each game was last played, for the launcher: as one starts, and as it ends. */
function recordPlayed(): () => void {
  let playing: string | null = null
  return follow<LinkStatus>(events.status, backend.status, ({ game_id }) => {
    if (game_id === playing) return
    const { ui, setUi } = useSettings.getState()
    const now = Date.now()
    setUi({ lastPlayed: { ...ui.lastPlayed, ...(playing && { [playing]: now }), ...(game_id && { [game_id]: now }) } })
    playing = game_id
  })
}

/**
 * Older versions kept one map hotkey for all games in the UI settings: applies it to
 * every game without its own key.
 */
async function applyLegacyHotkey(hotkey: Hotkey) {
  const { games, setApp } = useSettings.getState()
  let latest = await backend.appSettings()
  for (const game of games) {
    if (!latest.map_hotkeys[game.id]) latest = await backend.setMapHotkey(game.id, hotkey)
  }
  setApp(latest)
}
