// The row of people at the bottom of a card: one click teleports the player or someone else to
// its place, or everyone at once. Those who don't fit are in the list it unfolds into.

import { ListChecks } from 'lucide-react'
import { useMemo } from 'react'
import { t } from '../../i18n'
import { travelTo } from '../../lib/actions'
import { canWalk, goTo, walkTo } from '../../lib/party/orders'
import { movePeople, stopTrip, useParty, type Place } from '../../lib/party/party'
import { personLabel, selectYou, usePeople, YOU, type Person } from '../../lib/party/people'
import { loadedOnlyNote, PERSON_ACTIONS } from '../../lib/party/status'
import { useCanTeleport, useTeleportOffered } from '../../lib/teleport'
import { openList } from '../../state/mapUi'
import { selectInShownWorld, useStore } from '../../state/store'
import { Button, Kbd } from '../controls'
import { useSecondsTo } from '../useSecondsTo'
import { Face, FaceStack, ManyFaces } from './Face'
import { usePersonStatus } from './usePerson'
import { useSeats } from './useSeats'

/** From this many others on, the row is two lines of five. */
const MANY = 5
/** Closer than this, the player is there already (meters). */
const THERE_METERS = 10

/** Whether the player is at `to`. */
function useYouThere(to: Place): boolean {
  return useStore((s) => {
    const here = s.snapshot?.local?.position
    const at = to.destination.position
    return !!here && !!at && Math.hypot(here.x - at.x, here.y - at.y, here.z - at.z) / (s.game?.unitsPerMeter ?? 1) <= THERE_METERS
  })
}

/**
 * `title`: what it does, like "Teleport here". `except`: the person the card is about.
 * `rows`: how many lines of people it may take.
 */
export function Strip({ to, title, except, rows = 2 }: { to: Place; title: string; except?: string; rows?: 1 | 2 }) {
  const offered = useTeleportOffered()
  const playing = useStore((s) => s.status?.state === 'connected' && !!s.snapshot?.local && selectInShownWorld(s))
  // Not playing, or in another world: the row at the bottom of the map says so.
  if (!offered || !playing) return null
  return <People to={to} title={title} except={except} rows={rows} />
}

const SLOT = 'grid min-w-0 cursor-pointer content-start justify-items-center gap-0.5 rounded-field px-0.5 pt-2 pb-1.5 hover:bg-raised disabled:cursor-default disabled:hover:bg-transparent'

function People({ to, title, except, rows }: { to: Place; title: string; except?: string; rows: 1 | 2 }) {
  const everyone = usePeople()
  const gameId = useStore((s) => s.game?.id)
  const canTeleport = useCanTeleport()
  const youThere = useYouThere(to)
  const allPicked = useParty((s) => s.picked)
  const picked = useMemo(() => allPicked.filter((id) => id !== except), [allPicked, except])
  const goesAt = useParty((s) => (s.trip && s.trip.to === to.destination.name && !s.trip.back ? s.trip.goesAt : null))
  const others = useMemo(() => everyone.filter((p) => p.id !== except), [everyone, except])
  const players = others.filter((p) => p.kind === 'player')
  const movable = useMemo(() => others.filter((p) => (p.kind === 'player' ? !!p.way : canWalk(p))), [others])
  const cannot = players.filter((p) => !p.way)
  const many = movable.length >= MANY
  // You, the people, then what's left over and everyone at once.
  const room = (many ? rows * 5 : 6) - 1 - (movable.length > 1 ? 1 : 0) - (picked.length ? 1 : 0)
  const fold = movable.length > room || many
  const seats = useSeats(movable, fold ? room - 1 : room)
  const seated = seats.slice(0, fold ? room - 1 : room)
  const now = movable.filter((p) => p.kind === 'player' && p.way !== 'ask').length
  const asked = movable.filter((p) => p.way === 'ask').length
  const note = cannot.length > 0 && (cannot.length < 4 ? t("{{names}} can't be moved right now.", { names: cannot.map(personLabel).join(', ') }) : t("{{count}} can't be moved right now.", { count: cannot.length }))
  const loaded = loadedOnlyNote(gameId, players)

  if (movable.length === 0)
    return (
      <section className="shrink-0 rounded-b-card bg-well px-3 pt-3 pb-3">
        <fieldset disabled={!canTeleport} className="contents">
          <Button tone="primary" data-slot="you" className="w-full" disabled={youThere} onClick={() => void travelTo(to.destination)}>
            {youThere ? t("You're here") : title}
            {!youThere && <Kbd solid>T</Kbd>}
          </Button>
        </fieldset>
        {note && <p className="mt-2 px-1 text-ink-dim">{note}</p>}
      </section>
    )

  return (
    <section aria-label={title} className="shrink-0 rounded-b-card bg-well px-2.5 pt-2.5 pb-2.5">
      <h3 className="flex flex-wrap justify-between gap-x-3 px-1.5 pb-1 font-semibold">
        {title}
        {many && <span className="font-normal text-ink-dim">{asked ? t('{{now}} right away, {{asked}} asked first', { now, asked }) : t('{{count}} right away', { count: now })}</span>}
      </h3>
      <fieldset disabled={!canTeleport} className={many ? 'grid grid-cols-5' : 'flex justify-center [&>*]:max-w-20 [&>*]:flex-1'}>
        <YouSlot to={to} there={youThere} />
        {seated.map((p, i) => (
          <PersonSlot key={p.id} person={p} to={to} n={i + 1} />
        ))}
        {picked.length > 0 && (
          <button type="button" className={SLOT} onClick={() => movePeople(picked, to)} aria-label={t('Send {{count}} here', { count: picked.length })}>
            <ManyFaces people={everyone.filter((p) => picked.includes(p.id))} size={44} />
            <b className="mt-1 max-w-full truncate font-semibold">{t('{{count}} picked', { count: picked.length })}</b>
            <span className="min-h-4.5 text-small text-ink-dim">{t('Send')}</span>
          </button>
        )}
        {fold && (
          <button type="button" className={SLOT} onClick={() => openList('card')} aria-label={movable.length > seated.length ? t('{{count}} more', { count: movable.length - seated.length }) : t('Pick several people')}>
            <span className="grid h-11 place-items-center">{movable.length > seated.length ? <FaceStack people={seats.slice(seated.length)} size={30} /> : <ListChecks className="size-7" aria-hidden="true" />}</span>
            <b className="mt-1 max-w-full truncate font-semibold">{movable.length > seated.length ? t('{{count}} more', { count: movable.length - seated.length }) : t('Pick')}</b>
            <span className="min-h-4.5 text-small text-ink-dim">{t('See all')}</span>
          </button>
        )}
        {movable.length > 1 &&
          (goesAt ? (
            <StopSlot goesAt={goesAt} />
          ) : (
            <button
              type="button"
              data-slot="everyone"
              className={SLOT}
              title={asked ? t('Players with Game Maps are asked first.') : undefined}
              onClick={() => goTo([...movable.map((p) => p.id), ...(youThere ? [] : [YOU])], to)}
            >
              <ManyFaces people={movable} size={44} />
              <b className="mt-1 max-w-full truncate font-semibold">{t('Everyone')}</b>
              <span className="min-h-4.5 text-small text-ink-dim">{t('{{count}} people', { count: movable.length + (youThere ? 0 : 1) })}</span>
            </button>
          ))}
      </fieldset>
      {(note || loaded) && <p className="mx-1.5 mt-1.5 border-t border-line pt-2 leading-snug text-ink-dim">{[note, loaded].filter(Boolean).join(' ')}</p>}
    </section>
  )
}

