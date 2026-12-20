// A pin's card: its picture, what it is and how far, what's inside a building, what the add-ons
// that are on say about it, the things done most with a pin, the player's own note, and who to
// teleport there.

import { AddonPinSections } from '../../addons/PinSections'
import { ArrowRight, Check, LocateFixed, Navigation, NotebookPen, Pencil, Send, Timer, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '../../i18n'
import { pinName } from '../../i18n/pins'
import { findPin, flyToPin } from '../../lib/actions'
import { areaAt, areaTrail, hasInteriors, linkedArea } from '../../lib/areas'
import { formatDistance } from '../../lib/compass'
import { depthText } from '../../lib/depth'
import { useControllerFocus } from '../../lib/focusNav'
import { LAYER_LABELS, type Pin } from '../../lib/game'
import { foundSet } from '../../lib/lookup'
import { pinPlace } from '../../lib/party/party'
import { toLngLat } from '../../lib/projection'
import { readyPeers, shareTrack, targetOfPin, useSyncStore } from '../../lib/sync/sync'
import { formatRemaining } from '../../lib/timers'
import { linkedPortals } from '../../lib/worldExtras'
import { useGameSetting, useSettings } from '../../settings/store'
import { useMapUi } from '../../state/mapUi'
import { useStore } from '../../state/store'
import { CategoryIcon } from '../CategoryIcon'
import { Button, ConfirmButton, IconButton, Toggle } from '../controls'
import { Strip } from '../people/Strip'
import { PinPreview } from '../PinPreview'
import { PlaceDetails } from '../PlaceDetails'
import { CardList } from './CardList'
import { InsideList } from './InsideList'
import { CardBody, CardHead, Coordinates, PingTile, Tile, Tiles } from './parts'
import { useDistance, usePings } from './hooks'
import type { Anchor } from './placeCard'
import { PinText } from './PinText'
import { PlacedCard } from './PlacedCard'

/** Countdowns offered on a pin, in minutes. */
const TIMER_MINUTES = [5, 15, 30, 60]

export function PinCard({ id, onEdit }: { id: string; onEdit: (pin: Pin) => void }) {
  const game = useStore((s) => s.game)
  const map = useStore((s) => s.map)
  // Again when custom pins change (edits, deletes), not on other changes.
  useStore((s) => s.user.customPins)
  const pin = findPin(id)
  const listing = useMapUi((s) => s.list === 'card')
  const anchor = useMemo<Anchor | null>(() => {
    const projection = map?.projection
    return pin && projection ? (ml) => ml.project(toLngLat(projection, pin.position)) : null
  }, [pin, map])
  if (!pin || !game || !map) return null
  const place = pinPlace(pin)
  const head = <PinHead pin={pin} />
  return (
    <PlacedCard anchor={anchor} label={pinName(pin)} wide={listing}>
      {listing ? (
        <>
          {head}
          <CardList to={place} />
        </>
      ) : (
        <PinBody key={pin.id} pin={pin} head={head} onEdit={onEdit} />
      )}
      {!listing && <Strip to={place} title={t('Teleport here')} />}
    </PlacedCard>
  )
}

function PinHead({ pin }: { pin: Pin }) {
  const game = useStore((s) => s.game)!
  const map = useStore((s) => s.map)!
  const units = useSettings((s) => s.ui.units)
  const distance = useDistance(pin.position)
  const category = game.categories.find((c) => c.id === pin.category)
  // A pin dropped on the map has no height of its own.
  const depth = pin.snapToGround ? null : depthText(game, map.projection, pin.position, units)
  const place = (map.areas?.length ?? 0) > 1 ? areaTrail(map.areas, areaAt(map.areas, map.projection, pin.position)) : []
  const sub = [
    pin.sharedBy ? t('Shared by {{name}}', { name: pin.sharedBy }) : t(category?.name ?? pin.category),
    place.length ? place.map((a) => t(a.name)).join(' › ') : null,
    pin.layer && pin.layer !== 'surface' ? t(LAYER_LABELS[pin.layer]) : null,
    depth,
    distance && t('{{distance}} away', { distance }),
  ]
  return (
    <CardHead icon={<CategoryIcon gameId={game.id} category={category} icon={pin.icon} color={pin.color} size={36} />} title={pinName(pin)} sub={<span className="tabular-nums">{sub.filter(Boolean).join(' · ')}</span>} onClose={() => useStore.getState().selectPin(null)}>
      <IconButton label={t('Locate on map')} className="-mr-1 self-start" onClick={() => flyToPin(pin)}>
        <LocateFixed className="size-4" />
      </IconButton>
    </CardHead>
  )
}

function PinBody({ pin, head, onEdit }: { pin: Pin; head: React.ReactNode; onEdit: (pin: Pin) => void }) {
  const game = useStore((s) => s.game)!
  const found = useStore((s) => foundSet(s.user.found).has(pin.id))
  const tracked = useStore((s) => s.tracked?.kind === 'pin' && s.tracked.id === pin.id)
  const live = useStore((s) => s.snapshot?.local != null)
  const gamePins = useStore((s) => s.gamePins)
  const together = useSyncStore((s) => readyPeers(s).length > 0)
  const pings = usePings()
  const hasNote = useStore((s) => !!s.user.notes[pin.id] || s.user.timers[pin.id] != null)
  const [noting, setNoting] = useState(false)
  const { toggleFound, setTracked, deleteCustomPin } = useStore.getState()
  const category = game.categories.find((c) => c.id === pin.category)
  const portals = useMemo(() => (category?.linksByName ? linkedPortals(pin, gamePins) : null), [pin, category?.linksByName, gamePins])
  const hasPlans = useStore((s) => hasInteriors(s.map?.areas))
  const body = useRef<HTMLDivElement>(null)
  useControllerFocus(body, pin.id)
  return (
    <>
      <PinPreview gameId={game.id} pin={pin} />
      {head}
      <div ref={body} className="contents">
        <CardBody>
          {(pin.description || pin.sharedBy) && <PinText pin={pin} gameId={game.id} />}
          {category?.note && !pin.custom && <p className="leading-relaxed text-ink-dim">{t(category.note)}</p>}
          {pin.link && <LinkTo pin={pin} />}
          {portals && <PortalLink pin={pin} others={portals} />}
          {hasPlans && <InsideList pin={pin} />}
          <AddonPinSections pin={pin} />
          <Tiles>
            <Tile icon={Navigation} label={tracked ? t('Tracking') : t('Track')} on={tracked} tone="route" onClick={() => setTracked(tracked ? null : { kind: 'pin', id: pin.id })} />
            {!pin.custom && <Tile icon={Check} label={t('Found')} on={found} tone="done" onClick={() => toggleFound(pin.id)} />}
            {pings && live && <PingTile at={() => pin.position} layer={pin.layer ?? 'surface'} />}
            {together && (
              <Tile
                icon={Send}
                label={t('Share')}
                title={t('Ask the other players to track this too')}
                onClick={() => {
                  const target = targetOfPin(pin.id)
                  if (target) shareTrack(target)
                }}
              />
            )}
            <Tile icon={NotebookPen} label={t('Note')} aria-expanded={noting} on={noting} onClick={() => setNoting(!noting)} />
            {pin.custom && <Tile icon={Pencil} label={t('Edit')} onClick={() => onEdit(pin)} />}
          </Tiles>
          {noting ? <PinNote pinId={pin.id} /> : hasNote && <NoteSummary pinId={pin.id} onOpen={() => setNoting(true)} />}
          {category?.placeInfo && live && <PlaceDetails key={`place:${pin.id}`} position={pin.position} />}
          {pin.resourceRow && <SurveyPreference gameId={game.id} />}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Coordinates position={pin.position} height={!pin.snapToGround} />
            {pin.custom && (
              <ConfirmButton key={pin.id} confirm={t('Delete for good?')} onConfirm={() => deleteCustomPin(pin.id)}>
                <Trash2 className="size-3.5" /> {t('Delete')}
              </ConfirmButton>
            )}
          </div>
        </CardBody>
      </div>
    </>
  )
}

/** The note and countdown, closed: what they say, to open them again. */
function NoteSummary({ pinId, onOpen }: { pinId: string; onOpen: () => void }) {
  const note = useStore((s) => s.user.notes[pinId] ?? '')
  const endsAt = useStore((s) => s.user.timers[pinId] ?? null)
  const now = useNow(endsAt !== null)
  return (
    <button type="button" className="grid cursor-pointer gap-1 rounded-field bg-well px-3 py-2 text-left hover:bg-well-strong" onClick={onOpen}>
      {note && <span className="line-clamp-3 whitespace-pre-wrap">{note}</span>}
      {endsAt !== null && (
        <span className="flex items-center gap-1.5 text-ink-dim tabular-nums">
          <Timer className="size-3.5" aria-hidden="true" /> {formatRemaining(endsAt - now)}
        </span>
      )}
    </button>
  )
}

function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [running])
  return now
}

