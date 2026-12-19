// The mini-map in its frame. The frame is the map's scale: each light or dark piece is as
// long as the plate says, and turns with the map. On it are north, the way to what's tracked
// and the players further away than the map shows.

import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { apart } from '../lib/areas'
import { gather, type Crowd } from '../lib/crowd'
import type { Size } from '../lib/layout'
import { beyondFrame, CORNER, FRAME, framePieces, miniBearing, miniOffset, onFrame } from '../lib/minimap'
import { findMover } from '../lib/movers'
import { usePeople, type Person } from '../lib/party/people'
import { resolveTracked } from '../lib/tracking'
import { MapView } from '../map/MapView'
import { gameSettings, type MinimapShape } from '../settings/model'
import { useGameSetting, useSettings } from '../settings/store'
import { useDrawn, useStoreWhile } from '../state/live'
import { useStore } from '../state/store'
import { Face, ManyFaces } from './people/Face'

type State = ReturnType<typeof useStore.getState>
interface Point {
  x: number
  y: number
}

/** A face on the frame, and how close two can be (CSS pixels). */
const FACE = 24
const REACH = 30
/** How often it's worked out who's on the frame and who shares a face there. */
const ARRANGE_MS = 500

/** Puts `el` at a point from the middle of the mini-map. */
function put(el: HTMLElement | null, at: Point | null) {
  if (!el) return
  el.style.display = at ? '' : 'none'
  if (at) el.style.transform = `translate3d(${at.x}px, ${at.y}px, 0) translate(-50%, -50%)`
}

/** Which way the mini-map's top points. */
function bearingIn(s: State): number {
  const { ui } = useSettings.getState()
  return s.map ? miniBearing(s.map, ui.hud.rotateWithPlayer, s.snapshot?.local?.forward, matchesGame(s.game?.id)) : 0
}

const matchesGame = (gameId: string | undefined) => gameSettings(useSettings.getState().ui, gameId).gameOrientation

/** `active`: on screen. Under the open map it stays as it was. */
export function MiniMap({ size, shape, active }: { size: Size; shape: MinimapShape; active: boolean }) {
  const hasLocation = useStoreWhile(active, (s) => !!s.snapshot?.local)
  const frame = useRef<SVGSVGElement>(null)
  const north = useRef<HTMLElement>(null)
  const goal = useRef<HTMLElement>(null)
  // Drawn again when either changes.
  useSettings((s) => s.ui.hud.zoom)
  useGameSetting(useStore((s) => s.game?.id), 'gameOrientation')

  useDrawn((s) => {
    if (!active) return
    const bearing = bearingIn(s)
    const turn = (-bearing * Math.PI) / 180
    if (shape === 'round' && frame.current) frame.current.style.transform = `rotate(${-bearing}deg)`
    put(north.current, onFrame({ x: Math.sin(turn), y: -Math.cos(turn) }, size, shape))
    const target = s.tracked && resolveTracked(s.tracked, s.snapshot).position
    const local = s.snapshot?.local
    // In another region or building it's in no direction from here.
    const elsewhere = !!target && !!local && !!s.map && apart(s.map.areas, s.map.projection, local.position, target)
    const at = target && !elsewhere ? offsetOf(s, target) : null
    put(goal.current, at && beyondFrame(at, size, shape) ? onFrame(at, size, shape) : null)
  })

  const rounding = shape === 'round' ? '50%' : CORNER
  return (
    <div className="relative shrink-0 shadow-[0_0_0_1px_rgb(0_0_0/0.35),0_4px_16px_rgb(0_0_0/0.4)]" style={{ ...size, borderRadius: rounding }}>
      {/* Faces stand for the players, and their names are over the game. */}
      <div className="absolute inset-0 overflow-hidden [&_.player-remote-label]:hidden" style={{ borderRadius: rounding }}>
        <MapView variant="mini" />
        {!hasLocation && <div className="absolute inset-0 grid place-items-center bg-black/55 px-6 text-center text-small text-white">{t('Waiting for location…')}</div>}
      </div>
      <Frame ref={frame} size={size} shape={shape} />
      <div className="absolute top-1/2 left-1/2 size-0">
        <FarPeople size={size} shape={shape} active={active} />
        <i ref={goal} className="absolute size-[17px] rounded-full border-[3px] border-white bg-route shadow-[0_0_0_1.5px_var(--color-edge)]" />
        <b ref={north} className="absolute grid size-5 place-items-center rounded-full bg-panel text-small leading-none font-bold text-ink shadow-[0_0_0_1.5px_var(--color-ink)]">
          {t('N')}
        </b>
      </div>
    </div>
  )
}

