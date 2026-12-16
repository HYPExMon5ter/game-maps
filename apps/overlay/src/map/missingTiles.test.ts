import { expect, it } from 'vitest'
import strandedDeep from '../../../../games/stranded-deep/game.json'
import valheim from '../../../../games/valheim/game.json'
import type { GameDefinition } from '../lib/game'
import { mapCenter } from '../lib/projection'
import { buildStyle } from './style'

/** The deepest tiles of worlds drawn by 0.10.0 and before, which stay until the world is
 * loaded in the game again. */
const OLD_DEEPEST = 7

/** What MapLibre keeps track of a source's tiles with. It isn't exported, so it's the source
 * the library comes with; `terrainHoles.test.ts` watches for new versions the same way. */
const library = '../../node_modules/maplibre-gl/src'
const inside = (file: string) => import(/* @vite-ignore */ `${library}/${file}.ts`)

interface TestTile {
  tileID: { canonical: { z: number } }
  state: string
}

it.each([valheim, strandedDeep] as unknown as GameDefinition[])("enlarges an old world's tiles where $name has deeper ones now", async (game) => {
  const [{ TileManager }, { MercatorTransform }] = await Promise.all([inside('tile/tile_manager'), inside('geo/projection/mercator_transform')])
  const map = game.maps[0]
  expect(map.tiles.maxNativeZoom).toBeGreaterThan(OLD_DEEPEST)
  const manager = new TileManager('base', buildStyle(game, map).sources.base, null)
  manager.map = {}
  Object.assign(manager.getSource(), { maxzoom: map.tiles.maxNativeZoom, minzoom: map.tiles.minNativeZoom, tiles: [] })
  Object.assign(manager, { used: true, _sourceLoaded: true })
  // What the app's `gamemaps://` answers for a file that isn't there.
  manager.getSource().loadTile = async (tile: TestTile) => {
    await Promise.resolve()
    if (tile.tileID.canonical.z <= OLD_DEEPEST) return void (tile.state = 'loaded')
    tile.state = 'errored'
    throw Object.assign(new Error('Not Found'), { status: 404 })
  }
  const view = new MercatorTransform({ minZoom: 0, maxZoom: map.tiles.maxZoom, renderWorldCopies: false })
  view.resize(1600, 900)
  view.setCenter(mapCenter(map.projection))
  view.setZoom(map.tiles.maxZoom)
  manager.update(view)
  const levels = () => new Set(manager.getVisibleCoordinates().map((id: TestTile['tileID']) => id.canonical.z))
  await expect.poll(levels).toEqual(new Set([OLD_DEEPEST]))
}, 60_000)
