// Each game's own look: the colours its interface is made from, the frame its pins are drawn
// in, and a style sheet with its fonts, corners, textures and ornaments (`looks/<id>/look.css`).
// The layout is the same in every game; only how it looks changes.
//
// Colours are seeds, as a game sends its own (`Palette`): `colors.ts` makes the whole set from
// them, readable whatever they are. The style sheet is loaded the first time the game is
// shown, and everything in it is under `html[data-look='<id>']`, so a game that isn't shown
// costs nothing but the few lines here.

import type { Seed } from './colors'

/** A colour, or the colour of the pin's category. */
export type FrameColor = string | 'category'

/**
 * How a game frames the pins on its map (`map/badges.ts` draws it). The picture inside is the
 * pin's and stays as it is: this is only what's around it. Sizes are in interface pixels, of a
 * 44 px badge.
 */
export interface MarkerFrame {
  /** The line around everything, so a pin stands out on any ground. */
  edge: string
  edgeWidth: number
  /** The line inside the edge. */
  rim: FrameColor
  rimWidth: number
  /** What the badge is filled with. */
  fill: FrameColor
  /** The symbol in a badge: its category's colour (made light or dark enough to see on the
   * fill), or black or white, whichever reads on the fill. */
  glyph: 'category' | 'contrast'
  /** How round the corners of a square, diamond, hexagon or shield are, as a share of its size. */
  rounding: number
  /** A soft shadow under it, or a glow around it. */
  shadow: { blur: number; y: number; color: FrameColor } | null
  /** A thin light line just inside the rim, as on a raised or polished badge. */
  bevel: string | null
  /** What marks the open pin. */
  focus: string
}

/** The app's own frame: a disc in the category's colour, ringed in white. */
export const APP_FRAME: MarkerFrame = {
  edge: 'rgba(8,14,11,0.82)',
  edgeWidth: 5,
  rim: '#ffffff',
  rimWidth: 2.6,
  fill: 'category',
  glyph: 'contrast',
  rounding: 0.26,
  shadow: null,
  bevel: null,
  focus: '#ffffff',
}

export interface GameLook {
  /** What its colours are made from in each mode (see `themeColors`). */
  dark: Required<Seed>
  light: Required<Seed>
  frame: MarkerFrame
  /** Its fonts, corners, textures and ornaments. */
  sheet: () => Promise<unknown>
}

