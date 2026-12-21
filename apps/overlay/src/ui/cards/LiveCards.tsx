// Cards for what moves on the map: the player, the others, companions, the game's own live
// markers, and several people standing together.

import { ArrowDownToDot, Crosshair, LocateFixed, MapPin, MapPinPlus, Maximize2, Navigation, Undo2 } from 'lucide-react'
import { useMemo, useRef, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { t } from '../../i18n'
import { customPinAtPlayer, teleportBack } from '../../lib/actions'
import { companionState, companionStatus } from '../../lib/companions'
import { useControllerFocus } from '../../lib/focusNav'
import type { Pin } from '../../lib/game'
import { markerLook } from '../../lib/markers'
import { findMover, MOVER_KIND_LABELS } from '../../lib/movers'
import { canWalk } from '../../lib/party/orders'
import { isOpen, movePeople, personPlace, sendBack, useParty } from '../../lib/party/party'
import { personLabel, selectYou, usePeople, YOU, type Person } from '../../lib/party/people'
import { toLngLat } from '../../lib/projection'
import { selectViewLayer, useStore } from '../../state/store'
import { useSyncStore } from '../../lib/sync/sync'
import { peerOf } from '../../lib/together'
import { useCanTeleport, useTeleportOffered } from '../../lib/teleport'
import { useSettings } from '../../settings/store'
import { startPlacing, useMapUi } from '../../state/mapUi'
import { mapHandle } from '../../map/handle'
import { frame } from '../../map/frame'
import { CategoryIcon } from '../CategoryIcon'
import { CompanionPanel } from '../CompanionPanel'
import { Button, Toggle } from '../controls'
import { Face, ManyFaces } from '../people/Face'
import { Strip } from '../people/Strip'
import { useDistanceTo, usePersonStatus } from '../people/usePerson'
import { setKept } from '../people/useSeats'
import { TrustSwitch } from '../TrustSwitch'
import { CardList } from './CardList'
import { CardBody, CardHead, Coordinates, PingTile, Tile, Tiles } from './parts'
import { usePings } from './hooks'
import { faceAnchor, type Anchor } from './placeCard'
import { PlacedCard } from './PlacedCard'

const close = () => useStore.getState().clearSelection()

/** Where someone or something live is now. */
const positionOf = (id: string) => (id === YOU ? useStore.getState().snapshot?.local?.position : findMover(useStore.getState().snapshot, id)?.position)

function Focused({ id, children }: { id: unknown; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useControllerFocus(ref, id)
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  )
}

/** The card of someone or something live: the player, another one, a companion or a marker. */
export function LiveCard({ id, onEdit }: { id: string; onEdit: (pin: Pin) => void }) {
  const people = usePeople()
  const kind = useStore((s) => (id === YOU ? 'you' : findMover(s.snapshot, id)?.kind))
  const person = people.find((p) => p.id === id)
  if (kind === 'you') return <YouCard onEdit={onEdit} />
  if (person?.kind === 'player') return <PersonCard person={person} />
  if (person?.kind === 'companion') return <CompanionCard person={person} />
  if (kind === 'marker') return <MarkerCard id={id} />
  // Gone from the game (left, despawned, or out of range): the card stays until it's closed.
  return (
    <PlacedCard anchor={null} label={t('No longer on the map.')}>
      <CardHead title={t('No longer on the map.')} onClose={close} />
      <div className="pb-3" />
    </PlacedCard>
  )
}

const tenths = (value: number) => Math.round(value * 10) / 10

/** On its own, since it changes with every step and nothing else in the card does; and only
 * with what's shown of it, as a player standing still sways. */
function YourCoordinates() {
  const at = useStore(
    useShallow((s) => {
      const p = s.snapshot?.local?.position
      return p ? { x: tenths(p.x), y: tenths(p.y), z: tenths(p.z) } : null
    }),
  )
  return at && <Coordinates position={at} />
}

function YouCard({ onEdit }: { onEdit: (pin: Pin) => void }) {
  const you = useStore(selectYou)
  const layer = useStore(selectViewLayer)
  const follow = useStore((s) => s.followPlayer)
  const canBack = useStore((s) => s.backSteps > 0)
  const offered = useTeleportOffered()
  const canTeleport = useCanTeleport()
  const pings = usePings()
  const anchor = useMemo(() => faceAnchor(YOU), [])
  const key = useSettings((s) => s.app?.back_key ?? null)
  return (
    <PlacedCard anchor={anchor} onPeople label={t('You')}>
      <CardHead icon={<Face person={you} size={44} />} title={t('You')} sub={you.name !== t('You') ? you.name : undefined} onClose={close} />
      <Focused id={YOU}>
        <CardBody>
          <Tiles>
            {offered && <Tile icon={Undo2} label={t('Go back')} title={key ? `${t('Teleport back to where you were')} (${key})` : t('Teleport back to where you were')} disabled={!canBack || !canTeleport} onClick={() => void teleportBack()} />}
            <Tile icon={follow ? Crosshair : LocateFixed} label={follow ? t('Following') : t('Keep centred')} on={follow} onClick={() => useStore.getState().setFollowPlayer(!follow)} />
            <Tile
              icon={MapPinPlus}
              label={t('Pin this spot')}
              onClick={() => {
                const pin = customPinAtPlayer()
                if (pin) onEdit(pin)
              }}
            />
            {pings && <PingTile at={() => positionOf(YOU)} layer={layer} />}
          </Tiles>
          <YourCoordinates />
        </CardBody>
      </Focused>
    </PlacedCard>
  )
}

function PersonCard({ person }: { person: Person }) {
  const listing = useMapUi((s) => s.list === 'card')
  const anchor = useMemo(() => faceAnchor(person.id), [person.id])
  const label = personLabel(person)
  const to = personPlace(person.id)
  return (
    <PlacedCard anchor={anchor} onPeople label={label} wide={listing}>
      <PersonHead person={person} />
      {listing ? (
        <CardList to={to} except={person.id} />
      ) : (
        <>
          <Focused id={person.id}>
            <PersonBody person={person} />
          </Focused>
          {to && <Strip to={to} title={t('Teleport to {{name}}', { name: label })} except={person.id} rows={1} />}
        </>
      )}
    </PlacedCard>
  )
}

function PersonHead({ person }: { person: Person }) {
  const { move, there, status } = usePersonStatus(person, null)
  const distance = useDistanceTo(person.id)
  const sub = status.text ?? (distance && t('{{distance}} away', { distance }))
  return (
    <CardHead
      icon={<Face person={person} size={44} move={move} there={there} />}
      title={
        <>
          <bdi>{person.name}</bdi>
          {person.nth !== null && ` ${person.nth}`}
        </>
      }
      sub={sub && <span className={status.tone === 'bad' ? 'font-semibold text-danger' : ''}>{sub}</span>}
      onClose={close}
    />
  )
}

/** How someone can be moved, said once on their card. */
function howTheyMove(person: Person): string {
  const name = personLabel(person)
  if (person.way === 'ask') return t('Uses Game Maps, so {{name}} is asked first.', { name })
  if (person.way) return t('Plays without Game Maps, so {{name}} is moved right away.', { name })
  return t("{{name}} can't be moved in this game right now. You can still go to {{name}}.", { name })
}

function PersonBody({ person }: { person: Person }) {
  const { move, there } = usePersonStatus(person, null)
  const tracked = useStore((s) => s.tracked?.kind === 'live' && s.tracked.id === person.id)
  const followed = useStore((s) => s.followId === person.id)
  const canReturn = useParty((s) => person.id in s.origins)
  const kept = useSettings((s) => s.ui.keptPlayers.includes(person.name))
  const peer = useSyncStore((s) => peerOf(person, Object.values(s.peers)))
  const offered = useTeleportOffered()
  const canTeleport = useCanTeleport()
  const count = usePeople().length
  const busy = isOpen(move)
  const label = personLabel(person)
  const { setTracked, setFollow } = useStore.getState()
  return (
    <CardBody>
      <Tiles>
        {offered && person.way && (
          <>
            <Tile icon={ArrowDownToDot} main label={t('Bring to me')} aria-label={t('Bring {{name}} to me', { name: label })} disabled={!canTeleport || there || busy} onClick={() => movePeople([person.id], null)} />
            <Tile icon={MapPin} label={t('Send to…')} aria-label={t('Send {{name}} to a place', { name: label })} disabled={!canTeleport} onClick={() => startPlacing([person.id])} />
          </>
        )}
        <Tile icon={Navigation} label={tracked ? t('Tracking') : t('Track')} on={tracked} tone="route" onClick={() => setTracked(tracked ? null : { kind: 'live', id: person.id })} />
        <Tile icon={Crosshair} label={followed ? t('Following') : t('Follow')} on={followed} title={t('Follow: keep the map centered on them')} onClick={() => setFollow(followed ? null : person.id)} />
      </Tiles>
      {offered && canReturn && !busy && (
        <Button disabled={!canTeleport} onClick={() => sendBack([person.id])}>
          <Undo2 className="size-4" aria-hidden="true" /> {t('Send back to where they were')}
        </Button>
      )}
      {offered && <p className="leading-snug text-ink-dim">{peer && !peer.ready ? t('{{name}} needs to update Game Maps.', { name: label }) : howTheyMove(person)}</p>}
      {peer?.ready && <TrustSwitch peer={peer} />}
      {/* Only worth deciding when the row hasn't room for everybody. */}
      {count > 4 && <Toggle label={t('Keep in the bottom row')} checked={kept} onChange={(keep) => setKept(person.name, keep)} />}
    </CardBody>
  )
}

function CompanionCard({ person }: { person: Person }) {
  const anchor = useMemo(() => faceAnchor(person.id), [person.id])
  const state = useStore((s) => {
    const status = companionStatus(s.snapshot, person.name)
    return status ? companionState(status) : null
  })
  const tracked = useStore((s) => s.tracked?.kind === 'live' && s.tracked.id === person.id)
  const followed = useStore((s) => s.followId === person.id)
  const layer = useStore(selectViewLayer)
  const pings = usePings()
  const label = personLabel(person)
  const to = personPlace(person.id)
  const { setTracked, setFollow } = useStore.getState()
  return (
    <PlacedCard anchor={anchor} onPeople label={label}>
      <CardHead icon={<Face person={person} size={44} />} title={label} sub={state} onClose={close} />
      <Focused id={person.id}>
        <CardBody>
          <Tiles>
            {canWalk(person) && <Tile icon={MapPin} label={t('Send to…')} aria-label={t('Send {{name}} to a place', { name: label })} onClick={() => startPlacing([person.id])} />}
            <Tile icon={Navigation} label={tracked ? t('Tracking') : t('Track')} on={tracked} tone="route" onClick={() => setTracked(tracked ? null : { kind: 'live', id: person.id })} />
            <Tile icon={Crosshair} label={followed ? t('Following') : t('Follow')} on={followed} onClick={() => setFollow(followed ? null : person.id)} />
            {pings && <PingTile at={() => positionOf(person.id)} layer={layer} />}
          </Tiles>
          <CompanionPanel name={person.name} />
        </CardBody>
      </Focused>
      {to && <Strip to={to} title={t('Teleport to {{name}}', { name: label })} except={person.id} rows={1} />}
    </PlacedCard>
  )
}

function MarkerCard({ id }: { id: string }) {
  const game = useStore((s) => s.game)!
  const projection = useStore((s) => s.map?.projection)
  // What's on the card, not where it is: that's new with every snapshot.
  const marker = useStore(
    useShallow((s) => {
      const e = findMover(s.snapshot, id)
      return e && { name: e.name, kind: e.kind, icon: e.icon, appearance: e.appearance, color: e.color }
    }),
  )
  const tracked = useStore((s) => s.tracked?.kind === 'live' && s.tracked.id === id)
  const followed = useStore((s) => s.followId === id)
  const layer = useStore(selectViewLayer)
  const pings = usePings()
  const distance = useDistanceTo(id)
  const anchor = useMemo<Anchor | null>(
    () =>
      projection
        ? (map) => {
            const at = positionOf(id)
            return at ? map.project(toLngLat(projection, at)) : null
          }
        : null,
    [id, projection],
  )
  if (!marker) return null
  const look = markerLook({ icon: marker.icon ?? null, appearance: marker.appearance }, game.markerArt)
  const to = personPlace(id)
  const { setTracked, setFollow } = useStore.getState()
  return (
    <PlacedCard anchor={anchor} label={marker.name}>
      <CardHead icon={<CategoryIcon gameId={game.id} {...look} size={36} />} title={marker.name} sub={[t(MOVER_KIND_LABELS[marker.kind]), distance && t('{{distance}} away', { distance })].filter(Boolean).join(' · ')} onClose={close} />
      <Focused id={id}>
        <CardBody>
          <Tiles>
            <Tile icon={Navigation} label={tracked ? t('Tracking') : t('Track')} on={tracked} tone="route" onClick={() => setTracked(tracked ? null : { kind: 'live', id })} />
            <Tile icon={Crosshair} label={followed ? t('Following') : t('Follow')} on={followed} onClick={() => setFollow(followed ? null : id)} />
            {pings && <PingTile at={() => positionOf(id)} layer={layer} />}
          </Tiles>
        </CardBody>
      </Focused>
      {to && <Strip to={to} title={t('Teleport here')} />}
    </PlacedCard>
  )
}

/** Several people in one spot, opened from their ring: everyone in it, with what to do with them. */
export function CrowdCard({ ids }: { ids: string[] }) {
  const everyone = usePeople()
  const projection = useStore((s) => s.map?.projection)
  const people = everyone.filter((p) => ids.includes(p.id))
  const movable = people.filter((p) => p.way)
  const offered = useTeleportOffered()
  const canTeleport = useCanTeleport()
  const anchor = useMemo(() => faceAnchor(ids[0]), [ids])
  const distance = useDistanceTo(ids[0])
  const label = t('{{count}} people', { count: people.length })
  return (
    <PlacedCard anchor={anchor} onPeople label={label} wide>
      <CardHead icon={<ManyFaces people={people} size={44} />} title={label} sub={distance && t('{{distance}} away', { distance })} onClose={close} />
      <Focused id={ids.join()}>
        <CardBody className="pb-2">
          <Tiles>
            {offered && movable.length > 0 && (
              <>
                <Tile icon={ArrowDownToDot} main label={movable.length === people.length ? t('Bring all {{count}}', { count: movable.length }) : t('Bring {{count}}', { count: movable.length })} disabled={!canTeleport} onClick={() => movePeople(movable.map((p) => p.id), null)} />
                <Tile icon={MapPin} label={t('Send to…')} disabled={!canTeleport} onClick={() => startPlacing(movable.map((p) => p.id))} />
              </>
            )}
            <Tile
              icon={Maximize2}
              label={t('Zoom in')}
              onClick={() => {
                close()
                if (mapHandle.current && projection) frame(ids, mapHandle.current, projection)
              }}
            />
          </Tiles>
        </CardBody>
      </Focused>
      <CardList to={null} ids={ids} />
    </PlacedCard>
  )
}
