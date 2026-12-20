// Pin badge images, rendered once per category/icon and registered with MapLibre: a colored
// disc with a white glyph, or the game's own symbol or picture (see `iconStyle`).

import type { Map as MapLibreMap } from 'maplibre-gl'
import { iconStyle, iconUrl, type BadgeShape } from '../lib/game'
import { legibleOn, luminance } from '../lib/theme/colors'
import { frameOf, type FrameColor } from '../lib/theme/looks'

const SIZE = 44 // logical px; drawn at 2x for crisp HiDPI rendering
const RATIO = 2
const PX = SIZE * RATIO
/** Pixels a side of a badge's picture. */
export const BADGE_PIXELS = PX

// Every badge is drawn on the same two canvases, so nothing may wait between the first
// line drawn on them and reading the badge back.
let badgeCtx: CanvasRenderingContext2D | undefined
let tintCtx: CanvasRenderingContext2D | undefined

function scratch(): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = PX
  return canvas.getContext('2d', { willReadFrequently: true })!
}

/** Pictures on their way, for the badges that share one. Once drawn, only the badge is kept. */
const loading = new Map<string, Promise<HTMLImageElement | null>>()

function loadImage(url: string): Promise<HTMLImageElement | null> {
  let p = loading.get(url)
  if (!p) {
    p = new Promise((resolve) => {
      const img = new Image()
      const settle = (result: HTMLImageElement | null) => {
        loading.delete(url)
        resolve(result)
      }
      img.crossOrigin = 'anonymous'
      img.onload = () => settle(img)
      img.onerror = () => settle(null)
      img.src = url
    })
    loading.set(url, p)
  }
  return p
}

/** Glyph color with enough contrast against the badge color. */
export function glyphColor(background: string): string {
  return (luminance(background) ?? 0) > 0.36 ? '#0c1411' : '#ffffff'
}

/** Draws a white-on-transparent glyph image recolored to `color`. */
function drawTinted(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number, color: string) {
  const o = (tintCtx ??= scratch())
  o.save()
  o.clearRect(0, 0, PX, PX)
  o.drawImage(img, 0, 0, w, h)
  o.globalCompositeOperation = 'source-in'
  o.fillStyle = color
  o.fillRect(0, 0, w, h)
  o.restore()
  ctx.drawImage(o.canvas, x, y)
}

/** Draws a white symbol in `color`, keeping its dark outline and shading. */
function drawSymbol(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, size: number, color: string) {
  const o = (tintCtx ??= scratch())
  const scale = size / Math.max(img.width, img.height)
  const box = [(size - img.width * scale) / 2, (size - img.height * scale) / 2, img.width * scale, img.height * scale] as const
  o.save()
  o.clearRect(0, 0, PX, PX)
  o.drawImage(img, ...box)
  o.globalCompositeOperation = 'multiply'
  o.fillStyle = color
  o.fillRect(0, 0, size, size)
  o.globalCompositeOperation = 'destination-in'
  o.drawImage(img, ...box)
  o.restore()
  ctx.drawImage(o.canvas, 0, 0, size, size, x, y, size, size)
}

/** The game's waypoint: a dark drop outlined in the player's colour, their face in it. Its
 * tip is the spot, at the bottom of the image (see `icon-anchor` in the map's style). */
function drawWaypoint(ctx: CanvasRenderingContext2D, img: HTMLImageElement, color: string) {
  const [x, y, r] = [PX / 2, PX * 0.4, PX * 0.35]
  const bend = Math.PI * 0.18
  ctx.beginPath()
  ctx.arc(x, y, r, Math.PI - bend, bend)
  ctx.lineTo(x, PX - 2 * RATIO)
  ctx.closePath()
  ctx.lineJoin = 'round'
  ctx.fillStyle = DARK
  ctx.fill()
  ctx.lineWidth = 5 * RATIO
  ctx.strokeStyle = 'rgba(0,0,0,0.6)'
  ctx.stroke()
  ctx.lineWidth = 2.6 * RATIO
  ctx.strokeStyle = color
  ctx.stroke()
  drawSymbol(ctx, img, x - r * 0.8, y - r * 0.8, r * 1.6, color)
}

