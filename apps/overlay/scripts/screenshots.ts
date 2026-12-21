// The documentation's pictures of the interface, taken in a browser with the made-up game of
// `src/dev/fixture.ts` and real map packs, as WebP into docs/images/.
//
//   bun run screenshots                  every picture
//   bun run screenshots map launcher     only those whose name starts with one of these
//
// Map data is generated, so it's not in git: the pictures use what this repository's checkouts
// have in `games/`, this one's first, the main checkout's last (it has every game, others may have
// newer maps). GAME_MAPS_DATA, as for `bun run dev`, chooses the folders instead. Chromium is
// downloaded the first time.
//
// Pictures marked `retake` stand in for ones that should be taken in the real game: they keep
// their file name, so a real one replaces them.
//
// Valheim's and Stranded Deep's maps are made by the app from each world. Pictures of them need
// GAME_MAPS_WORLDS: a copy of the app's `worlds` folder (see docs/development.md), of which they
// show each game's most recently changed world. Without it they're left out.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import { delimiter, dirname, join, resolve } from 'node:path'
import { chromium, type Locator, type Page } from 'playwright'
import sharp from 'sharp'
import { createServer } from 'vite'

const ROOT = resolve(import.meta.dirname, '..')
const OUT = resolve(ROOT, '../../docs/images')

interface Shot {
  /** The file under docs/images, without `.webp`. */
  name: string
  /** The page and its fixture options (see `src/dev/options.ts`). */
  url: string
  /** The window, in CSS pixels. */
  size?: [number, number]
  dark?: boolean
  /** What to do before the picture is taken. */
  steps?: (page: Page) => Promise<unknown>
  /** Only this part of the page. */
  part?: (page: Page) => Locator
  /** Only this rectangle of the window, in CSS pixels. */
  clip?: { x: number; y: number; width: number; height: number }
  /** How wide the picture is saved. */
  width?: number
  /** Pixels for each CSS pixel. */
  scale?: number
  /** As the Linux app, which asks what kind of screen it's on (`screen=tv`). */
  linux?: boolean
  /** The keys for flying in 3D have been seen, so they don't show by themselves. */
  flown?: boolean
  /** The mouse stays where the steps left it. */
  keepMouse?: boolean
  /** It's a stand-in: what to take in the game itself. */
  retake?: string
  /** A generated world of this game, from GAME_MAPS_WORLDS. */
  world?: string
}

/** Grounded 2 in the game, from an earlier screenshot, behind what's drawn over it. */
const GAME = '/scripts/screenshots/grounded-2-game.webp'
/** Behind the open map of other games: their banner, as the launcher has it. */
const banner = (game: string) => (game === 'grounded-2' ? GAME : `/src/launcher/covers/${game}-hero.webp`)

/** The fixture's options, `more` over the ones every picture has. */
function page(path: string, game: string, more: string) {
  const options = new URLSearchParams({ game, people: '4', name: 'Saturday co-op', still: '', behind: banner(game) })
  for (const [key, value] of new URLSearchParams(more)) options.set(key, value)
  return `${path}?${options}`
}
/** A game's map, open over the game, with a few friends. */
const map = (game: string, more = '') => page('/', game, more)
/** What's drawn over the game while playing. */
const hud = (more = '') => page('/', 'grounded-2', `mode=pinned&${more}`)

const FULL: [number, number] = [1920, 1080]

/** Opens a place's card through the search. */
async function openPlace(page: Page, search: string, nth = 0) {
  await page.getByRole('searchbox', { name: 'Find anything' }).fill(search)
  await page.waitForTimeout(600)
  await page.getByRole('complementary').first().locator('li button').filter({ hasText: /\d+(\.\d+)? (mi|ft|m|km)$/ }).nth(nth).click()
  await page.waitForTimeout(2500)
}

