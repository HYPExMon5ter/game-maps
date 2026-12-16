// Live GPS markers that add something beyond the static pins: placed locators,
// vehicles that were moved, and anything else the in-game map shows that the pin data
// doesn't already cover.

import { t } from '../i18n'
import { searchTerm } from '../i18n/search'
import { iconStyle, type BadgeShape, type MarkerArt, type Pin } from './game'
import type { Marker, Vec3 } from './protocol'

/** Icon of pings that come from the game (see the Valheim provider). */
export const GAME_PING_ICON = 'builtin:radio'

/** A live marker this close to a static pin with the same icon is that pin. */
const SAME_PLACE_METERS = 6

export class LiveMarkerFilter {
  #byIcon = new Map<string, Pin[]>()
  #unitsPerMeter: number

  constructor(pins: Pin[], unitsPerMeter: number) {
    this.#unitsPerMeter = unitsPerMeter
    for (const pin of pins) {
      if (!pin.icon?.startsWith('game:')) continue
      const icon = pin.icon.slice(5)
      const list = this.#byIcon.get(icon) ?? []
      list.push(pin)
      this.#byIcon.set(icon, list)
    }
  }

  /** Markers to draw as live map icons (companions are drawn with the players). */
  visible(markers: Marker[], selected?: string | null, tracked?: string | null): Marker[] {
    const limit = SAME_PLACE_METERS * this.#unitsPerMeter
    return markers.filter((m) => {
      if (m.kind === 'companion') return false
      if (!m.icon || m.kind === 'objective' || m.id === selected || m.id === tracked) return true
      const same = this.#byIcon.get(m.icon.replace(/^game:/, '')) ?? []
      return !same.some((p) => Math.hypot(p.position.x - m.position.x, p.position.y - m.position.y, p.position.z - m.position.z) < limit)
    })
  }
}

/** Keep a list stable while players are picking one of several nearby markers. */
export function matchingMarkers(markers: Marker[] | undefined, query: string): Marker[] {
  const text = searchTerm(query.trim())
  return (markers ?? []).filter((m) => m.kind !== 'companion' && (
    !text || searchTerm(markerName(m)).includes(text) || (m.translate_label && m.label && searchTerm(m.label).includes(text))
  ))
}

/** How close a game's ping is to an app ping for them to be the same one. */
const SAME_PING_METERS = 15

/**
 * `markers` without game pings the app already shows: its pings go through the game too,
 * and come back as markers.
 */
export function withoutAppPings(markers: Marker[], pings: { position: Vec3 }[], unitsPerMeter: number): Marker[] {
  const limit = SAME_PING_METERS * unitsPerMeter
  return markers.filter((m) => m.icon !== GAME_PING_ICON || !pings.some((p) => Math.hypot(p.position.x - m.position.x, p.position.z - m.position.z) < limit))
}

/** Icon reference for a marker: a game's icon, unless it names another kind (`builtin:bed`). */
export function markerIcon(m: Pick<Marker, 'icon'>): string {
  if (!m.icon) return 'builtin:pin'
  return m.icon.includes(':') ? m.icon : `game:${m.icon}`
}

export interface MarkerLook {
  icon: string
  color: string
  shape?: BadgeShape
}

/** What the game draws for a marker whose own symbol this pack doesn't have. */
const DEFAULT_FLAG = 'T_UI_Flag_Map_Default'
/** Players' waypoints: their face in a drop of their colour. */
const WAYPOINT_GROUP = 'PlayerWaypoint'

/** A marker's symbol and colour in the game, when it says and this pack has the symbol. */
export function markerLook(m: Pick<Marker, 'icon' | 'appearance'>, art?: MarkerArt): MarkerLook {
  const a = m.appearance
  const icon = markerIcon(m)
  const fallback = { icon, color: '#475569' }
  if (!a) return fallback
  const brushes = art?.flags[a.group]
  const brush = brushes?.[a.variant] ?? brushes?.find((b) => b === DEFAULT_FLAG)
  const flag = brush && `game:${brush}`
  const choice = art?.palette[a.color_variant]
  const shade = choice && /^#[0-9a-f]{6}$/i.test(choice) ? choice : undefined
  // Direct FColor is more specific than a palette slot. No guessed variant
  // offsets or reconstruction from the user-entered label.
  const color = a.color ? '#' + a.color.map((v) => v.toString(16).padStart(2, '0')).join('') : shade
  if (!flag || iconStyle(flag) === 'glyph') return { icon, color: color ?? fallback.color }
  return { icon: flag, color: color ?? '#ffffff', ...(a.group === WAYPOINT_GROUP && { shape: 'waypoint' as const }) }
}

/** Display name for a GPS icon, e.g. `GolfCartIcon` -> `Golf Cart`. */
export function markerName(m: Marker): string {
  if (m.label) {
    if (!m.translate_label) return m.label
    const owner = /^(.+)'s (waypoint|ping|black box)$/.exec(m.label)
    if (owner) {
      const name = owner[1]
      if (owner[2] === 'ping') return t("{{name}}'s ping", { name })
      if (owner[2] === 'black box') return t("{{name}}'s black box", { name })
      return t("{{name}}'s waypoint", { name })
    }
    return t(m.label)
  }
  const base = (m.icon ?? 'GPS marker').replace(/(Icon|Logo)$/, '')
  return t(base.replace(/^builtin:/, '').replace(/([a-z])([A-Z])/g, '$1 $2'))
}
