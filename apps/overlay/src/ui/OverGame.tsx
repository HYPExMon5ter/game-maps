// Things drawn over the game itself (not the corner HUD): friends, map pings from the session
// and the danger alert. Like the waypoint, they need the game camera and a HUD window that
// covers the game's screen, which it only does while one of them has something to show.
//
// They move with the camera, so each frame goes straight to the page (see `state/live`);
// React only hears about who and what there is to mark.

import { Heart, PawPrint, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { t } from '../i18n'
import { creatureById, creatureName } from '../lib/creatures'
import { formatDistance } from '../lib/compass'
import { findRoom, gather, type Box, type Crowd } from '../lib/crowd'
import { nearbyHostiles } from '../lib/danger'
import { findMover } from '../lib/movers'
import { PING_EDGE, pointNear, screenPoint, type Rect } from '../lib/overGame'
import { personLabel, usePeople, type Person } from '../lib/party/people'
import type { Vec3 } from '../lib/protocol'
import { PING_MS, useSyncStore } from '../lib/sync/sync'
import { useHudScale } from '../lib/uiScale'
import { labelSide, type ScreenPoint } from '../lib/waypoint'
import { useGameSetting, useSettings } from '../settings/store'
import { useStore } from '../state/store'
import { MarkerPicture } from './MarkerLook'
import { labelPlace, RIM, TIP } from './markerTones'
import { Face, ManyFaces } from './people/Face'
import { ScreenMarker, type Placement } from './ScreenMarker'

/** How far above a player's feet their marker sits, and above a creature's. */
const FRIEND_HEAD_METERS = 2
const CREATURE_BACK_METERS = 1

type State = ReturnType<typeof useStore.getState>

/** Ticks every `ms` while `active` (for fading). */
function useTick(active: boolean, ms: number) {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setTick((t) => t + 1), ms)
    return () => clearInterval(id)
  }, [active, ms])
}

/** How far `position` is from the player, in meters. */
function metersAway({ snapshot, game }: State, position: Vec3): number | null {
  const local = snapshot?.local?.position
  if (!local || !game) return null
  return Math.hypot(position.x - local.x, position.y - local.y, position.z - local.z) / game.unitsPerMeter
}

/** A place in the world, `rise` meters above it, on the screen or at its edge. */
function pointOf(s: State, position: Vec3, rise: number): ScreenPoint | null {
  if (!s.snapshot || !s.game) return null
  return screenPoint(s.snapshot, { ...position, y: position.y + rise * s.game.unitsPerMeter }, PING_EDGE, labelSide(PING_EDGE))
}

// Friends --------------------------------------------------------------------------------

/** More than this many others: those close together become one, and not everyone has a name. */
const FEW = 4
const NAMES = 5
/** Faces closer than this (unscaled CSS pixels) would cover each other. */
const REACH = 40
/** How often it's worked out who stands together and whose name has room. They move with every
 * snapshot in between. */
const ARRANGE_MS = 300

/** One marker for one friend, or for several in one place. */
interface FriendMark {
  key: string
  ids: string[]
  named: boolean
  /** How much higher the name is than usual (unscaled CSS pixels). */
  lift: number
}

const sameMarks = (a: FriendMark[], b: FriendMark[]) =>
  a.length === b.length && a.every((m, i) => m.key === b[i].key && m.named === b[i].named && m.lift === b[i].lift && m.ids.length === b[i].ids.length && m.ids.every((id, j) => id === b[i].ids[j]))

/** Where these people are, in the middle of them, and how far the nearest is. */
function placeOfFriends(s: State, ids: string[]): { screen: ScreenPoint; meters: number } | null {
  let meters = Infinity
  const middle = { x: 0, y: 0, z: 0 }
  let count = 0
  for (const id of ids) {
    const at = findMover(s.snapshot, id)?.position
    const away = at ? metersAway(s, at) : null
    if (!at || away === null) continue
    middle.x += at.x
    middle.y += at.y
    middle.z += at.z
    meters = Math.min(meters, away)
    count++
  }
  if (!count) return null
  const screen = pointOf(s, { x: middle.x / count, y: middle.y / count, z: middle.z / count }, FRIEND_HEAD_METERS)
  return screen && { screen, meters }
}

/** The space a marker's drop and its label take, as `ScreenMarker` draws them. */
function boxesOf({ x, y, onScreen, angle }: ScreenPoint, width: number, scale: number): { drop: Box; label: Box } {
  const middle = onScreen ? y - TIP * scale : y
  const [rim, w, h] = [RIM * scale, width * scale, 22 * scale]
  const drop = { left: x - rim, top: middle - rim, right: x + rim, bottom: middle + rim }
  const gap = 6 * scale
  const label = {
    over: { left: x - w / 2, right: x + w / 2, top: drop.top - gap - h, bottom: drop.top - gap },
    under: { left: x - w / 2, right: x + w / 2, top: drop.bottom + gap, bottom: drop.bottom + gap + h },
    left: { left: drop.left - gap - w, right: drop.left - gap, top: middle - h / 2, bottom: middle + h / 2 },
    right: { left: drop.right + gap, right: drop.right + gap + w, top: middle - h / 2, bottom: middle + h / 2 },
  }[labelPlace({ x, y, onScreen, angle })]
  return { drop, label }
}

