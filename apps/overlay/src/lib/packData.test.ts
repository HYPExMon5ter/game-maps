import { afterEach, describe, expect, it, vi } from 'vitest'
import { checklistRows } from './checklist'
import { filterGroups } from './filters'
import { loadCreatureIcons, loadGame, withFriendsCategory, withIconAliases, type GameDefinition, type Pin } from './game'
import { glyphUrl } from './glyphs'
import { KIND_ICONS, withKindIcons, packPicture } from './kindIcons'
import { toLngLat, toWorld } from './projection'
import { languageTemplate } from '../i18n'
import { ITEM_COUNT, ITEM_LIST, WORDED_LINES } from '../i18n/pins'
import { EMPTY_SESSION, EMPTY_USER_DATA, useStore } from '../state/store'
import { DEFAULT_WORLD_INFO, EMPTY_INDEX } from '../state/worlds'

// Only checked-in definitions and pins. CI and contributors do not need Steam,
// local game assets, or any generated worlds to run these checks.
const definitions = import.meta.glob<GameDefinition>('../../../../games/*/game.json', { import: 'default', eager: true })
const files = import.meta.glob<string>('../../../../games/*/pins.json', { query: '?raw', import: 'default', eager: true })
const { messages } = await languageTemplate('en')

describe('map pack loading', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('defers category artwork until the pack is installed, even for older maps', async () => {
    const definition = Object.values(definitions).find((g) => g.id === 'sunkenland')!
    const island = definition.categories.find((category) => category.icon === 'game:Island')!
    vi.stubGlobal('fetch', async (url: string) => Response.json(url.endsWith('/game.json') ? definition : { pins: [] }))
    const waiting = await loadGame(definition.id, false)
    const installed = await loadGame(definition.id, true)
    expect(waiting.game.categories.some((category) => category.icon.startsWith('game:'))).toBe(false)
    expect(installed.game.categories.find((category) => category.id === island.id)?.icon).toBe('game:Island')
  })

  it('waits for an install before requesting optional files, then loads the pack without restarting', async () => {
    const definition = Object.values(definitions).find((g) => g.id === 'grounded-2')!
    const { projection, tiles } = definition.maps[0]
    const category = definition.categories.find((c) => c.id === 'lab')!
    const higher = tiles.maxNativeZoom + 1
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/game.json')) return Response.json(definition)
      if (url.endsWith('/pins.json')) return Response.json({
        categoryIcons: { [category.id]: 'game:T_UI_MapMarker_Lab' },
        pins: [{ id: 'example', name: 'Marker', category: category.id }],
      })
      if (url.endsWith('/tiles/tiles.json')) return Response.json({
        surface: { ...tiles, ...projection, maxNativeZoom: higher },
      })
      throw new Error(url)
    })
    vi.stubGlobal('fetch', fetcher)
    const waiting = await loadGame(definition.id, false)
    expect(waiting.game.pendingPack).toBe(true)
    expect(waiting.pins).toEqual([])
    expect(fetcher).toHaveBeenCalledTimes(1)
    const loaded = await loadGame(definition.id, true)
    expect(loaded.game.pendingPack).toBeFalsy()
    expect(loaded.game.maps[0].tiles.maxNativeZoom).toBe(higher)
    expect(loaded.game.categories.find((c) => c.id === category.id)?.icon).toBe('game:T_UI_MapMarker_Lab')
    expect(loaded.pins.map((p) => p.id)).toEqual(['example'])
    expect(waiting.game.categories.find((c) => c.id === category.id)?.icon).toBe(category.icon)
    // A pack from before marker sets has none: asking for it costs one request that fails.
    expect(fetcher).toHaveBeenCalledTimes(5)
    expect(fetcher.mock.calls.map(([url]) => url).filter((url) => url.endsWith('/icons/markers.json'))).toHaveLength(1)
  })

  it('puts the pack’s marker set over the category icons it had before', async () => {
    const definition = Object.values(definitions).find((g) => g.id === 'grounded-2')!
    const { projection, tiles } = definition.maps[0]
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/game.json')) return Response.json(definition)
      if (url.endsWith('/pins.json')) return Response.json({ categoryIcons: { lab: 'game:T_UI_MapMarker_Lab' }, pins: [] })
      if (url.endsWith('/tiles/tiles.json')) return Response.json({ surface: { ...tiles, ...projection } })
      if (url.endsWith('/icons/markers.json')) return Response.json({ categories: { lab: 'game:marker-lab' }, friend: 'game:marker-friend' })
      return new Response(null, { status: 404 })
    })
    const { game } = await loadGame(definition.id, true)
    expect(game.categories.find((c) => c.id === 'lab')?.icon).toBe('game:marker-lab')
    expect(game.markerSet?.friend).toBe('game:marker-friend')
  })
})