function drawPinGlyph(ctx: CanvasRenderingContext2D, s: number, color: string) {
  // Simple map-pin glyph for `builtin:pin`.
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(s / 2, s * 0.42, s * 0.16, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(s * 0.36, s * 0.5)
  ctx.lineTo(s / 2, s * 0.74)
  ctx.lineTo(s * 0.64, s * 0.5)
  ctx.fill()
}

/** Outlines of the badge shapes, as polygons on a -1..1 square. */
const OUTLINES: Partial<Record<BadgeShape, [number, number][]>> = {
  square: [[-0.88, -0.88], [0.88, -0.88], [0.88, 0.88], [-0.88, 0.88]],
  diamond: [[0, -1.12], [1.12, 0], [0, 1.12], [-1.12, 0]],
  hexagon: [[0, -1.08], [0.96, -0.54], [0.96, 0.54], [0, 1.08], [-0.96, 0.54], [-0.96, -0.54]],
  shield: [[-0.92, -0.9], [0.92, -0.9], [0.92, 0.22], [0, 1.1], [-0.92, 0.22]],
}

/** The path of a badge of `shape` around the middle of a `px` wide canvas. */
function traceBadge(ctx: CanvasRenderingContext2D, px: number, r: number, shape: BadgeShape) {
  const outline = OUTLINES[shape]
  ctx.beginPath()
  if (!outline) {
    ctx.arc(px / 2, px / 2, r, 0, Math.PI * 2)
    return
  }
  outline.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](px / 2 + x * r, px / 2 + y * r))
  ctx.closePath()
}

/** Inside the game's own waypoint. */
const DARK = '#16202d'
/** Behind an item's picture, which has colours of its own. */
const PAPER = '#f7f9f4'
/**
 * How far a symbol (a glyph or the game's marker) keeps from the badge's edge, as a share of its
 * radius. The icon's place in every frame: a pack's marker set is drawn to fill it (see
 * docs/research/marker-spec.md), so a frame of another look keeps this.
 */
export const ICON_INSET = 0.36

/** A frame's colour for a pin of `color`. */
const paint = (c: FrameColor, color: string) => (c === 'category' ? color : c)

