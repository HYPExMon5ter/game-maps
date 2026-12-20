import { describe, expect, it } from 'vitest'
import { LOOKS } from './looks'

const GAMES = Object.keys(import.meta.glob('../../../../../games/*/game.json')).map((path) => path.split('/').at(-2)!)
const SHEETS = import.meta.glob<string>('./looks/*/look.css', { query: '?raw', import: 'default', eager: true })
/** Every font and picture a look could load, as data URLs, by where they are. */
const FILES = import.meta.glob<string>(['./looks/**/*.{woff2,webp}', '../../addons/tld/assets/*.{woff2,webp}'], { query: '?inline', import: 'default', eager: true })
const LICENCES = Object.keys(import.meta.glob(['./looks/**/*-LICENSE.txt', '../../addons/tld/assets/licenses/*']))

const sheet = (id: string) => SHEETS[`./looks/${id}/look.css`]
const folder = (path: string) => path.slice(0, path.lastIndexOf('/'))
/** A path from the sheet's folder, as the globs above name it. */
function from(base: string, relative: string): string {
  const parts = base.split('/').filter((p) => p !== '.')
  for (const part of relative.split('/')) {
    if (part === '.') continue
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else parts.push(part)
  }
  return parts[0] === '..' ? parts.join('/') : `./${parts.join('/')}`
}
/** What a look's sheet loads: its fonts and pictures. */
const files = (id: string) => [...sheet(id).matchAll(/url\('([^']+)'\)/g)].map((m) => from(`./looks/${id}`, m[1]))
const bytes = (file: string) => atob(FILES[file].slice(FILES[file].indexOf(',') + 1)).length

/** What a look may weigh, fonts and pictures together, and a picture on its own. */
const LOOK_BYTES = 160_000
const PICTURE_BYTES = 45_000

describe("games' looks", () => {
  it('are there for every game, and only for games', () => {
    expect(Object.keys(LOOKS).sort()).toEqual(GAMES.sort())
    expect(Object.keys(SHEETS).map((path) => path.split('/').at(-2)).sort()).toEqual(GAMES.sort())
  })

  it("only change their own game's page", () => {
    for (const id of Object.keys(LOOKS)) {
      const css = sheet(id).replace(/\/\*[\s\S]*?\*\//g, '')
      const selectors = [...css.matchAll(/(?:^|\})\s*([^{}@]+?)\s*\{/g)].map((m) => m[1].trim())
      expect(selectors.length, id).toBeGreaterThan(0)
      for (const selector of selectors) expect(selector, id).toMatch(new RegExp(`^html\\[data-look='${id}'\\](\\[data-theme='light'\\])?$`))
      // Their fonts have names of their own, so one game's can't stand in for another's.
      for (const [, family] of css.matchAll(/font-family:\s*'([^']+)'/g)) expect(family, id).toMatch(/^Look /)
    }
  })

  it('load only what is there, with its licence', () => {
    for (const id of Object.keys(LOOKS)) {
      for (const file of files(id)) {
        expect(FILES[file], `${id}: ${file}`).toBeDefined()
        if (!file.endsWith('.woff2')) continue
        const family = file.match(/([a-z0-9-]+?)-(?:latin|cyrillic)/)?.[1]
        const licence = family ? (l: string) => l === `${folder(file)}/${family}-LICENSE.txt` : (l: string) => l.startsWith(`${folder(file)}/licenses/`)
        expect(LICENCES.some(licence), `${id}: the licence of ${file}`).toBe(true)
      }
    }
  })

  it('are small', () => {
    for (const id of Object.keys(LOOKS)) {
      expect(files(id).reduce((sum, file) => sum + bytes(file), 0), id).toBeLessThanOrEqual(LOOK_BYTES)
      for (const file of files(id).filter((f) => f.endsWith('.webp'))) expect(bytes(file), file).toBeLessThanOrEqual(PICTURE_BYTES)
    }
  })
})
