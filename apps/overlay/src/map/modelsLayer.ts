// The models on the ground of the 3D surface view: a MapLibre custom layer that shares the
// terrain's depth, so hills hide what's behind them and the other way round.

import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from 'maplibre-gl'
import { worldToClip, type TerrainScale } from '../lib/cull3d'
import type { ObjectsInfo } from '../lib/objects3d'
import type { Projection } from '../lib/projection'
import { ModelsRenderer } from './models3d'
import type { Water } from './water3d'

export const MODELS_LAYER = 'models'

export class ModelsLayer extends ModelsRenderer implements CustomLayerInterface {
  readonly id = MODELS_LAYER
  readonly type = 'custom' as const
  readonly renderingMode = '3d' as const

  #projection: Projection
  #terrain: () => TerrainScale
  #clip = new Float64Array(16)

  /** `terrain`: how it's drawn right now. */
  constructor(gameId: string, info: ObjectsInfo | undefined, water: Water[], projection: Projection, terrain: () => TerrainScale) {
    super(gameId, info, water, projection)
    this.#projection = projection
    this.#terrain = terrain
  }

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.attach(gl as WebGL2RenderingContext, { canvas: map.getCanvas(), requestRender: () => map.triggerRepaint() })
    map.on('resize', this.measure)
  }

  onRemove(map: MlMap) {
    map.off('resize', this.measure)
    this.detach()
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, { defaultProjectionData, fov }: CustomRenderMethodInput) {
    const clip = worldToClip(defaultProjectionData.mainMatrix as Float64Array, this.#projection, this.#terrain(), this.#clip)
    this.draw(clip, this.height / 2 / Math.tan(fov / 2))
  }
}
