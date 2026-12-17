// What the interface is looked at on. A television stands across the room, so everything on it
// is larger, and nothing there is touched. The size in pixels doesn't tell: a handheld can
// have as many as a television, so the app asks the system.

import { getCurrentWebview } from '@tauri-apps/api/webview'
import { useSyncExternalStore } from 'react'
import { backend, type ScreenKind } from './backend'
import { ON_LINUX } from './platform'

/**
 * How many CSS pixels high a television's picture is for the page, whatever its resolution.
 * From about 3 m, text has to be nearly twice the size it is on a desk: this is most of that,
 * and for the map and what's drawn over the game too. The panels add their own scale.
 */
const TV_HEIGHT = 720

let kind: ScreenKind = 'desktop'
const listeners = new Set<() => void>()

export const isTv = (): boolean => kind === 'tv'
/** Steam's Game mode: no desktop, no other windows, and no keyboard of the system's. */
export const inGameMode = (): boolean => kind !== 'desktop'

export function subscribeScreen(changed: () => void): () => void {
  listeners.add(changed)
  return () => listeners.delete(changed)
}

export const useTv = (): boolean => useSyncExternalStore(subscribeScreen, isTv)
export const useGameMode = (): boolean => useSyncExternalStore(subscribeScreen, inGameMode)

/** The page's zoom for a window of this height in screen pixels. */
export function pageZoom(screen: ScreenKind, height: number): number {
  return screen === 'tv' ? Math.max(1, height / TV_HEIGHT) : 1
}

/** The screen's size in the page's CSS pixels. The browser gives it without the page's zoom. */
export function screenSize() {
  const zoom = pageZoom(kind, window.screen.height)
  return { width: Math.round(window.screen.width / zoom), height: Math.round(window.screen.height / zoom) }
}

let zoomed = 1

/** Asks again: a Steam Deck may have been put in its dock. */
export async function checkScreen() {
  if (!ON_LINUX) return
  const now = await backend.screenKind()
  // The window's own height, which the zoom doesn't change.
  const zoom = pageZoom(now, window.outerHeight)
  if (zoom !== zoomed) {
    zoomed = zoom
    await getCurrentWebview().setZoom(zoom)
  }
  if (now === kind) return
  kind = now
  for (const changed of listeners) changed()
}

/**
 * Finds out before the first draw, so nothing jumps to another size, and keeps up with it.
 * Only Linux has a Game mode to ask about.
 */
export async function watchScreen() {
  if (!ON_LINUX) return
  const check = () => checkScreen().catch((e: unknown) => backend.logUiError(`could not tell the screen: ${String(e)}`))
  subscribeScreen(() => document.documentElement.toggleAttribute('data-tv', isTv()))
  // Another screen has another size, most of the time (see also the map opening, in `App`).
  window.addEventListener('resize', () => void check())
  await check()
}
