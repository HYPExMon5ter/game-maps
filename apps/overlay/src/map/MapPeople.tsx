// The player and everyone else on the full map, as faces: rings where many stand together,
// and on the frame whoever is out of sight (see `peopleLayout`). React draws a face when who
// is shown as what changes; where it is gets written to the page with each frame the map
// moves and each snapshot.

import type { Map as MlMap } from 'maplibre-gl'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../i18n'
import { pinById } from '../lib/lookup'
import { mapEdges, onMapEdges } from '../lib/mapEdges'
import { eachMover } from '../lib/movers'
import { canWalk, goTo } from '../lib/party/orders'
import { goalOf, isOpen, personPlace, togglePicked, useParty } from '../lib/party/party'
import { personLabel, selectPeople, selectYou, usePeople, YOU, type Person } from '../lib/party/people'
import { bearingOf, toLngLat, type Projection } from '../lib/projection'
import type { Vec3 } from '../lib/protocol'
import { resolveTracked } from '../lib/tracking'
import { useUiScale } from '../lib/uiScale'
import { useMapUi } from '../state/mapUi'
import { doorOnLand } from '../state/outside'
import { useStore } from '../state/store'
import { dragPeople } from '../ui/people/dragPeople'
import { Face, ManyFaces } from '../ui/people/Face'
import { faces, facesMoved } from './faces'
import { frame } from './frame'
import { layoutPeople, pieceRects, sameScene, type PersonPoint, type Piece, type Scene } from './peopleLayout'
import { markPins } from './style'

interface Props {
  map: MlMap
  projection: Projection
  /** Where something is in the 3D view, at its own height. */
  project?: (at: Vec3) => { x: number; y: number } | null
}

/** Names are cut off at this width (also in index.css); whole on the card. */
const NAME_MAX = 150
const NAME_FONT = '600 14px Commissioner, sans-serif'
/** How far apart the dots of a line are. */
const DOT_GAP = 11
/** How often the pins under people's faces and names are looked for (ms): not with every frame. */
const COVER_MS = 200

const measure = document.createElement('canvas').getContext('2d')
const widths = new Map<string, number>()
function nameWidth(name: string): number {
  let width = widths.get(name)
  if (width === undefined) {
    if (measure) measure.font = NAME_FONT
    width = Math.min(NAME_MAX, measure?.measureText(name).width ?? name.length * 8)
    widths.set(name, width)
  }
  return width
}

/**
 * Where the player shows on the map: where they are, but inside a building whose floor plan
 * lies apart from the land (The Long Dark's) and out of view, at its door on the land. Looking
 * at the land, they're in that building, not off the island where its plan is laid out.
 */
function seenAt(position: Vec3, at: (position: Vec3) => { x: number; y: number }, width: number, height: number): Vec3 {
  const { x, y } = at(position)
  if (x >= 0 && y >= 0 && x <= width && y <= height) return position
  return doorOnLand(position) ?? position
}

/** What of the pieces React has to draw again for. */
const signature = (pieces: readonly Piece[]) => pieces.map((p) => `${p.key}:${p.turn === null ? '' : 'edge'}:${p.ids.join()}`).join('|')

