// The row at the bottom of the map: the player and what they're on the way to, the people
// they play with and the one thing to do with each, and everyone at once. Who doesn't fit is
// in the list that unfolds from it.

import { ChevronDown, ChevronUp, Footprints, Heart, ListChecks, Undo2 } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { t } from '../../i18n'
import { teleportBack, teleportToLive } from '../../lib/actions'
import { formatDistance, type Units } from '../../lib/compass'
import { hotkeyLabel } from '../../lib/keys'
import { bottomTab } from '../../lib/mapEdges'
import { canWalk } from '../../lib/party/orders'
import { movePeople, stopTrip, togglePicked, useParty } from '../../lib/party/party'
import { isPeerOnly, personLabel, selectYou, usePeople, YOU, type Person } from '../../lib/party/people'
import { toLngLat } from '../../lib/projection'
import { useCanTeleport, useTeleportOffered } from '../../lib/teleport'
import { resolveTracked } from '../../lib/tracking'
import { mapHandle, view3dHandle } from '../../map/handle'
import { useSettings } from '../../settings/store'
import { closeList, openList, startPlacing, toggleList, useMapUi } from '../../state/mapUi'
import { selectInShownWorld, useStore } from '../../state/store'
import { pickWorld } from '../../state/useWorlds'
import { worldLabel } from '../../state/worlds'
import { Compass } from '../Compass'
import { Button, Kbd } from '../controls'
import { Popover } from '../surfaces'
import { useSecondsTo } from '../useSecondsTo'
import { dragPeople } from './dragPeople'
import { Face, FaceStack, ManyFaces } from './Face'
import { CHIP_SMALL, fitTray, FOLD, shareRoom, YOU_TIGHT, YOU_WIDE, type TrayFit } from './fitTray'
import { PeopleList, PersonButton } from './PeopleList'
import { PicksBar, TripBar } from './TripBar'
import { useDistanceTo, usePersonStatus } from './usePerson'
import { showPerson } from './showPerson'
import { useSeats } from './useSeats'

/** In the middle of the map's bottom edge, in the bar `FullMap` puts it in, and as wide as that. */
const BAR = 'map-tab pointer-events-auto relative! w-full min-w-0'

/** `room`: how wide the map is, in interface pixels. */
export function Tray({ room }: { room: number }) {
  const status = useStore((s) => s.status?.state)
  const running = status === 'connected' || status === 'connecting'
  const hasWorld = useStore((s) => !!s.snapshot?.local)
  const here = useStore(selectInShownWorld)
  if (running && hasWorld && here) return <Party room={room} />
  return (
    <div ref={bottomTab} data-area="people" data-side="bottom" className={`${BAR} z-10 flex items-center justify-center gap-5 px-5 pt-3 pb-1.5 leading-snug`}>
      {hasWorld && !here ? <OtherWorld /> : <NotPlaying />}
    </div>
  )
}

function NotPlaying() {
  const name = useStore((s) => s.game?.name ?? 'Game Maps')
  const status = useStore((s) => s.status?.state)
  return (
    <p>
      <b className="font-semibold">{status === 'connected' ? t('Load into a world to see your location') : t("{{game}} isn't running.", { game: name })}</b>{' '}
      <span className="text-ink-dim">{t('You can look around and plan. Teleport and players appear while you play.')}</span>
    </p>
  )
}

function OtherWorld() {
  const world = useStore((s) => s.worldIndex.worlds.find((w) => w.id === s.snapshot?.world?.id))
  return (
    <>
      <p>
        <b className="font-semibold">{t("This isn't the world you're playing.")}</b>
        {world && <span className="text-ink-dim"> {t('Players and teleport are in {{world}}.', { world: worldLabel(world) })}</span>}
      </p>
      {world && (
        <Button small tone="primary" className="shrink-0" onClick={() => pickWorld(world.id)}>
          {t('Show {{world}}', { world: worldLabel(world) })}
        </Button>
      )}
    </>
  )
}

