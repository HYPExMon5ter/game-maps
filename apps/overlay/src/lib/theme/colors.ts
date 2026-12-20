// The interface's colours: the app's own light and dark set, and a set made from the colours
// a game uses for its own menus. Whatever a game sends, text stays readable (WCAG AA).

import type { Palette } from '../protocol'

type Rgb = [number, number, number]

/** The custom properties (`--color-…` in index.css) that differ between themes. */
export interface Colors {
  panel: string
  well: string
  'well-strong': string
  hover: string
  raised: string
  line: string
  'line-strong': string
  ink: string
  'ink-dim': string
  accent: string
  'accent-strong': string
  'accent-ink': string
  'route-ink': string
  'route-wash': string
  live: string
  'live-wash': string
  danger: string
  'danger-wash': string
  focus: string
  /** Rules, corners and other decoration of a game's look: never text. */
  ornament: string
}

/** What a set of colours is made from: a game's own (`Palette`), or its look's (`looks.ts`),
 * which also says what its decoration is drawn in. */
export type Seed = Palette & { ornament?: string }

/** As in index.css, which has them for before any of this runs; a test compares the two. */
export const DARK: Colors = {
  panel: '#18211e',
  well: '#0f1614',
  'well-strong': '#26322d',
  hover: '#0f1614',
  raised: '#25312c',
  line: 'rgb(238 243 236 / 0.13)',
  'line-strong': 'rgb(238 243 236 / 0.36)',
  ink: '#eef3ec',
  'ink-dim': '#a9b8af',
  accent: '#eef3ec',
  'accent-strong': '#d3ddd4',
  'accent-ink': '#16231d',
  'route-ink': '#ff77b3',
  'route-wash': '#471a30',
  live: '#7fd69b',
  'live-wash': '#1d3a29',
  danger: '#ff7d68',
  'danger-wash': '#4a211b',
  focus: '#7ab6ff',
  ornament: '#545c58',
}

export const LIGHT: Colors = {
  panel: '#f5f7f2',
  well: '#e7ebe3',
  'well-strong': '#dbe1d7',
  hover: '#e7ebe3',
  raised: '#ffffff',
  line: 'rgb(22 35 29 / 0.13)',
  'line-strong': 'rgb(22 35 29 / 0.34)',
  ink: '#16231d',
  'ink-dim': '#4f5e56',
  accent: '#16231d',
  'accent-strong': '#2a3b33',
  'accent-ink': '#f5f7f2',
  'route-ink': '#c20a63',
  'route-wash': '#fde3ef',
  live: '#1c733e',
  'live-wash': '#d9efdf',
  danger: '#c22c17',
  'danger-wash': '#fbe2dc',
  focus: '#0a63d8',
  ornament: '#b7bcb6',
}

const BLACK = '#000000'
const WHITE = '#ffffff'

/** What text needs against what it's on, and what a focus ring needs. */
export const AA = 4.5
const AAA = 7
const RING = 3

/** A game's paper is kept this dark or this light, so there's room for text on it. */
const MAX_DARK = 0.05
const MIN_LIGHT = 0.7
/** From here on black reads better than white. */
const MIDDLE = 0.179

/** Whether `hex` is a colour this can read (`#rrggbb`). */
export const isColor = (hex: string) => rgb(hex) !== null