export function MapPeople({ map, projection, project }: Props) {
  const uiScale = useUiScale()
  const everyone = usePeople()
  const you = useStore(selectYou)
  const hasYou = useStore((s) => !!s.snapshot?.local)
  const selected = useStore((s) => s.selectedLiveId)
  const crowd = useStore((s) => s.selectedCrowd)
  const picked = useParty((s) => s.picked)
  const root = useRef<HTMLDivElement>(null)
  const lines = useRef<HTMLCanvasElement>(null)
  const [pieces, setPieces] = useState<readonly Piece[]>([])
  const laidOut = useRef<readonly Piece[]>([])
  /** What that was worked out from; null to work it out again whatever has changed. */
  const drawn = useRef<Scene | null>(null)
  const elements = useRef(new Map<string, HTMLElement>())
  /** The map's size, read again only when it changes. */
  const size = useRef<{ width: number; height: number } | null>(null)
  /** Pins whose names are hidden under people's, and the timer that looks for them again. */
  const covered = useRef(new Set<string>())
  const covering = useRef(0)
  const scaledNameWidth = useCallback((name: string) => nameWidth(name) * uiScale, [uiScale])
  const coverSoon = useCallback(() => {
    covering.current ||= window.setTimeout(() => {
      covering.current = 0
      coverPins(map, laidOut.current, { scale: uiScale, nameWidth: scaledNameWidth }, covered.current)
    }, COVER_MS)
  }, [map, uiScale, scaledNameWidth])

  const draw = useCallback(() => {
    const { snapshot, selectedLiveId, selectedPinId, tracked } = useStore.getState()
    const dragged = useMapUi.getState().drag?.ids
    const trackedId = tracked?.kind === 'live' ? tracked.id : null
    const at = (position: Vec3) => {
      const raised = project?.(position)
      return raised ?? map.project(toLngLat(projection, position))
    }
    const numbers = new Map(selectPeople(useStore.getState()).map((p) => [p.id, p.nth]))
    const points: PersonPoint[] = []
    const headings = new Map<string, number>()
    const add = (id: string, name: string, position: Vec3, forward: Vec3 | null | undefined, apart: boolean) => {
      const { x, y } = at(position)
      const heading = forward ? bearingOf(projection, forward) : null
      if (heading !== null) headings.set(id, heading - map.getBearing())
      points.push({ id, name, x, y, apart })
    }
    if (!size.current) size.current = { width: map.getContainer().clientWidth, height: map.getContainer().clientHeight }
    const { width, height } = size.current
    const local = snapshot?.local
    if (local) add(YOU, t('You'), seenAt(local.position, at, width, height), local.forward, true)
    const forwards = new Map(snapshot?.others.map((o) => [o.id, o.forward]))
    eachMover(snapshot, (id, name, _kind, _color, position) => {
      add(id, personLabel({ name, nth: numbers.get(id) ?? null }), position, forwards.get(id), id === selectedLiveId || id === trackedId || !!dragged?.includes(id))
    })
    // Who keeps their own face has their place first.
    points.sort((a, b) => Number(b.apart) - Number(a.apart))
    const pin = tracked && resolveTracked(tracked, snapshot).position
    const keepClear = pin && tracked.kind !== 'live' ? [at(pin)] : []
    const open = selectedPinId && tracked?.kind === 'pin' && tracked.id === selectedPinId ? null : selectedPinId
    if (open) keepClear.push(...pinPoint(open, at))
    const scene: Scene = { people: points, area: { width, height, scale: uiScale, tabs: mapEdges(), keepClear, nameWidth: scaledNameWidth } }
    // Snapshots come many times a second, and most of the time nobody has gone anywhere.
    const moved = !drawn.current || !sameScene(drawn.current, scene)
    if (moved) {
      drawn.current = scene
      const next = layoutPeople(points, scene.area, laidOut.current)
      const changed = signature(next) !== signature(laidOut.current)
      laidOut.current = next
      if (changed) setPieces(next)
    }
    // Who stands still may still look around.
    for (const piece of laidOut.current) {
      const el = elements.current.get(piece.key)
      if (el) place(el, piece, headings)
    }
    if (moved) {
      facesMoved(laidOut.current)
      coverSoon()
    }
    if (lines.current) drawLines(lines.current, { width, height, scale: uiScale, at })
  }, [map, projection, project, uiScale, scaledNameWidth, coverSoon])

  // New faces are put where they belong before they're seen.
  useLayoutEffect(() => {
    elements.current = new Map([...root.current!.querySelectorAll<HTMLElement>('[data-face]')].map((el) => [el.dataset.face!, el]))
    drawn.current = null
    draw()
  }, [draw, pieces, everyone, hasYou])

  useEffect(() => {
    let frame = 0
    // With the map's own frame while it moves; else with the next one of the page.
    let due = false
    const now = () => {
      if (!due) return
      due = false
      draw()
    }
    const soon = () => {
      if (due) return
      due = true
      frame = requestAnimationFrame(now)
    }
    const moved = () => void (due = true)
    const resized = () => {
      size.current = null
      soon()
    }
    // The map draws itself again for new pins as well, which may be under someone standing still.
    const rendered = () => {
      now()
      if (laidOut.current.length) coverSoon()
    }
    map.on('move', moved)
    map.on('render', rendered)
    map.on('resize', resized)
    const unsubscribe = [
      useStore.subscribe((s, prev) => {
        if (s.snapshot !== prev.snapshot || s.tracked !== prev.tracked || s.selectedLiveId !== prev.selectedLiveId || s.selectedPinId !== prev.selectedPinId) soon()
      }),
      useMapUi.subscribe((s, prev) => {
        if (s.drag !== prev.drag) soon()
      }),
      useParty.subscribe(soon),
      onMapEdges(soon),
    ]
    // What went before this (see below) let go of everyone's place.
    drawn.current = null
    soon()
    const hidden = covered.current
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(covering.current)
      covering.current = 0
      map.off('move', moved)
      map.off('render', rendered)
      map.off('resize', resized)
      for (const stop of unsubscribe) stop()
      facesMoved([])
      if (map.getSource('pins')) markPins(map, 'covered', hidden, new Set())
    }
  }, [map, draw, coverSoon])

  // Before the map hears of it: it would pan, or open a card for the spot underneath.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const personAt = (e: Event) => (e.target as Element).closest<HTMLElement>('[data-face]')
    const press = (e: PointerEvent) => {
      const id = personAt(e)?.dataset.person
      if (!id) return
      const person = id === YOU ? null : selectPeople(useStore.getState()).find((p) => p.id === id)
      if (id === YOU || person?.way || (person && canWalk(person))) dragPeople(e, id)
    }
    const stop = (e: Event) => {
      if (personAt(e)) e.stopPropagation()
    }
    const open = (e: Event) => {
      const face = personAt(e)
      if (!face) return
      e.preventDefault()
      e.stopPropagation()
      openFace(face.dataset.face!, (e as MouseEvent).ctrlKey, map, projection)
    }
    el.addEventListener('pointerdown', press)
    for (const type of ['mousedown', 'touchstart', 'dblclick']) el.addEventListener(type, stop)
    for (const type of ['click', 'contextmenu']) el.addEventListener(type, open)
    return () => {
      el.removeEventListener('pointerdown', press)
      for (const type of ['mousedown', 'touchstart', 'dblclick']) el.removeEventListener(type, stop)
      for (const type of ['click', 'contextmenu']) el.removeEventListener(type, open)
    }
  }, [map, projection])

  const byId = new Map(everyone.map((p) => [p.id, p]))
  if (hasYou) byId.set(YOU, you)
  return createPortal(
    <div ref={root} className="map-people">
      <canvas ref={lines} />
      {pieces.map((piece) => {
        const people = piece.ids.map((id) => byId.get(id)).filter((p): p is Person => !!p)
        if (!people.length) return null
        const open = piece.ids.some((id) => id === selected || crowd?.includes(id))
        return <PieceView key={piece.key} piece={piece} people={people} open={open} picked={piece.ids.some((id) => picked.includes(id))} uiScale={uiScale} />
      })}
    </div>,
    map.getCanvasContainer(),
  )
}

