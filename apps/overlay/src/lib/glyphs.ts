// Symbols drawn by the app (`builtin:<name>` icons). They ship with the app, so they don't
// depend on what a map pack has, and they're made to read at a glance on a small badge.

import { GLYPH_SHAPES } from './glyphShapes'

const urls = new Map<string, string>()

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">'

/** A symbol as a white image, or null if there's no symbol of that name. */
export function glyphUrl(name: string): string | null {
  if (!Object.hasOwn(GLYPH_SHAPES, name)) return null
  let url = urls.get(name)
  if (!url) {
    url = `data:image/svg+xml,${encodeURIComponent(`${SVG}${GLYPH_SHAPES[name]}</svg>`)}`
    urls.set(name, url)
  }
  return url
}

/** Every symbol's name. */
export const GLYPH_NAMES = Object.keys(GLYPH_SHAPES)
