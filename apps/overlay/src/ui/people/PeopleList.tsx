// Everyone in one list: to find somebody by name, tick several, and bring them or send them to
// a place. Also what became of the last trip, person by person.

import { ChevronDown, CornerDownLeft, Crosshair, Undo2, X } from 'lucide-react'
import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { t } from '../../i18n'
import { askAgain, cancelMove, movePeople, sendBack, setPicked, togglePicked, useParty, type MoveState, type Place } from '../../lib/party/party'
import { isPeerOnly, personLabel, searchPeople, sections, usePeople, type Person, type Section } from '../../lib/party/people'
import { loadedOnlyNote, type PersonAction } from '../../lib/party/status'
import { useSettings } from '../../settings/store'
import { useStore } from '../../state/store'
import { Button, IconButton, SearchField, Segmented } from '../controls'
import { Face } from './Face'
import { useDistanceTo, usePersonStatus } from './usePerson'

export type PeopleView = 'everyone' | 'answers'

/** From this many on there's a search field. */
const SEARCH_FROM = 8

const TITLES: Record<Exclude<Section['title'], null>, string> = { recent: 'Recent', rest: 'Everyone else', companions: 'Companions', unmovable: "Can't be moved" }
const ANSWERS: { title: string; states: MoveState[] }[] = [
  { title: 'Waiting', states: ['asked', 'soon', 'going'] },
  { title: 'Said no', states: ['declined'] },
  { title: 'No answer', states: ['missed'] },
  { title: "Didn't work", states: ['failed', 'left'] },
  { title: 'Arrived', states: ['arrived'] },
]

const ACTIONS: Record<Exclude<PersonAction, null>, { label: string; name: string; run: (id: string, to: Place | null) => void }> = {
  bring: { label: 'Bring', name: 'Bring {{name}}', run: (id) => movePeople([id], null) },
  send: { label: 'Send', name: 'Send {{name}}', run: (id, to) => movePeople([id], to) },
  cancel: { label: 'Cancel', name: "Don't move {{name}}", run: (id) => cancelMove(id) },
  again: { label: 'Ask again', name: 'Ask {{name}} again', run: (id) => askAgain([id]) },
  back: { label: 'Send back', name: 'Send {{name}} back', run: (id) => sendBack([id]) },
}

/** The button for what can be done with a person. `first`: Enter does it from the search field. */
export function PersonButton({ person, to, first }: { person: Person; to: Place | null; first?: boolean }) {
  const { status } = usePersonStatus(person, to)
  if (!status.action) return null
  const action = ACTIONS[status.action]
  const main = status.action === 'bring' || status.action === 'send'
  return (
    <Button small tone={main && !status.off ? 'primary' : 'default'} className="shrink-0" disabled={status.off} aria-label={t(action.name, { name: personLabel(person) })} onClick={() => action.run(person.id, to)}>
      {status.action === 'back' && <Undo2 className="size-3.5" aria-hidden="true" />}
      {t(action.label)}
      {first && main && <CornerDownLeft className="size-3.5 opacity-70" aria-hidden="true" />}
    </Button>
  )
}

const Row = memo(function Row({ person, to, first, onShow }: { person: Person; to: Place | null; first: boolean; onShow?: (id: string) => void }) {
  const { move, there, status } = usePersonStatus(person, to)
  const picked = useParty((s) => s.picked.includes(person.id))
  const distance = useDistanceTo(person.id)
  const label = personLabel(person)
  return (
    <li data-person={person.id} className={`flex min-w-0 items-center gap-1 rounded-field pr-1.5 ${picked ? 'bg-well inset-ring-2 inset-ring-ink' : 'hover:bg-well'}`}>
      <button
        type="button"
        role="checkbox"
        aria-checked={picked}
        aria-label={t('Pick {{name}}', { name: label })}
        title={label}
        disabled={!person.way}
        onClick={() => togglePicked(person.id)}
        className="flex min-h-11.5 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-field py-1 pr-1 pl-2 text-left touch:min-h-14 disabled:cursor-default"
      >
        <span className={`grid size-5 shrink-0 place-items-center rounded-[5.5px] ${picked ? 'bg-accent text-accent-ink' : 'inset-ring-[1.5px] inset-ring-ink-dim'} ${person.way ? '' : 'opacity-45'}`} aria-hidden="true">
          {picked && <Check />}
        </span>
        <Face person={person} size={34} move={move} there={there} />
        <span className="min-w-0 flex-1 leading-tight">
          <b className="block truncate font-semibold">
            <bdi>{person.name}</bdi>
            {person.nth !== null && ` ${person.nth}`}
          </b>
          <span className={`block truncate ${status.tone === 'bad' ? 'font-semibold text-danger' : 'text-ink-dim'}`}>{[status.text, status.text && !status.action ? null : distance].filter(Boolean).join(' · ')}</span>
        </span>
      </button>
      <PersonButton person={person} to={to} first={first} />
      {onShow && !isPeerOnly(person.id) && (
        <IconButton label={t('Show {{name}} on the map', { name: label })} className="size-7! touch:size-9!" onClick={() => onShow(person.id)}>
          <Crosshair className="size-4" />
        </IconButton>
      )}
    </li>
  )
})