/**
 * Faces of a person, or of several as a ring. Sizes are the mock-up's, at the interface's scale.
 * Drawn again only when who it shows or how changes: where it is, is written by `place`.
 */
const PieceView = memo(PieceFaces, (a, b) =>
  a.piece.key === b.piece.key &&
  (a.piece.turn === null) === (b.piece.turn === null) &&
  a.open === b.open &&
  a.picked === b.picked &&
  a.uiScale === b.uiScale &&
  a.people.length === b.people.length &&
  a.people.every((p, i) => p === b.people[i]),
)

function PieceFaces({ piece, people, open, picked, uiScale }: { piece: Piece; people: Person[]; open: boolean; picked: boolean; uiScale: number }) {
  const [person] = people
  const one = people.length === 1
  const edge = piece.turn !== null
  const isYou = person.id === YOU
  const move = useParty((s) => (one ? s.moves[person.id] : undefined))
  const label = isYou ? t('You') : one ? personLabel(person) : t('{{count}} people', { count: people.length })
  return (
    <button
      type="button"
      tabIndex={-1}
      data-face={piece.key}
      data-person={one ? person.id : undefined}
      data-edge={edge || undefined}
      data-open={open || undefined}
      data-picked={picked || undefined}
      aria-label={edge ? t('{{name}}, out of sight', { name: label }) : label}
      className="player-remote-clickable map-face"
    >
      <span style={{ zoom: uiScale }} className="relative grid place-items-center">
        {one && <i className="map-face-cone" style={{ color: person.color }} />}
        {edge && <i className="map-face-pointer" />}
        {one ? <Face person={person} size={edge ? 30 : isYou ? 42 : 38} move={move} onMap /> : <ManyFaces people={people} size={edge ? 32 : 42} />}
        <b className="map-face-name">{one ? (isYou ? t('You') : <><bdi>{person.name}</bdi>{person.nth !== null && ` ${person.nth}`}</>) : edge ? t('{{count}} people', { count: people.length }) : `${personLabel(person)} +${people.length - 1}`}</b>
      </span>
    </button>
  )
}

