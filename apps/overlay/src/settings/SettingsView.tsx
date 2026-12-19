// The settings, shared by the map and the launcher: a search over all of them and five pages.
// On the map, settings kept per game are for the game it shows; the launcher lets you pick one.

import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { t, useLanguage } from '../i18n'
import { controllerInUse } from '../lib/controller'
import { useControllerFocus } from '../lib/focusNav'
import { isTouch } from '../lib/touch'
import { CloseButton, SearchField, Select } from '../ui/controls'
import { applicableSettings, PAGES, pageTitle, type PageId, type SettingDef, type SettingsContext } from './registry'
import { ScopeName } from './rows'
import { matchesQuery, queryWords } from './search'
import { useSettings } from './store'

export interface SettingsViewProps {
  window: SettingsContext['window']
  /** Game the per-game settings start on (e.g. the one being played). */
  initialGameId: string | null
  onClose: () => void
  onError: (message: string) => void
}

interface Section {
  title: string
  settings: SettingDef[]
}

/** Settings under their headings, in the order they come. */
function sections(settings: SettingDef[], titleOf: (s: SettingDef) => string): Section[] {
  const all: Section[] = []
  for (const s of settings) {
    const title = titleOf(s)
    const known = all.find((section) => section.title === title)
    if (known) known.settings.push(s)
    else all.push({ title, settings: [s] })
  }
  return all
}

export function SettingsView({ window, initialGameId, onClose, onError }: SettingsViewProps) {
  useLanguage()
  const panel = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useControllerFocus(panel)
  const games = useSettings((s) => s.games)
  const [picked, setPage] = useState<PageId>('map')
  const [query, setQuery] = useState('')
  const [pickedId, setPickedId] = useState<string | null>(null)
  const gameId = pickedId ?? initialGameId ?? games[0]?.id ?? null
  const game = games.find((g) => g.id === gameId) ?? null
  const ctx = useMemo<SettingsContext>(() => ({ game, window, onError }), [game, window, onError])
  const all = useMemo(() => applicableSettings(ctx), [ctx])
  // A single-player game has nothing for friends: its page goes, and the map's is shown
  // instead if it was open.
  const pages = PAGES.filter((p) => all.some((s) => s.page === p.id))
  const page = pages.some((p) => p.id === picked) ? picked : 'map'

  const words = queryWords(query)
  const searching = words.length > 0
  const heading = (s: SettingDef) => (s.group === null ? t('Only for {{game}}', { game: game?.name ?? '' }) : t(s.group))
  const shown = searching
    ? sections(all.filter((d) => matchesQuery(words, [d.label, d.hint, d.keywords, d.group ?? undefined, pageTitle(d.page), t(d.label), d.hint && t(d.hint), heading(d), t(pageTitle(d.page))])), (s) => t(pageTitle(s.page)))
    : sections(all.filter((d) => d.page === page), heading)

  const search = (text: string) => {
    setQuery(text)
    list.current?.scrollTo(0, 0)
  }
  const open = (id: PageId) => {
    search('')
    setPage(id)
  }

  // Esc from anywhere in the panel: first out of a search, then out of the panel. It stops
  // here, or it would go on to close the whole map.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    if (query) search('')
    else onClose()
  }

  return (
    <div ref={panel} className="flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 pb-2">
        <SearchField label={t('Find a setting')} value={query} onChange={search} autoFocus={!isTouch() && !controllerInUse()} className="min-w-48 flex-1" />
        {window === 'launcher' && games.length > 0 && (
          <label className="flex max-w-full items-center gap-2 text-body text-ink-dim">
            {t('For')}
            <Select label={t('Game for per-game settings')} value={gameId ?? ''} onChange={setPickedId}>
              {games.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
          </label>
        )}
        {/* The launcher has a way back above. */}
        {window === 'map' && <CloseButton label={t('Close settings')} className="-mr-1.5" onClick={onClose} />}
      </header>

      <nav className="scroll-thin flex shrink-0 overflow-x-auto border-b border-line px-2" aria-label={t('Settings pages')}>
        {pages.map(({ id, title }) => {
          const active = !searching && id === page
          return (
            <button
              key={id}
              id={`settings-${id}`}
              type="button"
              data-first={active || undefined}
              aria-current={active ? 'page' : undefined}
              onClick={() => open(id)}
              className={`relative h-10 shrink-0 cursor-pointer rounded-t-lg px-2.5 text-name font-semibold transition-colors -outline-offset-2! after:absolute after:inset-x-2.5 after:bottom-0 after:h-[3px] after:rounded-t-full touch:h-12 ${
                active ? 'text-ink after:bg-ink' : 'text-ink-dim hover:text-ink'
              }`}
            >
              {t(title)}
            </button>
          )
        })}
      </nav>

      <div ref={list} data-lines className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-5">
        <ScopeName value={window === 'launcher' ? (game?.name ?? null) : null}>
          {shown.map((section) => (
            <section key={section.title} className="border-line pt-3.5 pb-1.5 not-first:border-t">
              <h3 className="mb-0.5 text-body font-medium text-ink-dim">{section.title}</h3>
              {section.settings.map((d) => (
                <d.Control key={d.id} ctx={ctx} label={t(d.label)} hint={d.hint && t(d.hint)} perGame={d.scope === 'game' && !d.only} />
              ))}
            </section>
          ))}
        </ScopeName>
        {searching && shown.length === 0 && <p className="py-8 text-center text-body text-ink-dim">{t('No settings match “{{query}}”.', { query: query.trim() })}</p>}
      </div>
    </div>
  )
}
