// Interface scale: panels, text and buttons grow with the screen so the overlay reads
// the same at 720p, 1440p ultrawide and 4K. The map itself is never scaled. (A television
// shows the whole page larger, the map with it: see `lib/screen`.)

import { useEffect, useState } from 'react'
import { useSettings } from '../settings/store'
import { useController } from './controller'
import { useTv } from './screen'
import { useTouch } from './touch'

/** Viewport height (CSS px) the interface is designed for. */
const BASE_HEIGHT = 1080
export const MIN_UI_SCALE = 0.75
export const MAX_UI_SCALE = 1.75
/** A handheld's screen is small for its pixels and held at arm's length, and a television
 * across the room: below this, the small text can't be read and buttons are hard to hit. */
const MIN_LARGE_UI_SCALE = 1.2
/** With a controller at a computer, the player most likely sits further back than a desk. */
const CONTROLLER_UI_SCALE = 1.5
/** The least of the interface (its CSS px) that has to fit, for the settings to go beside the map. */
const ROOM = { width: 1060, height: 600 }

/** The HUD's text is 13 px, and shouldn't go under 12 on a small screen: there are no large panels it has to fit beside. */
const MIN_HUD_SCALE = 12 / 13

const round = (scale: number) => Math.round(scale * 100) / 100

/**
 * Automatic scale for a viewport height. Grows with the square root of the height so
 * large screens get larger controls without them taking over the map. `large`: for a finger
 * or a television.
 */
export function autoUiScale(viewportHeight: number, large = false): number {
  const s = Math.sqrt(Math.max(viewportHeight, 1) / BASE_HEIGHT)
  return round(Math.min(MAX_UI_SCALE, Math.max(large ? MIN_LARGE_UI_SCALE : MIN_UI_SCALE, s)))
}

/** Scale while a controller is used at a computer, as far as the interface still fits. */
export function controllerUiScale({ width, height }: { width: number; height: number }): number {
  const auto = autoUiScale(height)
  return round(Math.max(auto, Math.min(auto * CONTROLLER_UI_SCALE, width / ROOM.width, height / ROOM.height)))
}

/** This window's size, kept current as it changes. */
export function useWindowSize() {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return size
}

/** Current interface scale: the user's choice, or automatic for this screen. */
export function useUiScale(): number {
  const manual = useSettings((s) => s.ui.uiScale)
  const size = useWindowSize()
  const touch = useTouch()
  const tv = useTv()
  const controller = useController((s) => s.inUse)
  // A handheld is as far away with its controls as it is with a finger.
  return manual ?? (controller && !touch && !tv ? controllerUiScale(size) : autoUiScale(size.height, touch || tv))
}

/** The same for what's drawn over the game. */
export const useHudScale = (): number => Math.max(MIN_HUD_SCALE, useUiScale())
