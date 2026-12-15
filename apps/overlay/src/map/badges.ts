// Pin badge images: a colored disc with a white glyph (game icons are white on
// transparent), rendered once per category/icon and registered with MapLibre.

import type { Map as MapLibreMap } from 'maplibre-gl'
import { flagSymbol, iconUrl, inventoryIcon, nativeMapSymbol, type BadgeShape } from '../lib/game'

const SIZE = 44 // logical px; drawn at 2x for crisp HiDPI rendering
const RATIO = 2
const PX = SIZE * RATIO

// Every badge is drawn on the same two canvases, so nothing may wait between the first
// line drawn on them and reading the badge back.
let badgeCtx: CanvasRenderingContext2D | undefined
let tintCtx: CanvasRenderingContext2D | undefined

function scratch(): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = PX
  return canvas.getContext('2d', { willReadFrequently: true })!
}

const imageCache = new Map<string, Promise<HTMLImageElement | null>>()

function loadImage(url: string): Promise<HTMLImageElement | null> {
  let p = imageCache.get(url)
  if (!p) {
    p = new Promise((resolve) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => resolve(img)
      img.onerror = () => {
        imageCache.delete(url)
        resolve(null)
      }
      img.src = url
    })
    imageCache.set(url, p)
  }
  return p
}

/** Glyph color with enough contrast against the badge color. */
export function glyphColor(background: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(background.trim())
  if (!m) return '#ffffff'
  const n = parseInt(m[1], 16)
  const lin = (c: number) => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
  return luminance > 0.45 ? '#1d232a' : '#ffffff'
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

/** Renders a badge. `iconRef` may point to a full-color user image, drawn clipped to the badge. */
export async function renderBadge(gameId: string, color: string, iconRef: string, shape: BadgeShape = 'circle'): Promise<ImageData> {
  const url = iconUrl(gameId, iconRef)
  const img = url ? await loadImage(url) : null
  const px = PX
  const ctx = (badgeCtx ??= scratch())
  ctx.clearRect(0, 0, px, px)
  if (img && (nativeMapSymbol(iconRef) || flagSymbol(iconRef))) {
    ctx.save()
    ctx.drawImage(img, 0, 0, px, px)
    if (flagSymbol(iconRef)) {
      ctx.globalCompositeOperation = 'multiply'
      ctx.fillStyle = color
      ctx.fillRect(0, 0, px, px)
      ctx.globalCompositeOperation = 'destination-in'
      ctx.drawImage(img, 0, 0, px, px)
    }
    ctx.restore()
    return ctx.getImageData(0, 0, px, px)
  }
  // The diamond's points need the room.
  const r = (shape === 'circle' ? px / 2 - 3 * RATIO : px / 2 - 5 * RATIO)

  const inventory = !!img && inventoryIcon(iconRef)
  ctx.shadowColor = 'rgba(0,0,0,0.55)'
  ctx.shadowBlur = 4 * RATIO
  ctx.shadowOffsetY = 1 * RATIO
  ctx.fillStyle = inventory ? '#16202d' : color
  ctx.lineJoin = 'round'
  traceBadge(ctx, px, r, shape)
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.lineWidth = (inventory ? 2.6 : 2) * RATIO
  ctx.strokeStyle = inventory ? color : 'rgba(255,255,255,0.9)'
  ctx.stroke()

  if (img) {
    const user = iconRef.startsWith('user:')
    ctx.save()
    traceBadge(ctx, px, r - 1.5 * RATIO, shape)
    ctx.clip()
    const inset = user ? 0 : r * (inventory ? 0.12 : 0.4)
    const box = (r - inset) * 2
    // Keep aspect ratio inside the box.
    const scale = Math.min(box / img.width, box / img.height)
    const w = img.width * scale
    const h = img.height * scale
    if (user || inventory) ctx.drawImage(img, (px - w) / 2, (px - h) / 2, w, h)
    else drawTinted(ctx, img, (px - w) / 2, (px - h) / 2, w, h, glyphColor(color))
    ctx.restore()
  } else {
    drawPinGlyph(ctx, px, glyphColor(color))
  }
  return ctx.getImageData(0, 0, px, px)
}

/** The badges of one game: another's are dropped, with their icons, once it's shown. */
let rendered = new Map<string, Promise<ImageData>>()
let renderedGame = ''

/** Shared rendered badge cache across 2D maps and 3D views. */
export function getBadgeImage(gameId: string, key: string, color: string, iconRef: string, shape?: BadgeShape): Promise<ImageData> {
  if (gameId !== renderedGame) {
    renderedGame = gameId
    rendered = new Map()
    imageCache.clear()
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
  if (!map.hasImage(key)) map.addImage(key, data, { pixelRatio: RATIO })
}

export function badgeKey(color: string, iconRef: string, shape: BadgeShape = 'circle'): string {
  return `badge:${color}:${iconRef}:${shape}`
}
