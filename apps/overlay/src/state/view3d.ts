// The 3D map view: whether it's on (a setting, see `Settings.map3d`), which game data it
// has, and the underground view's own controls. A game's 3D data is an optional part of
// its map, downloaded only once the player asks for it (see `download3d`).

import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { t } from '../i18n'
import type { PackStatus } from '../lib/backend'
import { areaContains, areaOnMap, floorAt, load3d, undergroundAreas, type AreaInfo, type Floors, type Map3D } from '../lib/map3d'
import { mapBearing } from '../lib/minimap'
import { toWorld, type Projection } from '../lib/projection'
import type { LocalPlayer, Vec3 } from '../lib/protocol'
import { mapHandle } from '../map/handle'
import { useGameSetting, useSettings } from '../settings/store'
import { useInstalledExtra, useMapPacks } from './backendState'
import { selectViewLayer, useStore } from './store'

/** How much of the underground is cut away from above. */
export type Clip =
  /** Just above the player while they're underground: their level and below. */
  | { mode: 'auto' }
  /** Nothing cut away. */
  | { mode: 'off' }
  /** Everything above this world height. */
  | { mode: 'height'; height: number }

interface View3DState {
  clip: Clip
  /** The translucent ground surface over the caves. */
  ground: boolean
  /** An area to bring into view, picked from the list (bumped to repeat a pick). */
  focus: { id: string; seq: number } | null
  /** A camera angle to turn to (bumped to repeat it). */
  tilt: { view: 'top' | 'angled'; seq: number } | null
  /** The area in the middle of the view. */
  current: string | null
  /** The game the player explicitly asked to download 3D for. */
  offer: string | null
  /** What's shown of a map whose underground is only in its 3D data, as picked by hand. It
   * holds until the player goes somewhere else than `at`, the place they were in at the time
   * (see `playerPlace`). */
  pick: { underground: boolean; at: string | null } | null
  /** Bumped when new 3D data was installed, to load it again. */
  dataVersion: number
  setCurrent(id: string | null): void
  setClip(clip: Clip): void
  setGround(ground: boolean): void
  focusArea(id: string): void
  tiltTo(view: 'top' | 'angled'): void
  setOffer(offer: string | null): void
  setPick(pick: View3DState['pick']): void
  reloadData(): void
}

export const useView3D = create<View3DState>((set, get) => ({
  clip: { mode: 'auto' },
  ground: false,
  focus: null,
  tilt: null,
  current: null,
  offer: null,
  pick: null,
  dataVersion: 0,
  setOffer: (offer) => set({ offer }),
  setPick: (pick) => set({ pick }),
  reloadData: () => set({ dataVersion: get().dataVersion + 1 }),
  setCurrent: (current) => set({ current }),
  setClip: (clip) => set({ clip }),
  setGround: (ground) => set({ ground }),
  focusArea: (id) => set({ focus: { id, seq: (get().focus?.seq ?? 0) + 1 } }),
  tiltTo: (view) => set({ tilt: { view, seq: (get().tilt?.seq ?? 0) + 1 } }),
}))

/** Tilt the 3D surface view starts at (degrees from looking straight down). */
export const START_PITCH = 55

/** The way the map faces when it opens: as the game's own map, unless the player chose north
 * up (see `mapBearing`). */
export function useStartBearing(): number {
  const map = useStore((s) => s.map)
  const matchGame = useGameSetting(useStore((s) => s.game?.id), 'gameOrientation')
  return map ? mapBearing(map, matchGame) : 0
}

/** Turns the 3D view to `bearing`, at the tilt it starts at. */
export function turnView(bearing: number) {
  mapHandle.current?.easeTo({ bearing, pitch: START_PITCH, duration: 400 })
}

/** Degrees from bearing `a` to bearing `b`, either way round: -180 to 180. */
export const turnBetween = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180

/** Head room left above the player's feet by the automatic cut (meters). */
export const AUTO_CLIP_ABOVE = 3.5

/** How far above the player's feet the automatic cut is on this map (metres). */
export const clipAbove = (data: Map3D | null) => data?.underground?.headroom ?? AUTO_CLIP_ABOVE

/** The world height the underground view is cut at, or null for none. `above`: as `clipAbove`. */
export function clipHeight(clip: Clip, playerUp: number | null, unitsPerMeter: number, above = AUTO_CLIP_ABOVE): number | null {
  if (clip.mode === 'height') return clip.height
  if (clip.mode === 'auto' && playerUp !== null) return playerUp + above * unitsPerMeter
  return null
}

/** The current map's 3D data, once loaded (null: none, or not loaded yet). A generated
 * world's is there once its map is; a map pack's once its 3D part is installed. */
export function useMap3D(): Map3D | null {
  const gameId = useStore((s) => s.game?.id)
  const mapId = useStore((s) => s.map?.id)
  // Its map is made when it loads, and made again in a new way after an update.
  const world = useStore((s) => (s.game?.worldMaps ? (s.worldMapReady ? `${s.world.id}@${s.worldMapVersion}` : '') : null))
  const worldId = useStore((s) => s.world.id)
  const version = useView3D((s) => s.dataVersion)
  const installed = useInstalledExtra(gameId, EXTRA_3D)
  const ready = world === null ? !!installed : !!world
  const [data, setData] = useState<{ key: string; map: Map3D | null } | null>(null)
  const key = `${gameId}/${mapId}/${version}/${world ?? installed}`
  useEffect(() => {
    if (!gameId || !mapId || !ready) return
    let cancelled = false
    void load3d(gameId, mapId, world === null ? null : worldId).then((map) => {
      if (!cancelled) setData({ key, map })
    })
    return () => {
      cancelled = true
    }
  }, [gameId, mapId, key, ready, world, worldId])
  return data?.key === key ? data.map : null
}