let pen: CanvasRenderingContext2D | null = null
const widths = new Map<string, number>()

/** About how wide a label with this name is (unscaled CSS pixels). Its distance takes 75. */
function labelWidth(name: string): number {
  let width = widths.get(name)
  if (width === undefined) {
    pen ??= document.createElement('canvas').getContext('2d')!
    pen.font = '600 13px Commissioner, sans-serif'
    width = Math.min(150, pen.measureText(name).width) + 75
    // Measured with the fallback font until the real one is there: not kept.
    if (document.fonts.status === 'loaded') widths.set(name, width)
  }
  return width
}

/**
 * Who shares a marker and whose name shows. Few friends all have their own, with their name.
 * With more, names go to whoever needs help, then to the nearest, where there's room: not over
 * the enemies marked within `enemies` meters either.
 */
function arrange(people: Person[], scale: number, hidden: (p: ScreenPoint) => boolean, enemies: number, was: Crowd[]): { marks: FriendMark[]; crowds: Crowd[] } {
  const s = useStore.getState()
  const seen = people.flatMap((person) => {
    const at = placeOfFriends(s, [person.id])
    return at && !hidden(at.screen) ? [{ id: person.id, x: at.screen.x, y: at.screen.y, person, ...at }] : []
  })
  const many = people.length > FEW
  const { crowds, rest } = many ? gather(seen, REACH * scale, was) : { crowds: [], rest: seen }
  const alone = many ? rest.toSorted((a, b) => Number(b.person.needsHelp) - Number(a.person.needsHelp) || a.meters - b.meters) : rest
  const taken = alone.map((q) => boxesOf(q.screen, 0, scale).drop)
  for (const { ids } of crowds) {
    const at = placeOfFriends(s, ids)
    if (at) taken.push(...Object.values(boxesOf(at.screen, labelWidth(''), scale)))
  }
  for (const { creature } of nearbyHostiles(s.snapshot, enemies * (s.game?.unitsPerMeter ?? 1))) {
    const at = pointOf(s, creature.position, CREATURE_BACK_METERS)
    if (at) taken.push(...Object.values(boxesOf(at, labelWidth(creature.name), scale)))
  }
  let names = 0
  const marks = alone.map((q): FriendMark => {
    const lift = names < NAMES ? findRoom(boxesOf(q.screen, labelWidth(personLabel(q.person)), scale).label, taken, q.screen.onScreen ? 3 : 0) : null
    if (lift !== null) names++
    return { key: q.id, ids: [q.id], named: lift !== null, lift: (lift ?? 0) / scale }
  })
  return { marks: [...marks, ...crowds.map((c) => ({ key: `crowd-${c.key}`, ids: c.ids, named: true, lift: 0 }))], crowds }
}

const NOWHERE: Rect = { left: 0, top: 0, width: 0, height: 0 }

/**
 * Friends and companions over the game, at the screen's edge when off screen. `avoid`: the
 * mini-map with its plate. It shows those beyond its edge itself.
 */
export function FriendMarkers({ avoid, tracked }: { avoid: Rect | null; tracked: string | null }) {
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'friendMarkers')
  const alert = useGameSetting(gameId, 'dangerAlert')
  const meters = useGameSetting(gameId, 'dangerMeters')
  const everyone = usePeople()
  const scale = useHudScale()
  const [marks, setMarks] = useState<FriendMark[]>([])
  const crowds = useRef<Crowd[]>([])
  // The same place is another object with every render of the HUD.
  const { left, top, width, height } = avoid ?? NOWHERE
  const hidden = useCallback((p: ScreenPoint) => !p.onScreen && width > 0 && pointNear(p, { left, top, width, height }, RIM * scale), [left, top, width, height, scale])
  useEffect(() => {
    if (!enabled) return
    const work = () => {
      // Whoever is tracked has the marker for that.
      const next = arrange(everyone.filter((p) => p.id !== tracked), scale, hidden, alert ? meters : 0, crowds.current)
      crowds.current = next.crowds
      setMarks((last) => (sameMarks(last, next.marks) ? last : next.marks))
    }
    work()
    const id = setInterval(work, ARRANGE_MS)
    return () => clearInterval(id)
  }, [enabled, everyone, tracked, scale, hidden, alert, meters])
  if (!enabled) return null
  return marks.map((mark) => {
    const people = everyone.filter((p) => mark.ids.includes(p.id))
    return people.length > 0 && <FriendMarker key={mark.key} mark={mark} people={people} hidden={hidden} />
  })
}

