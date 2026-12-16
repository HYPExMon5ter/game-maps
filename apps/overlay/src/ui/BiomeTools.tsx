// A world's biomes: what's under the cursor, and the way to the nearest of each.

import { t } from '../i18n'
import { Compass } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { logUiError } from '../lib/errors'
import { exploredAt } from '../lib/fog'
import { biomeAt, groundPoint, loadBiomes, nearestBiome, type BiomeGrid } from '../lib/biomes'
import { packGroundAt } from '../lib/ground'
import { toLngLat, toWorld } from '../lib/projection'
import { mapHandle, subscribeMapHandle } from '../map/handle'
import { useSettings } from '../settings/store'
import { useFogStore } from '../state/fog'
import { useStore } from '../state/store'

export function BiomeTools() {
  const game = useStore((s) => s.game)
  const worldId = useStore((s) => s.world.id)
  const version = useStore((s) => s.worldMapVersion)
  const worldReady = useStore((s) => s.worldMapReady)
  const map = useStore((s) => s.map)
  const [grid, setGrid] = useState<BiomeGrid | null>(null)
  const [under, setUnder] = useState<number | null>(null)
  const [missing, setMissing] = useState<string | null>(null)
  const [mlMap, setMlMap] = useState(() => mapHandle.current)
  const names = useMemo(() => new Map(game?.biomes?.map((b) => [b.id, b.name])), [game?.biomes])

  useEffect(() => subscribeMapHandle(setMlMap), [])

  useEffect(() => {
    setGrid(null)
    setUnder(null)
    setMissing(null)
    if (!game?.biomes || !map || game.pendingPack || (game.worldMaps && !worldReady)) return
    let current = true
    loadBiomes(game.id, game.worldMaps ? worldId : null, map.projection)
      .then((g) => current && setGrid(g))
      .catch((e: unknown) => logUiError(`could not load the world's biomes: ${String(e)}`))
    return () => {
      current = false
    }
  }, [game, worldId, version, map, worldReady])

  // Spoils nothing: what's under clouds isn't told while the map is hidden.
  const hiding = useSettings((s) => s.ui.fogOfWar && s.ui.fogHideMap)
  const revealed = (east: number, north: number) => {
    const fog = useFogStore.getState().fog
    return !hiding || !fog || exploredAt(fog, east, north)
  }

  useEffect(() => {
    if (!mlMap || !grid || !map) return
    const p = map.projection
    const move = (e: { lngLat: { lng: number; lat: number } }) => {
      const w = toWorld(p, e.lngLat)
      setUnder(revealed(w[p.east], w[p.north]) ? biomeAt(grid, w[p.east], w[p.north]) : null)
    }
    mlMap.on('mousemove', move)
    return () => void mlMap.off('mousemove', move)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mlMap, grid, map, hiding])

  if (!game?.biomes || !grid || !map) return null

  const find = (id: number, name: string) => {
    const s = useStore.getState()
    const p = map.projection
    const ml = mapHandle.current
    const here = s.snapshot?.local?.position
    const center = ml ? toWorld(p, ml.getCenter()) : null
    const from = here ?? center
    if (!from) return
    const spot = nearestBiome(grid, id, from[p.east], from[p.north], revealed)
    setMissing(spot ? null : name)
    if (!spot) return
    const position = groundPoint(p, spot.east, spot.north)
    // A height for the compass and arrival: the pack's ground, or the player's own.
    position[p.up] = (s.game ? packGroundAt(s.game.id, spot.east, spot.north) : null) ?? (here ? here[p.up] : 0)
    s.setTracked({ kind: 'point', name: t(name), position })
    const ll = toLngLat(p, position)
    ml?.flyTo({ center: [ll.lng, ll.lat] })
  }

  return (
    <div className="mt-3 px-2">
      <div className="pb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
        {t('Nearest biome')}{under !== null && names.get(under) && <span className="ml-1 normal-case tracking-normal text-ink-dim">· {t('{{biome}} under the cursor', { biome: t(names.get(under) ?? '') })}</span>}
      </div>
      <div className="flex flex-wrap gap-1">
        {game.biomes.map((b) => (
          <button key={b.id} className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-panel-raised px-1.5 py-0.5 touch:px-2.5 touch:py-2 text-[11.5px] transition-colors hover:bg-white/10" onClick={() => find(b.id, b.name)}>
            <Compass className="size-3 text-ink-faint" /> {t(b.name)}
          </button>
        ))}
      </div>
      {missing && <p className="mt-1 text-[11.5px] text-ink-faint">{hiding ? t("No {{biome}} found in what you've explored.", { biome: t(missing) }) : t('No {{biome}} found.', { biome: t(missing) })}</p>}
    </div>
  )
}
