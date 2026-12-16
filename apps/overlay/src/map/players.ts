// HTML markers for the local player (heading arrow), other players and companions
// such as Kelvin (colored dot + name). Where the game has a portrait of one, that stands for
// them, as on its own map. Markers are moved in place on each snapshot; no React re-render involved.

import { Marker, type Map as MlMap } from 'maplibre-gl'
import { eachMover } from '../lib/movers'
import type { Vec3, WorldSnapshot } from '../lib/protocol'
import { bearingOf, toLngLat, type Projection } from '../lib/projection'

const ARROW = '<path d="M17 4 L26 27 L17 21.5 L8 27 Z" fill="currentColor" stroke="#fff" stroke-width="2" stroke-linejoin="round" />'
/** The way a portrait's player faces: a point on its rim, which turns while the face stays up. */
const POINTER = '<path d="M17 -4 L24 7 L10 7 Z" fill="currentColor" stroke="#10161f" stroke-width="1.5" stroke-linejoin="round" />'

function localElement(mini: boolean): HTMLElement {
  const el = document.createElement('div')
  el.className = 'player-local'
  const size = mini ? 30 : 34
  el.innerHTML = `
    <svg width="${size}" height="${size}" viewBox="0 0 34 34" overflow="visible" aria-hidden="true">
      <circle cx="17" cy="17" r="15" fill="currentColor" fill-opacity="0.18" />
      <g>${ARROW}</g>
    </svg>`
  return el
}

/** `tinted`: white artwork with a dark outline, to be shown in the player's colour. */
export interface Portrait {
  url: string
  tinted: boolean
}

/** A portrait on a dark disc, ringed in the player's colour. */
function faceElement({ url, tinted }: Portrait, size: number): HTMLElement {
  const el = document.createElement('div')
  el.className = 'player-face'
  el.style.width = el.style.height = `${size}px`
  const img = document.createElement('img')
  img.src = url
  img.alt = ''
  img.draggable = false
  if (!tinted) {
    el.append(img)
    return el
  }
  const art = document.createElement('div')
  art.style.maskImage = `url("${url}")`
  art.append(img)
  el.append(art)
  return el
}

function remoteElement(name: string, color: string, portrait: Portrait | null, onClick?: () => void): HTMLElement {
  const el = document.createElement('div')
  el.className = 'player-remote'
  if (onClick) {
    el.classList.add('player-remote-clickable')
    el.addEventListener('click', onClick)
  }
  let dot: HTMLElement
  if (portrait) {
    dot = faceElement(portrait, REMOTE_FACE)
    dot.style.color = color
  } else {
    dot = document.createElement('div')
    dot.className = 'player-remote-dot'
    dot.style.background = color
  }
  const label = document.createElement('div')
  label.className = 'player-remote-label'
  label.textContent = name
  el.append(dot, label)
  return el
}

const REMOTE_FACE = 26

const POS_EPS = 1e-7
const ROT_EPS = 0.1
/** Screen pixels. */
const LIFT_EPS = 0.25

interface Lifted {
  marker: Marker
  position: Vec3
  /** How far it's moved from its place on the ground (see `lift`). */
  lifted: { x: number; y: number }
}

interface LocalMarker extends Lifted {
  /** The player's portrait, over the pointer and not turning with it. */
  face: Marker | null
  character: string | null
  lng: number
  lat: number
  heading: number | null
  tint: number | null
}

export class PlayerMarkers {
  #map: MlMap
  #projection: Projection
  #mini: boolean
  #local: LocalMarker | null = null
  #remote = new Map<string, Lifted & { name: string; color: string; character?: string; lng: number; lat: number; seen: number }>()
  /** Counts updates: markers the last one didn't mention have gone. */
  #update = 0
  #onSelect?: (id: string) => void
  #portrait: (character: string) => Portrait | null