const Check = () => (
  <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 6 9 17l-5-5" />
  </svg>
)

export interface PeopleListProps {
  /** Where they'd go; `null`: to the player. */
  to: Place | null
  /** Only these people, like those standing in one spot. */
  ids?: string[]
  view?: PeopleView
  onView?: (view: PeopleView) => void
  /** Shows someone on the map. */
  onShow?: (id: string) => void
  onClose?: () => void
  className?: string
}

/** The list grows as high as its container lets it, in as many columns as fit. */
export function PeopleList({ to, ids, view = 'everyone', onView, onShow, onClose, className = '' }: PeopleListProps) {
  const everyone = usePeople()
  const people = ids ? everyone.filter((p) => ids.includes(p.id)) : everyone
  const gameId = useStore((s) => s.game?.id)
  const kept = useSettings((s) => s.ui.keptPlayers)
  const hasTrip = useParty((s) => s.trip !== null)
  const picked = useParty((s) => s.picked)
  const [query, setQuery] = useState('')
  // Made once: nobody changes places while the player looks for someone.
  const [plan] = useState(() => sections(people, { recent: useParty.getState().recent, kept }).map((s) => ({ title: s.title, ids: s.people.map((p) => p.id) })))
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const planned = plan.flatMap((s) => s.ids)
  const late = people.filter((p) => !planned.includes(p.id))
  const inPlan = [
    ...plan.map((s) => ({ title: s.title && t(TITLES[s.title]), people: s.ids.map((id) => people.find((p) => p.id === id)).filter((p): p is Person => !!p) })),
    { title: t('Just joined'), people: late },
  ]
  const answers = useAnswers(people, view === 'answers')
  const searching = query.trim() !== ''
  const groups = (searching ? [{ title: null, people: searchPeople(inPlan.flatMap((s) => s.people), query) }] : (answers ?? inPlan)).filter((s) => s.people.length > 0)
  const shown = groups.flatMap((s) => s.people)
  const movable = shown.filter((p) => p.way).map((p) => p.id)
  const allPicked = movable.length > 0 && movable.every((id) => picked.includes(id))
  const note = to && loadedOnlyNote(gameId, people)
  const withSearch = people.length >= SEARCH_FROM

  useEffect(() => {
    field.current?.focus()
  }, [])
  useEffect(() => {
    list.current?.scrollTo(0, 0)
  }, [query, view])

  const onKeyDown = (e: KeyboardEvent) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-person] [role=checkbox]:not(:disabled)') ?? [])]
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const at = rows.findIndex((row) => row.closest('li')!.contains(document.activeElement))
      const next = e.key === 'ArrowDown' ? rows[at + 1] : (rows[at - 1] ?? field.current)
      if (!next) return
      e.preventDefault()
      return next.focus()
    }
    // A name can be typed from anywhere in the list.
    if (field.current && e.target !== field.current && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.stopPropagation()
      field.current.focus()
    }
  }
  /** Enter in the search field does what the first one's button does. */
  const onEnter = () => list.current?.querySelector<HTMLButtonElement>('[data-person] > button:not([role]):not(:disabled)')?.click()

  return (
    <section aria-label={t('Players')} onKeyDown={onKeyDown} className={`flex min-h-0 flex-col ${className}`}>
      <header className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3 pt-3 pb-2">
        {withSearch && (
          <SearchField
            ref={field}
            label={t('Find a player')}
            value={query}
            onChange={setQuery}
            className="min-w-[140px] flex-[0_1_300px]"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && searching) onEnter()
              // Letters are for the search, not for the map's keys.
              if (e.key !== 'Escape' && !e.key.startsWith('Arrow')) e.stopPropagation()
            }}
          />
        )}
        {onView && hasTrip && (
          <Segmented<PeopleView> label={t('Who to show')} value={view} onChange={onView} options={[{ id: 'everyone', label: 'Everyone' }, { id: 'answers', label: 'Answers' }]} />
        )}
        <span className="flex-1" />
        {movable.length > 1 && (
          <Button small tone="plain" onClick={() => setPicked(allPicked ? picked.filter((id) => !movable.includes(id)) : [...new Set([...picked, ...movable])])}>
            {allPicked ? t('Pick nobody') : searching ? t('Pick these {{count}}', { count: movable.length }) : t('Pick all {{count}}', { count: movable.length })}
          </Button>
        )}
        {onClose && (
          <IconButton label={t('Close')} onClick={onClose}>
            <X className="size-4.5" />
          </IconButton>
        )}
      </header>
      {note && <p className="mx-3 mb-2 rounded-field bg-well px-3 py-2 text-small leading-snug">{note}</p>}
      <div ref={list} className="scroll-thin relative min-h-0 flex-1 overflow-y-auto px-3 pb-2.5">
        {groups.map((group) => (
          <section key={group.title ?? ''} aria-label={group.title ?? undefined}>
            {group.title && <h3 className="px-1.5 pt-2 pb-1 font-medium text-ink-dim">{group.title}</h3>}
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-x-3 gap-y-0.5">
              {group.people.map((p) => (
                <Row key={p.id} person={p} to={to} first={searching && p === shown[0]} onShow={onShow} />
              ))}
            </ul>
          </section>
        ))}
        {shown.length === 0 && <p className="px-2 py-4 text-ink-dim">{searching ? t('Nobody called “{{name}}”', { name: query.trim() }) : t('Nobody else is here')}</p>}
        <MoreBelow key={`${view} ${groups.length}`} list={list} count={shown.length} />
      </div>
    </section>
  )
}

