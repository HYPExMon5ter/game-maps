// Getting around the launcher without a mouse. The arrow keys go to the nearest control that
// way, as Tab goes to the next, and a controller does the same: its D-pad and left stick move,
// A presses, B goes back. The map gets its controller from the game (see `ui/useControllerInput`);
// the launcher is a window of its own, so it reads one through the browser, and only while it's
// the window in front: a button pressed for the game never presses one here.
//
// Marks: the launcher is `data-interface` and one `data-area` (see `lib/focusNav`); dialogs keep
// the focus inside them.

import { useEffect, type RefObject } from 'react'
import { ControllerInput, controllerUsed, watchOtherInput, type Direction } from '../lib/controller'
import { focusedControl, goBack, hasModal, moveFocus, pressFocused, scrollFocused } from '../lib/focusNav'
import type { ControllerState } from '../lib/protocol'
import { isTextField, keyboardInput, typeInto } from '../lib/typing'

const ARROWS: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }
/** How fast the right stick scrolls (CSS pixels per second), as on the map. */
const SCROLL_SPEED = 1100

/** Where to start in the launcher, or in the dialog over it: what it's for (`data-first`, such as
 * Play), else its first button. */
function focusFirst(root: HTMLElement) {
  const scope = document.querySelector<HTMLElement>('dialog[open]') ?? root
  const first = scope.querySelector<HTMLElement>('[data-first]:not(:disabled)') ?? scope.querySelector<HTMLElement>('main button:not(:disabled), button:not(:disabled)')
  first?.focus()
}

/** Whether the arrow key is the control's own: moving in a text, changing a list's choice or a
 * slider. A line of text has no use for up and down. */
function ownsArrow(el: Element | null, direction: Direction): boolean {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && el.type === 'range')) return true
  return isTextField(el) && (direction === 'left' || direction === 'right')
}

/** The standard layout's buttons as XInput's bits (see `lib/controller`). */
const BUTTON_BITS = [0x1000, 0x2000, 0x4000, 0x8000, 0x100, 0x200, 0, 0, 0x20, 0x10, 0x40, 0x80, 0x1, 0x2, 0x4, 0x8]

/** A browser gamepad as the agent would send it. Up is positive here, down is in the browser. */
export function gamepadState(pad: Pick<Gamepad, 'buttons' | 'axes'>): ControllerState {
  let buttons = 0
  pad.buttons.forEach((b, i) => {
    if (b.pressed) buttons |= BUTTON_BITS[i] ?? 0
  })
  const axis = (i: number) => {
    const v = pad.axes[i] ?? 0
    return Math.abs(v) < 0.15 ? 0 : v
  }
  return { buttons, left: [axis(0), -axis(1)], right: [axis(2), -axis(3)], triggers: [pad.buttons[6]?.value ?? 0, pad.buttons[7]?.value ?? 0] }
}

/** `onBack`: B with no dialog open: out of the settings, or off the control it's on. */
export function useLauncherNav(root: RefObject<HTMLElement | null>, onBack: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const direction = ARROWS[e.key]
      const el = root.current
      if (!direction || !el || e.altKey || e.ctrlKey || e.metaKey || ownsArrow(document.activeElement, direction)) return
      e.preventDefault()
      if (focusedControl()) moveFocus(direction)
      else focusFirst(el)
    }
    // Before a dialog's own handler, which keeps its keys from the page.
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [root])

  useEffect(() => {
    const input = new ControllerInput({
      press(button) {
        if (keyboardInput.current) return keyboardInput.current.press(button)
        const el = root.current
        const control = focusedControl()
        if (button === 'a') {
          // A list's choices open in a window of the system's: A steps through them instead.
          if (isTextField(control)) return typeInto(control)
          if (control) return pressFocused()
          if (el) focusFirst(el)
        } else if (button === 'b') {
          if (hasModal()) goBack()
          else onBack()
        } else if (button === 'y') {
          document.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
        }
      },
      step(direction) {
        if (keyboardInput.current) return keyboardInput.current.step(direction)
        if (focusedControl()) moveFocus(direction)
        else if (root.current) focusFirst(root.current)
      },
      bothSticks() {},
      move(state, ms) {
        if (state.right[1]) scrollFocused((-state.right[1] * SCROLL_SPEED * ms) / 1000)
      },
      rest() {},
    })
    let frame = 0
    const poll = () => {
      frame = 0
      const pads = navigator.getGamepads().filter((p): p is Gamepad => !!p && p.mapping === 'standard')
      if (!pads.length) return input.reset()
      if (document.hasFocus()) {
        const state = gamepadState(pads[0])
        controllerUsed(state)
        input.receive(state)
      } else input.reset()
      frame = requestAnimationFrame(poll)
    }
    // Read only while a controller is there.
    const connected = () => {
      if (!frame) frame = requestAnimationFrame(poll)
    }
    window.addEventListener('gamepadconnected', connected)
    if (navigator.getGamepads?.().some(Boolean)) connected()
    const stopWatching = watchOtherInput()
    return () => {
      window.removeEventListener('gamepadconnected', connected)
      cancelAnimationFrame(frame)
      input.reset()
      stopWatching()
    }
  }, [root, onBack])
}
