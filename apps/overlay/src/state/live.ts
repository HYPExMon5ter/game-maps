// Following the game's snapshots, 30 a second, without a React render for each.

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { Glide } from '../lib/glide'
import { useStore } from './store'

type State = ReturnType<typeof useStore.getState>

/** Everyone in the snapshots, followed between them. */
const glide = new Glide()
useStore.subscribe((s, prev) => {
  if (s.snapshot !== prev.snapshot) glide.take(s.snapshot, performance.now())
})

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

/**
 * `useDrawn` for what's drawn over the game, where a snapshot now and then isn't enough: while
 * `draw` says it has something on screen, it's called for every frame of the screen, with
 * everyone where they are by then (see `lib/glide`).
 */
export function useGliding(draw: (s: State) => boolean) {
  const frame = useRef(0)
  const step = useRef(() => {})
  useLayoutEffect(() => {
    step.current = () => {
      const s = useStore.getState()
      const shown = draw({ ...s, snapshot: glide.at(performance.now()) })
      frame.current = shown ? requestAnimationFrame(() => step.current()) : 0
    }
  })
  useDrawn(() => {
    if (!frame.current) step.current()
  })
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current)
      frame.current = 0
    },
    [],
  )
}

/** Sets an element's text, leaving it alone when it already says that. */
export function setText(el: HTMLElement | null, text: string) {
  if (el && el.textContent !== text) el.textContent = text
}