export const LOOKS: Record<string, GameLook> = {
  'sons-of-the-forest': {
    // Charcoal and the red of the locator's light; the survival guide's paper by day.
    dark: { surface: '#0f1211', ink: '#e8ebe6', accent: '#e0543a', ornament: '#4f5752' },
    light: { surface: '#ebe6da', ink: '#1a1c19', accent: '#a5321e', ornament: '#b9b09e' },
    frame: { ...APP_FRAME, fill: '#111513', rim: 'category', rimWidth: 2.4, glyph: 'category', edge: 'rgba(0,0,0,0.85)', edgeWidth: 4, rounding: 0.12, shadow: { blur: 4, y: 1, color: 'rgba(0,0,0,0.6)' }, focus: '#e0543a' },
    sheet: () => import('./looks/sons-of-the-forest/look.css'),
  },
  'grounded-2': {
    // The backyard: leaf green with a lime highlight, chunky and round.
    dark: { surface: '#10211b', ink: '#f2f5e8', accent: '#c3e23a', ornament: '#2f5a3f' },
    light: { surface: '#f3f0e2', ink: '#1b2613', accent: '#46700c', ornament: '#c9d4a4' },
    frame: { ...APP_FRAME, edge: '#14201a', edgeWidth: 5.5, rimWidth: 3.2, rounding: 0.4, bevel: 'rgba(255,255,255,0.45)', shadow: { blur: 3, y: 2, color: 'rgba(0,0,0,0.45)' }, focus: '#c3e23a' },
    sheet: () => import('./looks/grounded-2/look.css'),
  },
  valheim: {
    // Dark wood and firelight; parchment by day.
    dark: { surface: '#1b1510', ink: '#f0e3c6', accent: '#f2a640', ornament: '#8a6a3c' },
    light: { surface: '#eee1c4', ink: '#2b1d10', accent: '#93460c', ornament: '#a9875a' },
    frame: { ...APP_FRAME, edge: 'rgba(20,12,6,0.9)', rim: '#e9c98a', rimWidth: 2.4, rounding: 0.18, bevel: 'rgba(0,0,0,0.35)', focus: '#f2a640' },
    sheet: () => import('./looks/valheim/look.css'),
  },
  enshrouded: {
    // Night-blue slate trimmed with gold.
    dark: { surface: '#0f151b', ink: '#ede5d3', accent: '#dcae5a', ornament: '#a9843f' },
    light: { surface: '#ece5d5', ink: '#1c1a16', accent: '#7f5410', ornament: '#b59a63' },
    frame: { ...APP_FRAME, edge: 'rgba(10,12,16,0.88)', rim: '#d8b46a', rimWidth: 2.4, rounding: 0.12, bevel: 'rgba(255,240,200,0.4)', focus: '#dcae5a' },
    sheet: () => import('./looks/enshrouded/look.css'),
  },
  'subnautica-2': {
    // The deep, and the cyan of the PDA.
    dark: { surface: '#06161f', ink: '#e2f6fa', accent: '#4cd8f0', ornament: '#1f6f82' },
    light: { surface: '#e4f2f5', ink: '#0a2430', accent: '#006e88', ornament: '#86c3cf' },
    frame: { ...APP_FRAME, fill: '#08202b', rim: 'category', rimWidth: 2.2, glyph: 'category', edge: 'rgba(0,10,16,0.75)', edgeWidth: 4, rounding: 0.3, shadow: { blur: 6, y: 0, color: 'category' }, focus: '#4cd8f0' },
    sheet: () => import('./looks/subnautica-2/look.css'),
  },
  sunkenland: {
    // Weathered steel and rust.
    dark: { surface: '#121a1b', ink: '#e9eeee', accent: '#f28c3a', ornament: '#56625f' },
    light: { surface: '#ebe8e1', ink: '#1c2326', accent: '#a2470e', ornament: '#aaa397' },
    frame: { ...APP_FRAME, edge: '#161b1c', edgeWidth: 5, rim: '#d9d4c8', rimWidth: 2.4, rounding: 0.08, bevel: 'rgba(0,0,0,0.3)', focus: '#f28c3a' },
    sheet: () => import('./looks/sunkenland/look.css'),
  },
  'stranded-deep': {
    // Open sea at night, sand by day, and a life raft's orange.
    dark: { surface: '#0b1b1f', ink: '#eaf5f2', accent: '#ff9056', ornament: '#2f6b6f' },
    light: { surface: '#f2ebdc', ink: '#18292b', accent: '#b14714', ornament: '#c8b48e' },
    frame: { ...APP_FRAME, edge: 'rgba(6,24,28,0.55)', edgeWidth: 3.5, rim: '#fbf7ee', rimWidth: 2, rounding: 0.3, shadow: { blur: 4, y: 1.5, color: 'rgba(0,20,24,0.5)' }, focus: '#ff9056' },
    sheet: () => import('./looks/stranded-deep/look.css'),
  },
  'the-long-dark': {
    // TLD-Companion's journal (by XAHTEP): aged paper and brown ink, or the same by lamplight.
    dark: { surface: '#1a1611', ink: '#ece3cf', accent: '#e7a468', ornament: '#6b5a43' },
    light: { surface: '#efe8da', ink: '#2b241b', accent: '#86441b', ornament: '#b9a585' },
    frame: { ...APP_FRAME, fill: '#efe8da', rim: 'category', rimWidth: 2.8, glyph: 'contrast', edge: '#2b241b', edgeWidth: 3.6, rounding: 0.2, focus: '#e7a468' },
    sheet: () => import('./looks/the-long-dark/look.css'),
  },
}

/** A game's look, if it has one. */
export function lookOf(gameId: string | null | undefined): GameLook | null {
  return (gameId && Object.hasOwn(LOOKS, gameId) && LOOKS[gameId]) || null
}

/** How a game frames its pins: its own, or the app's. */
export function frameOf(gameId: string | null | undefined): MarkerFrame {
  return lookOf(gameId)?.frame ?? APP_FRAME
}