async function zoom(page: Page, steps: number) {
  const button = page.getByRole('button', { name: steps > 0 ? /^Zoom in/ : /^Zoom out/ })
  for (let i = 0; i < Math.abs(steps); i++) await button.click()
  await page.waitForTimeout(1500)
}

async function settings(page: Page, tab: string) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: tab }).click()
  await page.waitForTimeout(800)
}

/** Into 3D, closer by `steps` first. Models and textures take a while in software. */
async function threeD(page: Page, steps = 0) {
  await page.getByRole('button', { name: /^Tilt / }).click()
  await page.waitForTimeout(4000)
  // Closer with the wheel, toward the middle of the map.
  const { width, height } = page.viewportSize()!
  await page.mouse.move(width * 0.55, height * 0.5)
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, -300)
    await page.waitForTimeout(400)
  }
  await page.waitForTimeout(10000)
}

/** What the app tells the page, as the app would. */
function invoke(page: Page, cmd: string, args: unknown) {
  return page.evaluate(([cmd, args]) => (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(cmd: string, args: unknown): Promise<unknown> } }).__TAURI_INTERNALS__.invoke(cmd, args), [cmd, args] as const)
}

/** Only one kind of place on the map, picked through the search. */
async function only(page: Page, kind: string) {
  await page.getByRole('searchbox', { name: 'Find anything' }).fill(kind)
  await page.waitForTimeout(600)
  await page.getByRole('complementary').first().locator('li button').filter({ hasText: new RegExp(`^${kind}.*Only$`) }).first().click()
  await page.waitForTimeout(2000)
}

/** The player is moved there, as a teleport from the map would. */
async function standAt(page: Page, position: { x: number; y: number; z: number }, layer: 'surface' | 'caves' = 'surface') {
  await invoke(page, 'teleport', { target: { kind: 'position', position, snap_to_ground: false, layer } })
  await page.waitForTimeout(1500)
}

/** The player walks through these places (east, north), and what's on the way is explored. */
async function walk(page: Page, path: [number, number][]) {
  for (const [x, z] of path) {
    await invoke(page, 'teleport', { target: { kind: 'position', position: { x, y: 40, z }, snap_to_ground: false, layer: 'surface' } })
    await page.waitForTimeout(100)
  }
  await page.waitForTimeout(2000)
}

/** Tracks the first place the search finds, and closes its card. */
async function trackPlace(page: Page, search: string) {
  await openPlace(page, search)
  const card = page.getByRole('region', { name: new RegExp(search, 'i') })
  await card.getByRole('button', { name: 'Track', exact: true }).click()
  await card.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Clear search' }).click()
  await page.waitForTimeout(1500)
}

/** In Cave F, on the way to the artifact piece across the flooded passage. */
async function caveF(page: Page) {
  await standAt(page, { x: 1482.3, y: 76.8, z: 745.6 }, 'caves')
  await trackPlace(page, 'Artifact Piece B')
}

/** Sunkenland's drowned city, from the pirates' tower. */
async function pirateHideout(page: Page) {
  await standAt(page, { x: -1756.4, y: 40, z: 182.6 })
  await page.getByRole('button', { name: /^Center on me/ }).click()
  await page.waitForTimeout(1000)
}

/** A button on the controller, pressed and let go, as the app tells the page. */
async function controller(page: Page, buttons: number) {
  for (const state of [buttons, 0]) await invoke(page, 'plugin:event|emit', { event: 'controller', payload: { buttons: state, left: [0, 0], right: [0, 0], triggers: [0, 0] } })
  await page.waitForTimeout(800)
}
/** XInput's bits. */
const DPAD_RIGHT = 0x0008

