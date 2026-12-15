// HTML markers for the local player (heading arrow), other players and companions
// such as Kelvin (colored dot + name). Markers are moved in place on each snapshot; no React re-render involved.

import { Marker, type Map as MlMap } from 'maplibre-gl'
import { eachMover } from '../lib/movers'
import type { Vec3, WorldSnapshot } from '../lib/protocol'
import { bearingOf, toLngLat, type Projection } from '../lib/projection'

function localElement(mini: boolean): HTMLElement {
  const el = document.createElement('div')
  el.className = 'player-local'
  const size = mini ? 30 : 34
  el.innerHTML = `
    <svg width="${size}" height="${size}" viewBox="0 0 34 34" aria-hidden="true">
      <circle cx="17" cy="17" r="15" fill="currentColor" fill-opacity="0.18" />
      <path d="M17 4 L26 27 L17 21.5 L8 27 Z" fill="currentColor" stroke="#fff" stroke-width="2" stroke-linejoin="round" />
    </svg>`
  return el
}

function remoteElement(name: string, color: string, onClick?: () => void): HTMLElement {
  const el = document.createElement('div')
  el.className = 'player-remote'
  if (onClick) {
    el.classList.add('player-remote-clickable')
    el.addEventListener('click', onClick)
  }
  const dot = document.createElement('div')
  dot.className = 'player-remote-dot'
  dot.style.background = color
  const label = document.createElement('div')
  label.className = 'player-remote-label'
  label.textContent = name
  el.append(dot, label)
  return el
}

const POS_EPS = 1e-7
const ROT_EPS = 0.1

export class PlayerMarkers {
  #map: MlMap
  #projection: Projection
  #mini: boolean
  #local: { marker: Marker; lng: number; lat: number; heading: number | null; tint: number | null } | null = null
  #remote = new Map<string, { marker: Marker; name: string; color: string; lng: number; lat: number; seen: number }>()
  /** Counts updates: markers the last one didn't mention have gone. */
  #update = 0
  #onSelect?: (id: string) => void

  /** `onSelect`: called with a player's or companion's id when its marker is clicked. */
  constructor(map: MlMap, projection: Projection, mini: boolean, onSelect?: (id: string) => void) {
    this.#map = map
    this.#projection = projection
    this.#mini = mini
    this.#onSelect = onSelect
  }

  update(snapshot: WorldSnapshot | null) {
    const local = snapshot?.local ?? null
    if (local) {
      const ll = toLngLat(this.#projection, local.position)
      const heading = local.forward ? bearingOf(this.#projection, local.forward) : null
      if (!this.#local) {
        const marker = new Marker({ element: localElement(this.#mini), rotationAlignment: 'map' }).setLngLat(ll).addTo(this.#map)
        if (heading !== null) marker.setRotation(heading)
        this.#local = { marker, lng: ll.lng, lat: ll.lat, heading, tint: null }
      } else {
        if (Math.abs(this.#local.lng - ll.lng) > POS_EPS || Math.abs(this.#local.lat - ll.lat) > POS_EPS) {
          this.#local.marker.setLngLat(ll)
          this.#local.lng = ll.lng
          this.#local.lat = ll.lat
        }
        if (heading !== null && (this.#local.heading === null || Math.abs(this.#local.heading - heading) > ROT_EPS)) {
          this.#local.marker.setRotation(heading)
          this.#local.heading = heading
        }
      }
      // The game can change a character's color while they're standing still.
      // Only format a CSS value and touch the marker when the RGB changes.
      const rgb = local.color
      const tint = rgb ? (rgb[0] << 16) | (rgb[1] << 8) | rgb[2] : null
      if (tint !== this.#local.tint) {
        this.#local.marker.getElement().style.color = rgb ? `rgb(${rgb[0]},${rgb[1]},${rgb[2]})` : ''
        this.#local.tint = tint
      }
    } else if (this.#local) {
      this.#local.marker.remove()
      this.#local = null
    }

    this.#update++
    eachMover(snapshot, this.#place)
    for (const [id, entry] of this.#remote) {
      if (entry.seen !== this.#update) {
        entry.marker.remove()
        this.#remote.delete(id)
      }
    }
  }

  #place = (id: string, name: string, _kind: string, color: string, position: Vec3) => {
    const ll = toLngLat(this.#projection, position)
    let entry = this.#remote.get(id)
    if (entry && (entry.name !== name || entry.color !== color)) {
      entry.marker.remove()
      entry = undefined
    }
    if (!entry) {
      const onClick = this.#onSelect && (() => this.#onSelect?.(id))
      const marker = new Marker({ element: remoteElement(name, color, onClick) }).setLngLat(ll).addTo(this.#map)
      entry = { marker, name, color, lng: ll.lng, lat: ll.lat, seen: this.#update }
      this.#remote.set(id, entry)
    } else if (Math.abs(entry.lng - ll.lng) > POS_EPS || Math.abs(entry.lat - ll.lat) > POS_EPS) {
      entry.marker.setLngLat(ll)
      entry.lng = ll.lng
      entry.lat = ll.lat
    }
    entry.seen = this.#update
  }

  remove() {
    this.#local?.marker.remove()
    this.#local = null
    for (const e of this.#remote.values()) e.marker.remove()
    this.#remote.clear()
  }
}
