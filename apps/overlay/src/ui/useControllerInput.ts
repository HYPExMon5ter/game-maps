// What each of the controller's buttons does while the map is open. `ControllerHints` shows
// the same to the player.

import { useEffect } from 'react'
import { centerOnPlayer } from '../lib/actions'
import { backend, events } from '../lib/backend'
import { ControllerInput, controllerUsed, watchOtherInput, type ControllerHandlers } from '../lib/controller'
import { focusedControl, goBack, hasModal, menuOnFocused, moveFocus, openSearch, pressFocused, scrollFocused, switchArea } from '../lib/focusNav'
import type { ControllerState } from '../lib/protocol'
import { checkScreen } from '../lib/screen'
import { isTextField, keyboardInput, stopTyping, typeInto } from '../lib/typing'
import { unlisten } from '../lib/unlisten'
import { flyHandle } from '../map/handle'
import { chooseOnMap, driveMap, menuOnMap, stepMap } from '../map/mapCursor'
import { useStore } from '../state/store'

/** How fast the right stick scrolls a list (CSS pixels per second). */
const SCROLL_SPEED = 1100

/** On a control, or in a dialog: the sticks and D-pad aren't the map's. */
const inInterface = () => focusedControl() !== null || hasModal()

function handlers(): ControllerHandlers {
  /** The left stick was pushed while on a control. Still held as that changes, it's let be. */
  let stickOnControl = false
  return {
    press(button) {
      if (keyboardInput.current) return keyboardInput.current.press(button)
      const control = focusedControl()
      switch (button) {
        case 'a':
          if (isTextField(control)) return typeInto(control)
          return inInterface() ? pressFocused() : chooseOnMap()
        case 'b':
          return goBack()
        case 'x':
          return inInterface() ? menuOnFocused() : menuOnMap()
        case 'y':
          return hasModal() ? undefined : openSearch(typeInto)
        case 'lb':
          return switchArea(-1)
        case 'rb':
          return switchArea(1)
        case 'start':
          return void window.dispatchEvent(new Event('gm:toggle-settings'))
        case 'view':
          return centerOnPlayer()
      }
    },
    step(direction, stick, repeat) {
      if (!repeat) stickOnControl = stick && inInterface()
      if (stick && !stickOnControl) return
      if (keyboardInput.current) keyboardInput.current.step(direction)
      else if (inInterface()) moveFocus(direction)
      else if (!stick) stepMap(direction)
    },
    bothSticks: () => void backend.closeOverlay(),
    move(state, ms) {
      if (keyboardInput.current) return
      if (!inInterface()) return driveMap(state, ms)
      flyHandle.current?.drive(null)
      if (state.right[1]) scrollFocused((-state.right[1] * SCROLL_SPEED * ms) / 1000)
    },
    rest: () => flyHandle.current?.drive(null),
  }
}

export function useControllerInput() {
  useEffect(() => {
    const input = new ControllerInput(handlers())
    const isOpen = () => useStore.getState().mode === 'open'
    /** The first of it can be here before the map knows it's open. */
    let early: ControllerState | null = null
    const listening = events.controller((state) => {
      controllerUsed(state)
      if (isOpen()) input.receive(state)
      else early = state
    })
    const stopWatching = watchOtherInput()
    const stop = useStore.subscribe((s, prev) => {
      if (s.mode === prev.mode) return
      if (s.mode === 'open') {
        if (early) input.receive(early)
        void checkScreen().catch(() => {})
      } else if (prev.mode === 'open') {
        // It comes back as a map, with the controller moving it.
        input.reset()
        stopTyping()
        focusedControl()?.blur()
      }
      early = null
    })
    return () => {
      input.reset()
      stop()
      stopWatching()
      unlisten(listening)
    }
  }, [])
}