/** The Long Dark's guide over the map, with every add-on on, at one of its parts. */
async function guide(page: Page, part: string) {
  await page.getByRole('button', { name: /add-ons/i }).first().click()
  const manager = page.getByRole('dialog', { name: 'Add-ons' })
  await manager.getByRole('button', { name: 'Install all' }).click()
  // The console changes the game, so it asks first.
  await manager.getByRole('alertdialog').getByRole('button', { name: 'Install all', exact: true }).click()
  await page.waitForTimeout(2000)
  await manager.getByRole('button', { name: 'Close' }).click()
  await page.keyboard.press('j')
  await page.getByRole('navigation', { name: 'Guide' }).getByRole('button', { name: part }).click()
  await page.waitForTimeout(2000)
}

const settingsPanel = (page: Page) => page.getByRole('complementary', { name: 'Settings' })

const SHOTS: Shot[] = [
  // The Game Maps window
  { name: 'launcher', url: page('/launcher.html', 'grounded-2', 'people=4&theme=light'), size: [1100, 760], width: 1100 },
  { name: 'launcher-dark', url: page('/launcher.html', 'grounded-2', 'people=4&theme=dark'), size: [1100, 760], width: 1100, dark: true },

  // The map, its colours and its cards
  { name: 'map', url: map('grounded-2', 'theme=light'), size: FULL, steps: (page) => zoom(page, 2) },
  { name: 'map-dark', url: map('grounded-2', 'theme=dark&clock=22:30'), size: FULL, dark: true, steps: (page) => zoom(page, 2) },
  { name: 'map-palette', url: map('grounded-2', 'palette=ff9d2e,2a1c12,f3e3c8'), size: FULL, steps: (page) => zoom(page, 2) },
  {
    name: 'pin-card',
    url: map('grounded-2', 'theme=light'),
    size: FULL,
    steps: (page) => openPlace(page, 'ranger outpost'),
    part: (page) => page.getByRole('region', { name: 'Ranger Outpost: Bridge' }),
    width: 720,
  },
  {
    name: 'sidebar',
    url: map('sons-of-the-forest', 'theme=light'),
    size: FULL,
    steps: async (page) => {
      await page.getByRole('button', { name: 'Weapons & Gear', exact: true }).click()
      await page.waitForTimeout(500)
    },
    part: (page) => page.getByRole('complementary').first(),
    width: 560,
  },
  {
    name: 'progress',
    url: map('sons-of-the-forest', 'theme=light'),
    size: FULL,
    steps: (page) => page.getByRole('radio', { name: 'Progress' }).click(),
    part: (page) => page.getByRole('complementary').first(),
    width: 560,
  },

  // People
  {
    name: 'people-pick',
    url: map('grounded-2', 'theme=light'),
    size: FULL,
    steps: async (page) => {
      await page.keyboard.press('g')
      await page.waitForTimeout(800)
      for (const name of ['Juniper', 'Søren']) await page.getByRole('checkbox', { name: `Pick ${name}` }).click()
      await page.waitForTimeout(800)
    },
  },
  {
    name: 'trip-answers',
    url: map('grounded-2', 'theme=light&app=all'),
    size: FULL,
    steps: async (page) => {
      await openPlace(page, 'ranger outpost')
      await page.getByRole('button', { name: /^Everyone/ }).click()
      await page.waitForTimeout(6000)
      const seeWho = page.getByRole('button', { name: 'See who' })
      if (await seeWho.isVisible()) await seeWho.click()
      await page.waitForTimeout(800)
    },
  },
  { name: 'requests', url: map('grounded-2', 'requests=2&theme=light'), size: FULL },

  // Settings
  ...['Map', 'Playing', 'Friends', 'Keys', 'App'].map((tab): Shot => ({
    name: `settings-${tab.toLowerCase()}`,
    url: map('grounded-2', 'theme=light'),
    size: FULL,
    steps: (page) => settings(page, tab),
    part: settingsPanel,
    width: 720,
  })),

  // 3D
  { name: 'surface-3d', url: map('sunkenland', 'theme=light'), size: FULL, flown: true, steps: (page) => threeD(page, 3) },
  { name: 'subnautica-2/surface-3d', url: map('subnautica-2', 'theme=light'), size: FULL, flown: true, steps: (page) => threeD(page, 5) },
  {
    name: 'underground-3d',
    url: map('grounded-2', 'theme=dark&clock=22:30'),
    size: FULL,
    dark: true,
    flown: true,
    steps: async (page) => {
      // The tab at the top; the sidebar has a biome of that name.
      await page.getByRole('button', { name: 'The Abyss' }).last().click()
      await threeD(page)
      await page.getByRole('button', { name: 'Underground', exact: true }).click()
      await page.waitForTimeout(12000)
    },
  },
  {
    name: 'fly-keys',
    url: map('grounded-2', 'theme=light'),
    size: FULL,
    flown: true,
    steps: async (page) => {
      await threeD(page, 3)
      await page.getByRole('button', { name: '3D surface controls help' }).click()
      await page.waitForTimeout(600)
    },
  },

  // Over the game
  { name: 'hud', url: hud('creatures=6&pings=1&track=place&theme=light'), size: [1600, 900], retake: 'Grounded 2 with the mini-map, a tracked place, creatures and a ping' },
  { name: 'hud-requests', url: hud('requests=2&theme=light'), size: [1600, 900], retake: 'Grounded 2 while friends ask to teleport you' },
  {
    name: 'minimap-square',
    url: hud(`creatures=4&track=place&theme=light&settings=${JSON.stringify({ hud: { minimap: true, shape: 'square' } })}`),
    size: [1600, 900],
    clip: { x: 1260, y: 0, width: 340, height: 440 },
    width: 340,
  },

  // Controller and television: 1920 by 1080, which the app shows as 1280 by 720.
  {
    name: 'tv',
    url: map('grounded-2', 'screen=tv&theme=dark&clock=22:30'),
    size: [1280, 720],
    scale: 1.5,
    linux: true,
    dark: true,
    steps: (page) => controller(page, DPAD_RIGHT),
  },

  // Each game's page
  ...['sons-of-the-forest', 'grounded-2', 'sunkenland', 'enshrouded', 'subnautica-2'].map((game): Shot => ({ name: `${game}/map`, url: map(game), size: FULL })),
  { name: 'sons-of-the-forest/surface-3d', url: map('sons-of-the-forest', 'theme=light'), size: FULL, flown: true, steps: (page) => threeD(page, 4) },
  {
    name: 'sons-of-the-forest/cave-route-2d',
    url: map('sons-of-the-forest', 'theme=dark&clock=22:30'),
    size: FULL,
    dark: true,
    steps: async (page) => {
      await caveF(page)
      await page.getByRole('button', { name: /^Center on me/ }).click()
      await zoom(page, 2)
    },
  },
  {
    name: 'sons-of-the-forest/cave-3d',
    url: map('sons-of-the-forest', 'theme=dark&clock=22:30'),
    size: FULL,
    dark: true,
    flown: true,
    steps: async (page) => {
      await caveF(page)
      await threeD(page)
    },
  },
  {
    name: 'sunkenland/surface-3d',
    url: map('sunkenland', 'theme=light'),
    size: FULL,
    flown: true,
    steps: async (page) => {
      await pirateHideout(page)
      await zoom(page, 3)
      await threeD(page)
    },
  },
  {
    name: 'sunkenland/creatures',
    url: map('sunkenland', 'theme=light&creatures=6'),
    size: FULL,
    flown: true,
    steps: async (page) => {
      await pirateHideout(page)
      await zoom(page, 10)
      await threeD(page, 2)
    },
    clip: { x: 690, y: 270, width: 800, height: 480 },
    width: 800,
  },
  {
    name: 'stranded-deep/progress',
    url: map('stranded-deep', 'theme=light'),
    size: FULL,
    steps: async (page) => {
      await page.getByRole('radio', { name: 'Progress' }).click()
      await page.getByRole('button', { name: /^Story/ }).click()
    },
    part: (page) => page.getByRole('button', { name: /^Story/ }).locator('..'),
    scale: 2,
    width: 520,
  },
  // On their own, as most play it.
  { name: 'stranded-deep/map', url: map('stranded-deep', 'world=single_player&name=First voyage'), size: FULL, world: 'stranded-deep' },
  {
    name: 'stranded-deep/island',
    url: map('stranded-deep', 'world=single_player&name=First voyage'),
    size: FULL,
    world: 'stranded-deep',
    steps: async (page) => {
      // Offshore, so the player isn't over what's on the island.
      await standAt(page, { x: -110, y: 0, z: 40 })
      await openPlace(page, 'Western Bottom Crest')
      await page.getByRole('region', { name: 'Western Bottom Crest' }).getByRole('button', { name: 'Close' }).click()
      await page.getByRole('button', { name: 'Clear search' }).click()
      await zoom(page, 9)
    },
  },
  // Single player: a region, and a building's floor plan.
  { name: 'the-long-dark/map', url: map('the-long-dark', 'people=1&world=single_player&name=Pilgrim&area=Pleasant Valley'), size: FULL, steps: (page) => zoom(page, 5) },
  { name: 'the-long-dark/island', url: map('the-long-dark', 'people=1&world=single_player&name=Pilgrim&area=Pleasant Valley'), size: FULL },
  { name: 'the-long-dark/surface-3d', url: map('the-long-dark', 'people=1&world=single_player&name=Pilgrim&area=Pleasant Valley'), size: FULL, flown: true, steps: (page) => threeD(page, 6) },
  {
    name: 'the-long-dark/interior-3d',
    url: map('the-long-dark', 'people=1&world=single_player&name=Pilgrim&area=Farmhouse&theme=dark&clock=22:30'),
    size: FULL,
    dark: true,
    flown: true,
    steps: (page) => threeD(page, 2),
  },
  {
    name: 'the-long-dark/guide',
    url: map('the-long-dark', 'people=1&world=single_player&name=Pilgrim&area=Pleasant Valley&theme=light'),
    size: FULL,
    steps: async (page) => {
      await guide(page, 'Field guide')
      await page.getByRole('searchbox', { name: 'Find anything' }).fill('storm lantern')
      await page.getByRole('region', { name: 'In the guide' }).getByRole('button', { name: /storm lantern/i }).first().click()
      await page.getByRole('button', { name: 'Clear search' }).click()
      await page.waitForTimeout(1500)
    },
  },
  {
    name: 'the-long-dark/console',
    url: map('the-long-dark', 'people=1&world=single_player&name=Pilgrim&area=Pleasant Valley&theme=light'),
    size: FULL,
    steps: async (page) => {
      await guide(page, 'Console')
      await page.getByRole('dialog', { name: 'Guide' }).getByRole('tab', { name: 'World' }).click()
      await page.waitForTimeout(800)
    },
  },
  {
    name: 'the-long-dark/add-ons',
    url: page('/launcher.html', 'the-long-dark', 'people=1&theme=light'),
    size: [1100, 760],
    width: 1100,
    steps: async (page) => {
      await page.getByRole('button', { name: /add-ons/i }).first().click()
      await page.waitForTimeout(1000)
    },
  },
  { name: 'the-long-dark/floor-plan', url: map('the-long-dark', 'people=1&world=single_player&name=Pilgrim&area=Farmhouse&theme=dark&clock=22:30'), size: FULL, dark: true },
  { name: 'valheim/map', url: map('valheim'), size: FULL, world: 'valheim' },
  {
    name: 'valheim/pins',
    url: map('valheim'),
    size: FULL,
    world: 'valheim',
    steps: async (page) => {
      // One far enough that the people around the player aren't under its card.
      await openPlace(page, 'burial chambers', 60)
      await page.getByRole('button', { name: 'Clear search' }).click()
      await page.waitForTimeout(1500)
    },
  },
  { name: 'valheim/bosses', url: map('valheim'), size: FULL, world: 'valheim', steps: (page) => only(page, 'Bosses') },
  {
    name: 'valheim/raspberries',
    url: map('valheim'),
    size: FULL,
    world: 'valheim',
    steps: async (page) => {
      await only(page, 'Raspberries')
      // Among the bushes the player has passed, west of the start.
      await standAt(page, { x: -230, y: 40, z: 120 })
      await page.getByRole('button', { name: /^Center on me/ }).click()
      await page.waitForTimeout(1500)
      await zoom(page, 11)
    },
  },
  {
    name: 'valheim/nearest-biome',
    url: map('valheim'),
    size: FULL,
    world: 'valheim',
    steps: async (page) => {
      await page.getByRole('button', { name: 'Swamp', exact: true }).click()
      await page.waitForTimeout(3000)
      await zoom(page, 8)
    },
  },
  {
    name: 'valheim/fog-of-war',
    url: map('valheim', `settings=${JSON.stringify({ fogOfWar: true, showTrail: false })}`),
    size: FULL,
    world: 'valheim',
    steps: async (page) => {
      // In from the east and around the start, as this world's own record of what's explored is
      // thin, ending where the others are.
      const around = Array.from({ length: 150 }, (_, i): [number, number] => {
        const turn = Math.sqrt(1 - i / 149) * 8 * Math.PI
        const far = (turn / (2 * Math.PI)) * 170 + Math.sin(turn * 3) * 40
        return [Math.cos(turn) * far, Math.sin(turn) * far]
      })
      const [x, z] = around[0]
      await walk(page, [...Array.from({ length: 20 }, (_, i): [number, number] => [1100 + (x - 1100) * (i / 19), 250 + (z - 250) * (i / 19)]), ...around])
      await page.getByRole('button', { name: /^Center on me/ }).click()
      await page.waitForTimeout(1500)
      await zoom(page, 10)
    },
  },
  {
    name: 'valheim/mini-map',
    url: page('/', 'valheim', 'mode=pinned&creatures=6&track=place&theme=dark&clock=16:40'),
    size: [1600, 900],
    dark: true,
    world: 'valheim',
    clip: { x: 1260, y: 0, width: 340, height: 440 },
    width: 340,
  },
  {
    name: 'valheim/boss-progress',
    url: map('valheim', 'theme=light&progress=defeated_eikthyr,defeated_gdking'),
    size: FULL,
    steps: async (page) => {
      await page.getByRole('radio', { name: 'Progress' }).click()
      await page.getByRole('button', { name: /^Bosses/ }).click()
    },
    part: (page) => page.getByRole('button', { name: /^Bosses/ }).locator('..'),
    scale: 2,
    width: 520,
  },
  {
    name: 'valheim/settings',
    url: map('valheim', 'theme=light'),
    size: [1600, 470],
    scale: 2,
    steps: async (page) => {
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('searchbox', { name: 'Find a setting' }).fill('valheim')
      await page.waitForTimeout(800)
    },
    part: settingsPanel,
    width: 720,
  },
]

