// Which colours the interface has: from the setting, the game's clock and the colours the
// game uses itself. They're custom properties on `<html>` (see index.css), so a change
// repaints the page without a React render.

import { create } from 'zustand'
import { useSettings } from '../../settings/store'
import type { ThemeChoice } from '../../settings/model'
import { useStore } from '../../state/store'
import { hasClock } from '../environment'
import type { Environment, Palette } from '../protocol'
import { DARK, darkSurface, isColor, themeColors, type Colors } from './colors'

/** The game's hours that count as day. */
const DAWN = 6
const DUSK = 20

export interface Theme {
  dark: boolean
  /** The game's own colours, while they're used. */
  palette: Palette | null
}

/**
 * The theme for the player's choice. Where the game says nothing that decides it (no clock,
 * no game running), it's the system's (`systemDark`).
 */
export function chooseTheme(choice: ThemeChoice, environment: Environment | undefined, palette: Palette | undefined, systemDark: boolean): Theme {
  if (choice === 'dark' || choice === 'light') return { dark: choice === 'dark', palette: null }
  const byClock = environment && hasClock(environment) ? environment.hour < DAWN || environment.hour >= DUSK : systemDark
  if (choice === 'day' || !palette) return { dark: byClock, palette: null }
  return { dark: darkSurface(palette) ?? byClock, palette }
}

/** For what can't use the custom properties, like drawings on a canvas. `gameAccent`: the
 * game's own accent while its colours are used, as it sends it. */
export const useTheme = create<{ dark: boolean; colors: Colors; gameAccent: string | null }>(() => ({ dark: true, colors: DARK, gameAccent: null }))

function show({ dark, palette }: Theme) {
  const root = document.documentElement
  const colors = themeColors(dark, palette)
  root.dataset.theme = dark ? 'dark' : 'light'
  for (const [name, color] of Object.entries(colors)) {
    if (palette) root.style.setProperty(`--color-${name}`, color)
    else root.style.removeProperty(`--color-${name}`)
  }
  useTheme.setState({ dark, colors, gameAccent: palette && isColor(palette.accent) ? `#${palette.accent.trim().replace(/^#/, '')}` : null })
}

/** Shows the right theme from now on. */
export function watchTheme() {
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  let shown: Theme | null = null
  const update = () => {
    const { snapshot } = useStore.getState()
    const next = chooseTheme(useSettings.getState().ui.theme, snapshot?.environment, snapshot?.palette, system.matches)
    if (shown && shown.dark === next.dark && shown.palette === next.palette) return
    shown = next
    show(next)
  }
  update()
  system.addEventListener('change', update)
  useSettings.subscribe((s, prev) => {
    if (s.ui.theme !== prev.ui.theme) update()
  })
  // Both keep their identity while they say the same, so most snapshots end here.
  useStore.subscribe(({ snapshot: s }, { snapshot: prev }) => {
    if (s?.environment !== prev?.environment || s?.palette !== prev?.palette) update()
  })
}