/** The last trip's people by how it went; `null` when that isn't shown. */
function useAnswers(people: Person[], active: boolean): { title: string | null; people: Person[] }[] | null {
  const trip = useParty((s) => (active ? s.trip : null))
  const moves = useParty((s) => (active ? s.moves : null))
  if (!trip || !moves) return null
  const went = trip.ids.map((id) => people.find((p) => p.id === id)).filter((p): p is Person => !!p)
  return ANSWERS.map(({ title, states }) => ({ title: t(title), people: went.filter((p) => states.includes(moves[p.id]?.state ?? 'asked')) }))
}

/** Says how many are further down: a scrollbar alone is easy to miss. `count`: to look again when it changes. */
function MoreBelow({ list, count }: { list: React.RefObject<HTMLDivElement | null>; count: number }) {
  const [below, setBelow] = useState(0)
  useEffect(() => {
    const el = list.current
    if (!el) return
    const look = () => {
      const end = el.getBoundingClientRect().bottom
      setBelow([...el.querySelectorAll('[data-person]')].filter((row) => {
        const box = row.getBoundingClientRect()
        return box.top + box.height * 0.6 > end
      }).length)
    }
    look()
    el.addEventListener('scroll', look, { passive: true })
    const resized = new ResizeObserver(look)
    resized.observe(el)
    return () => {
      el.removeEventListener('scroll', look)
      resized.disconnect()
    }
  }, [list, count])
  if (below === 0) return null
  return (
    <div className="pointer-events-none sticky -bottom-2.5 -mx-3 flex justify-center bg-linear-to-t from-panel from-55% to-transparent pt-5 pb-2">
      <button type="button" tabIndex={-1} className="pointer-events-auto flex min-h-7 cursor-pointer items-center gap-1.5 rounded-full bg-accent px-3 font-semibold text-accent-ink hover:bg-accent-strong" onClick={() => list.current?.scrollBy({ top: list.current.clientHeight * 0.8, behavior: 'smooth' })}>
        {t('{{count}} more below', { count: below })}
        <ChevronDown className="size-4" aria-hidden="true" />
      </button>
    </div>
  )
}
