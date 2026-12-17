// Settings of the app itself: how it looks, starts, connects and updates.

import { Check, Copy, Download, ExternalLink, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { errorText, t } from '../i18n'
import { packView } from '../launcher/view'
import { backend, events, type MonitorInfo } from '../lib/backend'
import { MAX_UI_SCALE, MIN_UI_SCALE, useUiScale } from '../lib/uiScale'
import { useBackendState, useMapPacks } from '../state/backendState'
import { Button, Segmented, Select, Switch } from '../ui/controls'
import { THEMES, type ThemeChoice } from './model'
import type { ControlProps } from './registry'
import { Row, SelectRow, SliderRow, SwitchRow } from './rows'
import { hookMode, useSettings } from './store'
import { pct, useSaveApp } from './toggles'

export function Units({ ctx: _ctx, ...text }: ControlProps) {
  const units = useSettings((s) => s.ui.units)
  const setUi = useSettings((s) => s.setUi)
  return (
    <Row {...text}>
      <Segmented
        label={text.label}
        value={units}
        options={[
          { id: 'imperial', label: 'Feet' },
          { id: 'metric', label: 'Meters' },
        ]}
        onChange={(v) => setUi({ units: v })}
      />
    </Row>
  )
}

const THEME_LABELS: Record<ThemeChoice, string> = { game: 'Match the game', day: 'Light by day, dark at night', dark: 'Always dark', light: 'Always light' }
const THEME_OPTIONS = THEMES.map((id) => ({ id, label: THEME_LABELS[id] }))

export function ThemeSetting({ ctx: _ctx, ...text }: ControlProps) {
  const theme = useSettings((s) => s.ui.theme)
  const setUi = useSettings((s) => s.setUi)
  return <SelectRow {...text} value={theme} options={THEME_OPTIONS} onChange={(v) => setUi({ theme: v })} />
}

export function InterfaceSize({ ctx: _ctx, ...text }: ControlProps) {
  const manual = useSettings((s) => s.ui.uiScale)
  const setUi = useSettings((s) => s.setUi)
  const current = useUiScale()
  return (
    <>
      <SwitchRow {...text} checked={manual === null} onChange={(auto) => setUi({ uiScale: auto ? null : current })} />
      {manual !== null && <SliderRow label={t('Interface size')} value={manual} min={MIN_UI_SCALE} max={MAX_UI_SCALE} step={0.05} format={pct} onChange={(uiScale) => setUi({ uiScale })} />}
    </>
  )
}

/** Whether to connect by itself: for every game, and for those that should be different. */
export function ConnectGames({ ctx, ...text }: ControlProps) {
  const app = useSettings((s) => s.app)
  const games = useSettings((s) => s.games).filter((g) => g.liveFeatures)
  const save = useSaveApp(ctx)
  const differs = games.some((g) => hookMode(app, g.id) !== hookMode(app, null))
  const [open, setOpen] = useState(false)
  return (
    <>
      {/* Also takes back what was chosen for single games. */}
      <SwitchRow {...text} checked={hookMode(app, null) === 'auto'} onChange={(on) => void save(() => backend.setAllHookModes(on ? 'auto' : 'manual'))} />
      {games.length > 0 && (
        <div className="pb-1.5">
          <Button small aria-expanded={open || differs} disabled={differs} onClick={() => setOpen(!open)}>
            {t('Choose for each game')}
          </Button>
          {/* Always there while a game is different, so the switch above doesn't say more than is true. */}
          {(open || differs) &&
            games.map((g) => (
              <label key={g.id} className="flex min-h-10 cursor-pointer items-center justify-between gap-4 pl-4 text-body">
                {g.name}
                <Switch label={g.name} checked={hookMode(app, g.id) === 'auto'} onChange={(on) => void save(() => backend.setHookMode(g.id, on ? 'auto' : 'manual'))} />
              </label>
            ))}
        </div>
      )}
    </>
  )
}

export function Autostart({ ctx, ...text }: ControlProps) {
  const enabled = useSettings((s) => s.autostart)
  const setAutostart = useSettings((s) => s.setAutostart)
  const set = (on: boolean) =>
    backend
      .setAutostart(on)
      .then(setAutostart)
      .catch((e: unknown) => ctx.onError(errorText(e)))
  return <SwitchRow {...text} checked={enabled ?? false} disabled={enabled === null} onChange={(on) => void set(on)} />
}

export function AutoUpdate({ ctx, ...text }: ControlProps) {
  const enabled = useSettings((s) => s.app?.auto_update ?? true)
  const save = useSaveApp(ctx)
  const update = useBackendState(events.updateState, backend.updateState)
  return (
    <>
      <SwitchRow {...text} checked={enabled} onChange={(on) => void save(() => backend.setAutoUpdate(on))} />
      <div className="flex flex-wrap items-center gap-2 pb-1.5">
        <Button
          disabled={update?.state === 'disabled' || update?.state === 'checking'}
          onClick={() => void backend.checkForUpdates().catch((e: unknown) => ctx.onError(errorText(e)))}
        >
          <RefreshCw className={`size-4 ${update?.state === 'checking' ? 'animate-spin' : ''}`} /> {t('Check for updates')}
        </Button>
        {update?.state === 'available' && (
          <Button tone="primary" onClick={() => void backend.installUpdate().catch((e: unknown) => ctx.onError(errorText(e)))}>
            <Download className="size-4" /> {t('Update to')} {update.version}
          </Button>
        )}
        {update?.state === 'up_to_date' && <span className="text-small text-ink-dim">{t('Up to date')}</span>}
      </div>
    </>
  )
}

export function Analytics({ ctx, ...text }: ControlProps) {
  const enabled = useSettings((s) => s.app?.analytics ?? false)
  const save = useSaveApp(ctx)
  return <SwitchRow {...text} checked={enabled} onChange={(on) => void save(() => backend.setAnalytics(on))} />
}

/** A game's map data, for the game the panel is on. */
export function MapData({ ctx, ...text }: ControlProps) {
  const id = ctx.game?.id
  const pack = useMapPacks().find((p) => p.game_id === id)
  if (!id || !pack) return null
  const view = packView(pack, ctx.game?.worldMaps)
  return (
    <Row {...text} label={ctx.game?.worldMaps ? t('Game icons') : text.label} hint={view.text}>
      {view.action && (
        <Button onClick={() => void backend.installMapPack(id).catch((e: unknown) => ctx.onError(errorText(e)))}>
          <Download className="size-4" /> {view.action}
        </Button>
      )}
    </Row>
  )
}

function monitorLabel(m: MonitorInfo, i: number): string {
  return t('Monitor {{index}} ({{size}}{{primary}})', { index: i + 1, size: `${m.width}×${m.height}`, primary: m.primary ? t(', main') : '' })
}

export function MapWindow({ ctx, ...text }: ControlProps) {
  const current = useSettings((s) => s.app?.map_window ?? null)
  const save = useSaveApp(ctx)
  const [monitors, setMonitors] = useState<MonitorInfo[]>([])
  useEffect(() => {
    void backend.listMonitors().then(setMonitors)
  }, [])
  // A second screen if there is one: the map next to the game, not over it.
  const preferred = monitors.find((m) => !m.primary) ?? monitors[0]
  const set = (monitor: string | null) => void save(() => backend.setMapWindow(monitor))
  return (
    <>
      <SwitchRow {...text} checked={current !== null} disabled={!preferred} onChange={(on) => set(on ? (preferred?.name ?? null) : null)} />
      {current !== null && monitors.length > 1 && (
        <Row label={t('Monitor')}>
          <Select label={t('Monitor for the map window')} value={current} onChange={set}>
            {monitors.map((m, i) => (
              <option key={m.name} value={m.name}>
                {monitorLabel(m, i)}
              </option>
            ))}
            {!monitors.some((m) => m.name === current) && <option value={current}>{t('Disconnected monitor')}</option>}
          </Select>
        </Row>
      )}
    </>
  )
}

/** Linux: the launch option that starts Game Maps with a game in Steam's Game mode. */
export function GameMode({ ctx, ...text }: ControlProps) {
  const [option, setOption] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    backend.launchOption().then(setOption, () => {})
  }, [])
  const id = ctx.game?.id
  if (!option || !id) return null
  const run = (action: () => Promise<unknown>) => void action().catch((e: unknown) => ctx.onError(errorText(e)))
  const copy = async () => {
    await navigator.clipboard.writeText(option)
    setCopied(true)
  }
  return (
    <div className="pb-1.5">
      <Row {...text} />
      <code className="block cursor-text rounded-control bg-well px-3 py-2 font-mono text-small break-all select-all">{option}</code>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button onClick={() => run(copy)}>
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? t('Copied') : t('Copy')}
        </Button>
        <Button onClick={() => run(() => backend.openSteamProperties(id))}>
          <ExternalLink className="size-4" /> {t('Open its properties in Steam')}
        </Button>
      </div>
    </div>
  )
}
