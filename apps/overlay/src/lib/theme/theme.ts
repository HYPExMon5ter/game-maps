// Which colours and look the interface has: from the setting, the game's clock, the game's look
// (`looks.ts`) and the colours the game uses itself. They're custom properties and attributes
// on `<html>` (see index.css), so a change repaints the page without a React render.

import { create } from 'zustand'
import { artOf } from '../../launcher/covers'
import { useSettings } from '../../settings/store'
import type { ThemeChoice } from '../../settings/model'
import { useStore } from '../../state/store'
import { hasClock } from '../environment'
import type { Environment, Palette } from '../protocol'
import { DARK, darkSurface, isColor, themeColors, type Colors, type Seed } from './colors'
import { lookOf, type GameLook } from './looks'

/** The game's hours that count as day. */
const DAWN = 6
const DUSK = 20

export interface Theme {
  dark: boolean
  /** What the colours are made from: the game's own while they're used, its look's, or none
   * for the app's own. */
  palette: Seed | null
}

/** What the game sends that's there (a theme without some of its colours leaves them out). */
const sent = (palette: Palette): Palette => Object.fromEntries(Object.entries(palette).filter(([, v]) => v !== undefined)) as Palette

/**
 * The theme for the player's choice. Where the game says nothing that decides it (no clock,
 * no game running), it's the system's (`systemDark`). A game with a look of its own has its
 * colours in each choice; matching the game puts the colours it sends over them.
 */
export function chooseTheme(choice: ThemeChoice, environment: Environment | undefined, palette: Palette | undefined, systemDark: boolean, look: GameLook | null = null): Theme {
  const seed = (dark: boolean) => look?.[dark ? 'dark' : 'light'] ?? null
  if (choice === 'dark' || choice === 'light') return { dark: choice === 'dark', palette: seed(choice === 'dark') }
  const byClock = environment && hasClock(environment) ? environment.hour < DAWN || environment.hour >= DUSK : systemDark
  if (choice === 'day' || !palette) return { dark: byClock, palette: seed(byClock) }
  const dark = darkSurface(palette) ?? byClock
  const own = seed(dark)
  return { dark, palette: own ? { ...own, ...sent(palette) } : palette }
}

/** For what can't use the custom properties, like drawings on a canvas. `gameAccent`: the
 * game's own accent while its colours are used, as it sends it, or else what its look marks
 * the open pin with. */
export const useTheme = create<{ dark: boolean; colors: Colors; gameAccent: string | null }>(() => ({ dark: true, colors: DARK, gameAccent: null }))

/** The game whose look is shown: the map's, or the launcher's first (see `showLook`). */
let lookGame: string | null = null
let update = () => {}

/** Shows `gameId`'s look from now on, or the app's own with null. For a window whose game isn't
 * the map's: the launcher's. */
export function showLook(gameId: string | null) {
  if (gameId === lookGame) return
  lookGame = gameId
  update()
}

function show({ dark, palette }: Theme, gameId: string | null, look: GameLook | null, live: Palette | undefined) {
  const root = document.documentElement
  const colors = themeColors(dark, palette)
  root.dataset.theme = dark ? 'dark' : 'light'
  for (const [name, color] of Object.entries(colors)) {
    if (palette) root.style.setProperty(`--color-${name}`, color)
    else root.style.removeProperty(`--color-${name}`)
  }
  if (look && gameId) {
    // Its sheet is fetched the first time only. Until it's there the colours are already right.
    void look.sheet()
    root.dataset.look = gameId
    // The game's art, as the launcher's banner has it: the style sheet decides where it shows.
    const art = artOf(gameId, 'hero')
    root.style.setProperty('--look-art', art ? `url("${art}")` : 'none')
  } else {
    delete root.dataset.look
    root.style.removeProperty('--look-art')
  }
  const accent = live && isColor(live.accent) ? `#${live.accent.trim().replace(/^#/, '')}` : (look?.frame.focus ?? null)
  useTheme.setState({ dark, colors, gameAccent: accent })
}

/** Shows the right theme from now on. */
export function watchTheme() {
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  let shown = ''
  update = () => {
    const { snapshot, game } = useStore.getState()
    const gameId = game?.id ?? lookGame
    const look = lookOf(gameId)
    const choice = useSettings.getState().ui.theme
    const live = choice === 'game' ? snapshot?.palette : undefined
    const next = chooseTheme(choice, snapshot?.environment, snapshot?.palette, system.matches, look)
    const key = JSON.stringify([look && gameId, next])
    if (key === shown) return
    shown = key
    show(next, look ? gameId : null, look, live)
  }
  update()
  system.addEventListener('change', update)
  useSettings.subscribe((s, prev) => {
    if (s.ui.theme !== prev.ui.theme) update()
  })
  useStore.subscribe(({ snapshot: s, game }, { snapshot: prev, game: before }) => {
    if (s?.environment !== prev?.environment || s?.palette !== prev?.palette || game?.id !== before?.id) update()
  })
}
