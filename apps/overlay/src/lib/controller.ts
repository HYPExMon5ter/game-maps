// The player's controller, as the agent inside the game sends it while the map is open (see
// `crates/agent/src/controller.rs`): what its sticks and buttons mean for the map, and
// whether the map is being used with it right now.

import { create } from 'zustand'
import type { ControllerState } from './protocol'

/** The names an Xbox controller has for them, with their bits in `ControllerState.buttons`. */
const BITS = {
  up: 0x1,
  down: 0x2,
  left: 0x4,
  right: 0x8,
  start: 0x10,
  view: 0x20,
  leftStick: 0x40,
  rightStick: 0x80,
  lb: 0x100,
  rb: 0x200,
  a: 0x1000,
  b: 0x2000,
  x: 0x4000,
  y: 0x8000,
} as const

export type Button = keyof typeof BITS
export type Direction = 'up' | 'down' | 'left' | 'right'
/** What a controller has to press on: for showing which one does what. */
export type ControllerKey = Exclude<Button, Direction | 'leftStick' | 'rightStick'> | 'dpad' | 'left' | 'right' | 'triggers'

const BUTTONS = Object.keys(BITS) as Button[]
const DIRECTIONS: Direction[] = ['up', 'down', 'left', 'right']
const BOTH_STICKS = BITS.leftStick | BITS.rightStick

/** A direction held this long starts repeating, this often. */
const REPEAT_AFTER_MS = 380
const REPEAT_EVERY_MS = 85
/** How far a stick goes before it counts as a direction, and how far back before it doesn't. */
const STICK_ON = 0.6
const STICK_OFF = 0.4
/** Both sticks held in this long close the map, as they open it. */
const CLOSE_AFTER_MS = 400
/** The longest a frame counts for, or the map would jump after a hiccup. */
const MAX_FRAME_MS = 50

export interface ControllerHandlers {
  press(button: Exclude<Button, Direction>): void
  /** The D-pad, or with `stick` the left stick pushed that way. `repeat`: still held. */
  step(direction: Direction, stick: boolean, repeat: boolean): void
  /** Both sticks have been held in. */
  bothSticks(): void
  /** Every frame while a stick or trigger is off its rest; `ms` since the last one. */
  move(state: ControllerState, ms: number): void
  /** The sticks and triggers are back at rest, or the map was closed. */
  rest(): void
}

const atRest = (s: ControllerState) => s.left[0] === 0 && s.left[1] === 0 && s.right[0] === 0 && s.right[1] === 0 && s.triggers[0] === 0 && s.triggers[1] === 0
const isNeutral = (s: ControllerState) => s.buttons === 0 && atRest(s)

/** The way a stick is pushed. `held`: where it was pushed until now. */
export function stickDirection([x, y]: [number, number], held: Direction | null = null): Direction | null {
  const reach = { right: x, left: -x, up: y, down: -y }
  if (held && reach[held] > STICK_OFF) return held
  const way: Direction = Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : y > 0 ? 'up' : 'down'
  return reach[way] > STICK_ON ? way : null
}

/**
 * Turns what the controller is doing into what to do about it. Runs a frame loop only while
 * something is held.
 */
export class ControllerInput {
  #handlers: ControllerHandlers
  #state: ControllerState | null = null
  /** Held since before the map opened: not meant for the map. */
  #ignored = 0
  #frame = 0
  #last = 0
  #held: { direction: Direction; stick: boolean; next: number } | null = null
  #stick: Direction | null = null
  /** When both sticks were pressed; `null` once that did something. */
  #sticksAt: number | null = null

  constructor(handlers: ControllerHandlers) {
    this.#handlers = handlers
  }

