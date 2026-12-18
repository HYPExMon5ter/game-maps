// Following the game's snapshots, 30 a second and up to 120 while something is drawn over the
// game, without a React render for each. What's drawn from them is drawn once a frame of the
// screen, by one loop for all of it: two snapshots in one frame are drawn once.

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { Glide } from '../lib/glide'
import { useStore } from './store'

type State = ReturnType<typeof useStore.getState>

/** Everyone in the snapshots, followed between them. */
const glide = new Glide()

/** Something drawn in the frame loop. `due`: in the next frame. */
interface Drawer {
  draw: (now: number) => void
  due: boolean
}

const drawers = new Set<Drawer>()
let frame = 0

function wake() {
  if (!frame) frame = requestAnimationFrame(drawFrame)
}

function drawFrame(now: number) {
  frame = 0
  for (const drawer of drawers) {
    if (!drawer.due) continue
    drawer.due = false
    drawer.draw(now)
  }
}

/** Draws `drawer` in the next frame. */
function soon(drawer: Drawer) {
  drawer.due = true
  wake()
}

useStore.subscribe((s, prev) => {
  if (s.snapshot === prev.snapshot) return
  glide.take(s.snapshot, performance.now())
  for (const drawer of drawers) drawer.due = true
  if (drawers.size) wake()
})

/**
 * Calls `draw` in the next frame of the screen after one or more snapshots came, until the
 * returned function is called.
 */
export function onSnapshotFrame(draw: () => void): () => void {
  const drawer: Drawer = { draw, due: false }
  drawers.add(drawer)
  return () => void drawers.delete(drawer)
}

const never = () => () => {}

/**
 * `useStore`, only while `active`: what's mounted but out of sight keeps what it last showed
 * and costs nothing, and is right again as soon as it's back.
 */
export function useStoreWhile<T>(active: boolean, selector: (s: State) => T): T {
  return useSyncExternalStore(active ? useStore.subscribe : never, () => selector(useStore.getState()))
}

/**
 * Calls `draw` after each render and in the frame after snapshots came. It writes to the DOM
 * through refs, for what moves with the game's camera: only what's on the page, not where it
 * is, is React's to know.
 */
export function useDrawn(draw: (s: State) => void) {
  const latest = useRef(draw)
  useLayoutEffect(() => {
    latest.current = draw
    draw(useStore.getState())
  })
  useEffect(() => onSnapshotFrame(() => latest.current(useStore.getState())), [])
}

/** The state with everyone where they're drawn at `now`, worked out once a frame. */
let glided: { now: number; of: State; state: State } | null = null

function glidedAt(now: number): State {
  const s = useStore.getState()
  if (glided?.now !== now || glided.of !== s) glided = { now, of: s, state: { ...s, snapshot: glide.at(now) } }
  return glided.state
}

/**
 * `useDrawn` for what's drawn over the game, where a snapshot now and then isn't enough: while
 * `draw` says it has something on screen and someone is on their way somewhere, it's called for
 * every frame of the screen, with everyone where they are by then (see `lib/glide`). While
 * nobody moves, only snapshots have it drawn again.
 */
export function useGliding(draw: (s: State) => boolean) {
  const latest = useRef(draw)
  const drawer = useRef<Drawer>(null)
  drawer.current ??= {
    due: false,
    draw: (now) => {
      if (latest.current(glidedAt(now)) && glide.moving(now)) soon(drawer.current!)
    },
  }
  useLayoutEffect(() => {
    latest.current = draw
    drawer.current!.draw(performance.now())
  })
  useEffect(() => {
    const it = drawer.current!
    drawers.add(it)
    return () => void drawers.delete(it)
  }, [])
}

/** Sets an element's text, leaving it alone when it already says that. */
export function setText(el: HTMLElement | null, text: string) {
  if (el && el.textContent !== text) el.textContent = text
}
