// Following the game's snapshots, 30 a second, without a React render for each.

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { useStore } from './store'

type State = ReturnType<typeof useStore.getState>

const never = () => () => {}

/**
 * `useStore`, only while `active`: what's mounted but out of sight keeps what it last showed
 * and costs nothing, and is right again as soon as it's back.
 */
export function useStoreWhile<T>(active: boolean, selector: (s: State) => T): T {
  return useSyncExternalStore(active ? useStore.subscribe : never, () => selector(useStore.getState()))
}

/**
 * Calls `draw` after each render and with each snapshot. It writes to the DOM through refs,
 * for what moves with the game's camera: only what's on the page, not where it is, is
 * React's to know.
 */
export function useDrawn(draw: (s: State) => void) {
  const latest = useRef(draw)
  useLayoutEffect(() => {
    latest.current = draw
    draw(useStore.getState())
  })
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.snapshot !== prev.snapshot) latest.current(s)
      }),
    [],
  )
}

/** Sets an element's text, leaving it alone when it already says that. */
export function setText(el: HTMLElement | null, text: string) {
  if (el && el.textContent !== text) el.textContent = text
}