function rgb(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

/** How light a "#rrggbb" colour is, 0 to 1 (WCAG relative luminance); `null` for anything else. */
export function luminance(hex: string): number | null {
  const c = rgb(hex)
  if (!c) return null
  const [r, g, b] = c.map((v) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast of two "#rrggbb" colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a) ?? 0, luminance(b) ?? 0]
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** `a` with `share` (0 to 1) of `b` in it. */
export function mix(a: string, b: string, share: number): string {
  const [ca, cb] = [rgb(a) ?? [0, 0, 0], rgb(b) ?? [0, 0, 0]]
  return `#${ca.map((v, i) => Math.round(v + (cb[i] - v) * share).toString(16).padStart(2, '0')).join('')}`
}

/** `color`, with as little black or white added as makes `enough` true. */
function shift(color: string, towards: string, enough: (c: string) => boolean): string {
  for (let share = 0; share < 1; share += 0.04) {
    const c = mix(color, towards, share)
    if (enough(c)) return c
  }
  return towards
}

/** `color` made light or dark enough to read on every one of `papers`. */
function readable(color: string, papers: string[], dark: boolean, ratio: number): string {
  return shift(color, dark ? WHITE : BLACK, (c) => papers.every((p) => contrast(c, p) >= ratio))
}

const alpha = (hex: string, a: number) => `rgb(${(rgb(hex) ?? [0, 0, 0]).join(' ')} / ${a})`

/** Whether a game's own paper is a dark one; `null` without one. */
export function darkSurface(palette: Palette): boolean | null {
  const l = palette.surface ? luminance(palette.surface) : null
  return l === null ? null : l < MIDDLE
}

/** Paper, ink and all that's on it, from a game's own background. */
function fromSurface(surface: string, ink: string | undefined, dark: boolean): Colors {
  const base = dark ? DARK : LIGHT
  const panel = shift(surface, dark ? BLACK : WHITE, (c) => (dark ? luminance(c)! <= MAX_DARK : luminance(c)! >= MIN_LIGHT))
  const far = dark ? WHITE : BLACK
  const well = mix(panel, BLACK, dark ? 0.35 : 0.07)
  const strong = mix(panel, far, dark ? 0.08 : 0.13)
  const raised = mix(panel, WHITE, dark ? 0.07 : 0.8)
  const papers = [panel, well, strong, raised]
  const text = readable(ink && rgb(ink) ? ink : base.ink, papers, dark, AAA)
  const signal = (color: string) => {
    const wash = mix(panel, color, dark ? 0.2 : 0.12)
    return { wash, ink: readable(color, [...papers, wash], dark, AA) }
  }
  const [route, live, danger] = [signal(base['route-ink']), signal(base.live), signal(base.danger)]
  return {
    ...base,
    panel,
    well,
    'well-strong': strong,
    hover: well,
    raised,
    line: alpha(text, 0.14),
    'line-strong': alpha(text, 0.36),
    ink: text,
    'ink-dim': readable(mix(text, panel, 0.3), papers, dark, AA),
    'route-ink': route.ink,
    'route-wash': route.wash,
    live: live.ink,
    'live-wash': live.wash,
    danger: danger.ink,
    'danger-wash': danger.wash,
    focus: readable(base.focus, papers, dark, RING),
  }
}

/**
 * The colours to show. With a game's palette, or its look's, its accent marks what's switched
 * on, chosen or under the mouse, the main action and keyboard focus; its background and text
 * colour, where it has them, replace paper and ink. Decoration is in the look's own colour, or
 * else halfway between the accent and the paper.
 */
export function themeColors(dark: boolean, seed: Seed | null): Colors {
  const colors = fromPalette(dark, seed)
  if (!seed) return colors
  const ornament = seed.ornament && rgb(seed.ornament) ? mix(seed.ornament, seed.ornament, 0) : mix(colors.accent, colors.panel, rgb(seed.accent) ? 0.5 : 0.72)
  return { ...colors, ornament }
}

/** `color`, made light or dark enough to stand out by `ratio` on `paper` (both "#rrggbb"). */
export function legibleOn(color: string, paper: string, ratio: number): string {
  if (!rgb(color) || !rgb(paper)) return color
  return readable(mix(color, color, 0), [paper], (luminance(paper) ?? 0) < MIDDLE, ratio)
}

function fromPalette(dark: boolean, palette: Palette | null): Colors {
  const base = dark ? DARK : LIGHT
  if (!palette) return base
  const colors = palette.surface && rgb(palette.surface) ? fromSurface(palette.surface, palette.ink, dark) : base
  if (!rgb(palette.accent)) return { ...colors, accent: colors.ink, 'accent-strong': mix(colors.ink, colors.panel, 0.14), 'accent-ink': colors.panel }
  // It's also used for text, so it has to read like text.
  const accent = readable(palette.accent, [colors.panel, colors.well, colors.raised], dark, AA)
  const on = contrast(accent, WHITE) >= contrast(accent, BLACK) ? WHITE : BLACK
  return {
    ...colors,
    accent,
    'accent-strong': mix(accent, on === WHITE ? BLACK : WHITE, 0.14),
    'accent-ink': on,
    hover: hoverOf(colors, palette.accent),
    focus: readable(palette.accent, [colors.panel, colors.well], dark, RING),
  }
}

/** A row under the mouse: sunk into the paper, tinted with the accent as far as text on it still
 * reads. */
function hoverOf(colors: Colors, accent: string): string {
  for (const share of [0.22, 0.16, 0.1, 0.05]) {
    const hover = mix(colors.well, accent, share)
    if (contrast(colors.ink, hover) >= AAA && contrast(colors['ink-dim'], hover) >= AA) return hover
  }
  return colors.well
}
