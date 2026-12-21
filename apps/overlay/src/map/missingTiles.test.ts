import type { StyleSpecification } from 'maplibre-gl'
import { describe, expect, it } from 'vitest'
import strandedDeep from '../../../../games/stranded-deep/game.json'
import theLongDark from '../../../../games/the-long-dark/game.json'
import valheim from '../../../../games/valheim/game.json'
import type { GameDefinition } from '../lib/game'
import { mapCenter, toLngLat, type LngLat, type WorldBounds } from '../lib/projection'
import { buildStyle } from './style'

/** The deepest tiles of worlds drawn by 0.10.0 and before, which stay until the world is
 * loaded in the game again. */
const OLD_DEEPEST = 7

/** What MapLibre keeps track of a source's tiles with. It isn't exported, so it's the source
 * the library comes with; `terrainShaders.test.ts` watches for new versions the same way. */
const library = '../../node_modules/maplibre-gl/src'
const inside = (file: string) => import(/* @vite-ignore */ `${library}/${file}.ts`)

interface TestTile {
  tileID: { canonical: { z: number } }
  state: string
}

/** A tile manager for one of a style's sources, whose files are there as `exists` says, and
 * which notes every level asked for; looking at `center` from `zoom`. */
async function viewSource(source: StyleSpecification['sources'][string], zoom: number, center: LngLat, exists: (tile: TestTile['tileID']) => boolean) {
  const [{ TileManager }, { MercatorTransform }, { TileBounds }, { mercatorWorldCoordinateHelper }] = await Promise.all([
    inside('tile/tile_manager'), inside('geo/projection/mercator_transform'), inside('tile/tile_bounds'), inside('geo/mercator_coordinate'),
  ])
  const { minzoom, maxzoom, bounds } = source as { minzoom: number; maxzoom: number; bounds: number[] }
  const manager = new TileManager('base', source, null)
  manager.map = {}
  // As the source sets itself up once loaded.
  const tileBounds = new TileBounds(bounds, minzoom, maxzoom, mercatorWorldCoordinateHelper)
  Object.assign(manager.getSource(), { maxzoom, minzoom, tiles: [], tileBounds })
  Object.assign(manager, { used: true, _sourceLoaded: true })
  const asked = new Set<number>()
  // What the app's `gamemaps://` answers for a file that isn't there.
  manager.getSource().loadTile = async (tile: TestTile) => {
    await Promise.resolve()
    asked.add(tile.tileID.canonical.z)
    if (exists(tile.tileID)) return void (tile.state = 'loaded')
    tile.state = 'errored'
    throw Object.assign(new Error('Not Found'), { status: 404 })
  }
  const view = new MercatorTransform({ minZoom: 0, maxZoom: 24, renderWorldCopies: false })
  view.resize(1600, 900)
  // Zoomed out, the view would keep the whole world in sight and move the centre for it.
  view.setZoom(zoom)
  view.setCenter(center)
  manager.update(view)
  const levels = () => new Set(manager.getVisibleCoordinates().map((id: TestTile['tileID']) => id.canonical.z))
  return { levels, asked }
}

it.each([valheim, strandedDeep] as unknown as GameDefinition[])("enlarges an old world's tiles where $name has deeper ones now", async (game) => {
  const map = game.maps[0]
  expect(map.tiles.maxNativeZoom).toBeGreaterThan(OLD_DEEPEST)
  const { levels } = await viewSource(buildStyle(game, map).sources.base, map.tiles.maxZoom, mapCenter(map.projection), (id) => id.canonical.z <= OLD_DEEPEST)
  await expect.poll(levels).toEqual(new Set([OLD_DEEPEST]))
}, 60_000)

describe("a map whose pictures go deeper in a part of it (The Long Dark's floor plans)", () => {
  const game = theLongDark as unknown as GameDefinition
  const map = game.maps[0]
  const [part] = map.tiles.parts!
  const style = buildStyle(game, map)
  const middle = (b: WorldBounds) => toLngLat(map.projection, { x: (b.minEast + b.maxEast) / 2, y: 0, z: (b.minNorth + b.maxNorth) / 2 })
  const land = map.areas!.find((a) => !a.parent)!
  const plan = map.areas!.find((a) => a.parent)!
  /** Every level of the land is there down to the map's deepest, and the floor plans' too. */
  const exists = (id: TestTile['tileID']) => id.canonical.z <= map.tiles.maxNativeZoom

  it("enlarges the land's deepest level, and never asks for one past it", async () => {
    expect(part.maxNativeZoom).toBeGreaterThan(map.tiles.maxNativeZoom)
    const { levels, asked } = await viewSource(style.sources.base, map.tiles.maxZoom, middle(land), exists)
    await expect.poll(levels).toEqual(new Set([map.tiles.maxNativeZoom]))
    expect(Math.max(...asked)).toBe(map.tiles.maxNativeZoom)
  }, 60_000)

  it('draws a floor plan at its own depth', async () => {
    const { levels, asked } = await viewSource(style.sources['base-part-0'], map.tiles.maxZoom, middle(plan), (id) => id.canonical.z <= part.maxNativeZoom)
    await expect.poll(levels).toEqual(new Set([part.maxNativeZoom]))
    expect(Math.min(...asked)).toBeGreaterThan(map.tiles.maxNativeZoom)
  }, 60_000)

  it('leaves the land to the base: the part has nothing there', async () => {
    const { levels, asked } = await viewSource(style.sources['base-part-0'], map.tiles.maxZoom, middle(land), () => true)
    await expect.poll(levels).toEqual(new Set())
    expect(asked.size).toBe(0)
  }, 60_000)
})
