// The guide: the pages of a game's add-ons that are on, over the map. Its own chunk, loaded the
// first time it opens. Pages several add-ons bring (the same `id`) are shown once, and pages
// that open no kind of entry (Favorites) come after those that do.

import { ArrowLeft, Info, Loader2, Puzzle, X } from 'lucide-react'
import { Fragment, useCallback, useMemo, useRef, useState, type ComponentType } from 'react'
import { t } from '../i18n'
import { useControllerFocus } from '../lib/focusNav'
import type { GameDefinition } from '../lib/game'
import { useStore } from '../state/store'
import { IconButton, Kbd } from '../ui/controls'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { Popover } from '../ui/surfaces'
import { addonBackend, guideNav } from './nav'
import { entryOnPage, guidePages, pageToShow } from './pages'
import { PartDownload } from './PartDownload'
import { closeGuide, guideBack, openAddonsManager, showInGuide, useAddonsOn, useGuide, useLoadedAddons, usePartOf } from './state'
import type { AddonDef } from './types'

export function GuidePanel({ game }: { game: GameDefinition }) {
  const addons = useAddonsOn(game.id)
  const loading = useLoadedAddons(game.id, addons)
  const { page, entry, history } = useGuide()
  const nav = useMemo(() => guideNav(game.id), [game.id])
  const on = useMemo(() => new Set(addons.map((a) => a.id)), [addons])
  const pages = useMemo(() => (loading.state === 'ready' ? guidePages(loading.loaded) : []), [loading])
  const shown = pageToShow(pages, page, entry)
  const shownEntry = entryOnPage(shown, entry)
  const connected = useStore((s) => s.status?.state === 'connected')
  const backend = useMemo(() => ({ ...addonBackend(), connected }), [connected])
  const abouts = useMemo(() => (loading.state === 'ready' ? [...new Set(loading.loaded.map((l) => l.module.About).filter((a): a is ComponentType => !!a))] : []), [loading])
  // A controller is brought in, and back to where it was once the guide closes.
  const root = useRef<HTMLDivElement>(null)
  useControllerFocus(root)

  return (
    <div ref={root} data-area="guide" role="dialog" aria-label={t('Guide')} className="glass surface-in pointer-events-auto flex size-full min-h-0 flex-col overflow-hidden rounded-card">
      <header className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1.5">
        <IconButton label={t('Back')} disabled={!history.length} onClick={guideBack}>
          <ArrowLeft className="size-5" />
        </IconButton>
        <nav className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" aria-label={t('Guide')}>
          {pages.map(({ page: p }) => {
            const Icon = p.icon
            const current = p.id === shown?.page.id
            return (
              <button
                key={p.id}
                type="button"
                aria-current={current ? 'page' : undefined}
                className={`flex h-8.5 touch:h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-control px-2.5 font-semibold transition-colors ${current ? 'bg-accent text-accent-ink' : 'text-ink hover:bg-hover'}`}
                onClick={() => showInGuide(p.id, null)}
              >
                <Icon className="size-4" aria-hidden="true" />
                {t(p.title)}
              </button>
            )
          })}
        </nav>
        <IconButton label={t('Manage add-ons')} onClick={() => openAddonsManager(game.id)}>
          <Puzzle className="size-5" />
        </IconButton>
        {abouts.length > 0 && <About abouts={abouts} />}
        <button type="button" title={t('Close')} aria-label={t('Close')} className="flex h-8.5 touch:h-10 cursor-pointer items-center gap-1.5 rounded-control pr-1.5 pl-2 hover:bg-hover" onClick={closeGuide}>
          <X className="size-5" aria-hidden="true" />
          <Kbd>J</Kbd>
        </button>
      </header>
      <div className="relative min-h-0 flex-1">
        {loading.state === 'loading' && (
          <div className="grid size-full place-items-center text-ink-dim" role="status">
            <Loader2 className="size-6 animate-spin" aria-label={t('Opening the guide')} />
          </div>
        )}
        {loading.state === 'missing' && <Missing gameId={game.id} addons={addons} />}
        {loading.state === 'error' && (
          <div className="grid size-full place-items-center p-6 text-center">
            <div className="max-w-md">
              <p className="font-display text-[16px] font-semibold">{t("The guide didn't open")}</p>
              <p className="mt-1 text-small break-words text-ink-dim select-text">{loading.message}</p>
            </div>
          </div>
        )}
        {loading.state === 'ready' && shown && (
          <ErrorBoundary key={shown.page.id}>
            <shown.page.Component game={game} data={shown.data} entry={shownEntry} on={on} nav={nav} backend={backend} />
          </ErrorBoundary>
        )}
      </div>
    </div>
  )
}

/** The add-ons' data isn't here: get it. */
function Missing({ gameId, addons }: { gameId: string; addons: AddonDef[] }) {
  const parts = [...new Set(addons.map((a) => a.dataPart).filter((p): p is string => !!p))]
  return (
    <div className="grid size-full place-items-center p-6 text-center">
      <div className="grid max-w-md gap-3">
        <p className="font-display text-[16px] font-semibold">{t("The guide's data isn't here yet")}</p>
        {parts.map((part) => (
          <PartRow key={part} gameId={gameId} part={part} addon={addons.find((a) => a.dataPart === part)!} />
        ))}
      </div>
    </div>
  )
}

function PartRow({ gameId, part, addon }: { gameId: string; part: string; addon: AddonDef }) {
  const state = usePartOf(gameId, addon)
  return <PartDownload gameId={gameId} part={part} state={state} />
}

function About({ abouts }: { abouts: ComponentType[] }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <Popover
      open={open}
      onClose={close}
      label={t('About the guide')}
      className="top-full right-0 mt-2 grid w-[380px] gap-3 p-4!"
      trigger={
        <IconButton label={t('About the guide')} active={open} aria-expanded={open} onClick={() => setOpen(!open)}>
          <Info className="size-5" />
        </IconButton>
      }
    >
      {abouts.map((A, i) => (
        <Fragment key={i}>
          <A />
        </Fragment>
      ))}
    </Popover>
  )
}
