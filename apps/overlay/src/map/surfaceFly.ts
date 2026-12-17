// Flying the 3D surface view (see `fly.ts`): the camera is placed where it should be with
// MapLibre's own camera, from a position, height, bearing and pitch.

import { MercatorCoordinate, type LngLat, type Map as MlMap } from 'maplibre-gl'
import { useEffect, type RefObject } from 'react'
import { alongView, flySpeed, keepInside, lookedAround } from '../lib/fly'
import { trueScaleExaggeration } from '../lib/map3d'
import { mapBounds } from '../lib/projection'
import { useStore } from '../state/store'
import { flyHandle } from './handle'
import { FlyControls, lookWithMouse, type FlyCamera } from './fly'

/** The least the camera stays above the ground, and the least height its speed goes by, in the
 * game's metres. */
const CLEARANCE = 0.4
const LEAST_HEIGHT = 2
/** How far past the map's edges it may go, as a share of the map's size. */
const BEYOND_EDGES = 0.25

/** MapLibre's tiles are this many pixels wide at a zoom. */
const TILE_SIZE = 512

/** Where a camera is: its place on the map, in Mercator coordinates, and its height. */
export interface CameraPlace {
  x: number
  y: number
  /** Metres as MapLibre counts them at the middle of the view, as the ground's height is. */
  altitude: number
  /** Mercator units in one of those metres. */
  perMetre: number
}

/**
 * Where MapLibre's camera is, from what it says of its view: it looks at the middle of the
 * view, at the middle's height, from as far away as its field of view and zoom put it. What
 * `calculateCameraOptionsFromCameraLngLatAltRotation` puts back there.
 */
export function cameraPlace(map: MlMap): CameraPlace {
  const center = MercatorCoordinate.fromLngLat(map.getCenter())
  const pitch = (map.getPitch() * Math.PI) / 180
  const bearing = (map.getBearing() * Math.PI) / 180
  const fov = (map.getVerticalFieldOfView() * Math.PI) / 180
  const distance = ((0.5 / Math.tan(fov / 2)) * map.getContainer().clientHeight) / (TILE_SIZE * 2 ** map.getZoom())
  const level = Math.sin(pitch) * distance
  const perMetre = center.meterInMercatorCoordinateUnits()
  return {
    x: center.x - Math.sin(bearing) * level,
    y: center.y + Math.cos(bearing) * level,
    altitude: map.getCenterElevation() + (Math.cos(pitch) * distance) / perMetre,
    perMetre,
  }
}

/** Stops following anyone, as dragging the map does. */
function letGo() {
  const s = useStore.getState()
  if (s.followPlayer) s.setFollowPlayer(false)
  if (s.followId) s.setFollow(null)
}

/**
 * Flies the 3D surface view while it's `on` and shown. `looked` is told whether the right button
 * was last dragged to look around, rather than clicked for the menu.
 */
export function useSurfaceFlight(map: MlMap | null, on: boolean, looked: RefObject<() => boolean>) {
  const gameMap = useStore((s) => s.map)
  const unitsPerMeter = useStore((s) => s.game?.unitsPerMeter ?? 1)
  useEffect(() => {
    if (!map || !on || !gameMap) return
    const p = gameMap.projection
    /** MapLibre's metres for one of the game's, where the view is. */
    const metre = () => trueScaleExaggeration(p, map.getCenter().lat) * unitsPerMeter
    const ground = (at: LngLat) => map.queryTerrainElevation(at) ?? 0
    const [w, s, e, n] = mapBounds(p)
    const sw = MercatorCoordinate.fromLngLat([w, s])
    const ne = MercatorCoordinate.fromLngLat([e, n])
    const margin = Math.max(ne.x - sw.x, sw.y - ne.y) * BEYOND_EDGES
    const min = [sw.x - margin, ne.y - margin]
    const max = [ne.x + margin, sw.y + margin]
    const lngLat = (x: number, y: number) => new MercatorCoordinate(x, y).toLngLat()
    const place = (at: LngLat, altitude: number, bearing: number, pitch: number) =>
      map.jumpTo(map.calculateCameraOptionsFromCameraLngLatAltRotation(at, altitude, bearing, pitch), { flying: true })
    const camera: FlyCamera = {
      speed() {
        const at = cameraPlace(map)
        return flySpeed(at.altitude - ground(lngLat(at.x, at.y)), LEAST_HEIGHT * metre())
      },
      fly(by) {
        const bearing = map.getBearing()
        const pitch = map.getPitch()
        const move = alongView(bearing, pitch, by)
        const from = cameraPlace(map)
        // Mercator's y grows southwards.
        const [x, y] = keepInside([from.x, from.y], [move.east * from.perMetre, -move.north * from.perMetre], min, max)
        const to = lngLat(x, y)
        place(to, Math.max(from.altitude + move.up, ground(to) + CLEARANCE * metre()), bearing, pitch)
      },
      look(turn, tilt) {
        const at = cameraPlace(map)
        const { bearing, pitch } = lookedAround(map.getBearing(), map.getPitch(), turn, tilt, 0, map.getMaxPitch())
        place(lngLat(at.x, at.y), at.altitude, bearing, pitch)
      },
      started: letGo,
      stopped() {},
    }
    const controls = new FlyControls(camera, map.getCanvasContainer())
    const mouse = lookWithMouse(map.getCanvasContainer(), camera)
    flyHandle.current = controls
    looked.current = mouse.dragged
    // Something else moves the camera: a button, a pin picked in a list, following a player.
    const moved = (e: { originalEvent?: unknown; flying?: boolean }) => {
      if (!e.flying && !e.originalEvent) controls.stop()
    }
    map.on('movestart', moved)
    return () => {
      map.off('movestart', moved)
      if (flyHandle.current === controls) flyHandle.current = null
      looked.current = () => false
      controls.dispose()
      mouse.dispose()
    }
  }, [map, on, gameMap, unitsPerMeter, looked])
}
