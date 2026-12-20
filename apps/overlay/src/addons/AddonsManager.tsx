// A game's add-ons, in one place: what each does, what it downloads, whether it's installed
// and on, and the buttons for all of that, one add-on or all at once. The same dialog opens
// from the launcher's games, the settings, and the map (see `openAddonsManager`).
//
// It lists the registry's add-ons of the game, so a game's new add-ons show here as they are
// added there. Installing one that has a warning asks first, once: installed is agreed to.

import { AlertTriangle, Download, Puzzle } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { t } from '../i18n'
import { formatSize } from '../launcher/view'
import { usePartState, useMapPacksValue } from '../state/backendState'
import { useSettings } from '../settings/store'
import { Button, CloseButton, ConfirmButton, Switch } from '../ui/controls'
import { addonStatus, dataParts, withWarnings } from './manage'
import { PartDownload } from './PartDownload'
import { closeAddonsManager, installAddons, removeAddons, setAddonsOn, useAddonsManager, useAddonsSummary, usePartOf } from './state'
import type { AddonDef } from './types'

/** The manager, while it's open in this window. Put it where the window's interface is
 * scaled: the dialog is drawn above everything, at that scale. */
export function AddonsManagerHost() {
  const gameId = useAddonsManager((s) => s.gameId)
  const name = useSettings((s) => s.games.find((g) => g.id === gameId)?.name ?? null)
  if (!gameId) return null
  return <AddonsManager key={gameId} gameId={gameId} gameName={name ?? gameId} onClose={closeAddonsManager} />
}

const focusLost = () => !document.activeElement || document.activeElement === document.body

/** The first thing to do in the dialog: what's marked first, else its first button. */
const focusStart = (dialog: HTMLElement) =>
  (dialog.querySelector<HTMLElement>('[data-first]:not(:disabled)') ?? dialog.querySelector<HTMLElement>('[data-lines] button:not(:disabled)'))?.focus()

/** Add-ons about to be installed, waiting for their warnings to be agreed to. */
interface Asking {
  install: AddonDef[]
  warned: AddonDef[]
}

function AddonsManager({ gameId, gameName, onClose }: { gameId: string; gameName: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const summary = useAddonsSummary(gameId)
  const own = useSettings((s) => s.ui.games[gameId])
  const lists = { addons: own?.addons ?? [], installedAddons: own?.installedAddons ?? [] }
  const [asking, setAsking] = useState<Asking | null>(null)
  useLayoutEffect(() => {
    const el = dialog.current
    if (!el) return
    el.showModal()
    // The dialog puts the focus on its first control, the close button: the first thing to do
    // here is better.
    focusStart(el)
    return () => el.close()
  }, [])
  // A button that goes once used (Install all, the warning's) takes the focus with it, and the
  // keyboard and controller would have nothing to go on from: back to the start. A row puts it
  // on its own control first.
  useLayoutEffect(() => {
    const el = dialog.current
    if (el?.open && focusLost()) focusStart(el)
  })

  const install = (addons: AddonDef[]) => {
    const warned = withWarnings(addons)
    if (warned.length) setAsking({ install: addons, warned })
    else installAddons(gameId, addons)
  }
  const title = t('Add-ons for {{game}}', { game: gameName })
  const anyOff = summary.installed.length > summary.on.length

  return (
    <dialog
      ref={dialog}
      aria-labelledby="addons-title"
      onCancel={(e) => {
        e.preventDefault()
        if (asking) setAsking(null)
        else onClose()
      }}
      // Keys are this dialog's: on the map, Esc would close the map too, and letters are its keys.
      onKeyDown={(e: KeyboardEvent) => e.stopPropagation()}
      className="glass pointer-events-auto m-auto max-h-[calc(100%-24px)] w-[600px] max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-panel p-0 text-ink backdrop:bg-shade open:flex"
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-line py-3 pr-3 pl-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-control bg-well text-ink" aria-hidden="true">
          <Puzzle className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="addons-title" className="font-display text-title leading-tight font-semibold break-words">
            <span className="sr-only">{title}</span>
            <span aria-hidden="true">{t('Add-ons')}</span>
          </h2>
          <p className="text-small text-ink-dim" aria-hidden="true">
            {gameName}
          </p>
        </div>
        <CloseButton className="self-start" onClick={onClose} />
      </header>

      <div data-lines className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <p className="pt-3 text-small leading-snug text-ink-dim">{t('Extras for this game, made for Game Maps. Nothing of an add-on downloads or loads until you install it.')}</p>

        {asking ? (
          <Agree
            asking={asking}
            onCancel={() => setAsking(null)}
            onInstall={(addons) => {
              setAsking(null)
              if (addons.length) installAddons(gameId, addons)
            }}
          />
        ) : (
          <div className="mt-3 grid gap-2.5 rounded-card border border-line p-2.5 empty:hidden">
            {summary.all.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                {summary.available.length > 0 && (
                  <Button data-first tone="primary" onClick={() => install(summary.available)}>
                    <Download className="size-4" aria-hidden="true" />
                    {summary.installed.length ? t('Install the rest ({{count}})', { count: summary.available.length }) : t('Install all')}
                  </Button>
                )}
                {summary.installed.length > 0 && (
                  <>
                    <Button disabled={!anyOff} onClick={() => setAddonsOn(gameId, summary.installed, true)}>
                      {t('Turn all on')}
                    </Button>
                    <Button disabled={!summary.on.length} onClick={() => setAddonsOn(gameId, summary.installed, false)}>
                      {t('Turn all off')}
                    </Button>
                  </>
                )}
              </div>
            )}
            {dataParts(summary.all).map((part) => (
              <DataLine key={part} gameId={gameId} part={part} installed={summary.installed} />
            ))}
          </div>
        )}

        <ul className="mt-1 divide-y divide-line" aria-label={title}>
          {summary.all.map((addon) => (
            <Row key={addon.id} gameId={gameId} addon={addon} status={addonStatus(lists, addon.id)} busy={!!asking} onInstall={() => install([addon])} />
          ))}
        </ul>

        {summary.on.length > 0 && <p className="pt-2 text-small text-ink-dim">{t('On the map, the book button or J opens the guide.')}</p>}
      </div>
    </dialog>
  )
}

