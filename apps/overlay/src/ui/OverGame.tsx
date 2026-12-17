// Things drawn over the game itself (not the corner HUD): map pings from the session and
// the danger alert. Like the waypoint, they need the game camera and a HUD window that
// covers the game's screen, which it only does while one of them has something to show.
//
// They move with the camera, so each frame goes straight to the page (see `state/live`);
// React only hears about who and what there is to mark.

import { t } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { formatDistance } from '../lib/compass'
import { MAX_THREATS, nearbyHostiles } from '../lib/danger'
import type { Vec3 } from '../lib/protocol'
import { DANGER_EDGE, PING_EDGE, screenPoint } from '../lib/overGame'
import { PING_MS, useSyncStore } from '../lib/sync/sync'
import { labelSide } from '../lib/waypoint'
import { useGameSetting, useSettings } from '../settings/store'
import { setText, useGliding } from '../state/live'
import { useStore } from '../state/store'
import { ScreenMarker, type Placement } from './ScreenMarker'

/** How far above a player's feet their marker sits. */
const FRIEND_HEAD_METERS = 2
/** The other players' and pings' labels. */
const LABEL = 'max-w-[180px] px-2 text-[11.5px] touch:text-[14px] tv:text-[15px]'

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

/** Other players over the game: their name and distance, at the screen edge when off screen. */
export function FriendMarkers() {
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'friendMarkers')
  const ids = useStore(useShallow((s) => s.snapshot?.others.map((o) => o.id) ?? []))
  if (!enabled) return null
  return ids.map((id) => <FriendMarker key={id} id={id} />)
}

function FriendMarker({ id }: { id: string }) {
  const units = useSettings((s) => s.ui.units)
  const name = useStore((s) => s.snapshot?.others.find((o) => o.id === id)?.name ?? '')
  const color = useStore((s) => {
    const rgb = s.snapshot?.others.find((o) => o.id === id)?.color
    return rgb ? `rgb(${rgb.join(',')})` : '#f472b6'
  })
  const place = (s: State): Placement | null => {
    const at = s.snapshot?.others.find((o) => o.id === id)?.position
    const meters = at ? metersAway(s, at) : null
    if (!at || meters === null || !s.snapshot || !s.game) return null
    const screen = screenPoint(s.snapshot, { ...at, y: at.y + FRIEND_HEAD_METERS * s.game.unitsPerMeter }, PING_EDGE, labelSide(PING_EDGE))
    return screen && { screen, distance: formatDistance(meters, units) }
  }
  return (
    <ScreenMarker
      place={place}
      name={name}
      labelClassName={LABEL}
      icon={<span className="size-2.5 rounded-full border-2 border-white shadow-[0_2px_6px_rgba(0,0,0,0.7)]" style={{ background: color }} />}
      arrow={
        <svg width="20" height="20" viewBox="0 0 30 30" aria-hidden="true" className="drop-shadow-[0_2px_4px_rgba(0,0,0,0.7)]">
          <path d="M15 2 L26 26 L15 20 L4 26 Z" fill={color} stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
        </svg>
      }
    />
  )
}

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
        const screen = meters !== null && s.snapshot ? screenPoint(s.snapshot, ping.position, PING_EDGE, labelSide(PING_EDGE)) : null
        if (meters === null || !screen) return null
        return { screen, distance: formatDistance(meters, units), opacity: Math.max(0.2, 1 - (Date.now() - ping.at) / PING_MS) }
      }}
      name={ping.from ?? 'Your ping'}
      labelClassName={LABEL}
      icon={
        <span className="relative grid size-7 place-items-center">
          <span className="absolute inset-0 animate-ping rounded-full bg-[#56ccf2]/40" />
          <span className="size-4 rounded-full border-2 border-white bg-[#56ccf2] shadow-[0_2px_6px_rgba(0,0,0,0.7)]" />
        </span>
      }
      arrow={
        <svg width="24" height="24" viewBox="0 0 30 30" aria-hidden="true" className="drop-shadow-[0_2px_4px_rgba(0,0,0,0.7)]">
          <path d="M15 2 L26 26 L15 20 L4 26 Z" fill="#56ccf2" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
        </svg>
      }
    />
  ))
}

