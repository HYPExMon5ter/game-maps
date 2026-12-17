// What's above the people: those ticked and where they can go, and how the last trip went.

import { Check, Clock, MapPin, Minus, Undo2, X } from 'lucide-react'
import { t } from '../../i18n'
import { askAgain, closeTrip, movePeople, sendTripBack, setPicked, stopTrip, tally, tripLeftovers, useParty, WAIT_MS, type Place } from '../../lib/party/party'
import { personLabel, usePeople } from '../../lib/party/people'
import { Button, IconButton } from '../controls'
import { useSecondsTo } from '../useSecondsTo'
import { ManyFaces } from './Face'

const BAR = 'flex flex-wrap items-center gap-x-2.5 gap-y-2 px-4 py-2.5'

/**
 * The people ticked to go together; nothing while nobody is. They stay ticked until they go
 * somewhere, so a place can be looked for first: `onSendTo` starts that, where there's no
 * place yet.
 */
export function PicksBar({ to, onSendTo, className = '' }: { to: Place | null; onSendTo?: () => void; className?: string }) {
  const everyone = usePeople()
  const picked = useParty((s) => s.picked)
  const people = everyone.filter((p) => picked.includes(p.id))
  if (people.length === 0) return null
  const count = people.length
  return (
    <div role="group" aria-label={t('Picked players')} className={`${BAR} ${className}`}>
      <ManyFaces people={people} size={36} />
      <div className="min-w-0 flex-[1_1_140px] leading-tight">
        <b className="block text-name font-semibold">{t('{{count}} picked', { count })}</b>
        <span className="block truncate text-ink-dim">{people.map(personLabel).join(', ')}</span>
      </div>
      <Button tone="plain" onClick={() => setPicked([])}>
        {t('Pick nobody')}
      </Button>
      {onSendTo && !to && (
        <Button onClick={onSendTo}>
          <MapPin className="size-4" aria-hidden="true" /> {t('Send to…')}
        </Button>
      )}
      <Button tone="primary" onClick={() => movePeople(picked, to)}>
        {to ? t('Send {{count}} here', { count }) : t('Bring {{count}}', { count })}
      </Button>
    </div>
  )
}

/**
 * How a trip of several is going: a moment to stop it when it's many, then the answers
 * counted. `onSeeWho` opens the list on the answers. Nothing for one person: their face says it.
 */
export function TripBar({ onSeeWho, className = '' }: { onSeeWho?: () => void; className?: string }) {
  const trip = useParty((s) => s.trip)
  const moves = useParty((s) => s.moves)
  const seconds = useSecondsTo(trip?.goesAt ?? null)
  if (!trip || trip.ids.length < 2) return null
  if (trip.goesAt) {
    const count = trip.ids.length
    return (
      <div role="status" className={`${BAR} ${className}`}>
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-title font-bold tabular-nums text-accent-ink">{Math.min(seconds, WAIT_MS / 1000)}</span>
        <b className="min-w-0 flex-[1_1_180px] text-name font-semibold">
          {trip.back ? t('Sending {{count}} players back', { count }) : trip.to === null ? t('Bringing {{count}} players to you', { count }) : t('Sending {{count}} players to {{target}}', { count, target: trip.to })}
        </b>
        <Button data-first onClick={stopTrip}>
          {t('Stop')}
        </Button>
      </div>
    )
  }
  const n = tally({ trip, moves })
  const again = tripLeftovers({ trip, moves }).length
  return (
    <div role="status" className={`${BAR} ${className}`}>
      <div className="flex flex-[1_1_220px] flex-wrap items-center gap-x-5 gap-y-1 text-name">
        {n.arrived > 0 && <Count icon={Check} text={trip.back ? t('{{count}} back', { count: n.arrived }) : trip.to === null ? t('{{count}} with you', { count: n.arrived }) : t('{{count}} arrived', { count: n.arrived })} />}
        {n.waiting > 0 && <Count icon={Clock} text={t('{{count}} waiting', { count: n.waiting })} />}
        {n.declined > 0 && <Count bad icon={X} text={t('{{count}} said no', { count: n.declined })} />}
        {n.missed > 0 && <Count bad icon={Minus} text={t('{{count}} no answer', { count: n.missed })} />}
        {n.failed > 0 && <Count bad icon={X} text={t("{{count}} didn't work", { count: n.failed })} />}
        {n.left > 0 && <Count icon={Minus} text={t('{{count}} left', { count: n.left })} />}
      </div>
      {again > 0 && n.waiting === 0 && <Button onClick={() => askAgain()}>{t('Ask {{count}} again', { count: again })}</Button>}
      {onSeeWho && <Button onClick={onSeeWho}>{t('See who')}</Button>}
      {!trip.back && n.arrived + n.waiting > 0 && (
        <Button onClick={sendTripBack}>
          <Undo2 className="size-4" aria-hidden="true" /> {t('Send all back')}
        </Button>
      )}
      <IconButton label={t('Close')} onClick={closeTrip}>
        <X className="size-4.5" />
      </IconButton>
    </div>
  )
}

function Count({ icon: Icon, text, bad }: { icon: typeof Check; text: string; bad?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 font-semibold whitespace-nowrap ${bad ? 'text-danger' : ''}`}>
      <Icon className="size-4" strokeWidth={2.6} aria-hidden="true" />
      {text}
    </span>
  )
}
