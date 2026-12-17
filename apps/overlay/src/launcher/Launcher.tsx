// The launcher window: a compact list of supported games (status and main actions,
// details on demand), updates, and the settings. The map itself is the overlay.

import { getVersion } from '@tauri-apps/api/app'
import { AlertTriangle, ArrowLeft, Check, ChevronDown, Copy, Download, ExternalLink, Loader2, Map as MapIcon, Pin, PinOff, Play, Plug, Search, Settings, SlidersHorizontal, Unplug, X, Zap } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { startAgentLogBuffer } from '../lib/agentLogs'
import { backend, events, type GameEntry, type PackStatus, type SetupChecks, type UpdateState } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { ON_LINUX } from '../lib/platform'
import type { LinkStatus } from '../lib/protocol'
import { useTv } from '../lib/screen'
import { useTouch } from '../lib/touch'
import { useUiScale } from '../lib/uiScale'
import { unlisten } from '../lib/unlisten'
import { hookMode, mapHotkey, useSettings } from '../settings/store'
import { errorText, t, useLanguage } from '../i18n'
import { startSettings } from '../settings/sync'
import { useBackendState, useMapPacks } from '../state/backendState'
import { Button, IconButton, Segmented } from '../ui/controls'
import { AnalyticsChoice, StarPrompt, Welcome } from '../ui/Onboarding'
import { DragCard, DragGrip, DragOrder } from './DragOrder'
import { filterGames, gameView, movePinned, packView, splitPinned, updateView, type GameFilter } from './view'

const SettingsView = lazy(() => import('../settings/SettingsView').then((m) => ({ default: m.SettingsView })))

function useLauncherData() {
  const games = useSettings((s) => s.games)
  const status = useBackendState(events.status, backend.status)
  const packs = useMapPacks()
  const update = useBackendState(events.updateState, backend.updateState)
  const [version, setVersion] = useState('')
  // Until the language is known, or couldn't be loaded.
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

  return { games, status, packs, update, version, starting }
}

/** Setup checks for the running game; Windows only reports some of them over time. */
function useSetupChecks(gameId: string | null) {
  const [checks, setChecks] = useState<SetupChecks | null>(null)
  // On Linux a game can run without being found: as its Linux version.
  const running = gameId !== null || ON_LINUX
  useEffect(() => {
    if (!running) return
    // A check that fails (the app is closing) keeps the last answer.
    const poll = () => void backend.setupChecks().then(setChecks, () => {})
    poll()
    const id = setInterval(poll, 2000)
    return () => clearInterval(id)
  }, [running, gameId])
  return running ? checks : null
}

/** Runs an action, showing its error (commands reject with a message string). */
function useAction() {
  const [error, setError] = useState<string | null>(null)
  const run = (action: () => Promise<unknown>) => {
    setError(null)
    action().catch((e: unknown) => setError(errorText(e)))
  }
  return { error, setError, run }
}

export function Launcher() {
  useLanguage()
  const data = useLauncherData()
  const { error, setError, run } = useAction()
  const autoUpdate = useSettings((s) => s.app?.auto_update ?? true)
  // Settings open on the game they were asked for, or the one running.
  const [settings, setSettings] = useState<{ gameId: string | null } | null>(null)
  const onSettingsError = useCallback((message: string) => setError(message), [setError])
  // A window among others on a desktop; on a touch screen or a television it's as hard to
  // read as the map.
  const uiScale = useUiScale()
  const touch = useTouch()
  const tv = useTv()
  const zoom = touch || tv ? uiScale : 1

  return (
    <div className={`mx-auto flex h-full max-w-2xl flex-col gap-3 px-4 pb-4 pt-3 ${data.starting ? 'invisible' : ''}`} style={{ zoom }}>
      <header className="flex items-center gap-2.5">
        <img src="/logo.svg" alt="" className="size-7" />
        <h1 className="font-display text-[16px] font-semibold">Game Maps</h1>
        <span className="text-[11px] text-ink-faint">
          {data.version && `v${data.version}`}
          {ON_LINUX && ` · ${t('Linux beta')}`}
        </span>
        {settings ? (
          <IconButton label={t('Back to games')} className="ml-auto" onClick={() => setSettings(null)}>
            <ArrowLeft className="size-4" />
          </IconButton>
        ) : (
          <IconButton label={t('Settings')} className="ml-auto" onClick={() => setSettings({ gameId: data.status?.game_id ?? null })}>
            <Settings className="size-4" />
          </IconButton>
        )}
      </header>

      <UpdateBanner update={data.update} autoUpdate={autoUpdate} onAction={run} />
      {error && (
        <div className="flex items-start gap-2 rounded-lg bg-danger/15 px-3 py-2 text-[13px] text-danger" role="alert">
          <p className="min-w-0 flex-1 select-text break-words">{error}</p>
          <button type="button" className="shrink-0 touch:-m-2 touch:p-2 opacity-70 hover:opacity-100" onClick={() => setError(null)} aria-label={t('Dismiss')} title={t('Dismiss')}>
            <X className="size-4" />
          </button>
        </div>
      )}

      {settings ? (
        <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-line bg-panel-raised">
          <Suspense fallback={<div className="grid h-full place-items-center text-[13px] text-ink-faint">{t('Loading settings…')}</div>}>
            <SettingsView window="launcher" initialGameId={settings.gameId} onError={onSettingsError} />
          </Suspense>
        </div>
      ) : (
        <GameList data={data} zoom={zoom} onAction={run} onSettings={(gameId) => setSettings({ gameId })} />
      )}
      <StarPrompt gameRunning={!!data.status?.game_id} className="fixed bottom-3 right-3 z-40" />
      <Welcome />
      <AnalyticsChoice />
    </div>
  )
}