function Party({ room }: { room: number }) {
  const people = usePeople()
  const offered = useTeleportOffered()
  const players = useMemo(() => people.filter((p) => p.kind === 'player'), [people])
  const companions = useMemo(() => people.filter((p) => p.kind === 'companion'), [people])
  const everyone = offered && players.filter((p) => p.way).length > 1
  const youLine = useYouLine()
  const youWidth = lineWidth(youLine)
  const fit = fitTray(room, players.length, companions.length, everyone, youWidth - YOU_BODY.tight)
  const seats = useSeats(players, fit.players)
  const list = useMapUi((s) => s.list === 'tray')
  const view = useMapUi((s) => s.view)
  const seated = seats.slice(0, fit.players)
  const more = seats.slice(fit.players)
  const chips = fit.foldCompanions ? seated : [...seated, ...companions]
  const youMore = fit.bare ? 0 : youWidth - (fit.size === 'wide' ? YOU_BODY.wide : YOU_BODY.tight) - fit.you
  const [youExtra, ...extra] = shareRoom([youMore, ...chips.map((p) => wantsMore(p, fit.size)), everyone ? bringAllWantsMore(fit) : 0], fit.spare)
  // The card's own list has the ticked people, with its place to send them to.
  const cardList = useMapUi((s) => s.list === 'card')
  return (
    <div ref={bottomTab} data-area="people" data-side="bottom" role="region" aria-label={t('Players')} className={`${BAR} z-20 px-1`}>
      {list && <PeopleList to={null} view={view} onView={(next) => openList('tray', next)} onShow={showPerson} onClose={closeList} className="w-0 min-w-full border-b border-line [&>div]:max-h-[min(480px,45vh)]" />}
      {!cardList && <PicksBar to={null} onSendTo={() => startPlacing(useParty.getState().picked)} className="w-0 min-w-full border-b border-line" />}
      <TripBar onSeeWho={fit.list ? () => openList('tray', 'answers') : undefined} className="w-0 min-w-full border-b border-line" />
      <div className="flex items-stretch justify-center pt-2">
        <YouChip fit={fit} line={youLine} extra={fit.you + youExtra} />
        {chips.map((p, i) => (
          <Chip key={p.id} person={p} size={fit.size} extra={extra[i]} />
        ))}
        {fit.foldCompanions && !fit.bare && <CompanionsFold companions={companions} open={list} />}
        {fit.list && <PeopleFold people={fit.bare ? [...more, ...companions] : more} open={list} />}
        {everyone && <BringAll players={players} list={fit.list} short={fit.short} extra={extra[chips.length]} />}
      </div>
    </div>
  )
}

// Each is as wide as `fitTray` counts. Where their texts need more after all (a larger font, a
// longer language), they're cut short rather than push the bar out of the middle.
const CHIP = 'flex min-w-0 items-center border-line py-0.5 pb-1.5 not-first:border-l'

/** How wide a chip's text is at each size (interface pixels), and in the small one. */
const BODY = { wide: 146, tight: 89, companion: 104 }
const SMALL_BODY = CHIP_SMALL - 63
/** What else is on the name's line of a wide chip: its distance. */
const BESIDE_NAME = 58
/** Longer names than this are cut short all the same: they'd take the room of whole people. */
const LONGEST_NAME = 170
/** The same for what the player tracks, which has the row's room before anyone else's name. */
const LONGEST_TARGET = 420

/** A chip's name, its other line, and what the player tracks. */
const FONTS = { name: '600 15px', line: '400 14px', target: '600 16px' }

const widths = new Map<string, number>()
let pen: CanvasRenderingContext2D | null = null

/** The interface's font, which a game's look changes. Reading it makes the page work out its
 * styles, so it's asked once for all the texts measured in one go, and again the next time. */
let family: string | null = null
function fontFamily(): string {
  if (family === null) {
    family = getComputedStyle(document.documentElement).getPropertyValue('--font-sans') || 'sans-serif'
    queueMicrotask(() => (family = null))
  }
  return family
}

/** How wide a chip's text is (interface pixels), up to `longest`. */
function textWidth(text: string, font: keyof typeof FONTS, longest = LONGEST_NAME): number {
  const css = `${FONTS[font]} ${fontFamily()}`
  let width = widths.get(css + text)
  if (width === undefined) {
    pen ??= document.createElement('canvas').getContext('2d')!
    pen.font = css
    width = Math.ceil(pen.measureText(text).width) + 2
    // Measured with the fallback font until the real one is there: not kept.
    if (document.fonts.status === 'loaded') widths.set(css + text, width)
  }
  return Math.min(longest, width)
}

/** How much room a chip of this size has for its name. */
function nameRoom(person: Person, size: TrayFit['size']): number {
  if (size === 'small') return SMALL_BODY
  if (size === 'wide') return BODY.wide - BESIDE_NAME
  return person.kind === 'companion' ? BODY.companion : BODY.tight
}

/** How much wider than its part a chip would like to be. Who can't be moved says so under their name. */
function wantsMore(person: Person, size: TrayFit['size']): number {
  const name = textWidth(personLabel(person), 'name') - nameRoom(person, size)
  const below = person.kind === 'player' && !person.way ? textWidth(t("Can't be moved"), 'line') - (size === 'wide' ? BODY.wide : nameRoom(person, size)) : 0
  return Math.max(name, below)
}