/** The player's own note and countdown on a pin (any pin, not just their own). */
function PinNote({ pinId }: { pinId: string }) {
  const note = useStore((s) => s.user.notes[pinId] ?? '')
  const endsAt = useStore((s) => s.user.timers[pinId] ?? null)
  const { setPinTimer } = useStore.getState()
  const [draft, setDraft] = useState<string | null>(null)
  // Typed here and not saved yet. Only that is ever saved from here: another window may be
  // editing the note too, and this card closing mustn't put its older text back.
  const unsaved = useRef<string | null>(null)
  const now = useNow(endsAt !== null)

  const save = useCallback(() => {
    const typed = unsaved.current?.trim()
    unsaved.current = null
    const s = useStore.getState()
    if (typed !== undefined && typed !== (s.user.notes[pinId] ?? '')) s.setPinNote(pinId, typed)
  }, [pinId])

  useEffect(() => {
    if (draft === null) return
    const timer = setTimeout(save, 400)
    return () => clearTimeout(timer)
  }, [draft, save])

  useEffect(() => save, [save])

  // Changed elsewhere since it was typed here: show what it says now.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        const now = s.user.notes[pinId]
        if (now !== prev.user.notes[pinId] && unsaved.current === null) setDraft((d) => (d?.trim() === (now ?? '') ? d : null))
      }),
    [pinId],
  )

  return (
    <div className="grid gap-2">
      <textarea
        rows={2}
        autoFocus
        value={draft ?? note}
        placeholder={t('Add a note…')}
        aria-label={t('Your note on this pin')}
        onChange={(e) => {
          unsaved.current = e.target.value
          setDraft(e.target.value)
        }}
        onBlur={save}
        onKeyDown={(e) => e.key !== 'Escape' && e.stopPropagation()}
        className="w-full resize-none rounded-field bg-raised px-3 py-2 inset-ring-[1.5px] inset-ring-line-strong outline-none placeholder:text-ink-dim focus:inset-ring-[2.5px] focus:inset-ring-focus"
      />
      <div className="flex flex-wrap items-center gap-1.5 text-ink-dim">
        <Timer className="size-4" aria-hidden="true" />
        {endsAt !== null ? (
          <>
            <span className="text-ink tabular-nums">{formatRemaining(endsAt - now)}</span>
            <Button small tone="plain" onClick={() => setPinTimer(pinId, null)}>
              {t('Stop')}
            </Button>
          </>
        ) : (
          <>
            <span className="mr-auto">{t('Remind me in')}</span>
            {TIMER_MINUTES.map((m) => (
              <Button key={m} small className="tabular-nums" title={t('Remind me in {{minutes}} minutes', { minutes: m })} onClick={() => setPinTimer(pinId, Date.now() + m * 60_000)}>
                {t('{{minutes}}m', { minutes: m })}
              </Button>
            ))}
          </>
        )}
      </div>
    </div>
  )
}