function GameList({
  data,
  zoom,
  onAction,
  onSettings,
}: {
  data: ReturnType<typeof useLauncherData>
  zoom: number
  onAction: (a: () => Promise<unknown>) => void
  onSettings: (gameId: string) => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<GameFilter>('all')
  const games = filterGames(data.games, query, filter)
  const checks = useSetupChecks(data.status?.game_id ?? null)
  const pinnedIds = useSettings((s) => s.ui.pinnedGames)
  const { setUi } = useSettings.getState()
  const { pinned, others } = splitPinned(games, pinnedIds)

  const onMove = (from: number, to: number) => setUi({ pinnedGames: movePinned(pinnedIds, pinned.map((g) => g.id), from, to) })
  const row = (game: GameEntry, place: number | null) => (
    <DragCard key={game.id} zoom={zoom}>
      {(card) => (
        <GameRow
          game={game}
          pinned={place !== null}
          grip={card && place !== null && pinned.length > 1 && <DragGrip id={game.id} name={game.name} place={place} total={pinned.length} card={card} />}
          status={data.status}
          pack={data.packs.find((p) => p.game_id === game.id) ?? null}
          checks={checks}
          onPin={() => setUi({ pinnedGames: place === null ? [...pinnedIds, game.id] : pinnedIds.filter((id) => id !== game.id) })}
          onSettings={() => onSettings(game.id)}
          onAction={onAction}
        />
      )}
    </DragCard>
  )

  return (
    <>
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-panel-raised px-2.5 py-1.5 focus-within:ring-1 focus-within:ring-accent/60">
          <Search className="size-3.5 shrink-0 text-ink-faint" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('Search games')}
            aria-label={t('Search games')}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-faint"
          />
          {query && (
            <button
              type="button"
              className="shrink-0 touch:-m-2.5 cursor-pointer touch:p-2.5 text-ink-faint hover:text-ink"
              onClick={() => setQuery('')}
              aria-label={t('Clear search')}
              title={t('Clear search')}
            >
              <X className="size-3.5" />
            </button>
          )}
        </label>
        <Segmented
          label={t('Show games')}
          value={filter}
          options={[
            { id: 'all', label: 'All' },
            { id: 'live', label: 'Live', title: 'Games with live location and teleport' },
            { id: 'map', label: 'Map only', title: 'Games with a map but no live features yet' },
          ]}
          onChange={setFilter}
        />
      </div>

      <div className="scroll-thin -mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1">
        <DragOrder onMove={onMove}>
          {/* One list, so a game stays open when it's pinned. */}
          {[
            pinned.length > 0 && <SectionLabel key="pinned">{t('Pinned')}</SectionLabel>,
            ...pinned.map((game, place) => row(game, place)),
            pinned.length > 0 && others.length > 0 && <SectionLabel key="others">{t('Other games')}</SectionLabel>,
            ...others.map((game) => row(game, null)),
          ]}
        </DragOrder>
        {data.games.length > 0 && games.length === 0 && <p className="py-6 text-center text-[13px] text-ink-faint">{t('No games match.')}</p>}
      </div>

      <p className="pt-1 text-center text-[11px] text-ink-faint">
        {ON_LINUX ? t('Closing this window keeps Game Maps running.') : t('Closing this window keeps Game Maps running in the tray.')}
        {/* Not every Linux desktop has a tray to quit from. */}
        {ON_LINUX && (
          <button type="button" className="ml-1.5 cursor-pointer underline hover:text-ink touch:px-2 touch:py-2" onClick={() => onAction(backend.quit)}>
            {t('Quit Game Maps')}
          </button>
        )}
      </p>
    </>
  )
}

