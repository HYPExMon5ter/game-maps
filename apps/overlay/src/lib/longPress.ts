// A finger has no right button and can't hover. Holding it still does both: the menu a right
// click opens there, else what the control is called (its `title`).
//
// Steam's Game Mode can hand touches over as a mouse with its left button down, so with a
// touch interface a held mouse counts too.

import { isTouch } from './touch'

/** As long as MapLibre waits, which opens the map's own menu on a held finger. */
export const LONG_PRESS_MS = 500
/** How far a finger strays (CSS pixels) while it's still a tap or a long press. */
export const TOUCH_SLOP = 10
/**
 * What comes this soon after the finger lifts still belongs to the long press: the click, and
 * in WebKitGTK a right click of its own. Both would close the menu again.
 */
const ECHO_MS = 250

/** These have something of their own on a long press, or are dragged. */
const FIELDS = 'input, textarea, select, [contenteditable]'

export interface PressTip {
  text: string
  x: number
  y: number
}

interface Press {
  id: number
  type: string
  target: Element
  x: number
  y: number
}

/** Watches the page for long presses. `onTip`: one on something with only a name to show. */
export function watchLongPress(page: Window, onTip: (tip: PressTip) => void): () => void {
  let press: Press | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  /** What the press turned into, until the next one. */
  let held: 'menu' | 'tip' | null = null
  let releasedAt: number | null = null
  /** Sending events of our own. */
  let sending = false

  const swallow = (e: Event) => {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  const isEcho = (e: Event) => !sending && held !== null && (releasedAt === null || e.timeStamp - releasedAt < ECHO_MS)

  const fire = () => {
    if (!press) return
    const { id, type, target, x, y } = press
    const at = { bubbles: true, cancelable: true, clientX: x, clientY: y }
    const send = (name: string, button: number) => target.dispatchEvent(new MouseEvent(name, { ...at, button }))
    sending = true
    if (type === 'mouse') {
      // The left button lets go and the right one clicks: MapLibre ignores a menu without that.
      send('mouseup', 0)
      send('mousedown', 2)
      send('mouseup', 2)
    }
    const opened = !send('contextmenu', 2)
    // A drag this press had started, of the map most of the time, ends here.
    if (opened) target.dispatchEvent(new PointerEvent('pointercancel', { ...at, pointerId: id, pointerType: type }))
    sending = false
    const text = opened ? undefined : target.closest('[title]')?.getAttribute('title')
    held = opened ? 'menu' : text ? 'tip' : null
    if (text) onTip({ text, x, y })
  }

  const onMove = (e: Event) => {
    if (held === 'menu') return e.stopImmediatePropagation()
    const { pointerId, clientX, clientY } = e as PointerEvent
    if (press?.id === pointerId && Math.hypot(clientX - press.x, clientY - press.y) > TOUCH_SLOP) clearTimeout(timer)
  }
  const onEnd = (e: PointerEvent) => {
    if (sending || press?.id !== e.pointerId) return
    releasedAt = e.timeStamp
    stop()
  }
  /** Only there during a press: moving the mouse costs nothing otherwise. */
  const stop = () => {
    clearTimeout(timer)
    press = null
    for (const move of MOVES) page.removeEventListener(move, onMove, true)
    page.removeEventListener('pointerup', onEnd, true)
    page.removeEventListener('pointercancel', onEnd, true)
  }
  const onDown = (e: PointerEvent) => {
    if (isEcho(e)) return swallow(e)
    // A second finger: they're turning or zooming the map.
    if (press) return clearTimeout(timer)
    held = null
    releasedAt = null
    const target = e.target as Element
    if (e.button !== 0 || (e.pointerType !== 'touch' && !isTouch()) || target.closest(FIELDS)) return
    press = { id: e.pointerId, type: e.pointerType, target, x: e.clientX, y: e.clientY }
    timer = setTimeout(fire, LONG_PRESS_MS)
    for (const move of MOVES) page.addEventListener(move, onMove, true)
    page.addEventListener('pointerup', onEnd, true)
    page.addEventListener('pointercancel', onEnd, true)
  }
  const onEcho = (e: Event) => {
    if (isEcho(e)) swallow(e)
  }

  page.addEventListener('pointerdown', onDown, true)
  for (const echo of ECHOES) page.addEventListener(echo, onEcho, true)
  return () => {
    stop()
    page.removeEventListener('pointerdown', onDown, true)
    for (const echo of ECHOES) page.removeEventListener(echo, onEcho, true)
  }
}

const MOVES = ['pointermove', 'touchmove', 'mousemove'] as const
const ECHOES = ['mousedown', 'click', 'contextmenu'] as const
