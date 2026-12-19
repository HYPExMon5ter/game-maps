import { describe, expect, it } from 'vitest'
import css from '../../index.css?raw'
import type { Environment, Palette } from '../protocol'
import { AA, contrast, DARK, darkSurface, LIGHT, luminance, themeColors, type Colors } from './colors'
import { chooseTheme } from './theme'

/** The papers text is put on, and what's written on each. */
const TEXT: [keyof Colors, (keyof Colors)[]][] = [
  ['panel', ['ink', 'ink-dim', 'accent', 'route-ink', 'live', 'danger']],
  ['well', ['ink', 'ink-dim', 'accent', 'danger']],
  ['well-strong', ['ink', 'ink-dim']],
  ['raised', ['ink', 'ink-dim', 'accent']],
  ['hover', ['ink', 'ink-dim']],
  ['accent', ['accent-ink']],
  ['accent-strong', ['accent-ink']],
  ['route-wash', ['route-ink']],
  ['live-wash', ['live']],
  ['danger-wash', ['danger']],
]

function expectReadable(colors: Colors, what: string) {
  for (const [paper, inks] of TEXT) {
    for (const ink of inks) expect(contrast(colors[ink], colors[paper]), `${what}: ${ink} ${colors[ink]} on ${paper} ${colors[paper]}`).toBeGreaterThanOrEqual(AA)
  }
  expect(contrast(colors.focus, colors.panel), `${what}: focus`).toBeGreaterThanOrEqual(3)
}

describe('colors', () => {
  it('measures contrast as WCAG does', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21)
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2)
    expect(luminance('not a color')).toBeNull()
  })

  it('are the same in index.css', () => {
    const block = (start: string) => css.slice(css.indexOf(start), css.indexOf('\n}', css.indexOf(start)))
    for (const [name, color] of Object.entries(DARK)) expect(block('@theme static {')).toContain(`--color-${name}: ${color};`)
    for (const [name, color] of Object.entries(LIGHT)) expect(block("html[data-theme='light'] {")).toContain(`--color-${name}: ${color};`)
  })

  it('are readable without a game', () => {
    expectReadable(DARK, 'dark')
    expectReadable(LIGHT, 'light')
  })

  it('stay readable whatever a game sends', () => {
    const awkward = ['#000000', '#ffffff', '#808080', '#767676', '#ffff00', '#0000ff', '#ff0000', '#00ff00', '#7f7f00', '#c8a165', '#2b2b2b', '#e0d6c0', '#5a0f0f', '#12343b', 'red', '']
    for (const accent of awkward) {
      for (const surface of [undefined, ...awkward]) {
        for (const ink of [undefined, '#000000', '#ffffff', '#808080', surface]) {
          const palette: Palette = { accent, surface, ink }
          for (const dark of [true, false]) expectReadable(themeColors(darkSurface(palette) ?? dark, palette), JSON.stringify({ palette, dark }))
        }
      }
    }
  })

  it("keep a game's own colors where they can be read", () => {
    const colors = themeColors(true, { accent: '#e8b04a', surface: '#1b1410', ink: '#f2e6d0' })
    expect(colors).toMatchObject({ accent: '#e8b04a', panel: '#1b1410', ink: '#f2e6d0' })
  })

  it("show a game's accent under the mouse and on focus too", () => {
    const colors = themeColors(true, { accent: '#2f6bff', surface: '#3a2a12' })
    expect(colors.hover).not.toBe(colors.well)
    expect(contrast(colors.focus, colors.panel)).toBeGreaterThanOrEqual(3)
    expect(colors.focus).not.toBe(DARK.focus)
    expect(themeColors(true, null).hover).toBe(DARK.well)
  })
})

describe('chooseTheme', () => {
  const at = (hour: number): Environment => ({ day: 1, hour, minute: 0, season: null, weather: null })
  const windOnly: Environment = { day: null, hour: 0, minute: 0, season: null, weather: null }
  const gold: Palette = { accent: '#e8b04a' }

  it('follows the clock of the game, and the system without one', () => {
    expect(chooseTheme('day', at(12), undefined, true).dark).toBe(false)
    expect(chooseTheme('day', at(23), undefined, false).dark).toBe(true)
    expect(chooseTheme('day', at(5), undefined, false).dark).toBe(true)
    expect(chooseTheme('day', windOnly, undefined, false).dark).toBe(false)
    expect(chooseTheme('day', undefined, undefined, true).dark).toBe(true)
  })

  it("uses the game's colors only when asked to match it", () => {
    expect(chooseTheme('game', at(12), gold, true)).toEqual({ dark: false, palette: gold })
    for (const choice of ['day', 'dark', 'light'] as const) expect(chooseTheme(choice, at(12), gold, true).palette).toBeNull()
  })

  it("is as dark as the game's own menus", () => {
    expect(chooseTheme('game', at(12), { ...gold, surface: '#101418' }, false).dark).toBe(true)
    expect(chooseTheme('game', at(23), { ...gold, surface: '#f0e6d2' }, true).dark).toBe(false)
    expect(chooseTheme('game', at(23), { ...gold, surface: 'nonsense' }, false).dark).toBe(true)
  })
})