function Frame({ ref, size: { width, height }, shape }: { ref: React.Ref<SVGSVGElement>; size: Size; shape: MinimapShape }) {
  const zoom = useSettings((s) => s.ui.hud.zoom)
  const units = useSettings((s) => s.ui.units)
  const unitsPerMeter = useStore((s) => s.game?.unitsPerMeter ?? 1)
  const { count } = framePieces({ width, height }, shape, zoom, unitsPerMeter, units)
  const line = { x: FRAME / 2, y: FRAME / 2, width: width - FRAME, height: height - FRAME, rx: shape === 'round' ? (width - FRAME) / 2 : CORNER - FRAME / 2 }
  return (
    <svg ref={ref} width={width} height={height} className="absolute inset-0" fill="none" aria-hidden="true">
      <rect {...line} stroke="var(--color-panel)" strokeWidth={FRAME} />
      <rect {...line} stroke="var(--color-ink)" strokeWidth={FRAME - 4} pathLength={count} strokeDasharray="1" />
      <rect x={FRAME} y={FRAME} width={width - 2 * FRAME} height={height - 2 * FRAME} rx={line.rx - FRAME / 2} stroke="var(--color-edge)" />
    </svg>
  )
}

/** Where a place is from the middle of the mini-map. */
function offsetOf(s: State, position: Parameters<typeof miniOffset>[2]): Point | null {
  const player = s.snapshot?.local?.position
  return player && s.map ? miniOffset(s.map.projection, player, position, useSettings.getState().ui.hud.zoom, bearingIn(s)) : null
}

/** Where on the frame these people are, in the middle of them; null for those on the map itself. */
function farSpot(s: State, ids: string[], size: Size, shape: MinimapShape): Point | null {
  const spots = ids.flatMap((id) => {
    const at = findMover(s.snapshot, id)?.position
    const spot = at && offsetOf(s, at)
    return spot && beyondFrame(spot, size, shape) ? [onFrame(spot, size, shape)] : []
  })
  if (!spots.length) return null
  const mean = (axis: 'x' | 'y') => spots.reduce((sum, p) => sum + p[axis], 0) / spots.length
  return onFrame({ x: mean('x'), y: mean('y') }, size, shape)
}

/** The players the mini-map doesn't reach, as faces on its frame: several in one direction share one. */
function FarPeople({ size, shape, active }: { size: Size; shape: MinimapShape; active: boolean }) {
  const everyone = usePeople()
  const tracked = useStore((s) => (s.tracked?.kind === 'live' ? s.tracked.id : null))
  const [faces, setFaces] = useState<{ key: string; ids: string[] }[]>([])
  const crowds = useRef<Crowd[]>([])
  useEffect(() => {
    if (!active) return
    const arrange = () => {
      const s = useStore.getState()
      const far = everyone.flatMap((p) => {
        const at = p.id === tracked ? null : farSpot(s, [p.id], size, shape)
        return at ? [{ id: p.id, ...at }] : []
      })
      const { crowds: together, rest } = gather(far, REACH, crowds.current)
      crowds.current = together
      const next = [...rest.map((q) => ({ key: q.id, ids: [q.id] })), ...together.map((c) => ({ key: `crowd-${c.key}`, ids: c.ids }))]
      setFaces((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next))
    }
    arrange()
    const id = setInterval(arrange, ARRANGE_MS)
    return () => clearInterval(id)
  }, [everyone, tracked, size, shape, active])
  return faces.map(({ key, ids }) => {
    const people = everyone.filter((p) => ids.includes(p.id))
    return people.length > 0 && <FarFace key={key} people={people} place={(s) => farSpot(s, ids, size, shape)} active={active} />
  })
}

function FarFace({ people, place, active }: { people: Person[]; place: (s: State) => Point | null; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useDrawn((s) => {
    if (active) put(ref.current, place(s))
  })
  return (
    <div ref={ref} className="absolute">
      {people.length > 1 ? <ManyFaces people={people} size={FACE + 2} number /> : <Face person={people[0]} size={FACE} />}
    </div>
  )
}
