// Moving through the interface with a controller: the browser's own focus is the cursor, so
// every button does what it does with a keyboard. Which control comes next is up to BBC's
// spatial navigation, made for televisions.
//
// Marks on the page (see `FullMap`):
// - `data-interface`: the interface over the map. Focus on anything else is the map's.
// - `data-area="name"`: a part LB and RB jump between, in the order of `AREAS`. The D-pad and
//   stick stay in it.
// - `data-covering`: over the map and the areas under it, which LB and RB pass by while it's
//   there. Areas in it aren't under it.
// - `data-modal`: while it's there, focus stays in it. `data-menu` is one `useDismiss` closes.
// - `data-columns`: lists side by side. Left and right go between them, not to what's above.
// - `data-lines`: a list with one thing to a line. Up and down never pass a line.
// - `data-first`: what gets the focus when its card, menu or area does, or the first in it.

import { getNextFocus } from '@bbc/tv-lrud-spatial'
import { useEffect, type RefObject } from 'react'
import { controllerInUse, type Direction } from './controller'

/** From the left of the screen to the right. `null` is the map. */
const AREAS = ['sidebar', 'bar', 'guide', null, 'people', 'notice', 'tools', 'card', 'requests', 'tracking'] as const
/** Where B goes back to the map and leaves what's open alone. */
const LEFT_BY_BACK = ['sidebar', 'bar', 'people', 'notice', 'tools', 'requests', 'tracking']

const KEY_CODES: Record<Direction, number> = { left: 37, up: 38, right: 39, down: 40 }
const FOCUSABLE = 'button, a[href], input, select, textarea, summary, [tabindex]'

const all = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)]
const isShown = (el: Element) => el.getClientRects().length > 0

const canFocus = (el: HTMLElement) => isShown(el) && el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('.lrud-ignore')

function firstIn(root: ParentNode): HTMLElement | undefined {
  const marked = all(root, '[data-first]').flatMap((el) => [el, ...all(el, FOCUSABLE)])
  return marked.find(canFocus) ?? all(root, FOCUSABLE).find(canFocus)
}

/** The dialog or menu on top, if there is one. */
const modal = (): HTMLElement | undefined => all(document, 'dialog[open], [data-modal], [data-menu]').filter(isShown).at(-1)

export const hasModal = (): boolean => modal() !== undefined

/** Hands over the search field, opening the sidebar it's in first. */
export function openSearch(found: (field: HTMLInputElement) => void) {
  const field = () => document.querySelector<HTMLInputElement>('#pin-search')
  const now = field()
  if (now) return found(now)
  window.dispatchEvent(new Event('gm:toggle-sidebar'))
  requestAnimationFrame(() => {
    const opened = field()
    if (opened) found(opened)
  })
}

/** The control the controller is on; `null` while it moves the map. */
export function focusedControl(): HTMLElement | null {
  const el = document.activeElement
  return el instanceof HTMLElement && el !== document.body && !!el.closest('[data-interface], dialog, [data-modal]') ? el : null
}

function focusOn(el: HTMLElement | undefined): boolean {
  if (!el) return false
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  return document.activeElement === el
}

/** Back into the dialog or menu on top, when focus isn't. */
function intoModal(): boolean {
  const top = modal()
  return !!top && !top.contains(document.activeElement) && focusOn(firstIn(top))
}

/** Moves on to the nearest control that way, or changes the value of a slider or list. */
export function moveFocus(direction: Direction) {
  if (intoModal()) return
  const from = focusedControl()
  const scope = modal() ?? from?.closest<HTMLElement>('[data-area]')
  if (!from || !scope) return
  if (direction === 'left' || direction === 'right') {
    if (changeValue(from, direction === 'right' ? 1 : -1)) return
    const column = from.closest<HTMLElement>('[data-columns] > *')
    const next = beside(from, direction, column ?? scope)
    if (next) return void focusOn(next)
    const other = direction === 'right' ? column?.nextElementSibling : column?.previousElementSibling
    if (column) return void (other && focusOn(firstIn(other)))
  }
  else {
    const lines = from.closest<HTMLElement>('[data-lines]')
    const next = lines && onNextLine(from, direction, lines)
    if (next) return void focusOn(next)
  }
  // The library goes by this attribute, and these can be focused without it.
  for (const el of all(scope, 'select, textarea, summary')) el.tabIndex = 0
  focusOn(getNextFocus(from, KEY_CODES[direction], scope) ?? undefined)
}

/** The nearest control on the same line. The library would take one closer by on another line. */
function beside(from: HTMLElement, direction: 'left' | 'right', scope: HTMLElement): HTMLElement | undefined {
  const at = from.getBoundingClientRect()
  let least = Infinity
  let nearest: HTMLElement | undefined
  for (const el of all(scope, FOCUSABLE)) {
    const box = el.getBoundingClientRect()
    const away = direction === 'right' ? box.left - at.right : at.left - box.right
    const shared = Math.min(box.bottom, at.bottom) - Math.max(box.top, at.top)
    if (away < -1 || away >= least || shared < Math.min(box.height, at.height) / 2 || !canFocus(el)) continue
    least = away
    nearest = el
  }
  return nearest
}

