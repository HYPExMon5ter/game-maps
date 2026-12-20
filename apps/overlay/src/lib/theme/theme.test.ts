import { describe, expect, it } from 'vitest'
import css from '../../index.css?raw'
import { glyphColor } from '../../map/badges'
import type { GameDefinition } from '../game'
import type { Environment, Palette } from '../protocol'
import { AA, contrast, DARK, darkSurface, legibleOn, LIGHT, luminance, themeColors, type Colors } from './colors'
import { APP_FRAME, frameOf, LOOKS } from './looks'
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

describe("games' looks", () => {
  it('are readable in both modes', () => {
    for (const [id, look] of Object.entries(LOOKS)) {
      for (const dark of [true, false]) expectReadable(themeColors(dark, look[dark ? 'dark' : 'light']), `${id} ${dark ? 'dark' : 'light'}`)
    }
  })

  it('are dark in the dark and light in the light', () => {
    for (const [id, look] of Object.entries(LOOKS)) {
      expect(darkSurface(look.dark), id).toBe(true)
      expect(darkSurface(look.light), id).toBe(false)
    }
  })

  it('keep their own colours, which are readable as they are', () => {
    for (const look of Object.values(LOOKS)) {
      for (const dark of [true, false]) {
        const seed = look[dark ? 'dark' : 'light']
        expect(themeColors(dark, seed)).toMatchObject({ panel: seed.surface, ink: seed.ink, ornament: seed.ornament })
      }
    }
  })

  it('stay readable whatever the game sends over them', () => {
    for (const [id, look] of Object.entries(LOOKS)) {
      for (const accent of ['#000000', '#ffffff', '#ffff00', '#0000ff', '#808080']) {
        for (const surface of [undefined, '#000000', '#ffffff', '#c8a165']) {
          const { dark, palette } = chooseTheme('game', at(12), { accent, surface }, false, look)
          expectReadable(themeColors(dark, palette), `${id} ${accent} on ${surface}`)
        }
      }
    }
  })

  it('give decoration a colour of its own without one', () => {
    expect(themeColors(true, { accent: '#e8b04a' }).ornament).not.toBe(DARK.ornament)
    expect(themeColors(true, null).ornament).toBe(DARK.ornament)
  })
})

const at = (hour: number): Environment => ({ day: 1, hour, minute: 0, season: null, weather: null })

describe('chooseTheme', () => {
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

  const valheim = LOOKS.valheim

  it("uses the look's colours for each choice", () => {
    expect(chooseTheme('dark', at(12), undefined, false, valheim)).toEqual({ dark: true, palette: valheim.dark })
    expect(chooseTheme('light', at(23), gold, true, valheim)).toEqual({ dark: false, palette: valheim.light })
    expect(chooseTheme('day', at(12), gold, true, valheim)).toEqual({ dark: false, palette: valheim.light })
    expect(chooseTheme('day', at(23), undefined, false, valheim)).toEqual({ dark: true, palette: valheim.dark })
    // A game that sends nothing looks like itself by its clock.
    expect(chooseTheme('game', at(23), undefined, false, valheim)).toEqual({ dark: true, palette: valheim.dark })
  })

  it("puts what the game sends over its look's colours, and keeps the rest", () => {
    expect(chooseTheme('game', at(12), gold, true, valheim)).toEqual({ dark: false, palette: { ...valheim.light, accent: gold.accent } })
    expect(chooseTheme('game', at(12), { ...gold, surface: '#101418', ink: undefined }, false, valheim)).toEqual({ dark: true, palette: { ...valheim.dark, accent: gold.accent, surface: '#101418' } })
  })
})

describe('frames', () => {
  const definitions = import.meta.glob<GameDefinition>('../../../../../games/*/game.json', { import: 'default', eager: true })

  it("are the app's for a game without a look", () => {
    expect(frameOf('core-keeper')).toBe(APP_FRAME)
    expect(frameOf(null)).toBe(APP_FRAME)
    expect(frameOf('valheim')).toBe(LOOKS.valheim.frame)
  })

  it("show every category's symbol on the frame's own fill", () => {
    for (const game of Object.values(definitions)) {
      const frame = frameOf(game.id)
      if (frame.fill === 'category') continue
      for (const { color } of game.categories) {
        const ink = frame.glyph === 'category' ? legibleOn(color, frame.fill, 3) : glyphColor(frame.fill)
        expect(contrast(ink, frame.fill), `${game.id}: ${color} on ${frame.fill}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('are sized to fit in a badge', () => {
    for (const [id, { frame }] of Object.entries(LOOKS)) {
      expect(frame.edgeWidth + frame.rimWidth, id).toBeLessThanOrEqual(9)
      expect(frame.rounding, id).toBeGreaterThanOrEqual(0)
      expect(frame.rounding, id).toBeLessThanOrEqual(0.5)
    }
  })
})
