import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOOKS } from './looks'

const HERE = import.meta.dirname
const GAMES = resolve(HERE, '../../../../../games')
const sheet = (id: string) => join(HERE, 'looks', id, 'look.css')
/** What a look's sheet loads: its fonts and pictures, by where they are. */
const files = (id: string) => [...readFileSync(sheet(id), 'utf8').matchAll(/url\('([^']+)'\)/g)].map((m) => resolve(dirname(sheet(id)), m[1]))

/** What a look may weigh, fonts and pictures together, and a picture on its own. */
const LOOK_BYTES = 160_000
const PICTURE_BYTES = 45_000

describe("games' looks", () => {
  it('are there for every game, and only for games', () => {
    const games = readdirSync(GAMES).filter((id) => existsSync(join(GAMES, id, 'game.json')))
    expect(Object.keys(LOOKS).sort()).toEqual(games.sort())
    expect(readdirSync(join(HERE, 'looks')).sort()).toEqual(games.sort())
  })

  it("only change their own game's page", () => {
    for (const id of Object.keys(LOOKS)) {
      const css = readFileSync(sheet(id), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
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
        expect(existsSync(file), `${id}: ${file}`).toBe(true)
        if (!file.endsWith('.woff2')) continue
        const folder = dirname(file)
        const family = file.match(/([a-z0-9-]+?)-(?:latin|cyrillic)/)?.[1]
        const licence = family ? join(folder, `${family}-LICENSE.txt`) : join(folder, 'licenses')
        expect(existsSync(licence), `${id}: the licence of ${file}`).toBe(true)
      }
    }
  })

  it('are small', () => {
    for (const id of Object.keys(LOOKS)) {
      const sizes = files(id).map((file) => statSync(file).size)
      expect(sizes.reduce((a, b) => a + b, 0), id).toBeLessThanOrEqual(LOOK_BYTES)
      for (const file of files(id).filter((f) => f.endsWith('.webp'))) expect(statSync(file).size, file).toBeLessThanOrEqual(PICTURE_BYTES)
    }
  })
})
