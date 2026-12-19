// The time, day, season and weather as one line.

import { t } from '../i18n'
import type { Environment } from './protocol'

/** How far to turn an arrow pointing up on a map turned to `bearing`, for wind blowing to `degrees`. */
export function windRotation(degrees: number, bearing: number): number {
  return (((degrees - bearing) % 360) + 360) % 360
}

/** Whether it says what time it is: some games only report the wind. */
export function hasClock(e: Environment): boolean {
  return e.day !== null || e.hour !== 0 || e.minute !== 0 || !!e.season || !!e.weather
}

export function formatEnvironment(e: Environment): string {
  if (!hasClock(e)) return ''
  const time = `${String(e.hour).padStart(2, '0')}:${String(e.minute).padStart(2, '0')}`
  return [e.day !== null ? t('Day {{day}}', { day: e.day + 1 }) : null, time, e.season && t(e.season), e.weather && weatherText(e.weather)].filter(Boolean).join(' · ')
}

/**
 * The weather as the agent words it, translated. The games with a fixed set of weathers
 * (Sons of the Forest, Sunkenland, Subnautica 2, The Long Dark) are listed; others' words show
 * as they come.
 */
function weatherText(weather: string): string {
  switch (weather) {
    case 'Clear': return t('Clear skies')
    case 'Partly cloudy': return t('Partly cloudy')
    case 'Cloudy': return t('Cloudy')
    case 'Fog': return t('Fog')
    case 'Light fog': return t('Light fog')
    case 'Dense fog': return t('Dense fog')
    case 'Light rain': return t('Light rain')
    case 'Rain': return t('Rain')
    case 'Heavy rain': return t('Heavy rain')
    case 'Storm': return t('Storm')
    case 'Distant storm': return t('Distant storm')
    case 'Snow': return t('Snow')
    case 'Light snow': return t('Light snow')
    case 'Heavy snow': return t('Heavy snow')
    case 'Blizzard': return t('Blizzard')
    case 'Aurora': return t('Aurora')
    case 'Toxic fog': return t('Toxic fog')
    case 'Electrostatic fog': return t('Electrostatic fog')
    default: return t(weather)
  }
}
