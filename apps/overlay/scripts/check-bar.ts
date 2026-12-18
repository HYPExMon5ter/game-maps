/// <reference lib="dom" />
// Loads the full map in the browser fixture (see docs/development.md, "In a browser") at every
// size, language and way of using it the app supports, with 1 to 40 people, and fails where the
// bar of people at the bottom is off centre, or text or a button in it or in the 3D tab on it runs
// out of its box or over something else. Text cut short is fine where its whole is shown on hover.
//
//   bun run check:bar                   everything
//   bun run check:bar --only ru         the loads whose name has all of these words
//   bun run check:bar --shots <folder>  and a picture of each load, and of each failure
//
// It starts its own server. Map data comes from GAME_MAPS_DATA as for `bun run dev`.

import { mkdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer } from 'vite'

const SIZES = [
  [1280, 720],
  [1366, 768],
  [1920, 1080],
  [2560, 1440],
  [3440, 1440],
] as const
const LANGUAGES = ['en', 'es', 'pt-BR', 'ru', 'zh-CN'] as const
/** The longest languages, for the modes that make everything larger. */
const LONGEST = ['ru', 'pt-BR'] as const
const PEOPLE = [1, 2, 3, 4, 16, 40]
const GAMES = ['sunkenland', 'grounded-2', 'sons-of-the-forest', 'subnautica-2', 'enshrouded']

type Mode = 'desktop' | 'touch' | 'tv' | 'controller'
type View = 'flat' | 'surface' | 'caves'

interface Load {
  name: string
  size: readonly [number, number]
  lang: string
  mode: Mode
  view: View
  game: string
  world: 'hosted' | 'joined'
  track: boolean
}

function loads(): Load[] {
  const out: Load[] = []
  const add = (size: readonly [number, number], lang: string, mode: Mode, view: View) => {
    const i = out.length
    // Sons of the Forest has both 3D views here, Grounded 2 the surface (its underground isn't in
    // the map data the fixture is given); all take turns on the flat map.
    const game = view === 'flat' ? GAMES[i % GAMES.length] : view === 'surface' && i % 2 ? 'grounded-2' : 'sons-of-the-forest'
    const load = { size, lang, mode, view, game, world: i % 2 ? 'joined' : 'hosted', track: i % 3 === 0 } as const
    out.push({ ...load, name: `${size.join('x')} ${lang} ${mode} ${view} ${game} ${load.world}${load.track ? ' tracking' : ''}` })
  }
  for (const size of SIZES) {
    for (const lang of LANGUAGES) add(size, lang, 'desktop', 'flat')
    for (const mode of ['touch', 'tv', 'controller'] as const) for (const lang of LONGEST) add(size, lang, mode, 'flat')
    for (const view of ['surface', 'caves'] as const) {
      add(size, 'en', 'desktop', view)
      add(size, 'ru', 'touch', view)
      add(size, 'pt-BR', 'controller', view)
    }
  }
  return out
}