describe('creature pictures', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('come from the pack, and older packs have none', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ Deer: 'game:creature-Deer', 7: 'game:card-Aphid', Bat: 'game:../bat', Fox: 'user:fox.png' }))
    expect(await loadCreatureIcons('sons-of-the-forest')).toEqual({ Deer: 'game:creature-Deer', 7: 'game:card-Aphid' })
    vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
    expect(await loadCreatureIcons('sons-of-the-forest')).toEqual({})
  })

  it('are left alone by ones that arrive for the game shown before', () => {
    const game = Object.values(definitions).find((g) => g.id === 'valheim')!
    const { setGame, setCreatureIcons } = useStore.getState()
    setGame(game, [], EMPTY_USER_DATA, DEFAULT_WORLD_INFO, EMPTY_INDEX, EMPTY_SESSION, true)
    const icons = { enemy_deer: 'game:creature-Deer' }
    setCreatureIcons('valheim', icons)
    setCreatureIcons('sons-of-the-forest', {})
    expect(useStore.getState().creatureIcons).toBe(icons)
  })
})

describe('generated world art', () => {
  const discovery = (name: string, icon?: string): Pin => ({
    id: name, name, category: 'berries', icon, position: { x: 1, y: 2, z: 3 }, layer: 'surface',
  })

  it('updates open discoveries without changing worlds or resetting the view', () => {
    const game = Object.values(definitions).find((g) => g.id === 'valheim')!
    const { setGame, setWorld, setWorldIcons, setWorldMap, selectPin } = useStore.getState()
    setGame(game, [discovery('Raspberries')], EMPTY_USER_DATA, DEFAULT_WORLD_INFO, EMPTY_INDEX, EMPTY_SESSION, true)
    selectPin('Raspberries')
    const before = useStore.getState()
    const art = { Raspberries: 'game:item-raspberry', Blueberries: 'game:item-blueberries' }
    setWorldIcons(game.id, art)
    const after = useStore.getState()
    expect(after.game).toBe(before.game)
    expect(after.map).toBe(before.map)
    expect(after.worldMapVersion).toBe(before.worldMapVersion)
    expect(after.selectedPinId).toBe('Raspberries')
    expect(before.gamePins[0].icon).toBe('builtin:grape')
    expect(after.gamePins[0].icon).toBe(art.Raspberries)
    setWorld({ ...DEFAULT_WORLD_INFO, id: 'other' }, EMPTY_INDEX, EMPTY_USER_DATA, EMPTY_SESSION, [discovery('Blueberries')])
    expect(useStore.getState().gamePins[0].icon).toBe(art.Blueberries)
    setWorldMap([discovery('Raspberries')], false)
    const refreshed = useStore.getState()
    expect(refreshed.gamePins[0].icon).toBe(art.Raspberries)
    setWorldIcons('stranded-deep', {})
    expect(useStore.getState()).toBe(refreshed)
    setWorldIcons(game.id, {})
    expect(useStore.getState().gamePins[0].icon).toBe('builtin:grape')
  })

  it('rejects paths and values that would coerce to a valid inventory icon', () => {
    for (const icon of [null, ['game:item-berry'], {}, 'game:item-../path', 'user:file.png', 'builtin:map']) {
      expect(packPicture(icon)).toBe(false)
    }
  })

  it('uses item pictures only for exact native names and falls back without a pack', () => {
    const native = { Raspberries: 'game:item-raspberry', Blueberries: 'game:item-../other' }
    const pins = withKindIcons('valheim', [discovery('Raspberries'), discovery('Blueberries'), discovery('Raspberries', 'user:mine.png')], native)
    expect(pins.map((p) => p.icon)).toEqual(['game:item-raspberry', 'builtin:blueberry', 'user:mine.png'])
    expect(withKindIcons('valheim', [discovery('Raspberries')])[0].icon).toBe('builtin:grape')
  })
})