/** The parts of one hostile's marker: on screen a diamond, off screen a chevron and a glow. */
interface ThreatParts {
  here: HTMLElement | null
  glow: HTMLElement | null
  chevron: SVGSVGElement | null
}

const show = (el: HTMLElement | SVGElement | null, shown: boolean) => {
  if (el) el.style.display = shown ? '' : 'none'
}

/**
 * Hostiles close by: a count at the top of the screen; for each one off screen (or
 * behind), a red chevron at the screen edge pointing their way, with a glow on that
 * edge for the corner of your eye; on-screen ones get a marker where they are. The
 * closer, the bigger and stronger.
 *
 * As many markers as it ever shows are on the page, hidden until they're needed.
 */
export function DangerAlert() {
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'dangerAlert')
  const meters = useGameSetting(gameId, 'dangerMeters')
  const units = useSettings((s) => s.ui.units)
  const label = useRef<HTMLDivElement>(null)
  const parts = useRef<ThreatParts[]>(Array.from({ length: MAX_THREATS }, () => ({ here: null, glow: null, chevron: null })))
  useGliding(({ snapshot, game }) => {
    const radius = meters * (game?.unitsPerMeter ?? 1)
    const threats = enabled && game ? nearbyHostiles(snapshot, radius) : []
    show(label.current, threats.length > 0)
    if (threats.length > 0 && game) {
      const nearest = formatDistance(threats[0].distance / game.unitsPerMeter, units)
      setText(label.current, t('Hostiles nearby: {{count}} · {{distance}}', { count: threats.length, distance: nearest }))
    }
    parts.current.forEach(({ here, glow, chevron }, i) => {
      const threat = threats[i]
      const screen = threat && snapshot ? screenPoint(snapshot, threat.creature.position, DANGER_EDGE) : null
      show(here, !!screen?.onScreen)
      show(glow, !!screen && !screen.onScreen)
      show(chevron, !!screen && !screen.onScreen)
      if (!screen || !here || !glow || !chevron) return
      // 0 at the edge of the alert distance, 1 right next to you. In steps too small to see:
      // the glow is painted anew for each.
      const close = Math.round((1 - threat.distance / radius) * 50) / 50
      const strength = 0.5 + 0.5 * close
      if (screen.onScreen) {
        here.style.transform = `translate3d(${screen.x}px, ${screen.y}px, 0) translate(-50%, -50%) rotate(45deg)`
        here.style.opacity = String(strength)
        return
      }
      const across = 140 + 120 * close
      glow.style.width = glow.style.height = `${across}px`
      glow.style.transform = `translate3d(${screen.x - across / 2}px, ${screen.y - across / 2}px, 0)`
      glow.style.background = `radial-gradient(circle, rgba(239,68,68,${0.38 * strength}) 0%, rgba(239,68,68,0) 70%)`
      const width = 26 + 18 * close
      const height = width * 0.64
      chevron.style.width = `${width}px`
      chevron.style.height = `${height}px`
      chevron.style.transform = `translate3d(${screen.x - width / 2}px, ${screen.y - height / 2}px, 0) rotate(${screen.angle}deg)`
      chevron.style.opacity = String(strength)
    })
    return threats.length > 0
  })
  return (
    <>
      <div ref={label} className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 rounded-full bg-red-600/90 px-3 py-0.5 text-[12.5px] touch:text-[15px] tv:text-[16px] font-semibold text-white shadow-lg" />
      {Array.from({ length: MAX_THREATS }, (_, i) => (
        <div key={i}>
          <span
            ref={(el) => {
              parts.current[i].here = el
            }}
            className="pointer-events-none absolute left-0 top-0 size-3.5 border-2 border-white bg-danger shadow-[0_0_8px_rgba(239,68,68,0.8)]"
          />
          <span
            ref={(el) => {
              parts.current[i].glow = el
            }}
            className="pointer-events-none absolute left-0 top-0 rounded-full"
          />
          <svg
            ref={(el) => {
              parts.current[i].chevron = el
            }}
            viewBox="0 0 44 28"
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)]"
          >
            <path d="M4 24 L22 6 L40 24" fill="none" stroke="var(--color-danger)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      ))}
    </>
  )
}