/** What each face was last given: reading a style back costs more than keeping it. */
const placed = new WeakMap<HTMLElement, string>()

/** Puts a face in its place. Its name's side and the way it looks are for the style sheet. */
function place(el: HTMLElement, piece: Piece, headings: Map<string, number>) {
  const transform = `translate(${piece.x.toFixed(1)}px, ${piece.y.toFixed(1)}px) translate(-50%, -50%)`
  if (placed.get(el) !== transform) {
    el.style.transform = transform
    placed.set(el, transform)
  }
  const side = piece.nameSide ?? 'none'
  if (el.dataset.name !== side) el.dataset.name = side
  const heading = piece.turn ?? (piece.ids.length === 1 ? headings.get(piece.key) : undefined)
  const turn = heading === undefined ? '' : `${Math.round(heading)}deg`
  if (el.dataset.turn === turn) return
  el.dataset.turn = turn
  el.style.setProperty('--turn', turn || '0deg')
}

/** What a click on a face does: opens its card, ticks them, or goes to who's out of sight. */
function openFace(key: string, tick: boolean, map: MlMap, projection: Projection) {
  const piece = [...faces.values()].find((p) => p.key === key)
  if (!piece) return
  const state = useStore.getState()
  const [id] = piece.ids
  const { placing } = useMapUi.getState()
  if (placing && !placing.includes(id)) {
    useMapUi.setState({ placing: null })
    return goTo(placing, id === YOU ? null : personPlace(id))
  }
  if (piece.turn !== null) return frame(piece.ids, map, projection)
  if (piece.ids.length > 1) {
    const open = piece.ids.some((other) => state.selectedCrowd?.includes(other))
    return open ? state.clearSelection() : state.selectCrowd(piece.ids)
  }
  if (tick && id !== YOU && selectPeople(state).find((p) => p.id === id)?.way) return togglePicked(id)
  if (state.selectedLiveId === id) state.clearSelection()
  else state.selectLive(id)
}