function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{children}</h3>
}

function UpdateBanner({
  update,
  autoUpdate,
  onAction,
}: {
  update: UpdateState | null
  autoUpdate: boolean
  onAction: (a: () => Promise<unknown>) => void
}) {
  const view = update && updateView(update, autoUpdate)
  if (!view) return null
  return (
    <div className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-[13px] ${view.tone === 'error' ? 'bg-danger/15 text-danger' : 'bg-accent/15 text-ink'}`}>
      {view.busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <Download className="size-4 shrink-0" />}
      <span className="min-w-0 flex-1">{view.text}</span>
      {view.canInstall && (
        <Button tone="primary" onClick={() => onAction(backend.installUpdate)}>
          {t('Update now')}
        </Button>
      )}
    </div>
  )
}

/** One game: status and main actions on one line; options expand below. */
function GameRow({
  game,
  pinned,
  grip,
  status,
  pack,
  checks: allChecks,
  onPin,
  onSettings,
  onAction,
}: {
  game: GameEntry
  pinned: boolean
  /** Moves it among the pinned games, where it can be. */
  grip: ReactNode
  status: LinkStatus | null
  pack: PackStatus | null
  /** Of the game that runs, which may be another one. */
  checks: SetupChecks | null
  /** Pins the game, or unpins it. */
  onPin: () => void
  /** Opens the settings on this game. */
  onSettings: () => void
  onAction: (a: () => Promise<unknown>) => void
}) {
  const [open, setOpen] = useState(false)
  const connectMode = useSettings((s) => hookMode(s.app, game.id))
  const mapKey = useSettings((s) => mapHotkey(s.app, game))
  const view = gameView(game, status, connectMode, mapKey)
  const checks = view.running || allChecks?.linux_build === game.id ? allChecks : null
  const map = pack && packView(pack, game.worldMaps)
  const detailsId = `game-${game.id}-options`
  const openProperties = () => onAction(() => backend.openSteamProperties(game.id))

  // A click anywhere on the card that isn't on a control opens or closes the options.
  // Keyboard and screen reader users get the same through the arrow button.
  const onCardClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest(INTERACTIVE) || window.getSelection()?.toString()) return
    setOpen(!open)
  }

  return (
    <section
      className="cursor-pointer rounded-xl border border-line bg-panel-raised transition-colors hover:bg-white/[0.08] in-data-dnd-dragging:border-accent in-data-dnd-dragging:bg-panel-solid in-data-dnd-dragging:shadow-xl"
      onClick={onCardClick}
    >
      <div className="flex items-center gap-1.5 py-2 pl-3.5 pr-2">
        {grip}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className={`size-2 shrink-0 rounded-full ${TONES[view.tone]}`} aria-hidden />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span className="min-w-0 break-words font-display text-[14.5px] font-semibold leading-tight">{game.name}</span>
              {game.liveFeatures && (
                <span
                  title={t('Live location and teleport')}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded bg-live/15 px-1 py-px text-[10px] font-semibold text-live"
                >
                  <Zap className="size-2.5" /> {t('LIVE')}
                </span>
              )}
            </span>
            {/* Wraps: this is where connection errors show, and they have to be readable. */}
            <span className="block select-text break-words text-[12px] text-ink-dim">{view.text}</span>
          </span>
        </div>
        {!view.running && game.steamAppId !== null && (
          <Button tone="primary" className="px-2.5 py-1" onClick={() => onAction(() => backend.launchGame(game.id))}>
            <Play className="size-3.5" /> {t('Play')}
          </Button>
        )}
        {view.canConnect && (
          <Button tone="primary" className="px-2.5 py-1" onClick={() => onAction(backend.connectGame)}>
            <Plug className="size-3.5" /> {t('Connect')}
          </Button>
        )}
        {view.canDisconnect && (
          <IconButton label={t('Disconnect')} onClick={() => onAction(backend.disconnectGame)}>
            <Unplug className="size-4" />
          </IconButton>
        )}
        <IconButton label={pinned ? t('Unpin') : t('Pin to the top')} className="group" onClick={onPin}>
          <Pin className={`size-4 ${pinned ? 'fill-accent text-accent group-hover:hidden' : ''}`} />
          {pinned && <PinOff className="hidden size-4 group-hover:block" />}
        </IconButton>
        <IconButton label={t('Open the map')} onClick={() => onAction(() => backend.openMap(game.id))}>
          <MapIcon className="size-4" />
        </IconButton>
        <IconButton label={open ? t('Hide options') : t('Show options')} aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(!open)}>
          <ChevronDown className={`size-4 transition-transform ${open ? 'rotate-180' : ''}`} />
        </IconButton>
      </div>

      {/* Problems stay visible while collapsed. */}
      {(checks?.needs_admin || checks?.exclusive_fullscreen || checks?.map_outdated || checks?.no_compositor || checks?.linux_build) && (
        <div className="px-3.5 pb-2.5">
          {checks.linux_build && (
            <Warning>
              {t("This is the Linux version of {{game}}, and Game Maps can only connect to the Windows one. To switch, open the game's properties in Steam, then Compatibility, and choose a Proton version. The two versions keep their saves in different places, so check first that yours are in Steam Cloud or backed up.", { game: game.name })}
              <div className="mt-1.5">
                <Button onClick={openProperties}>
                  <ExternalLink className="size-3.5" /> {t('Open its properties in Steam')}
                </Button>
              </div>
            </Warning>
          )}
          {checks.no_compositor && (
            <Warning>
              {t("Your desktop can't show see-through windows, so the mini-map and markers stay hidden over {{game}}. Turn on compositing in your desktop's settings.", { game: game.name })}
            </Warning>
          )}
          {checks.needs_admin && (
            <Warning>
              {t("{{game}} is running as administrator, so Game Maps can't connect to it. Quit Game Maps from the tray, then right-click it and choose Run as administrator.", { game: game.name })}
            </Warning>
          )}
          {checks.map_outdated && <Warning>{t('{{game}} has updated since its map was made, so some pins may be out of place until the map catches up.', { game: game.name })}</Warning>}
          {checks.exclusive_fullscreen && (
            <Warning>
              {t("{{game}} is in exclusive fullscreen, which hides the map. In the game's display settings, select borderless fullscreen.", { game: game.name })}
            </Warning>
          )}
        </div>
      )}

      {open && (
        <div id={detailsId} className="grid gap-3 border-t border-line px-3.5 pb-3 pt-2.5">
          {view.hint && <p className="text-[12px] text-ink-dim">{view.hint}</p>}
          <div>
            <SectionLabel>{t('Map data')}</SectionLabel>
            {map && (
              <>
                <p className={`text-[12.5px] ${map.tone === 'error' ? 'text-danger' : 'text-ink-dim'}`}>{map.text}</p>
                {map.progress !== null && (
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-black/40">
                    <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${map.progress * 100}%` }} />
                  </div>
                )}
                {map.action && (
                  <Button className="mt-1.5" onClick={() => onAction(() => backend.installMapPack(game.id))}>
                    <Download className="size-3.5" /> {map.action}
                  </Button>
                )}
              </>
            )}
          </div>
          {ON_LINUX && game.steamAppId !== null && <GameMode onOpenProperties={openProperties} onAction={onAction} />}
          <div>
            <Button onClick={onSettings}>
              <SlidersHorizontal className="size-3.5" /> {t('Settings for {{game}}', { game: game.name })}
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}