function YouSlot({ to, there }: { to: Place; there: boolean }) {
  const you = useStore(selectYou)
  return (
    <button type="button" data-slot="you" className={SLOT} disabled={there} aria-label={there ? t("You're here") : t('Teleport yourself here')} onClick={() => void travelTo(to.destination)}>
      <Face person={you} size={44} there={there} />
      <b className="mt-1 max-w-full truncate font-semibold">{t('You')}</b>
      <span className="min-h-4.5 text-small text-ink-dim">{there ? t("You're here") : <Kbd>T</Kbd>}</span>
    </button>
  )
}

function PersonSlot({ person, to, n }: { person: Person; to: Place; n: number }) {
  const { move, there, status } = usePersonStatus(person, to)
  const label = personLabel(person)
  const walks = person.kind === 'companion'
  const action = status.action && PERSON_ACTIONS[status.action]
  const off = walks ? there : !action || status.off
  const hint = walks ? (there ? status.text : t('Walks there')) : (status.text ?? (person.way === 'ask' ? t('Asked first') : n <= 9 ? <Kbd>{n}</Kbd> : null))
  return (
    <button
      type="button"
      data-slot={n}
      data-person={person.id}
      className={SLOT}
      disabled={off}
      title={label}
      aria-label={walks ? t('Send {{name}} here', { name: label }) : action ? t(action.name, { name: label }) : label}
      onClick={() => (walks ? walkTo(person, to) : action?.run(person.id, to))}
    >
      <Face person={person} size={44} move={move} there={there} />
      <b className="mt-1 max-w-full truncate font-semibold">
        <bdi>{person.name}</bdi>
        {person.nth !== null && ` ${person.nth}`}
      </b>
      <span className={`min-h-4.5 max-w-full truncate text-small ${status.tone === 'bad' ? 'font-semibold text-danger' : 'text-ink-dim'}`}>{hint}</span>
    </button>
  )
}

function StopSlot({ goesAt }: { goesAt: number }) {
  const seconds = useSecondsTo(goesAt)
  return (
    <button type="button" data-slot="everyone" className={SLOT} onClick={stopTrip} aria-label={t('Stop, nobody has moved yet')}>
      <span className="grid size-11 place-items-center rounded-full bg-accent text-title font-bold tabular-nums text-accent-ink">{seconds}</span>
      <b className="mt-1 font-semibold">{t('Stop')}</b>
      <span className="min-h-4.5" />
    </button>
  )
}