describe.each(Object.entries(definitions).map(([path, game]) => [game.id, game, path] as const))('%s map data', (id, definition, path) => {
  const game = withFriendsCategory(definition)
  const raw = files[path.replace(/game\.json$/, 'pins.json')]
  const shipped: Pin[] = raw ? JSON.parse(raw).pins : []
  const pins = withKindIcons(id, withIconAliases(shipped, game.iconAliases))

  // A world-map game's pins come from the world, so only the shipped maps can be checked.
  it.runIf(game.checklist && !game.worldMaps)('has pins for every checklist entry, and all the pins an entry names by id', () => {
    const ids = new Set(pins.map((p) => p.id))
    const rows = checklistRows(game.checklist ?? [], pins, [])
    expect(rows.filter((row) => row.pins.length === 0).map((row) => row.name)).toEqual([])
    expect((game.checklist ?? []).flatMap((entry) => entry.ids ?? []).filter((pinId) => !ids.has(pinId))).toEqual([])
  })

  it('has a translation key for every legend and named location', () => {
    const labels = new Set<string>()
    const add = (label?: string) => {
      if (label && /[A-Za-z]/.test(label)) labels.add(label)
    }
    add(game.bagName)
    add(game.checklistName)
    for (const item of [...game.categories, ...game.maps, ...(game.biomes ?? []), ...(game.groups ?? []), ...game.categories.flatMap((c) => c.kindGroups ?? [])]) add(item.name)
    for (const category of game.categories) add(category.note)
    for (const entry of game.checklist ?? []) {
      add(entry.name)
      add(entry.note)
    }
    for (const map of game.maps) for (const area of map.areas ?? []) {
      add(area.name)
      add(area.travelWarning)
    }
    for (const pin of pins) {
      add(pin.name)
      for (const line of pin.description?.split('\n') ?? []) {
        if (WORDED_LINES.test(line)) continue
        const items = ITEM_LIST.exec(line)
        if (items) items[2].split(', ').forEach((item) => add(item.replace(ITEM_COUNT, '')))
        else add(line)
      }
    }
    expect([...labels].filter((key) => !Object.hasOwn(messages, key))).toEqual([])
  })

  it('keeps saved ids unique and gives every resource filter its own usable symbol', () => {
    expect(Boolean(raw)).toBe(!game.worldMaps)
    expect(new Set(shipped.map((p) => p.id)).size).toBe(shipped.length)
    expect(new Set(game.categories.map((c) => c.icon)).size).toBe(game.categories.length)
    const symbols = new Set([...game.categories.map((c) => c.icon), ...Object.values(KIND_ICONS[id] ?? {}), ...pins.flatMap((p) => p.icon ?? [])])
    for (const ref of symbols) if (ref.startsWith('builtin:')) expect(glyphUrl(ref.slice(8)), ref).toBeTruthy()
    const groups = filterGroups(game, pins, new Set())
    for (const category of game.categories.filter((c) => c.split)) {
      const items = groups.flatMap((g) => g.items).filter((item) => item.category === category && item.total)
      const icons = items.map((item) => item.icon ?? category.icon)
      const kinds = (category.kindGroups ?? []).flatMap((g) => g.kinds)
      expect(kinds.filter((kind) => !items.some((item) => item.label === kind)), category.name).toEqual([])
      expect(new Set(icons).size, category.name).toBe(items.length)
    }
  })

  it('keeps every location in a named area when a map offers separate views', () => {
    for (const map of game.maps) {
      if (!map.areas) continue
      const { east, north, up } = map.projection
      const missing = pins.filter(({ position: p }) => !map.areas?.some((a) => p[east] >= a.minEast && p[east] <= a.maxEast && p[north] >= a.minNorth && p[north] <= a.maxNorth))
      expect(missing.map((p) => p.id)).toEqual([])
      for (const area of map.areas) {
        const p = pins.find(({ position: p }) => p[east] >= area.minEast && p[east] <= area.maxEast && p[north] >= area.minNorth && p[north] <= area.maxNorth)!.position
        const result = toWorld(map.projection, toLngLat(map.projection, p), p[up])
        expect(result[east]).toBeCloseTo(p[east], 6)
        expect(result[north]).toBeCloseTo(p[north], 6)
        expect(result[up]).toBe(p[up])
      }
    }
  })
})