/** The data the add-ons share: its size, that it downloads once, and its download. Once
 * here, its size, so what removing them frees is known. */
function DataLine({ gameId, part, installed }: { gameId: string; part: string; installed: AddonDef[] }) {
  const state = usePartState(gameId, part)
  const size = useMapPacksValue((packs) => packs.find((p) => p.game_id === gameId)?.available?.extras?.[part]?.size ?? null)
  // Wanted: an installed add-on needs it.
  const wanted = installed.some((a) => a.dataPart === part)
  if (wanted && state.state !== 'installed') return <PartDownload gameId={gameId} part={part} state={state} compact />
  const text = state.state === 'installed' ? (size ? t('Their data is downloaded: {{size}}', { size: formatSize(size) }) : t('Their data is downloaded')) : size ? t('They share {{size}} of data, downloaded once', { size: formatSize(size) }) : t('They share their data, downloaded once')
  return <p className="text-small leading-snug text-ink-dim">{text}</p>
}

/** Before installing add-ons that change the game: what they do, to agree to. */
function Agree({ asking, onCancel, onInstall }: { asking: Asking; onCancel: () => void; onInstall: (addons: AddonDef[]) => void }) {
  const others = asking.install.filter((a) => !asking.warned.includes(a))
  const names = asking.warned.map((a) => t(a.name)).join(', ')
  return (
    <div role="alertdialog" aria-labelledby="addons-agree" aria-describedby="addons-warnings" className="mt-3 grid gap-3 rounded-card bg-danger-wash p-3.5">
      <p id="addons-agree" className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="size-4 shrink-0 text-danger" aria-hidden="true" />
        {asking.warned.length === 1 ? t('Before you install {{name}}', { name: names }) : t('Before you install these')}
      </p>
      <div id="addons-warnings" className="grid gap-2 text-body leading-snug select-text">
        {asking.warned.map((a) => (
          <p key={a.id}>
            {asking.warned.length > 1 && <b>{t(a.name)}: </b>}
            {t(a.warning!)}
          </p>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {/* The safe answer is the one the keyboard and controller start on. */}
        <Button data-first autoFocus onClick={onCancel}>
          {t('Cancel')}
        </Button>
        {others.length > 0 && <Button onClick={() => onInstall(others)}>{t('Install all but {{names}}', { names })}</Button>}
        <Button tone="primary" onClick={() => onInstall(asking.install)}>
          {others.length ? t('Install all') : t('Install')}
        </Button>
      </div>
    </div>
  )
}

function Row({ gameId, addon, status, busy, onInstall }: { gameId: string; addon: AddonDef; status: ReturnType<typeof addonStatus>; busy: boolean; onInstall: () => void }) {
  const Icon = addon.icon
  const part = usePartOf(gameId, addon)
  const name = t(addon.name)
  const installed = status !== 'available'
  // Installing or removing swaps this row's buttons: the focus goes to what took their place.
  const row = useRef<HTMLLIElement>(null)
  const acted = useRef(false)
  useLayoutEffect(() => {
    if (!acted.current || !focusLost()) return
    acted.current = false
    row.current?.querySelector<HTMLElement>(status === 'available' ? 'button:not(:disabled)' : '[role=switch]:not(:disabled)')?.focus()
  }, [status])
  return (
    <li ref={row} className="flex flex-wrap items-start gap-x-3 gap-y-2 py-3">
      <span className={`grid size-10 shrink-0 place-items-center rounded-control ${status === 'on' ? 'bg-accent text-accent-ink' : 'bg-well text-ink-dim'}`} aria-hidden="true">
        <Icon className="size-5" />
      </span>
      <div className="min-w-[12rem] flex-1">
        <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-name leading-snug font-semibold">
          {name}
          {addon.warning && <span className="rounded-md bg-danger-wash px-1.5 py-px text-small font-medium text-danger">{t('Changes your game')}</span>}
        </h3>
        <p className="mt-0.5 text-small leading-snug text-ink-dim">{t(addon.description)}</p>
        <p className="mt-1 text-small leading-snug text-ink-dim">
          <span className={installed ? 'font-medium text-ink' : ''}>{status === 'on' ? t('Installed, on') : status === 'off' ? t('Installed, off') : t('Not installed')}</span>
          {!installed && part.state === 'available' && <> · {t('Downloads {{size}} of guide data', { size: formatSize(part.size) })}</>}
        </p>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2 self-center">
        {installed ? (
          <>
            <ConfirmButton
              disabled={busy || part.state === 'downloading'}
              confirm={t('Remove?')}
              aria-label={t('Remove {{name}}', { name })}
              onConfirm={() => {
                acted.current = true
                removeAddons(gameId, [addon])
              }}
            >
              {t('Remove')}
            </ConfirmButton>
            <Switch label={t('{{name}} on', { name })} checked={status === 'on'} disabled={busy} onChange={(on) => setAddonsOn(gameId, [addon], on)} />
          </>
        ) : (
          <Button
            disabled={busy}
            aria-label={t('Install {{name}}', { name })}
            onClick={() => {
              acted.current = true
              onInstall()
            }}
          >
            <Download className="size-4" aria-hidden="true" /> {t('Install')}
          </Button>
        )}
      </div>
    </li>
  )
}
