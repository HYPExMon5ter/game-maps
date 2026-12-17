// Geometry of the HUD shown while playing: the mini-map, and a plate with the time and the
// way to what's tracked.

import type { HudSettings } from '../settings/model'
import { anchoredRect, type Rect, type Size } from './layout'
import { minimapSize } from './minimap'
import { screenSize } from './screen'

/** Room for the plate's two parts. They can be less high, or not there. */
const CLOCK_HEIGHT = 36
const COMPASS_HEIGHT = 92
/** Between the mini-map and the plate. */
export const HUD_GAP = 8
/** Margin of the HUD from the screen edges. */
export const HUD_MARGIN = 24

type Layout = Pick<HudSettings, 'width' | 'height' | 'shape' | 'clock'>

/** Logical size of the corner HUD (mini-map and/or plate). */
export function hudSize(minimap: boolean, tracking: boolean, hud: Layout): Size {
  const size = minimapSize(hud, screenSize())
  const plate = (tracking ? COMPASS_HEIGHT : 0) + (minimap && hud.clock ? CLOCK_HEIGHT : 0)
  return {
    width: minimap ? size.width : 280,
    height: Math.max((minimap ? size.height : 0) + plate + (minimap && plate ? HUD_GAP : 0), 1),
  }
}

/** Whether the plate goes over the mini-map: in the lower half of the screen, so the mini-map
 * stays where it was put. */
export const plateOnTop = (hud: Pick<HudSettings, 'anchor'>): boolean => hud.anchor.y > 0.5

/** Where the corner HUD is in a window that covers the screen. The mini-map is where the
 * player put it (see `ui/LayoutEditor`), whatever comes with it. */
export function hudRect(minimap: boolean, tracking: boolean, hud: Layout & Pick<HudSettings, 'anchor'>, win: Size): Rect {
  const size = hudSize(minimap, tracking, hud)
  const placed = anchoredRect(hud.anchor, minimap ? minimapSize(hud, screenSize()) : size, win, HUD_MARGIN)
  return { left: placed.left, top: plateOnTop(hud) ? placed.top + placed.height - size.height : placed.top, ...size }
}