/** The last answer of `playerPlace`: each part of the map asks with every snapshot. */
let asked: { data: Map3D; position: Vec3; place: string | null } | null = null

/** The place of the underground view a player is in (its id), or null. */
export function playerPlace(data: Map3D | null, player: LocalPlayer | null | undefined): string | null {
  if (!player || !data?.underground) return null
  const { position } = player
  if (asked?.data !== data || asked.position !== position) {
    // Where places overlap (a bunker in a big cave's box), the smaller.
    const volume = (a: AreaInfo) => (a.max[0] - a.min[0]) * (a.max[1] - a.min[1]) * (a.max[2] - a.min[2])
    const place = undergroundAreas(data)
      .filter((a) => areaContains(a, position))
      .reduce<AreaInfo | null>((best, a) => (!best || volume(a) < volume(best) ? a : best), null)
    asked = { data, position, place: place?.id ?? null }
  }
  return asked.place
}

/** Whether a player is under the ground, or in one of the places the underground view shows. */
export function isUnderground(data: Map3D | null, player: LocalPlayer | null | undefined): boolean {
  if (!player) return false
  if (!data?.underground) return player.layer === 'caves'
  return playerPlace(data, player) !== null
}

/** Whether the automatic cut in a cave follows its floor (`floors`, the lowest in each spot):
 * yes, unless the player is in it (at `position`) higher than `above` over that floor, on a
 * passage over another, which that cut would take away. There the cut is level, over them. */
export function followsFloor(floors: Floors, position: Vec3 | null, pr: Projection, above: number): boolean {
  if (!position) return true
  const floor = floorAt(floors, position[pr.east], position[pr.north])
  return Number.isNaN(floor) || position[pr.up] <= floor + above
}

/** Which of the two a map shows whose underground is only in its 3D data, and the switch. */
export function useUnderground(data: Map3D | null): [boolean, (underground: boolean) => void] {
  const at = useStore((s) => playerPlace(data, s.snapshot?.local))
  const pick = useView3D((s) => s.pick)
  const setPick = useView3D((s) => s.setPick)
  const shown = !!data?.underground && (pick && pick.at === at ? pick.underground : at !== null)
  return [shown, (underground) => setPick({ underground, at })]
}

/** As 3D is turned on: on a map whose places lie apart from its land, it shows the one the map
 * shows, wherever the player is. */
export function openOnShownPlace(data: Map3D | null) {
  const { snapshot, map } = useStore.getState()
  const center = mapHandle.current?.getCenter()
  if (!data?.underground?.apart || !map || !center) return
  const shown = areaOnMap(undergroundAreas(data), toWorld(map.projection, center), map.projection)
  const at = playerPlace(data, snapshot?.local)
  // The player's own place opens by itself.
  if (shown && shown.id !== at) useView3D.getState().setPick({ underground: true, at })
}

/** What the full map shows in 3D right now: the tilted surface, the caves, or nothing. */
export function use3DMode(): 'surface' | 'caves' | null {
  const on = useSettings((s) => s.ui.map3d)
  const layer = useStore(selectViewLayer)
  const data = useMap3D()
  const [underground] = useUnderground(data)
  if (!on || !data) return null
  if (underground) return 'caves'
  if (layer === 'caves') return data.meshes.length ? 'caves' : null
  return layer === 'surface' && data.terrain ? 'surface' : null
}

/** Says so once when a game's 3D map is another than the last one looked at: an update comes by
 * itself, and is easily taken for the same map. `shown`: whether it's being looked at. */
export function use3DUpdateToast(shown: boolean) {
  const gameId = useStore((s) => s.game?.id)
  const installed = useInstalledExtra(gameId, EXTRA_3D)
  useEffect(() => {
    if (!shown || !gameId || !installed) return
    const key = `game-maps:seen-3d:${gameId}`
    const seen = localStorage.getItem(key)
    localStorage.setItem(key, installed)
    if (seen && seen !== installed) useStore.getState().notify(t('The 3D map was updated'))
  }, [shown, gameId, installed])
}

/** The optional part of a map pack that holds its 3D data. */
export const EXTRA_3D = '3d'

/** Where the current game's 3D data is: here, ready to download, on its way, or none published. */
export type Download3D =
  | { state: 'none' }
  | { state: 'installed' }
  | { state: 'available'; size: number; error: string | null }
  | { state: 'downloading'; progress: number; total: number }

export function download3d(pack: PackStatus | undefined): Download3D {
  const local = pack?.extras?.[EXTRA_3D]
  if (local?.downloading) {
    const { received, total } = local.downloading
    return { state: 'downloading', progress: total > 0 ? Math.min(1, received / total) : 0, total }
  }
  if (local?.installed) return { state: 'installed' }
  const remote = pack?.available?.extras?.[EXTRA_3D]
  return remote ? { state: 'available', size: remote.size, error: local?.error ?? null } : { state: 'none' }
}

/** The current game's 3D data download (see `download3d`), kept up to date. */
export function use3DDownload(): Download3D {
  const gameId = useStore((s) => s.game?.id)
  return download3d(useMapPacks().find((p) => p.game_id === gameId))
}