function FriendMarker({ mark: { ids, named, lift }, people, hidden }: { mark: FriendMark; people: Person[]; hidden: (p: ScreenPoint) => boolean }) {
  const units = useSettings((s) => s.ui.units)
  const place = (s: State): Placement | null => {
    const at = placeOfFriends(s, ids)
    return at && !hidden(at.screen) ? { screen: at.screen, distance: formatDistance(at.meters, units) } : null
  }
  const [person] = people
  if (people.length > 1) return <ScreenMarker place={place} tone="person" picture={<ManyFaces people={people} size={34} number />} note={people.some((p) => p.needsHelp) && <NeedsHelp />} />
  return (
    <ScreenMarker
      place={place}
      tone="person"
      picture={<Face person={person} size={34} />}
      mark={person.kind === 'companion' && !person.needsHelp && <Sign icon={PawPrint} className="bg-[#16231d] text-white" />}
      name={personLabel(person)}
      bare={!named}
      lift={lift}
      note={person.needsHelp && <NeedsHelp />}
    />
  )
}

/** A small round sign on a marker: what it stands for, for those who can't go by its colour. */
function Sign({ icon: Icon, className }: { icon: typeof Heart; className: string }) {
  return (
    <span className={`grid size-[18px] place-items-center rounded-full ring-[1.5px] ring-white ${className}`}>
      <Icon className="size-[11px]" strokeWidth={3} />
    </span>
  )
}

function NeedsHelp() {
  return (
    <span className="-mr-1 flex items-center gap-1 rounded-md bg-[#b92613] px-1.5 py-0.5 font-semibold text-white">
      <Heart className="size-3" strokeWidth={3} /> {t('Needs help')}
    </span>
  )
}

// Pings ----------------------------------------------------------------------------------

/** Pings over the game, fading out over 30 seconds. */
export function PingMarkers() {
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'pingsInGame')
  const pings = useSyncStore((s) => s.pings)
  const units = useSettings((s) => s.ui.units)
  // They fade on even while no snapshots come.
  useTick(pings.length > 0, 1000)
  if (!enabled) return null
  return pings.map((ping) => (
    <ScreenMarker
      key={ping.id}
      place={(s) => {
        const meters = metersAway(s, ping.position)
        const screen = meters !== null ? pointOf(s, ping.position, 0) : null
        if (meters === null || !screen) return null
        return { screen, distance: formatDistance(meters, units), opacity: Math.max(0.2, 1 - (Date.now() - ping.at) / PING_MS) }
      }}
      tone="ping"
      name={ping.from ?? t('Your ping')}
      picture={
        <>
          <i className="col-start-1 row-start-1 size-[40px] animate-ping rounded-full bg-[#56ccf2]/45" />
          <span className="relative col-start-1 row-start-1">
            <MarkerPicture glyph="radio" />
          </span>
        </>
      }
    />
  ))
}

// Danger ---------------------------------------------------------------------------------

/**
 * Hostiles close by: each has a red marker with its picture, at the screen's edge and pointing
 * its way while it's off screen or behind. The nearest one has its name on it. The closer,
 * the bigger and stronger.
 */
export function DangerAlert() {
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'dangerAlert')
  const meters = useGameSetting(gameId, 'dangerMeters')
  const ids = useStore(useShallow((s) => (enabled && s.game ? nearbyHostiles(s.snapshot, meters * s.game.unitsPerMeter).map((h) => h.creature.id) : [])))
  // The nearest last, on top of the others.
  return ids.toReversed().map((id) => <HostileMarker key={id} id={id} nearest={id === ids[0]} within={meters} />)
}

function HostileMarker({ id, nearest, within }: { id: string; nearest: boolean; within: number }) {
  const units = useSettings((s) => s.ui.units)
  const creature = (s: State) => creatureById(s.snapshot?.creatures, id)
  const name = useStore((s) => creature(s)?.name ?? '')
  const icon = useStore((s) => {
    const it = creature(s)
    return it && s.creatureIcons?.[it.species ?? it.name]
  })
  const place = (s: State): Placement | null => {
    const at = creature(s)?.position
    const meters = at ? metersAway(s, at) : null
    const screen = at ? pointOf(s, at, CREATURE_BACK_METERS) : null
    if (meters === null || !screen) return null
    // 0 at the edge of the alert distance, 1 right next to you. In steps: each size is drawn anew.
    const close = Math.round(Math.max(0, 1 - meters / within) * 5) / 5
    return { screen, distance: formatDistance(meters, units), opacity: 0.85 + 0.15 * close, scale: 0.9 + 0.35 * close }
  }
  return (
    <ScreenMarker
      place={place}
      tone="enemy"
      name={nearest ? t(creatureName(name)) : undefined}
      picture={<MarkerPicture icon={icon} glyph="skull" />}
      mark={<Sign icon={TriangleAlert} className="bg-[#16231d] text-[#ffd23e]" />}
    />
  )
}