// The player --------------------------------------------------------------------------

/** What's on the player's second line: the name of what they track, and whether they can go back. */
interface YouLine {
  tracked: string | null
  back: boolean
  units: Units
}

function useYouLine(): YouLine {
  const tracked = useStore((s) => (s.tracked ? resolveTracked(s.tracked, s.snapshot).name : null))
  const canBack = useStore((s) => s.backSteps > 0)
  const offered = useTeleportOffered()
  const units = useSettings((s) => s.ui.units)
  return { tracked, back: offered && canBack, units }
}

/** How wide the player's second line is at each size (interface pixels). */
const YOU_BODY = { wide: YOU_WIDE - 84, tight: YOU_TIGHT - 72 }
/** Beside the tracked name: the dot before it, and the arrow back or a gap before the distance. */
const BEFORE_TARGET = 28
const BACK_ARROW = 38
const BEFORE_DISTANCE = 8
/** A distance with as many digits as they have, for the room the one beside the name needs. */
const LONG_DISTANCE = 8888

/** How wide the player's second line would like to be, for the whole name of what they track. */
function lineWidth({ tracked, back, units }: YouLine): number {
  if (tracked === null) return 0
  const after = back ? BACK_ARROW : BEFORE_DISTANCE + textWidth(formatDistance(LONG_DISTANCE, units), 'target')
  return BEFORE_TARGET + textWidth(tracked, 'target', LONGEST_TARGET) + after
}

/** `extra`: room the row had left for the name of what's tracked (interface pixels). */
function YouChip({ fit: { size, bare }, line: { tracked, back }, extra }: { fit: TrayFit; line: YouLine; extra: number }) {
  const you = useStore(selectYou)
  const canTeleport = useCanTeleport()
  const wide = size === 'wide'
  return (
    <div className={`${CHIP} ${wide ? 'gap-3 px-3.5' : 'gap-2.5 pr-2 pl-2.5'}`} style={bare ? undefined : { width: (wide ? YOU_WIDE : YOU_TIGHT) + extra }}>
      <FaceButton person={you} label={t('Show yourself on the map')} />
      {!bare && (
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
          <span className="flex min-h-5 items-baseline gap-2 pl-0.5 whitespace-nowrap">
            <b className="truncate text-name font-semibold" title={t('You')}>
              {t('You')}
            </b>
          </span>
          <span className="flex min-h-7 min-w-0 items-center gap-1 touch:min-h-10">
            {tracked !== null ? (
              <Target name={tracked} alone={!back} />
            ) : (
              !back && (
                <span className="truncate pl-0.5 text-ink-dim" title={t('Nothing tracked')}>
                  {t('Nothing tracked')}
                </span>
              )
            )}
            {back && <BackButton short={tracked !== null} disabled={!canTeleport} />}
          </span>
        </div>
      )}
    </div>
  )
}

function BackButton({ short, disabled }: { short: boolean; disabled: boolean }) {
  const key = useSettings((s) => s.app?.back_key ?? null)
  const label = t('Teleport back to where you were')
  return (
    <Button small className="shrink-0" disabled={disabled} title={key ? `${label} (${hotkeyLabel(key)})` : label} aria-label={label} onClick={() => void teleportBack()}>
      <Undo2 className="size-3.5" aria-hidden="true" />
      {!short && t('Go back')}
      {key && !short && <Kbd>{hotkeyLabel(key)}</Kbd>}
    </Button>
  )
}

/** What the player is on the way to. It opens how to get there, and shows it on the map. */
function Target({ name, alone }: { name: string; alone: boolean }) {
  const units = useSettings((s) => s.ui.units)
  const distance = useStore((s) => {
    const to = s.tracked && resolveTracked(s.tracked, s.snapshot).position
    const from = s.snapshot?.local?.position
    return to && from ? formatDistance(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) / (s.game?.unitsPerMeter ?? 1), units) : null
  })
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <span className="min-w-0 flex-1 [&>div]:min-w-0">
      <Popover
        open={open}
        onClose={close}
        label={name}
        className="bottom-full left-0 mb-3 w-max max-w-[360px] p-1!"
        trigger={
          <button type="button" aria-expanded={open} title={name} className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-[7px] px-1 font-semibold text-route-ink hover:bg-route-wash touch:h-10" onClick={() => setOpen(!open)}>
            <span className="ml-0.5 size-2.5 shrink-0 rounded-full bg-route ring-2 ring-panel outline-2 outline-offset-2 outline-route" aria-hidden="true" />
            <span className="truncate">{name}</span>
            {distance && alone && <span className="ml-auto shrink-0 tabular-nums">{distance}</span>}
          </button>
        }
      >
        <Compass />
        <Button tone="plain" className="w-full" onClick={() => (close(), showTracked())}>
          {t('Show on the map')}
        </Button>
      </Popover>
    </span>
  )
}

