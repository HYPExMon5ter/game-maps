// The full map with a controller: the map moves under a cursor in its middle, which hovers
// and clicks as a mouse would there. Zooming and "center on me" go by the middle as well, so
// what's under the cursor stays there.

import type { ControllerState } from '../lib/protocol'
import type { Direction } from '../lib/controller'
import { useStore } from '../state/store'
import { mapHandle, view3dHandle } from './handle'
import { PIN_LAYERS } from './style'

/** At full tilt: screen heights, zoom levels and degrees per second. */
const PAN_SPEED = 1
const ZOOM_SPEED = 2
const TURN_SPEED = 110
const TILT_SPEED = 55
/** Closer to the middle than this, a pin is where the cursor already is (CSS pixels). */
const HERE = 8
/** How much of the screen's height the D-pad moves by with no pin that way. */
const STEP = 0.25
const STEP_MS = 180

/** Slow near the middle of the stick, to aim, and full speed at its edge. */
const ease = (v: number) => v * Math.abs(v)

/** The map's middle, where the cursor is. */
function middleOf(canvas: HTMLCanvasElement) {
  const box = canvas.getBoundingClientRect()
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
}

function mouse(target: Element, type: string, at: { x: number; y: number }, button = 0) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button, view: window }))
}

/** Shows the name of what's under the cursor. */
export function hover() {
  const cave = view3dHandle.current
  if (cave) return cave.hover(cave.canvas.clientWidth / 2, cave.canvas.clientHeight / 2)
  const canvas = mapHandle.current?.getCanvas()
  if (canvas) mouse(canvas, 'mousemove', middleOf(canvas))
}

/** Takes the name away while the controller is elsewhere: it would cover what's open. */
export function stopHover() {
  const canvas = view3dHandle.current?.canvas ?? mapHandle.current?.getCanvas()
  for (const type of ['pointerleave', 'mouseout']) canvas?.dispatchEvent(new MouseEvent(type, { bubbles: true }))
}

/** Moves, zooms, turns and tilts the map as the sticks and triggers say. `ms`: for how long. */
export function driveMap({ left, right, triggers }: ControllerState, ms: number) {
  const s = ms / 1000
  const zoom = (ease(triggers[1]) - ease(triggers[0])) * ZOOM_SPEED * s
  const turn = -ease(right[0]) * TURN_SPEED * s
  const tilt = -ease(right[1]) * TILT_SPEED * s
  const cave = view3dHandle.current
  if (cave) {
    const px = cave.canvas.clientHeight * PAN_SPEED * s
    if (left[0] || left[1]) cave.pan(ease(left[0]) * px, ease(left[1]) * px)
    if (turn || tilt) cave.turn(turn, tilt)
    if (zoom) cave.zoom(zoom * 2)
    return hover()
  }
  const map = mapHandle.current
  if (!map) return
  const px = map.getCanvas().clientHeight * PAN_SPEED * s
  const moved = left[0] !== 0 || left[1] !== 0
  if (moved) letGo()
  const at = map.project(map.getCenter())
  // Only the 3D view turns (see `useTerrain`).
  const turns = map.dragRotate.isEnabled()
  if (!moved && !zoom && !(turns && (turn || tilt))) return
  map.jumpTo({
    ...(moved && { center: map.unproject([at.x + ease(left[0]) * px, at.y - ease(left[1]) * px]) }),
    zoom: map.getZoom() + zoom,
    ...(turns && { bearing: map.getBearing() - turn, pitch: Math.min(Math.max(map.getPitch() - tilt, 0), map.getMaxPitch()) }),
  })
  hover()
}

/** Stops following anyone, as dragging the map does. */
function letGo() {
  const s = useStore.getState()
  if (s.followPlayer) s.setFollowPlayer(false)
  if (s.followId) s.setFollow(null)
}

interface Point {
  x: number
  y: number
}

/** The nearest point that way from the middle. One off to the side counts as further away. */
export function nearestThatWay<T extends Point>(points: T[], from: Point, direction: Direction): T | null {
  let best: T | null = null
  let least = Infinity
  for (const p of points) {
    const right = p.x - from.x
    const down = p.y - from.y
    const along = { right, left: -right, down, up: -down }[direction]
    const aside = Math.abs(direction === 'left' || direction === 'right' ? down : right)
    if (along < HERE || aside > along) continue
    const distance = along + 2 * aside
    if (distance < least) {
      least = distance
      best = p
    }
  }
  return best
}

/** Brings the next pin, player or companion that way under the cursor; with none, moves on. */
export function stepMap(direction: Direction) {
  const cave = view3dHandle.current
  const [right, up] = { left: [-1, 0], right: [1, 0], up: [0, 1], down: [0, -1] }[direction]
  if (cave) {
    const px = cave.canvas.clientHeight * STEP
    cave.pan(right * px, up * px)
    return hover()
  }
  const map = mapHandle.current
  // Held down: one at a time.
  if (!map || map.isMoving()) return
  const { clientWidth: width, clientHeight: height } = map.getCanvas()
  const layers = PIN_LAYERS.filter((id) => map.getLayer(id))
  const pins: Point[] = map.queryRenderedFeatures({ layers }).flatMap(({ geometry }) => (geometry.type === 'Point' ? [map.project(geometry.coordinates as [number, number])] : []))
  const box = map.getCanvas().getBoundingClientRect()
  const players = [...map.getCanvasContainer().querySelectorAll('.player-remote-clickable')].map((el): Point => {
    // The dot, above the name.
    const dot = (el.firstElementChild ?? el).getBoundingClientRect()
    return { x: dot.left + dot.width / 2 - box.left, y: dot.top + dot.height / 2 - box.top }
  })
  const from = { x: width / 2, y: height / 2 }
  const to = nearestThatWay([...pins, ...players], from, direction) ?? { x: from.x + right * height * STEP, y: from.y - up * height * STEP }
  letGo()
  void map.once('moveend', hover)
  map.easeTo({ center: map.unproject([to.x, to.y]), duration: STEP_MS })
}

/** What's under the cursor: a player's marker, or the map. */
function target(canvas: HTMLCanvasElement, at: Point): Element {
  const el = document.elementFromPoint(at.x, at.y)
  return el && mapHandle.current?.getCanvasContainer().contains(el) ? el : canvas
}

/** Opens what's under the cursor, as a click does: a pin, someone, or the spot itself. */
export function chooseOnMap() {
  const cave = view3dHandle.current
  if (cave) {
    const { selectedPinId, selectedLiveId } = useStore.getState()
    const before = selectedPinId ?? selectedLiveId
    cave.choose(cave.canvas.clientWidth / 2, cave.canvas.clientHeight / 2)
    const after = useStore.getState()
    if (before === null && after.selectedPinId === null && after.selectedLiveId === null) cardOnMap()
    return
  }
  const canvas = mapHandle.current?.getCanvas()
  if (!canvas) return
  const at = middleOf(canvas)
  const el = target(canvas, at)
  for (const type of ['mousedown', 'mouseup', 'click']) mouse(el, type, at)
}

/** What a right click opens under the cursor: always a card, where a click may only close one. */
export function cardOnMap() {
  const cave = view3dHandle.current
  if (cave) return cave.openMenu(cave.canvas.clientWidth / 2, cave.canvas.clientHeight / 2)
  const canvas = mapHandle.current?.getCanvas()
  if (!canvas) return
  const at = middleOf(canvas)
  const el = target(canvas, at)
  // MapLibre hears of it once the right button is let go.
  for (const type of ['mousedown', 'mouseup', 'contextmenu']) mouse(el, type, at, 2)
}