/**
 * Hides the names of pins that a face or a name is on, as their names would be drawn over each
 * other. `covered`: those hidden now, kept up to date here.
 */
function coverPins(map: MlMap, pieces: readonly Piece[], area: Parameters<typeof pieceRects>[1], covered: Set<string>) {
  if (!map.getLayer('pins')) return
  const under = new Set<string>()
  for (const piece of pieces) {
    for (const r of pieceRects(piece, area)) {
      for (const pin of map.queryRenderedFeatures([[r.left, r.top], [r.right, r.bottom]], { layers: ['pins'] })) {
        if (pin.id !== undefined) under.add(String(pin.id))
      }
    }
  }
  markPins(map, 'covered', covered, under)
}

/** The open pin, for names to keep clear of. */
function pinPoint(id: string, at: (position: Vec3) => { x: number; y: number }) {
  const { gamePins, user, friendPins } = useStore.getState()
  for (const pins of [user.customPins, friendPins, gamePins]) {
    const pin = pinById(pins, id)
    if (pin) return [at(pin.position)]
  }
  return []
}

type At = (position: Vec3) => { x: number; y: number }

/** Who is on the way and where to, in their colour: dotted while they're asked, then straight. */
function drawLines(canvas: HTMLCanvasElement, { width, height, scale, at }: { width: number; height: number; scale: number; at: At }) {
  const { drag } = useMapUi.getState()
  const { moves } = useParty.getState()
  const open = Object.entries(moves).filter(([, move]) => isOpen(move))
  const shown = open.length > 0 || !!drag?.drop
  canvas.style.display = shown ? '' : 'none'
  if (!shown) return
  const ratio = devicePixelRatio
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
  }
  const c = canvas.getContext('2d')
  if (!c) return
  c.setTransform(ratio, 0, 0, ratio, 0, 0)
  c.clearRect(0, 0, width, height)
  const state = useStore.getState()
  const people = selectPeople(state)
  const color = (id: string) => (id === YOU ? selectYou(state) : people.find((p) => p.id === id))?.color ?? '#ffffff'
  const drawn = new Set<string>()
  const line = (id: string, to: { x: number; y: number } | undefined, straight: boolean) => {
    const from = faces.get(id)
    if (!from || !to) return
    // One line for people who start from the same ring.
    const key = [from.x, from.y, to.x, to.y].map(Math.round).join()
    if (drawn.has(key)) return
    drawn.add(key)
    c.beginPath()
    c.moveTo(from.x, from.y)
    if (straight) c.lineTo(to.x, to.y)
    else c.quadraticCurveTo((from.x + to.x) / 2, (from.y + to.y) / 2 - Math.hypot(to.x - from.x, to.y - from.y) * 0.22, to.x, to.y)
    c.lineCap = 'round'
    c.setLineDash([0.1, DOT_GAP * scale])
    c.strokeStyle = 'rgb(8 14 11 / 0.5)'
    c.lineWidth = 7 * scale
    c.stroke()
    c.strokeStyle = color(id)
    c.lineWidth = 4.6 * scale
    c.stroke()
    c.setLineDash([])
  }
  for (const [id, move] of open) {
    const goal = goalOf(id)
    line(id, goal ? at(goal) : faces.get(YOU), move.state === 'going')
  }
  if (!drag?.drop) return
  const { to, personId } = drag.drop
  const target = personId ? faces.get(personId) : to?.destination.position && at(to.destination.position)
  if (!target) return
  for (const id of drag.ids) line(id, target, false)
  c.beginPath()
  c.arc(target.x, target.y, (personId ? 27 : drag.drop.here ? 13 : 20) * scale, 0, Math.PI * 2)
  for (const [style, size] of [['rgb(8 14 11 / 0.6)', 8], ['#fff', 6], [color(drag.ids[0]), 3.4]] as const) {
    c.strokeStyle = style
    c.lineWidth = size * scale
    c.stroke()
  }
}