/** Brings the tracked target onto the map, with its card open where it has one. */
function showTracked() {
  const { tracked, snapshot, map, selectPin } = useStore.getState()
  const at = tracked && resolveTracked(tracked, snapshot).position
  if (!tracked || !at || !map) return
  if (tracked.kind === 'live') return showPerson(tracked.id)
  if (tracked.kind === 'pin') selectPin(tracked.id)
  if (view3dHandle.current?.show(at)) return
  mapHandle.current?.easeTo({ center: toLngLat(map.projection, at), duration: 420 })
}

// The others --------------------------------------------------------------------------

/** A face that shows its person, can be dragged onto the map, and ticks them with Ctrl. */
function FaceButton({ person, label }: { person: Person; label: string }) {
  const move = useParty((s) => s.moves[person.id])
  const picked = useParty((s) => s.picked.includes(person.id))
  const you = person.id === YOU
  const movable = you || !!person.way
  const offered = useTeleportOffered()
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-person={person.id}
      disabled={isPeerOnly(person.id)}
      className={`shrink-0 cursor-pointer touch-none rounded-full ${picked ? 'outline-3 outline-offset-2 outline-focus' : ''}`}
      onPointerDown={(e) => {
        if ((offered && movable) || canWalk(person)) dragPeople(e, person.id)
      }}
      onClick={(e) => (e.ctrlKey && !you && person.way ? togglePicked(person.id) : showPerson(person.id))}
    >
      <Face person={person} size={44} move={move} />
    </button>
  )
}

/** `extra`: room the row had left for a long name (interface pixels). */
function Chip({ person, size, extra }: { person: Person; size: TrayFit['size']; extra: number }) {
  const { move, there, status } = usePersonStatus(person, null)
  const distance = useDistanceTo(person.id)
  const offered = useTeleportOffered()
  const canTeleport = useCanTeleport()
  const label = personLabel(person)
  const wide = size === 'wide'
  const small = size === 'small'
  const body = (wide ? BODY.wide : person.kind === 'companion' ? BODY.companion : BODY.tight) + extra
  // Without anything to do for them, what's up with them takes the distance's line.
  const said = status.action || person.kind === 'companion' ? null : status.text
  return (
    <div data-person={person.id} className={`${CHIP} ${wide ? 'gap-3 px-3.5' : small ? 'gap-1.5 pr-1 pl-2' : 'gap-2.5 pr-2 pl-2.5'}`} style={small ? { width: CHIP_SMALL + extra } : undefined}>
      <FaceButton person={person} label={t('Show {{name}} on the map', { name: label })} />
      <div className={`grid min-w-0 grid-cols-1 gap-0.5 ${small ? 'flex-1' : ''}`} style={small ? undefined : { width: body }}>
        <span className="flex min-h-5 min-w-0 items-baseline gap-2 pl-0.5 whitespace-nowrap" title={label}>
          <b className="max-w-full min-w-0 shrink-0 truncate text-name font-semibold">
            <bdi>{person.name}</bdi>
            {person.nth !== null && ` ${person.nth}`}
          </b>
          {wide && <Said text={said ? distance : (status.text ?? distance)} className={`min-w-0 ${status.tone === 'bad' && !said ? 'font-semibold text-danger' : 'text-ink-dim'}`} />}
          {!wide && status.text && <span className="sr-only">{status.text}</span>}
        </span>
        <span className="flex min-h-7 min-w-0 items-center gap-1 touch:min-h-10">
          {person.kind === 'companion' ? (
            <Button small onClick={() => showPerson(person.id)}>
              {person.needsHelp && <Heart className="size-3.5 text-danger" aria-hidden="true" />}
              {t('Orders')}
            </Button>
          ) : offered && status.action ? (
            <fieldset disabled={!canTeleport} className="contents">
              <PersonButton person={person} to={null} />
            </fieldset>
          ) : (
            <Said text={wide ? said : (status.text ?? distance)} className={`pl-0.5 ${status.tone === 'bad' && wide ? 'font-semibold text-danger' : 'text-ink-dim'}`} />
          )}
          {wide && offered && status.action === 'bring' && !isPeerOnly(person.id) && (
            <Button small tone="plain" disabled={!canTeleport || there || !!move?.error} aria-label={t('Teleport to {{name}}', { name: label })} onClick={() => void teleportToLive(person.id, person.name)}>
              {t('Go to')}
            </Button>
          )}
        </span>
      </div>
    </div>
  )
}