/** Linux: the launch option that starts Game Maps with a game in Steam's Game mode. */
function GameMode({ onOpenProperties, onAction }: { onOpenProperties: () => void; onAction: (a: () => Promise<unknown>) => void }) {
  const [option, setOption] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    backend.launchOption().then(setOption, () => {})
  }, [])
  if (!option) return null
  const copy = async () => {
    await navigator.clipboard.writeText(option)
    setCopied(true)
  }
  return (
    <div>
      <SectionLabel>{t('Game mode on Steam Deck and Steam Machine')}</SectionLabel>
      <p className="text-[12.5px] text-ink-dim">
        {t("Game mode shows one program at a time, so Game Maps has to start with the game. Paste this line into the game's launch options in Steam. If there's something there already, put the line in front of it and keep %command% only once.")}
      </p>
      <code className="mt-1.5 block cursor-text select-all break-all rounded-lg bg-black/40 px-2.5 py-1.5 font-mono text-[12px]">{option}</code>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <Button onClick={() => onAction(copy)}>
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? t('Copied') : t('Copy')}
        </Button>
        <Button onClick={onOpenProperties}>
          <ExternalLink className="size-3.5" /> {t('Open its properties in Steam')}
        </Button>
      </div>
    </div>
  )
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <div className="mt-1.5 flex gap-2 rounded-lg bg-amber-300/12 px-3 py-2 text-[12.5px] text-amber-200">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <div>{children}</div>
    </div>
  )
}

/** Elements inside a game card that do something themselves (no open/close). */
const INTERACTIVE = 'button, a, input, select, textarea, label, [role="radio"], [role="switch"]'

const TONES = {
  idle: 'bg-white/30',
  busy: 'bg-amber-300 animate-pulse',
  ok: 'bg-live',
  error: 'bg-danger',
} as const
