// The launcher window: the games, what's going on with them and with the app, and the
// settings. The map itself is the overlay.

import { getVersion } from '@tauri-apps/api/app'
import { ArrowLeft, SlidersHorizontal } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { AddonsManagerHost } from '../addons/AddonsManager'
import { errorText, t, useLanguage } from '../i18n'
import { startAgentLogBuffer } from '../lib/agentLogs'
import { backend, events } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { focusedControl } from '../lib/focusNav'
import { ON_LINUX } from '../lib/platform'
import { useTv } from '../lib/screen'
import { useTouch } from '../lib/touch'
import { useUiScale } from '../lib/uiScale'
import { unlisten } from '../lib/unlisten'
import { useSettings } from '../settings/store'
import { startSettings } from '../settings/sync'
import { useBackendState, useMapPacks } from '../state/backendState'
import { Button, IconButton, SearchField } from '../ui/controls'
import { AnalyticsChoice, StarPrompt, Welcome } from '../ui/Onboarding'
import { Games } from './Games'
import { useDetection } from './detection'
import { ErrorNotice, GamesFoundNote, SetupNotices, UpdateNotice, useSetupChecks, type RunAction } from './Notices'
import { useLauncherNav } from './useLauncherNav'
import { useRunningWorld } from './useRunningWorld'

const SettingsView = lazy(() => import('../settings/SettingsView').then((m) => ({ default: m.SettingsView })))

/** Loads the settings and the app's version. `starting` until the language is known, or couldn't be loaded. */
function useStart() {
  const [version, setVersion] = useState('')
  const [starting, setStarting] = useState(true)
  useEffect(() => {
    let cancelled = false
    const settings = startSettings()
    void settings
      .catch((e: unknown) => logUiError(`could not load the settings: ${String(e)}`))
      .then(() => {
        if (!cancelled) setStarting(false)
      })
    const logs = startAgentLogBuffer()
    getVersion().then(
      (v) => {
        if (!cancelled) setVersion(v)
      },
      () => {},
    )
    return () => {
      cancelled = true
      unlisten(settings, logs)
    }
  }, [])
  return { version, starting }
}

export function Launcher() {
  useLanguage()
  const { version, starting: loading } = useStart()
  // Every game, then only those installed, would look like games going missing: until the
  // app knows which are installed, or has waited long enough, nothing shows.
  const detection = useDetection()
  const starting = loading || detection === undefined
  const games = useSettings((s) => s.games)
  const autoUpdate = useSettings((s) => s.app?.auto_update ?? true)
  const status = useBackendState(events.status, backend.status)
  const update = useBackendState(events.updateState, backend.updateState)
  const packs = useMapPacks()
  const runningId = status?.game_id ?? null
  const checks = useSetupChecks(runningId)
  useRunningWorld(status)

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [query, setQuery] = useState('')
  // Commands reject with a message for the player.
  const [error, setError] = useState<string | null>(null)
  const run = useCallback<RunAction>((action) => {
    setError(null)
    action().catch((e: unknown) => setError(errorText(e)))
  }, [])

  // A window among others on a desktop; on a touch screen or a television it's as hard to
  // read as the map.
  const uiScale = useUiScale()
  const touch = useTouch()
  const tv = useTv()

  const root = useRef<HTMLDivElement>(null)
  const back = useCallback(() => {
    const control = focusedControl()
    if (control && !settingsOpen) control.blur()
    else setSettingsOpen(false)
  }, [settingsOpen])
  useLauncherNav(root, back)

  return (
    <div ref={root} data-interface data-area="launcher" className={`flex h-full flex-col ${starting ? 'invisible' : ''}`} style={{ zoom: touch || tv ? uiScale : 1 }}>
      <header className={`flex h-12 shrink-0 items-center gap-2.5 px-[max(1rem,calc(50%-784px))] touch:h-14 ${settingsOpen ? 'border-b border-line' : ''}`}>
        {settingsOpen ? (
          <>
            <Button tone="plain" className="-ml-2" onClick={() => setSettingsOpen(false)}>
              <ArrowLeft className="size-4" /> {t('Games')}
            </Button>
            <h1 className="font-display text-title font-semibold">{t('Settings')}</h1>
          </>
        ) : (
          <>
            <img src="/logo.svg" alt="" className="size-6.5" />
            <h1 className="font-display text-title font-semibold whitespace-nowrap">Game Maps</h1>
            {/* The first to go in a narrow window: it's under Settings, App too. */}
            <span className="truncate text-small text-ink-dim max-[30rem]:hidden">
              {version}
              {ON_LINUX && ` · ${t('Linux beta')}`}
            </span>
            <SearchField label={t('Find a game')} value={query} onChange={setQuery} className="ml-auto h-8.5! w-56 max-w-[40%] min-w-32 touch:h-10!" />
            <IconButton label={t('Settings')} className="-mr-1.5" onClick={() => setSettingsOpen(true)}>
              <SlidersHorizontal className="size-4.5" />
            </IconButton>
          </>
        )}
      </header>

      {/* Not among the rest, where it could be scrolled out of sight. */}
      {error && (
        <div className="mx-auto w-full max-w-[1600px] shrink-0 px-4 pt-1 pb-3">
          <ErrorNotice error={error} onDismiss={() => setError(null)} />
        </div>
      )}

      {settingsOpen ? (
        <div className="mx-auto min-h-0 w-full max-w-[720px] flex-1">
          <Suspense fallback={<div className="grid h-full place-items-center text-body text-ink-dim">{t('Loading settings…')}</div>}>
            <SettingsView window="launcher" initialGameId={runningId} onClose={() => setSettingsOpen(false)} onError={setError} />
          </Suspense>
        </div>
      ) : (
        <main className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-3">
          <div className="mx-auto max-w-[1568px]">
            {/* Notes about the app and the games go here, game detection's first one too. */}
            <div className="flex flex-col gap-2 not-empty:pb-3">
              <UpdateNotice update={update} autoUpdate={autoUpdate} onAction={run} />
              <GamesFoundNote games={games} onAction={run} />
              <SetupNotices games={games} runningId={runningId} checks={checks} onAction={run} />
            </div>
            <Games games={games} query={query} status={status} packs={packs} onAction={run} onClearSearch={() => setQuery('')} />
            <p className="pt-4 text-center text-small text-ink-dim">
              {ON_LINUX ? t('Closing this window keeps Game Maps running.') : t('Closing this window keeps Game Maps running in the tray.')}
              {/* Not every Linux desktop has a tray to quit from. */}
              {ON_LINUX && (
                <Button small tone="plain" className="ml-1.5 underline" onClick={() => run(backend.quit)}>
                  {t('Quit Game Maps')}
                </Button>
              )}
            </p>
          </div>
        </main>
      )}
      {/* Below the games, not over them: it would cover the buttons of the last ones. */}
      <StarPrompt gameRunning={runningId !== null} className="mr-3 mb-3 shrink-0 self-end" />
      <Welcome />
      <AnalyticsChoice />
      <AddonsManagerHost />
    </div>
  )
}