/** A line of a chip, cut short where it has to be, and whole on hover. */
function Said({ text, className }: { text: string | null; className: string }) {
  return (
    <span className={`truncate ${className}`} title={text ?? undefined}>
      {text}
    </span>
  )
}

const FOLD_BUTTON = 'grid shrink-0 cursor-pointer justify-items-center content-center gap-1 border-l border-line pb-1.5 hover:bg-hover aria-expanded:bg-well'

/** Those who don't fit, as a few faces that unfold into the list of everyone. */
function PeopleFold({ people, open }: { people: Person[]; open: boolean }) {
  const Chevron = open ? ChevronDown : ChevronUp
  return (
    <button type="button" aria-expanded={open} title={`${t('Find a player')} (G)`} className={FOLD_BUTTON} style={{ width: FOLD }} onClick={() => toggleList('tray')}>
      {people.length > 0 ? <FaceStack people={people} /> : <ListChecks className="size-7 p-0.5" aria-hidden="true" />}
      <span className="flex items-center gap-1 leading-tight font-semibold whitespace-nowrap">
        {people.length > 0 ? t('{{count}} more', { count: people.length }) : t('Pick')}
        <Chevron className="size-4" aria-hidden="true" />
      </span>
    </button>
  )
}

function CompanionsFold({ companions, open }: { companions: Person[]; open: boolean }) {
  const help = companions.filter((c) => c.needsHelp).length
  return (
    <button type="button" aria-expanded={open} title={t('Companions')} className={FOLD_BUTTON} style={{ width: 132 }} onClick={() => toggleList('tray')}>
      <FaceStack people={companions} />
      <span className={`flex items-center gap-1 leading-tight font-semibold whitespace-nowrap ${help ? 'text-danger' : ''}`}>
        {help > 0 ? <Heart className="size-4" aria-hidden="true" /> : <Footprints className="size-4" aria-hidden="true" />}
        {help > 0 ? t('Needs help') : t('{{count}} companions', { count: companions.length })}
      </span>
    </button>
  )
}

/** How wide "Bring all" is, and how much of it is left for its name beside the faces. */
const bringAllWidth = ({ short, list }: Pick<TrayFit, 'short' | 'list'>) => (short ? FOLD : list ? 156 : 135)
const bringAllRoom = (fit: Pick<TrayFit, 'short' | 'list'>) => bringAllWidth(fit) - (fit.short ? 8 : 74)
const bringAllLabel = (list: boolean) => (list ? t('Bring all') : t('Bring everyone'))

/** How much wider "Bring all" would like to be: its name wraps between words, but not in one. */
function bringAllWantsMore(fit: TrayFit): number {
  const longest = Math.max(...bringAllLabel(fit.list).split(' ').map((word) => textWidth(word, 'name')))
  return longest - bringAllRoom(fit)
}

/** Brings everyone; while it can still be stopped, it's the button for that. `extra`: room the row had left for its name. */
function BringAll({ players, list, short, extra }: { players: Person[]; list: boolean; short: boolean; extra: number }) {
  const goesAt = useParty((s) => (s.trip && s.trip.to === null && !s.trip.back ? s.trip.goesAt : null))
  const seconds = useSecondsTo(goesAt)
  const canTeleport = useCanTeleport()
  const asked = players.filter((p) => p.way === 'ask').length
  const movable = players.filter((p) => p.way)
  const width = bringAllWidth({ short, list }) + extra
  return (
    <button
      type="button"
      disabled={!canTeleport}
      title={asked ? t('Teleports everyone to where you are. Players with Game Maps are asked first.') : t('Teleports everyone to where you are, right away')}
      className={`flex shrink-0 cursor-pointer items-center justify-center rounded-tr-card border-l border-line pb-1.5 leading-tight font-semibold hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent ${short ? 'flex-col gap-1' : 'gap-2.5 px-3'}`}
      style={{ width }}
      onClick={() => (goesAt ? stopTrip() : movePeople(players.map((p) => p.id), null))}
    >
      {goesAt ? <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-title font-bold tabular-nums text-accent-ink">{seconds}</span> : <ManyFaces people={movable} size={short ? 28 : 40} />}
      <span className="min-w-0 text-left text-name">
        {goesAt ? t('Stop') : bringAllLabel(list)}
        {!goesAt && list && !short && asked > 0 && <Said text={t('{{count}} asked first', { count: asked })} className="block text-small font-normal text-ink-dim" />}
      </span>
    </button>
  )
}
