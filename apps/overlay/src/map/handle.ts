import type { Map as MlMap } from 'maplibre-gl'
import type { WorldBounds } from '../lib/projection'
import type { Vec3 } from '../lib/protocol'
import type { FlyControls } from './fly'

type MapListener = (map: MlMap | null) => void
const mapListeners = new Set<MapListener>()

/** The active full-size map, for imperative actions (fly to a pin, etc.). */
export const mapHandle: { current: MlMap | null } = { current: null }

/** Frames one play area or the whole map within the current panels. */
export const fitMapHandle: { current: ((area?: WorldBounds) => void) | null } = { current: null }

/** The zoom at which a play area fills the space the panels leave on the full map. */
export const areaZoomHandle: { current: ((area: WorldBounds) => number) | null } = { current: null }

/** Zoom steps closer than a whole region for the part of it outside a building, when the map
 * comes out of one with no zoom of its own for the region. */
export const OUTSIDE_STEPS = 2

export function setMapHandle(map: MlMap | null) {
  if (mapHandle.current === map) return
  mapHandle.current = map
  for (const listener of mapListeners) listener(map)
}

export function subscribeMapHandle(listener: MapListener): () => void {
  mapListeners.add(listener)
  return () => mapListeners.delete(listener)
}

/** The underground 3D view while it's shown over the full map. */
export interface View3DHandle {
  /** Brings a world position into the middle of the view. False where this view can't show it
   * (a spot on the land, seen from a building lying apart from it): it has given way to the
   * land view, for the map to show it. */
  show(position: Vec3): boolean
  /** Zooms in (positive) or out by steps, as the map's zoom keys do. */
  zoom(steps: number): void
  /** Moves over the ground by screen pixels, right and up being positive. */
  pan(right: number, up: number): void
  canvas: HTMLCanvasElement
  /** What a mouse does at a point of the canvas: hover, click, right-click. */
  hover(x: number, y: number): void
  choose(x: number, y: number): void
  openMenu(x: number, y: number): void
}

export const view3dHandle: { current: View3DHandle | null } = { current: null }

/** Flying the 3D view that's shown, for the controller (see `fly.ts`). */
export const flyHandle: { current: FlyControls | null } = { current: null }
