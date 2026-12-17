import { activeLocale } from '../i18n'
import type { LocalPlayer, Vec3 } from './protocol'
import { bearingOf, groundDistance, type Projection } from './projection'

export interface CompassReading {
  /** Horizontal distance in meters. */
  distance: number
  /** Height difference (target − player) in meters. */
  rise: number
  /** Absolute bearing to the target, degrees clockwise from north. */
  bearing: number | null
  /** Bearing relative to where the camera faces (0 = straight ahead), or null without a heading. */
  relative: number | null
}

export function compassReading(p: Projection, player: LocalPlayer, target: Vec3, unitsPerMeter: number): CompassReading {
  const to: Vec3 = {
    x: target.x - player.position.x,
    y: target.y - player.position.y,
    z: target.z - player.position.z,
  }
  const bearing = bearingOf(p, to)
  const heading = player.forward ? bearingOf(p, player.forward) : null
  const relative = bearing === null || heading === null ? null : (((bearing - heading) % 360) + 540) % 360 - 180
  return {
    distance: groundDistance(p, player.position, target) / unitsPerMeter,
    rise: (target[p.up] - player.position[p.up]) / unitsPerMeter,
    bearing,
    relative,
  }
}

/** Imperial (feet and miles, the default) or metric (meters and kilometers). */
export type Units = 'imperial' | 'metric'

export const FEET_PER_METER = 3.28084
const METERS_PER_MILE = 1609.344

const formatters = new Map<string, Intl.NumberFormat>()

/** Reused on every position update. Keep decimal precision consistent with the map. */
export function formatUnit(value: number, unit: 'meter' | 'kilometer' | 'foot' | 'mile', digits = 0) {
  const locale = activeLocale()
  const key = `${locale}/${unit}/${digits}`
  let format = formatters.get(key)
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      style: 'unit', unit, useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits,
    })
    formatters.set(key, format)
  }
  return format.format(value)
}

/** A distance for display: feet up to a tenth of a mile, then miles (or m / km). */
export function formatDistance(meters: number, units: Units): string {
  if (units === 'metric') {
    if (meters < 1000) return formatUnit(Math.round(meters), 'meter')
    return formatUnit(meters / 1000, 'kilometer', meters < 10_000 ? 2 : 1)
  }
  const miles = meters / METERS_PER_MILE
  if (miles < 0.1) return formatUnit(Math.round(meters * FEET_PER_METER), 'foot')
  return formatUnit(miles, 'mile', miles < 10 ? 2 : 1)
}

/** A height difference for display: whole feet or meters. */
export function formatHeight(meters: number, units: Units): string {
  return units === 'metric' ? formatUnit(Math.round(meters), 'meter') : formatUnit(Math.round(meters * FEET_PER_METER), 'foot')
}
