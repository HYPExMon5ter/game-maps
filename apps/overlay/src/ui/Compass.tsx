import { t } from '../i18n'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { compassReading, formatDistance, formatHeight, type CompassReading, type Units } from '../lib/compass'
import { apart, areaAt } from '../lib/areas'
import { resolveTracked } from '../lib/tracking'
import { findPin } from '../lib/actions'
import { MOVE_COLORS, nextStep, pathLength, trackPath, type RouteStep } from '../lib/route'
import { useDrawn, useStoreWhile } from '../state/live'
import { useStore } from '../state/store'
import { useSettings } from '../settings/store'
import { CloseButton } from './controls'

const NEARBY_METERS = 4
const NEARBY_RISE_METERS = 3
/** A route this much longer than the straight line is worth saying. */
const DETOUR = 1.15
/** A climb, ride or swim this close (meters) is where the player is. */
const STEP_NOW_METERS = 3

/** What to do next on the route that isn't walking, and where: "Climb up the rope in 12 m". */
function stepText(step: RouteStep, units: Units, unitsPerMeter: number): string {
  const what =
    step.move === 'rope'
      ? step.rise >= 0 ? t('Climb up the rope') : t('Climb down the rope')
      : step.move === 'zipline'
        ? t('Ride the zipline')
        : step.move === 'dive'
          ? t('Dive {{distance}} underwater', { distance: formatDistance(step.length / unitsPerMeter, units) })
          : t('Swim')
  const at = step.at / unitsPerMeter
  return at < STEP_NOW_METERS ? t('{{action}} now', { action: what }) : t('{{action}} in {{distance}}', { action: what, distance: formatDistance(at, units) })
}

type State = ReturnType<typeof useStore.getState>

/** The way to the tracked target and how far, or null with either end unknown or in another
 * area than the other (see `apart`). */
function readingTo({ tracked, snapshot, game, map }: State): CompassReading | null {
  const target = tracked && resolveTracked(tracked, snapshot).position
  const local = snapshot?.local
  if (!local || !target || !map || !game || apart(map.areas, map.projection, local.position, target)) return null
  return compassReading(map.projection, local, target, game.unitsPerMeter)
}

/**
 * What the compass says, as text: the player moving changes that a few times a second, and
 * where it points with every snapshot (see the arrow below). Flat, to compare it cheaply.
 */
function compassText(s: State, units: Units) {
  const { tracked, game, map, snapshot, route } = s
  if (!tracked || !game || !map) return null
  const local = snapshot?.local ?? null
  const { name, position: target } = resolveTracked(tracked, snapshot)
  // In another region or building: which one is all there is to say.
  if (local && target && apart(map.areas, map.projection, local.position, target)) {
    return { name, state: 'elsewhere' as const, area: areaAt(map.areas, map.projection, target)?.name }
  }
  const reading = readingTo(s)
  if (!local || !target || !reading) return { name, state: local ? ('lost' as const) : ('waiting' as const) }
  // Right under or over it (a ledge up a rope, a cave below) isn't there yet.
  const nearby = reading.distance < NEARBY_METERS && Math.abs(reading.rise) < NEARBY_RISE_METERS
  const points = (reading.relative ?? reading.bearing) !== null
  if (nearby) return { name, state: 'nearby' as const, points }
  // The walk along the route, and whether the route stops short of the target.
  const path = route && trackPath(local.position, target, route, game.unitsPerMeter)
  const walk = path && path.walkable > 0 ? pathLength(path.points, path.walkable) / game.unitsPerMeter : null
  const short = !!path && path.walkable < path.points.length - 1
  // From the surface, routes to an underground target end at its entrance on purpose.
  const toCave = () => (tracked.kind === 'pin' ? findPin(tracked.id)?.layer : tracked.kind === 'point' ? tracked.layer : undefined) === 'caves'
  const step = path && nextStep(path)
  return {
    name,
    state: 'away' as const,
    points,
    /** No heading: the arrow goes by north. */
    north: reading.relative === null,
    distance: formatDistance(reading.distance, units),
    walk: walk !== null && !short && walk > reading.distance * DETOUR ? formatDistance(walk, units) : null,
    climb: Math.abs(reading.rise) >= 5 ? formatHeight(Math.abs(reading.rise), units) : null,
    up: reading.rise > 0,
    step: step && stepText(step, units, game.unitsPerMeter),
    move: step && step.move,
    short,
    viaEntrance: short && local.layer !== 'caves' && toCave(),
  }
}