  receive(state: ControllerState, now = performance.now()) {
    const before = this.#state?.buttons ?? 0
    if (this.#state && !atRest(this.#state) && atRest(state)) this.#handlers.rest()
    if (!this.#state) this.#ignored = state.buttons
    this.#ignored &= state.buttons
    this.#state = state
    const down = state.buttons & ~this.#ignored
    const pressed = down & ~before
    const both = (down & BOTH_STICKS) === BOTH_STICKS
    if (both && (pressed & BOTH_STICKS) !== 0) this.#sticksAt = now
    else if (!both) this.#sticksAt = null
    for (const button of BUTTONS) {
      if (!(pressed & BITS[button])) continue
      if (DIRECTIONS.includes(button as Direction)) this.#step(button as Direction, false, now)
      else this.#handlers.press(button as Exclude<Button, Direction>)
    }
    if (this.#held && !this.#held.stick && !(down & BITS[this.#held.direction])) this.#held = null
    const stick = stickDirection(state.left, this.#stick)
    if (stick !== this.#stick) {
      this.#stick = stick
      if (stick) this.#step(stick, true, now)
      else if (this.#held?.stick) this.#held = null
    }
    if (this.#busy() && !this.#frame) {
      this.#last = now
      this.#frame = requestAnimationFrame(this.#tick)
    }
  }

  /** The map was closed. What's held when it opens again starts over. */
  reset() {
    cancelAnimationFrame(this.#frame)
    this.#frame = 0
    if (this.#state && !atRest(this.#state)) this.#handlers.rest()
    this.#state = this.#held = this.#stick = this.#sticksAt = null
    this.#ignored = 0
  }

  #step(direction: Direction, stick: boolean, now: number) {
    this.#held = { direction, stick, next: now + REPEAT_AFTER_MS }
    this.#handlers.step(direction, stick, false)
  }

  #busy = () => this.#state !== null && (!atRest(this.#state) || this.#held !== null || this.#sticksAt !== null)

  #tick = (now: number) => {
    this.#frame = 0
    const state = this.#state
    if (!state) return
    const ms = Math.min(Math.max(now - this.#last, 0), MAX_FRAME_MS)
    this.#last = now
    if (this.#held && now >= this.#held.next) {
      this.#held.next = now + REPEAT_EVERY_MS
      this.#handlers.step(this.#held.direction, this.#held.stick, true)
    }
    if (this.#sticksAt !== null && now - this.#sticksAt >= CLOSE_AFTER_MS) {
      this.#sticksAt = null
      this.#handlers.bothSticks()
    }
    if (!atRest(state)) this.#handlers.move(state, ms)
    if (this.#state && this.#busy()) this.#frame = requestAnimationFrame(this.#tick)
  }
}

/** Whether the controller was used last, and not a mouse, a finger or the keyboard. */
export const useController = create<{ inUse: boolean }>(() => ({ inUse: false }))
export const controllerInUse = (): boolean => useController.getState().inUse

function setInUse(inUse: boolean) {
  if (controllerInUse() === inUse) return
  useController.setState({ inUse })
  document.documentElement.toggleAttribute('data-controller', inUse)
}

/** Notes that the controller did something. At rest it did nothing. */
export function controllerUsed(state: ControllerState) {
  if (!isNeutral(state)) setInUse(true)
}

/** A mouse is being moved once it was this many times, no further apart than this. */
const MOVES = 4
const MOVING_MS = 100

/** Notices the player going back to a mouse, a finger or the keyboard. */
export function watchOtherInput(page: Window = window): () => void {
  let moves = 0
  let last = { x: 0, y: 0, at: -Infinity }
  const other = (e: Event) => {
    if (e.isTrusted) setInUse(false)
  }
  const moved = (e: PointerEvent) => {
    // Browsers report a mouse that lies still when the page moves under it, and gamescope
    // puts it elsewhere as windows open: only a hand moves it several times in a row.
    if (e.screenX === last.x && e.screenY === last.y) return
    moves = e.timeStamp - last.at < MOVING_MS ? moves + 1 : 1
    last = { x: e.screenX, y: e.screenY, at: e.timeStamp }
    if (moves >= MOVES) other(e)
  }
  page.addEventListener('pointermove', moved, true)
  for (const type of OTHER_INPUT) page.addEventListener(type, other, true)
  return () => {
    page.removeEventListener('pointermove', moved, true)
    for (const type of OTHER_INPUT) page.removeEventListener(type, other, true)
  }
}

const OTHER_INPUT = ['pointerdown', 'keydown', 'wheel'] as const
