// Flying a 3D view like a drone (see `lib/fly.ts`): the keys and the controller's sticks move
// it, holding the right mouse button and moving the mouse looks around. A frame loop runs only
// while it moves.

import { Flight, isFlyKey, isStill, LOOK_PER_PIXEL, NO_THRUST, thrustOf, type Thrust } from '../lib/fly'
import { hasModal } from '../lib/focusNav'
import type { ControllerState } from '../lib/protocol'

/** A view's camera, as flying moves it. */
export interface FlyCamera {
  /** How far a second at full speed goes, in the view's units (see `flySpeed`). */
  speed(): number
  /** Moves the camera this far along the view (see `alongView`), in the view's units. */
  fly(by: Thrust): void
  /** Turns and tilts where it looks, by degrees: right and up are positive. */
  look(turn: number, tilt: number): void
  /** Flying or looking around has begun: following a player ends. */
  started(): void
  /** It has come to a stop. */
  stopped(): void
}

/** With a stick or trigger all the way, degrees a second. */
const TURN_SPEED = 110
const TILT_SPEED = 55
/** The longest a frame counts for, or the view would jump after a hiccup. */
const MAX_FRAME_MS = 50
/** Pointer travel that turns a right click into looking around (CSS pixels). */
const CLICK_SLOP = 4

/** Slow near the middle of a stick, to aim, and full speed at its edge. */
const ease = (v: number) => v * Math.abs(v)

/** Flies a view's camera with the keyboard and the controller. */
export class FlyControls {
  #camera: FlyCamera
  #view: HTMLElement
  #flight = new Flight()
  #held = new Set<string>()
  /** The controller's sticks and triggers, while they're off their rest. */
  #pad: ControllerState | null = null
  #frame = 0
  #last = 0
  #flying = false

  /** `view`: the keys are for it while it, or nothing, has the focus. */
  constructor(camera: FlyCamera, view: HTMLElement) {
    this.#camera = camera
    this.#view = view
    window.addEventListener('keydown', this.#down)
    window.addEventListener('keyup', this.#up)
    window.addEventListener('blur', this.#letGo)
  }

  /** What the controller does now; null at rest, or while it's busy elsewhere. */
  drive(pad: ControllerState | null) {
    this.#pad = pad
    if (pad) this.#wake()
  }

  /** Stops at once, as something else moves the camera. */
  stop() {
    this.#flight.stop()
    this.#pad = null
    this.#held.clear()
  }

  dispose() {
    cancelAnimationFrame(this.#frame)
    window.removeEventListener('keydown', this.#down)
    window.removeEventListener('keyup', this.#up)
    window.removeEventListener('blur', this.#letGo)
  }

  /** The keys are the view's: no text field, button or dialog has them. */
  #ours() {
    const el = document.activeElement
    return (!el || el === document.body || this.#view.contains(el)) && !hasModal()
  }

  #down = (e: KeyboardEvent) => {
    // Taken already, as by a zoom key set to one of them.
    if (e.defaultPrevented || e.altKey || e.metaKey || !isFlyKey(e.code) || !this.#ours()) return
    e.preventDefault()
    if (e.repeat && this.#held.has(e.code)) return
    this.#held.add(e.code)
    this.#wake()
  }

  #up = (e: KeyboardEvent) => {
    this.#held.delete(e.code)
  }

  #letGo = () => this.#held.clear()

  #wake() {
    if (this.#frame) return
    this.#last = performance.now()
    this.#frame = requestAnimationFrame(this.#tick)
  }

  #tick = (now: number) => {
    this.#frame = 0
    const ms = Math.min(Math.max(now - this.#last, 0), MAX_FRAME_MS)
    this.#last = now
    if (this.#held.size && !this.#ours()) this.#held.clear()
    const pad = this.#pad
    const push = pad ? { forward: ease(pad.left[1]), right: ease(pad.left[0]), up: ease(pad.triggers[1]) - ease(pad.triggers[0]) } : NO_THRUST
    const thrust = thrustOf(this.#held, push)
    const turn = pad ? ease(pad.right[0]) * TURN_SPEED : 0
    const tilt = pad ? ease(pad.right[1]) * TILT_SPEED : 0
    const going = !isStill(thrust) || turn !== 0 || tilt !== 0
    if (going && !this.#flying) {
      this.#flying = true
      this.#camera.started()
    }
    if (going || this.#flight.moving) {
      const gone = this.#flight.step(thrust, ms)
      const speed = this.#camera.speed()
      if (!isStill(gone)) this.#camera.fly({ forward: gone.forward * speed, right: gone.right * speed, up: gone.up * speed })
      if (turn || tilt) this.#camera.look((turn * ms) / 1000, (tilt * ms) / 1000)
    }
    if (going || this.#flight.moving) this.#frame = requestAnimationFrame(this.#tick)
    else if (this.#flying) {
      this.#flying = false
      this.#camera.stopped()
    }
  }
}

/**
 * Looking around with the mouse: moved with the right button held, it turns and tilts the view.
 * Let go without moving, it's still a right click: `dragged` says which it was, until the next
 * press.
 */
export function lookWithMouse(el: HTMLElement, camera: Pick<FlyCamera, 'look' | 'started' | 'stopped'>): { dragged(): boolean; dispose(): void } {
  let down: { x: number; y: number; id: number } | null = null
  let dragged = false
  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 2) return
    down = { x: e.clientX, y: e.clientY, id: e.pointerId }
    dragged = false
  }
  const onMove = (e: PointerEvent) => {
    if (!down || e.pointerId !== down.id) return
    if (!(e.buttons & 2)) return end()
    const dx = e.clientX - down.x
    const dy = e.clientY - down.y
    if (!dragged) {
      if (Math.hypot(dx, dy) <= CLICK_SLOP) return
      dragged = true
      el.setPointerCapture(e.pointerId)
      camera.started()
    }
    down = { ...down, x: e.clientX, y: e.clientY }
    camera.look(dx * LOOK_PER_PIXEL, -dy * LOOK_PER_PIXEL)
  }
  const end = () => {
    if (down && el.hasPointerCapture(down.id)) el.releasePointerCapture(down.id)
    if (down && dragged) camera.stopped()
    down = null
  }
  const onUp = (e: PointerEvent) => {
    if (down && e.pointerId === down.id && e.button === 2) end()
  }
  el.addEventListener('pointerdown', onDown)
  el.addEventListener('pointermove', onMove)
  el.addEventListener('pointerup', onUp)
  el.addEventListener('pointercancel', end)
  return {
    dragged: () => dragged,
    dispose() {
      end()
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', onUp)
      el.removeEventListener('pointercancel', end)
    },
  }
}