  /**
   * `portrait`: the picture of a character, if there is one. `onSelect`: called with
   * a player's or companion's id when its marker is clicked.
   */
  constructor(map: MlMap, projection: Projection, mini: boolean, portrait: (character: string) => Portrait | null, onSelect?: (id: string) => void) {
    this.#map = map
    this.#projection = projection
    this.#mini = mini
    this.#portrait = portrait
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
        this.#local = { marker, face: null, character: null, position: local.position, lifted: { x: 0, y: 0 }, lng: ll.lng, lat: ll.lat, heading, tint: null }
      } else {
        this.#local.position = local.position
        if (Math.abs(this.#local.lng - ll.lng) > POS_EPS || Math.abs(this.#local.lat - ll.lat) > POS_EPS) {
          this.#local.marker.setLngLat(ll)
          this.#local.face?.setLngLat(ll)
          this.#local.lng = ll.lng
          this.#local.lat = ll.lat
        }
        if (heading !== null && (this.#local.heading === null || Math.abs(this.#local.heading - heading) > ROT_EPS)) {
          this.#local.marker.setRotation(heading)
          this.#local.heading = heading
        }
      }
      const character = local.character ?? null
      const changed = character !== this.#local.character
      if (changed) this.#setFace(this.#local, character)
      // The game can change a character's color while they're standing still.
      // Only format a CSS value and touch the marker when the RGB changes.
      const rgb = local.color
      const tint = rgb ? (rgb[0] << 16) | (rgb[1] << 8) | rgb[2] : null
      if (changed || tint !== this.#local.tint) {
        const color = rgb ? `rgb(${rgb[0]},${rgb[1]},${rgb[2]})` : ''
        this.#local.marker.getElement().style.color = color
        if (this.#local.face) this.#local.face.getElement().style.color = color
        this.#local.tint = tint
      }
    } else this.#removeLocal()

    this.#update++
    eachMover(snapshot, this.#place)
    for (const [id, entry] of this.#remote) {
      if (entry.seen !== this.#update) {
        entry.marker.remove()
        this.#remote.delete(id)
      }
    }
  }

  #setFace(local: LocalMarker, character: string | null) {
    local.character = character
    local.face?.remove()
    const portrait = character && this.#portrait(character)
    local.face = portrait ? new Marker({ element: faceElement(portrait, this.#mini ? 26 : 30), className: 'player-face-local', offset: [local.lifted.x, local.lifted.y] }).setLngLat([local.lng, local.lat]).addTo(this.#map) : null
    local.marker.getElement().querySelector('g')!.innerHTML = portrait ? POINTER : ARROW
  }

  #removeLocal() {
    this.#local?.marker.remove()
    this.#local?.face?.remove()
    this.#local = null
  }

  #place = (id: string, name: string, _kind: string, color: string, position: Vec3, character?: string) => {
    const ll = toLngLat(this.#projection, position)
    let entry = this.#remote.get(id)
    if (entry && (entry.name !== name || entry.color !== color || entry.character !== character)) {
      entry.marker.remove()
      entry = undefined
    }
    if (!entry) {
      const onClick = this.#onSelect && (() => this.#onSelect?.(id))
      const marker = new Marker({ element: remoteElement(name, color, (character && this.#portrait(character)) || null, onClick) }).setLngLat(ll).addTo(this.#map)
      entry = { marker, position, lifted: { x: 0, y: 0 }, name, color, character, lng: ll.lng, lat: ll.lat, seen: this.#update }
      this.#remote.set(id, entry)
    } else if (Math.abs(entry.lng - ll.lng) > POS_EPS || Math.abs(entry.lat - ll.lat) > POS_EPS) {
      entry.marker.setLngLat(ll)
      entry.lng = ll.lng
      entry.lat = ll.lat
    }
    entry.position = position
    entry.seen = this.#update
  }

  /**
   * Moves markers to their own height: MapLibre has them on the ground. `project` says where
   * a spot is on the map's canvas; null puts them back.
   */
  lift(project: ((at: Vec3) => { x: number; y: number } | null) | null) {
    const place = ({ marker, position, lifted }: Lifted, face?: Marker | null) => {
      const at = project?.(position)
      const ground = at && this.#map.project(marker.getLngLat())
      const x = at && ground ? at.x - ground.x : 0
      const y = at && ground ? at.y - ground.y : 0
      if (Math.abs(x - lifted.x) < LIFT_EPS && Math.abs(y - lifted.y) < LIFT_EPS) return
      lifted.x = x
      lifted.y = y
      marker.setOffset([x, y])
      face?.setOffset([x, y])
    }
    if (this.#local) place(this.#local, this.#local.face)
    for (const entry of this.#remote.values()) place(entry)
  }

  remove() {
    this.#removeLocal()
    for (const e of this.#remote.values()) e.marker.remove()
    this.#remote.clear()
  }
}