/**
 * Direction + distance to the tracked pin or player, relative to the camera. A card of its own
 * with a button, or with `hud` the lines for the plate under the mini-map; there it needs no
 * name (`named`) while the marker over the game has it. While not `active` (kept on the page
 * out of sight) it stays as it was.
 */
export function Compass({ hud = false, named = true, active = true }: { hud?: boolean; named?: boolean; active?: boolean }) {
  const units = useSettings((s) => s.ui.units)
  const setTracked = useStore((s) => s.setTracked)
  const text = useStoreWhile(active, useShallow((s: State) => compassText(s, units)))
  const arrowRef = useRef<SVGSVGElement>(null)
  const unwrappedAngle = useRef<number | null>(null)

  useDrawn((s) => {
    if (!active) return
    const svg = arrowRef.current
    const reading = svg && readingTo(s)
    const angle = reading ? (reading.relative ?? reading.bearing) : null
    if (!svg || angle === null) {
      unwrappedAngle.current = null
      return
    }
    // Never back to 0 past north: crossing it would spin the arrow the long way round.
    const last = unwrappedAngle.current
    unwrappedAngle.current = last === null ? angle : last + ((((angle - last) % 360) + 540) % 360) - 180
    svg.style.transform = `rotate(${unwrappedAngle.current}deg)`
  })

  if (!text) return null
  const { name, state, points, north, distance, walk, climb, up, step, move, short, viaEntrance, area } = text
  const nearby = state === 'nearby'
  const small = hud ? 'text-small' : 'text-body'

  return (
    <div className={`flex min-w-0 items-center ${hud ? 'max-w-full gap-2' : 'glass gap-3 rounded-card p-3 pr-4'}`}>
      <div className={`relative grid shrink-0 place-items-center ${hud ? 'size-7' : 'size-13 rounded-full bg-route-wash'}`}>
        {nearby ? (
          <span className="size-3.5 rounded-full bg-route" />
        ) : points ? (
          <svg ref={arrowRef} viewBox="0 0 40 40" className={`transition-transform duration-150 ${hud ? 'size-7' : 'size-9'}`} aria-hidden="true">
            <path d="M20 3 L31 33 L20 26 L9 33 Z" fill="var(--color-route)" stroke="var(--color-panel)" strokeWidth="1.5" strokeLinejoin="round" />
          </svg>
        ) : (
          <span className="size-2 rounded-full bg-well-strong" />
        )}
        {north && <span className="absolute -top-1 text-[10px] leading-none font-bold text-ink-dim">{t('N')}</span>}
      </div>
      <div className="min-w-0 leading-tight">
        {(named || state !== 'away') && <div className={`truncate font-semibold ${hud ? 'text-body' : 'max-w-[220px] font-display text-title'}`}>{name}</div>}
        <div className={`flex flex-wrap items-center gap-x-2 ${small}`}>
          {state === 'waiting' ? (
            t('Waiting for location…')
          ) : state === 'lost' ? (
            t('Target unavailable')
          ) : state === 'elsewhere' ? (
            area ? t('In {{place}}', { place: t(area) }) : t('Somewhere else')
          ) : nearby ? (
            <span className="font-semibold text-route-ink">{t('You are here')}</span>
          ) : (
            <>
              <span className="font-semibold tabular-nums text-route-ink">{distance}</span>
              {walk && (
                <span className="tabular-nums text-ink-dim" title={t('Along the route')}>
                  {walk} {t('by route')}
                </span>
              )}
              {climb && (
                <span className="flex items-center tabular-nums text-ink-dim">
                  {up ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
                  {climb}
                </span>
              )}
            </>
          )}
        </div>
        {step && move && (
          <div className={`flex items-center gap-1.5 text-ink-dim ${small}`}>
            <span className="size-2 shrink-0 rounded-full" style={{ background: MOVE_COLORS[move] }} aria-hidden="true" />
            {step}
          </div>
        )}
        {short && (
          <div
            className={`text-ink-dim ${small}`}
            title={viaEntrance ? t('The route leads to the way in; inside, it carries on from there') : t('There\'s no walking route the rest of the way: it may take a climb, a rope or a jump')}
          >
            {viaEntrance ? t('Via the cave entrance') : t('Route ends short of it')}
          </div>
        )}
      </div>
      {!hud && <CloseButton className="-mr-1 -mt-1 ml-1 self-start" label={t('Stop tracking')} onClick={() => setTracked(null)} />}
    </div>
  )
}