/**
 * The control on the next line above or below, nearest to the side `from` is on. From something
 * wide like a slider, the library would pass a switch at the far end of a line.
 */
function onNextLine(from: HTMLElement, direction: 'up' | 'down', scope: HTMLElement): HTMLElement | undefined {
  const at = from.getBoundingClientRect()
  const there = all(scope, FOCUSABLE)
    .map((el) => ({ el, box: el.getBoundingClientRect() }))
    .map(({ el, box }) => ({ el, box, away: direction === 'down' ? box.top - at.bottom : at.top - box.bottom }))
    .filter(({ el, away }) => away > -1 && canFocus(el))
    .sort((a, b) => a.away - b.away)
  const line = there[0]?.box
  if (!line) return undefined
  const aside = ({ box }: { box: DOMRect }) => Math.max(0, box.left - at.right, at.left - box.right)
  return there.filter(({ box }) => box.top < line.bottom && box.bottom > line.top).sort((a, b) => aside(a) - aside(b))[0].el
}

/** Says a value has changed the way the browser does after the player changed it. */
function changed(el: HTMLElement) {
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function changeValue(el: HTMLElement, by: 1 | -1, wrap = false): boolean {
  if (el instanceof HTMLInputElement && el.type === 'range') {
    // A slider can have hundreds of steps: at most twenty presses from end to end.
    const step = Number(el.step) || 1
    const steps = Math.max(1, Math.round((Number(el.max) - Number(el.min)) / step / 20))
    if (by > 0) el.stepUp(steps)
    else el.stepDown(steps)
    changed(el)
    // Some sliders save once they're let go of.
    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }))
    return true
  }
  if (el instanceof HTMLSelectElement) {
    const last = el.options.length - 1
    const next = el.selectedIndex + by
    el.selectedIndex = wrap && next > last ? 0 : Math.min(Math.max(next, 0), last)
    changed(el)
    return true
  }
  return false
}

/** Presses what the controller is on. Lists go to their next entry: their own would open in a window of the system's. */
export function pressFocused() {
  if (intoModal()) return
  const el = focusedControl()
  if (!el || changeValue(el, 1, true)) return
  const around = el.closest<HTMLElement>('[data-area], [data-modal], [data-menu]')
  el.click()
  // What was pressed may have made way for something else.
  requestAnimationFrame(() => {
    if (!el.isConnected && around?.isConnected && !focusedControl()) focusOn(firstIn(around))
  })
}

/** The menu a right click opens there. */
export function menuOnFocused() {
  const el = focusedControl()
  const box = el?.getBoundingClientRect()
  if (box) el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }))
}

/** Scrolls what the controller is in. */
export function scrollFocused(by: number) {
  for (let el = focusedControl()?.parentElement; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible') return el.scrollBy(0, by)
  }
}

const lastFocus = new WeakMap<HTMLElement, HTMLElement>()

/** Whether an area, or the map (`null`), is hidden under something marked `data-covering`. */
function covered(area: HTMLElement | null, covering: HTMLElement[]): boolean {
  if (!area) return covering.length > 0
  const box = area.getBoundingClientRect()
  const x = box.left + box.width / 2
  const y = box.top + box.height / 2
  return covering.some((over) => {
    if (over.contains(area)) return false
    const r = over.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  })
}

/** To the next part of the screen, where it was left. */
export function switchArea(by: 1 | -1) {
  if (modal()) return void intoModal()
  const from = focusedControl()
  const area = from?.closest<HTMLElement>('[data-area]')
  if (area && from) lastFocus.set(area, from)
  const covering = all(document, '[data-covering]').filter(isShown)
  const start = Math.max(0, (AREAS as readonly (string | null)[]).indexOf(area?.dataset.area ?? null))
  for (let i = 1; i <= AREAS.length; i++) {
    const name = AREAS[(start + by * i + AREAS.length * i) % AREAS.length]
    if (name === null) {
      if (covered(null, covering)) continue
      return from?.blur()
    }
    for (const next of all(document, `[data-area="${name}"]`)) {
      if (covered(next, covering)) continue
      const last = lastFocus.get(next)
      if (focusOn(last && next.contains(last) && canFocus(last) ? last : firstIn(next))) return
    }
  }
}

/** One step back: out of the menu, dialog or card that's open, or to the map, or out of it. */
export function goBack() {
  const top = modal()
  if (top instanceof HTMLDialogElement) return void top.dispatchEvent(new Event('cancel', { cancelable: true }))
  const from = focusedControl()
  const area = from?.closest<HTMLElement>('[data-area]')?.dataset.area
  if (!top && area && LEFT_BY_BACK.includes(area)) return from?.blur()
  // What Esc does, with nothing in focus that has a use of its own for it.
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
}

/**
 * Brings the controller into a card, menu or dialog as it opens, and back to where it was
 * once it closes. `id`: what it's about, when the same one can show something else.
 */
export function useControllerFocus(ref: RefObject<HTMLElement | null>, id: unknown = null) {
  useEffect(() => {
    if (!controllerInUse() || !ref.current) return
    const before = focusedControl()
    focusOn(firstIn(ref.current))
    return () => {
      if (before?.isConnected && controllerInUse()) focusOn(before)
    }
  }, [ref, id])
}