// Running them ---------------------------------------------------------------------------

async function settle(page: Page) {
  // Some maps keep loading for a long while in software.
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {})
  // Tiles fade in and pictures load, and the notes that friends use the app too go away.
  await page.waitForTimeout(2500)
  // A string, as this file is checked without the browser's types.
  await page.waitForFunction("!document.body.innerText.includes('using Game Maps with you')", undefined, { timeout: 10_000 }).catch(() => {})
}

/** The id of a game's most recently changed world in GAME_MAPS_WORLDS, if there's one. */
function cachedWorld(game: string): string | undefined {
  const folder = process.env.GAME_MAPS_WORLDS && join(process.env.GAME_MAPS_WORLDS, game)
  if (!folder || !existsSync(folder)) return undefined
  const worlds = readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(folder, e.name, 'pins.json')))
  return worlds.map((e) => ({ id: e.name, changed: statSync(join(folder, e.name)).mtimeMs })).toSorted((a, b) => b.changed - a.changed)[0]?.id
}

async function take(page: Page, shot: Shot) {
  if (shot.flown) await page.addInitScript(() => localStorage.setItem('game-maps:fly-keys-seen', '1'))
  await page.goto(shot.world ? `${shot.url}&id=${encodeURIComponent(cachedWorld(shot.world)!)}` : shot.url)
  await settle(page)
  await shot.steps?.(page)
  // Away from the map, which shows the coordinates under the mouse.
  if (!shot.keepMouse) await page.mouse.move(1, 1)
  await page.waitForTimeout(300)
  const png = shot.part ? await shot.part(page).screenshot({ animations: 'disabled' }) : await page.screenshot({ animations: 'disabled', clip: shot.clip })
  const file = join(OUT, `${shot.name}.webp`)
  await mkdir(dirname(file), { recursive: true })
  await sharp(png)
    .resize({ width: shot.width ?? 1600, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toFile(file)
  console.log(`${shot.name}.webp${shot.retake ? `  (retake in the game: ${shot.retake})` : ''}`)
}

/** The `games` folders of this repository's checkouts that have map data. */
function mapData(): string[] {
  const listed = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })
  const [main, ...others] = [...listed.matchAll(/^worktree (.+)$/gm)].map((m) => resolve(m[1], 'games'))
  const here = resolve(ROOT, '../../games')
  return [here, ...others.filter((f) => f !== here), main].filter((f, i, all) => all.indexOf(f) === i && existsSync(join(f, 'grounded-2/tiles')))
}

