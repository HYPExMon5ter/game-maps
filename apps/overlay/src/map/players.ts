// HTML markers on the mini-map for the local player (heading arrow), other players and
// companions such as Kelvin (colored dot + name). Where the game has a portrait of one, that stands for
// them, as on its own map. Markers are moved in place on each snapshot; no React re-render involved.

import { Marker, type Map as MlMap } from 'maplibre-gl'
import { eachMover } from '../lib/movers'
import type { Vec3, WorldSnapshot } from '../lib/protocol'
import type { IconStyle } from '../lib/game'
import { bearingOf, toLngLat, type Projection } from '../lib/projection'

const ARROW = '<path d="M17 4 L26 27 L17 21.5 L8 27 Z" fill="currentColor" stroke="#fff" stroke-width="2" stroke-linejoin="round" />'
/** The way a portrait's player faces: a point on its rim, which turns while the face stays up. */
const POINTER = '<path d="M17 -4 L24 7 L10 7 Z" fill="currentColor" stroke="#10161f" stroke-width="1.5" stroke-linejoin="round" />'

const LOCAL_SIZE = 30

function localElement(): HTMLElement {
  const el = document.createElement('div')
  el.className = 'player-local'
  el.innerHTML = `
    <svg width="${LOCAL_SIZE}" height="${LOCAL_SIZE}" viewBox="0 0 34 34" overflow="visible" aria-hidden="true">
      <circle cx="17" cy="17" r="15" fill="currentColor" fill-opacity="0.18" />
      <g>${ARROW}</g>
    </svg>`
  return el
}

/**
 * `look`: how the picture is drawn (see `iconStyle`). `tinted`: white artwork with a dark
 * outline, to be shown in the player's colour. `marker`: one of the game's own player markers,
 * as it is, inside the ring; `turns` when it points the way they look (an arrow).
 */
export interface Portrait {
  url: string
  look: IconStyle
  marker?: boolean
  turns?: boolean
}

/** Whose picture: the player's, another player's, or a companion's (null). */
export type PortraitOf = (character: string | null, player: 'you' | 'friend' | null) => Portrait | null

/** The game's own arrow for the player, in place of the app's: it turns with the marker. */
function pointerArt(url: string): SVGImageElement {
  const image = document.createElementNS('http://www.w3.org/2000/svg', 'image')
  image.setAttribute('href', url)
  for (const [k, v] of [['x', '1'], ['y', '1'], ['width', '32'], ['height', '32']]) image.setAttribute(k, v)
  return image
}

/** A portrait on a dark disc, ringed in the player's colour. */
function faceElement({ url, look, marker }: Portrait, size: number): HTMLElement {
  const el = document.createElement('div')
  el.className = marker ? 'player-face player-face-marker' : 'player-face'
  el.style.width = el.style.height = `${size}px`
  const img = document.createElement('img')
  img.src = url
  img.alt = ''
  img.draggable = false
  if (look !== 'tinted') {
    el.append(img)
    return el
  }
  const art = document.createElement('div')
  art.style.maskImage = `url("${url}")`
  art.append(img)
  el.append(art)
  return el
}

function remoteElement(name: string, color: string, portrait: Portrait | null): HTMLElement {
  const el = document.createElement('div')
  el.className = 'player-remote'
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
interface LocalMarker {
  marker: Marker
  /** The player's portrait, over the pointer and not turning with it. */
  face: Marker | null
  /** Undefined until the first snapshot has said who the player is. */
  character: string | null | undefined
  lng: number
  lat: number
  heading: number | null
  tint: number | null
}

interface RemoteMarker {
  marker: Marker
  name: string
  color: string
  character?: string
  lng: number
  lat: number
  seen: number
  /** Their game's arrow, which turns the way they look; null for a picture that stays up. */
  turning: HTMLImageElement | null
  turn: number | null
}

export class PlayerMarkers {
  #map: MlMap
  #projection: Projection
  #local: LocalMarker | null = null
  #remote = new Map<string, RemoteMarker>()
  /** Counts updates: markers the last one didn't mention have gone. */
  #update = 0
  #portrait: PortraitOf

  /** `portrait`: the picture of someone, if there is one. */
  constructor(map: MlMap, projection: Projection, portrait: PortraitOf) {
    this.#map = map
    this.#projection = projection
    this.#portrait = portrait
  }

  update(snapshot: WorldSnapshot | null) {
    const local = snapshot?.local ?? null
    if (local) {
      const ll = toLngLat(this.#projection, local.position)
      const heading = local.forward ? bearingOf(this.#projection, local.forward) : null
      if (!this.#local) {
        const marker = new Marker({ element: localElement(), rotationAlignment: 'map' }).setLngLat(ll).addTo(this.#map)
        if (heading !== null) marker.setRotation(heading)
        this.#local = { marker, face: null, character: undefined, lng: ll.lng, lat: ll.lat, heading, tint: null }
      } else {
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
    const portrait = this.#portrait(character, 'you')
    const g = local.marker.getElement().querySelector('g')!
    if (portrait?.turns) {
      local.face = null
      g.replaceChildren(pointerArt(portrait.url))
      return
    }
    local.face = portrait ? new Marker({ element: faceElement(portrait, REMOTE_FACE), className: 'player-face-local' }).setLngLat([local.lng, local.lat]).addTo(this.#map) : null
    g.innerHTML = portrait ? POINTER : ARROW
  }

  #removeLocal() {
    this.#local?.marker.remove()
    this.#local?.face?.remove()
    this.#local = null
  }

  #place = (id: string, name: string, kind: 'player' | 'companion', color: string, position: Vec3, character?: string, forward?: Vec3 | null) => {
    const ll = toLngLat(this.#projection, position)
    let entry = this.#remote.get(id)
    if (entry && (entry.name !== name || entry.color !== color || entry.character !== character)) {
      entry.marker.remove()
      entry = undefined
    }
    if (!entry) {
      const portrait = this.#portrait(character ?? null, kind === 'player' ? 'friend' : null)
      const marker = new Marker({ element: remoteElement(name, color, portrait) }).setLngLat(ll).addTo(this.#map)
      const turning = portrait?.turns ? marker.getElement().querySelector('img') : null
      entry = { marker, name, color, character, lng: ll.lng, lat: ll.lat, seen: this.#update, turning, turn: null }
      this.#remote.set(id, entry)
    } else if (Math.abs(entry.lng - ll.lng) > POS_EPS || Math.abs(entry.lat - ll.lat) > POS_EPS) {
      entry.marker.setLngLat(ll)
      entry.lng = ll.lng
      entry.lat = ll.lat
    }
    // Their arrow, the way they look on the map as it's turned now.
    const heading = entry.turning && forward ? bearingOf(this.#projection, forward) : null
    if (entry.turning && heading !== null) {
      const turn = heading - this.#map.getBearing()
      if (entry.turn === null || Math.abs(entry.turn - turn) > ROT_EPS) {
        entry.turning.style.rotate = `${turn}deg`
        entry.turn = turn
      }
    }
    entry.seen = this.#update
  }

  remove() {
    this.#removeLocal()
    for (const e of this.#remote.values()) e.marker.remove()
    this.#remote.clear()
  }
}