/** What's wrong with the bar as it is now, measured in the page. */
function measure(): string[] {
  const problems: string[] = []
  const bar = document.querySelector<HTMLElement>('[data-area="people"]')
  const area = bar?.closest<HTMLElement>('[data-interface]')
  if (!bar || !area) return ['there is no bar']
  const piece = bar.parentElement!
  const tab = piece.querySelector<HTMLElement>(':scope > [data-area="tools"]')
  const map = area.getBoundingClientRect()
  const box = bar.getBoundingClientRect()
  const middle = (r: DOMRect) => (r.left + r.right) / 2
  const off = middle(box) - middle(map)
  if (Math.abs(off) > 2) problems.push(`the bar is ${off.toFixed(1)} px off the map's centre`)
  if (box.left < map.left - 1 || box.right > map.right + 1) problems.push('the bar is wider than the map')
  if (tab) {
    const off = middle(tab.getBoundingClientRect()) - middle(box)
    if (Math.abs(off) > 2) problems.push(`the 3D tab is ${off.toFixed(1)} px off the bar's centre`)
  }

  const name = (el: Element) => `<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? ` class="${el.className.slice(0, 60)}"` : ''}>`
  const clips = (style: CSSStyleDeclaration) => style.overflowX !== 'visible'
  // Inside its borders, in the page's pixels (an element's own sizes are before its zoom).
  const inner = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const k = el.offsetWidth ? r.width / el.offsetWidth : 1
    const s = getComputedStyle(el)
    return {
      left: r.left + parseFloat(s.borderLeftWidth) * k,
      right: r.right - parseFloat(s.borderRightWidth) * k,
      top: r.top + parseFloat(s.borderTopWidth) * k,
      bottom: r.bottom - parseFloat(s.borderBottomWidth) * k,
    }
  }
  type Box = { left: number; right: number; top: number; bottom: number }
  const seen: { text: string; box: Box }[] = []
  for (const root of [bar, tab]) {
    if (!root) continue
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent!.trim()
      const parent = node.parentElement!
      if (!text || parent.closest('.sr-only') || !parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const r = range.getBoundingClientRect()
      if (!r.width) continue
      let shown: Box = { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      const hover = parent.closest('[title]')?.getAttribute('title') ?? ''
      for (let el: HTMLElement | null = parent; el && el !== piece; el = el.parentElement) {
        const style = getComputedStyle(el)
        if (style.display === 'contents' || style.display === 'inline') continue
        const b = inner(el)
        const out = Math.max(b.left - shown.left, shown.right - b.right)
        if (out > 1 && clips(style)) {
          if (style.textOverflow !== 'ellipsis') problems.push(`"${text}" is cut off without "…" by ${name(el)}`)
          else if (!hover.includes(text) && !text.endsWith('…')) problems.push(`"${text}" is cut short with nothing that shows it whole on hover`)
          shown = { ...shown, left: Math.max(shown.left, b.left), right: Math.min(shown.right, b.right) }
        } else if (out > 1) {
          problems.push(`"${text}" runs ${out.toFixed(0)} px out of ${name(el)}`)
          break
        }
        if (Math.max(b.top - shown.top, shown.bottom - b.bottom) > 3 && !clips(style)) {
          problems.push(`"${text}" runs out of ${name(el)} at its top or bottom`)
          break
        }
      }
      for (const other of seen) {
        const x = Math.min(shown.right, other.box.right) - Math.max(shown.left, other.box.left)
        const y = Math.min(shown.bottom, other.box.bottom) - Math.max(shown.top, other.box.top)
        if (x > 1 && y > 1) problems.push(`"${text}" overlaps "${other.text}"`)
      }
      seen.push({ text, box: shown })
    }
  }

  // Nor may a button or a field stick out of what it's in.
  for (const root of [bar, tab]) {
    for (const control of root?.querySelectorAll<HTMLElement>('button, select, input, a') ?? []) {
      if (!control.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
      const r = control.getBoundingClientRect()
      for (let el = control.parentElement; el && el !== piece; el = el.parentElement) {
        const style = getComputedStyle(el)
        if (style.display === 'contents' || style.display === 'inline') continue
        const b = inner(el)
        const out = Math.max(b.left - r.left, r.right - b.right)
        if (out > 1) {
          problems.push(`${name(control)} ${control.title || control.textContent?.trim() || ''} sticks ${out.toFixed(0)} px out of ${name(el)}`)
          break
        }
      }
    }
  }

  // A list shows only what's chosen in it, cut off where it's too narrow: then whole on hover.
  const pen = document.createElement('canvas').getContext('2d')!
  for (const select of tab?.querySelectorAll('select') ?? []) {
    const text = select.selectedOptions[0]?.textContent?.trim() ?? ''
    const style = getComputedStyle(select)
    pen.font = style.font
    // Its arrow takes about 20 px.
    const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 20
    if (pen.measureText(text).width > room && !select.title.includes(text)) problems.push(`"${text}" is cut off in a list with nothing that shows it whole on hover`)
  }

  // Nothing else at the map's edges, nor what's said over it, may lie on the bar or its tab.
  // The bar's rounded corners reach a little beyond it.
  const corner = 13
  const ours = [bar, tab].filter((el) => el !== null).map((el) => {
    const r = el.getBoundingClientRect()
    return { el, left: r.left - corner, right: r.right + corner, top: r.top, bottom: r.bottom }
  })
  const others = [...area.querySelectorAll<HTMLElement>('.map-tab, [data-area="tools"], .glass, [role="status"]'), ...document.querySelectorAll<HTMLElement>('.map-scale-label')]
  for (const el of others) {
    if (piece.contains(el) || el.contains(piece) || !el.checkVisibility() || (el.classList.contains('map-scale-label') && !el.textContent)) continue
    const r = el.getBoundingClientRect()
    for (const o of ours) {
      if (Math.min(r.right, o.right) - Math.max(r.left, o.left) > 1 && Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top) > 1) {
        problems.push(`${name(el)} lies on ${o.el === bar ? 'the bar' : 'the 3D tab'}`)
      }
    }
  }
  return [...new Set(problems)]
}

const settle = (page: Page, ms = 250) => page.evaluate((ms) => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, ms)))), ms)

