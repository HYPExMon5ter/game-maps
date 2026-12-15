// How deep something is, in games played under the sea (`seaLevel` in game.json): there,
// a height matters as a depth, the way the game's own depth gauge shows it.

import { t } from '../i18n'
import { formatHeight, type Units } from './compass'
import type { GameDefinition } from './game'
import type { Projection } from './projection'
import type { Vec3 } from './protocol'

/** Shallower than this (meters) is the surface. */
const SURFACE_METERS = 1

/** Meters under the sea's surface, or null above it and in games with no sea level. */
export function depthMeters(game: Pick<GameDefinition, 'seaLevel' | 'unitsPerMeter'>, projection: Projection, position: Vec3): number | null {
  if (game.seaLevel === undefined) return null
  const depth = (game.seaLevel - position[projection.up]) / game.unitsPerMeter
  return depth >= SURFACE_METERS ? depth : null
}

/** "120 m deep", or null where depth doesn't apply. */
export function depthText(game: Pick<GameDefinition, 'seaLevel' | 'unitsPerMeter'> | null, projection: Projection | null | undefined, position: Vec3 | null | undefined, units: Units): string | null {
  if (!game || !projection || !position) return null
  const depth = depthMeters(game, projection, position)
  return depth === null ? null : t('{{depth}} deep', { depth: formatHeight(depth, units) })
}