/** `color` see-through, for a glow (#rrggbb in, rgba out). */
const glow = (color: string) => (/^#[0-9a-f]{6}$/i.test(color) ? `${color}99` : color)

/** Renders a badge, framed as the game's look frames them (`frameOf`). */
export async function renderBadge(gameId: string, color: string, iconRef: string, shape: BadgeShape = 'circle'): Promise<ImageData> {
  const url = iconUrl(gameId, iconRef)
  const img = url ? await loadImage(url) : null
  const px = PX
  const ctx = (badgeCtx ??= scratch())
  ctx.clearRect(0, 0, px, px)
  const style = iconStyle(iconRef)
  if (img && (shape === 'waypoint' || style === 'symbol' || style === 'tinted')) {
    if (shape === 'waypoint') drawWaypoint(ctx, img, color)
    else drawSymbol(ctx, img, 0, 0, px, style === 'tinted' ? color : '#ffffff')
    return ctx.getImageData(0, 0, px, px)
  }
  const frame = frameOf(gameId)
  /** The category's colour is the ring of an item, which has colours of its own. */
  const ringed = !!img && style === 'item'
  const fill = ringed ? PAPER : paint(frame.fill, color)
  const ink = frame.glyph === 'contrast' || frame.fill === 'category' ? glyphColor(fill) : legibleOn(color, fill, 3)
  // What's drawn around it needs the room, and the diamond's points a little more.
  const r = px / 2 - (frame.edgeWidth / 2 + (shape === 'circle' ? 1 : 2.5) + (frame.shadow ? 1 : 0)) * RATIO
  const corner = shape === 'circle' ? 0 : r * frame.rounding
  const path = (inset = 0) => traceBadge(ctx, px, r - corner / 2 - inset, shape)
  const stroke = (width: number, strokeStyle: string) => {
    ctx.lineWidth = corner + width * RATIO
    ctx.strokeStyle = strokeStyle
    path()
    ctx.stroke()
  }
  ctx.lineJoin = 'round'
  if (frame.shadow) {
    ctx.save()
    const shade = paint(frame.shadow.color, color)
    Object.assign(ctx, { shadowBlur: frame.shadow.blur * RATIO, shadowOffsetY: frame.shadow.y * RATIO, shadowColor: frame.shadow.color === 'category' ? glow(shade) : shade })
    stroke(frame.edgeWidth, frame.edge)
    ctx.restore()
  }
  stroke(frame.edgeWidth, frame.edge)
  stroke(ringed ? 3 : frame.rimWidth, ringed ? color : paint(frame.rim, color))
  ctx.fillStyle = fill
  if (corner) stroke(0, fill)
  path()
  ctx.fill()
  if (frame.bevel && !ringed) {
    ctx.lineWidth = RATIO
    ctx.strokeStyle = frame.bevel
    path(1.5 * RATIO)
    ctx.stroke()
  }
  if (!img) {
    drawPinGlyph(ctx, px, ink)
    return ctx.getImageData(0, 0, px, px)
  }

  const picture = style === 'picture'
  ctx.save()
  path()
  ctx.clip()
  // A diamond's slanted sides would cut the corners off a bigger item.
  const inset = picture ? 0 : r * (ringed ? (shape === 'diamond' ? 0.3 : 0.12) : ICON_INSET)
  const box = (r - inset) * 2
  // Keep aspect ratio: a picture covers the badge, the rest stays inside the box.
  const scale = Math[picture ? 'max' : 'min'](box / img.width, box / img.height)
  const w = img.width * scale
  const h = img.height * scale
  if (picture || ringed) ctx.drawImage(img, (px - w) / 2, (px - h) / 2, w, h)
  // In the same place as a glyph, in the frame's ink for the symbols on it.
  else if (style === 'marker') drawSymbol(ctx, img, (px - box) / 2, (px - box) / 2, box, ink)
  else drawTinted(ctx, img, (px - w) / 2, (px - h) / 2, w, h, ink)
  ctx.restore()
  // Its colour goes around a picture once more, over the picture's own edge.
  if (picture) {
    ctx.lineWidth = 1.6 * RATIO
    ctx.strokeStyle = color
    path()
    ctx.stroke()
  }
  return ctx.getImageData(0, 0, px, px)
}

/** The badges of one game: another's are dropped once it's shown. */
let rendered = new Map<string, Promise<ImageData>>()
let renderedGame = ''

/** Shared rendered badge cache across 2D maps and 3D views. */
export function getBadgeImage(gameId: string, key: string, color: string, iconRef: string, shape?: BadgeShape): Promise<ImageData> {
  if (gameId !== renderedGame) {
    renderedGame = gameId
    rendered = new Map()
  }
  let render = rendered.get(key)
  if (!render) {
    const cache = rendered
    render = renderBadge(gameId, color, iconRef, shape)
    cache.set(key, render)
    render.catch(() => cache.delete(key))
  }
  return render
}

/** Ensures a badge image exists on the map under `key`. */
export async function ensureBadge(map: MapLibreMap, key: string, gameId: string, color: string, iconRef: string, shape?: BadgeShape) {
  if (map.hasImage(key)) return
  const data = await getBadgeImage(gameId, key, color, iconRef, shape)
  // A map that was removed meanwhile has no style, and throws when it's asked for an image.
  if (map.style && !map.hasImage(key)) map.addImage(key, data, { pixelRatio: RATIO })
}

/** What a badge is drawn from. */
export interface Badge {
  color: string
  icon: string
  shape?: BadgeShape
}

/**
 * Calls `draw` once the map has every badge in `badges` (by `badgeKey`): right away when it
 * has them all already, as it mostly does.
 */
export function withBadges(map: MapLibreMap, gameId: string, badges: ReadonlyMap<string, Badge>, draw: () => void) {
  const missing = [...badges].filter(([key]) => !map.hasImage(key))
  if (!missing.length) return draw()
  void Promise.all(missing.map(([key, { color, icon, shape }]) => ensureBadge(map, key, gameId, color, icon, shape))).then(draw)
}

export function badgeKey(color: string, iconRef: string, shape: BadgeShape = 'circle'): string {
  return `badge:${color}:${iconRef}:${shape}`
}