/** Where a door or an exit leads (`Pin.link`): the other end, flown to and opened. */
function LinkTo({ pin }: { pin: Pin }) {
  const map = useStore((s) => s.map)
  // Again when the pins change: the other end may come with them.
  useStore((s) => s.gamePins)
  const to = pin.link ? findPin(pin.link) : undefined
  if (!to || !map) return null
  const area = linkedArea(map.areas, map.projection, pin, to)
  return (
    <button
      type="button"
      className="flex max-w-full cursor-pointer items-center gap-1.5 text-left font-semibold underline-offset-2 hover:underline"
      onClick={() => {
        useStore.getState().selectPin(to.id)
        flyToPin(to)
      }}
    >
      <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
      {t('Leads to {{place}}', { place: area ? t(area.name) : pinName(to) })}
    </button>
  )
}

/** Where a portal leads, as far as the portals seen so far can tell. */
function PortalLink({ pin, others }: { pin: Pin; others: Pin[] }) {
  const units = useSettings((s) => s.ui.units)
  const game = useStore((s) => s.game)
  const map = useStore((s) => s.map)
  if (others.length === 0) return <p className="text-ink-dim">{t('No other portal named this has been seen yet.')}</p>
  if (others.length > 1) return <p className="text-ink-dim">{t('{{count}} other portals share this name, so it could link to any of them.', { count: others.length })}</p>
  const distance = game && map ? Math.hypot(pin.position[map.projection.east] - others[0].position[map.projection.east], pin.position[map.projection.north] - others[0].position[map.projection.north]) / game.unitsPerMeter : null
  return (
    <button
      type="button"
      className="flex w-max cursor-pointer items-center gap-1.5 text-left font-semibold underline-offset-2 hover:underline"
      onClick={() => {
        useStore.getState().selectPin(others[0].id)
        flyToPin(others[0])
      }}
    >
      {distance !== null ? t('Linked to the portal {{distance}} away', { distance: formatDistance(distance, units) }) : t('Linked to the portal with this name')}
    </button>
  )
}

/** The preference applies to the next resource too. It never promises a locked survey is active. */
function SurveyPreference({ gameId }: { gameId: string }) {
  const supported = useStore((s) => s.status?.state === 'connected' && s.status.game_id === gameId && s.status.capabilities?.resource_survey)
  const enabled = useGameSetting(gameId, 'gameMap')
  const checked = useGameSetting(gameId, 'surveyTracked')
  if (!supported || !enabled) return null
  return (
    <Toggle
      label={t('Track resources in PEEP.R')}
      hint={t('Uses one free survey slot while you track a resource. Your own selections stay in place.')}
      checked={checked}
      onChange={(surveyTracked) => useSettings.getState().setGameSettings(gameId, { surveyTracked })}
    />
  )
}