async function run(browser: Browser, base: string, load: Load, shots: string | null): Promise<string[]> {
  const [width, height] = load.size
  // A television's page is zoomed to 720 CSS pixels high (see `lib/screen`).
  const tv = load.mode === 'tv'
  const context = await browser.newContext({
    viewport: tv ? { width: Math.round((width * 720) / height), height: 720 } : { width, height },
    deviceScaleFactor: tv ? height / 720 : 1,
    hasTouch: load.mode === 'touch',
  })
  await context.addInitScript((tv) => {
    // The keys to fly are shown once, over the tab: seen already.
    localStorage.setItem('game-maps:fly-keys-seen', '1')
    if (tv) document.addEventListener('DOMContentLoaded', () => document.documentElement.setAttribute('data-tv', ''))
  }, tv)
  const page = await context.newPage()
  const failures: string[] = []
  page.on('pageerror', (e) => failures.push(`${load.name}: the page failed: ${e.message}`))
  try {
    const query = new URLSearchParams({ game: load.game, lang: load.lang, world: load.world, people: '4' })
    // Tracking the place with the longest name, with a teleport to undo beside it.
    await page.goto(`${base}?still&${query}${load.track ? '&track=long&back' : ''}${load.mode === 'controller' ? '&controller' : ''}`)
    await page.waitForSelector('[data-area="people"]')
    await page.evaluate(() => document.fonts.ready)
    if (load.view !== 'flat') {
      await page.evaluate(() => window.dispatchEvent(new Event('gm:toggle-3d', { cancelable: true })))
      // The tab comes once the 3D map is there.
      const tab = page.locator('[data-area="tools"]:has(+ [data-area="people"])')
      await tab.waitFor({ timeout: 30_000 })
      if (load.view === 'caves') {
        // The caves are a layer of the map, in the title: surface, then caves. Clicked from the
        // page, as a click of the mouse would end the controller's turn.
        await page.evaluate(() => document.querySelectorAll<HTMLElement>('[data-area="bar"] [role="group"] button')[1].click())
        // The place with the longest name.
        const places = tab.locator('select').first()
        await places.waitFor({ timeout: 30_000 })
        await places.selectOption(await places.evaluate((s: HTMLSelectElement) => [...s.options].reduce((a, b) => (b.text.length > a.text.length ? b : a)).value))
      }
    }
    await settle(page, 800)
    const toggle = (what: 'sidebar' | 'settings') => page.evaluate((what) => window.dispatchEvent(new Event(`gm:toggle-${what}`)), what)
    for (const people of PEOPLE) {
      await page.evaluate((people) => (window as unknown as { fixture: (o: object) => Promise<void> }).fixture({ people }), people)
      for (const legend of [true, false]) {
        for (const settings of [false, true]) {
          if (settings) await toggle('settings')
          await settle(page, settings ? 300 : 150)
          const state = `${load.name}, ${people} people, legend ${legend ? 'open' : 'closed'}, settings ${settings ? 'open' : 'closed'}`
          const problems = await page.evaluate(measure)
          if (problems.length) {
            failures.push(`${state}:\n    ${problems.join('\n    ')}`)
            if (shots) await page.screenshot({ path: join(shots, `fail ${failures.length} ${state}.png`.replace(/[^\w .-]+/g, '_')) })
          }
          if (shots && people === 4 && legend && !settings) await page.screenshot({ path: join(shots, `${load.name}.png`) })
          if (settings) await toggle('settings')
        }
        await toggle('sidebar')
      }
    }
  } catch (e) {
    failures.push(`${load.name}: ${e instanceof Error ? e.message : e}`)
  } finally {
    await context.close()
  }
  return failures
}

const args = process.argv.slice(2)
const option = (name: string) => {
  const i = args.indexOf(name)
  return i < 0 ? null : args[i + 1]
}
const only = option('--only')?.split(' ') ?? []
const shots = option('--shots')
if (shots) mkdirSync(shots, { recursive: true })
const todo = loads().filter((l) => only.every((word) => l.name.split(' ').includes(word)))

const server = await createServer({ root: resolve(import.meta.dirname, '..'), logLevel: 'error', server: { port: 5190, strictPort: false } })
await server.listen()
const base = server.resolvedUrls!.local[0]
const browser = await chromium.launch()
const failures: string[] = []
let next = 0
const started = Date.now()
await Promise.all(
  Array.from({ length: Math.min(6, Math.max(2, availableParallelism() / 2)) }, async () => {
    while (next < todo.length) {
      const load = todo[next++]
      const found = await run(browser, base, load, shots)
      failures.push(...found)
      console.log(`${found.length ? 'FAIL' : 'ok  '} ${load.name}`)
    }
  }),
)
await browser.close()
await server.close()
console.log(`\n${todo.length} loads, ${todo.length * PEOPLE.length * 4} states in ${Math.round((Date.now() - started) / 1000)} s`)
if (failures.length) {
  console.log(`\n${failures.length} failed:\n\n${failures.join('\n\n')}`)
  process.exit(1)
}