async function main() {
  const only = process.argv.slice(2)
  const named = SHOTS.filter((s) => !only.length || only.some((o) => s.name.startsWith(o)))
  if (!named.length) throw new Error(`No picture starts with ${only.join(' or ')}`)
  const shots = named.filter((s) => !s.world || cachedWorld(s.world))
  const left = named.filter((s) => !shots.includes(s))
  if (left.length) console.log(`Left out, with no world of their game in GAME_MAPS_WORLDS: ${left.map((s) => s.name).join(', ')}`)
  process.env.GAME_MAPS_DATA ??= mapData().join(delimiter)
  if (!process.env.GAME_MAPS_DATA) throw new Error('No map data in any checkout: generate it (see docs/development.md) or set GAME_MAPS_DATA')
  console.log(`Map data: ${process.env.GAME_MAPS_DATA.split(delimiter).join(', ')}`)
  // Playwright's own Chromium; nothing happens when it's there already.
  execFileSync(process.execPath, [join(dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js'), 'install', 'chromium'], { stdio: 'inherit' })

  const failed: string[] = []
  const server = await createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), server: { port: 5197, strictPort: false }, logLevel: 'warn' })
  await server.listen()
  const base = server.resolvedUrls?.local[0] ?? 'http://localhost:5197/'
  // WebGL in software, so the maps draw the same on any machine.
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
  try {
    for (const shot of shots) {
      const [width, height] = shot.size ?? [1600, 900]
      const context = await browser.newContext({
        baseURL: base,
        viewport: { width, height },
        deviceScaleFactor: shot.scale ?? 1,
        colorScheme: shot.dark ? 'dark' : 'light',
        ...(shot.linux && { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)' }),
      })
      const page = await context.newPage()
      page.on('pageerror', (e) => console.warn(`  ${shot.name}: ${e.message}`))
      await take(page, shot).catch((e: Error) => {
        failed.push(shot.name)
        console.error(`${shot.name}: ${e.message.split('\n')[0]}`)
      })
      await context.close()
    }
  } finally {
    await browser.close()
    await server.close()
  }
  if (failed.length) {
    console.error(`Not taken: ${failed.join(', ')}`)
    process.exitCode = 1
  }
}

await main()
