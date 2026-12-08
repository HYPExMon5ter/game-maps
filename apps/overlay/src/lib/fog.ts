// Fog of war: which parts of a map the player has been near, as a bitmap over the map's
// world rectangle (one bit per cell). Pure data; see `state/fog` for recording and
// saving, `map/MapView` for drawing.

import type { Projection } from './projection'

/** Cells are this many meters wide, or wider for huge maps (see `MAX_SIDE`). */
const CELL_METERS = 8
/** Largest bitmap side in cells (2048² bits = 512 KB). */
const MAX_SIDE = 2048

export interface Fog {
  /** World units per cell. */
  cell: number
  minEast: number
  minNorth: number
  width: number
  height: number
  /** Bit per cell, row-major from (minEast, minNorth). */
  bits: Uint8Array
}

/** As sent to other players, and as older versions saved it (base64 bits). */
export interface SavedFog {
  cell: number
  minEast: number
  minNorth: number
  width: number
  height: number
  bits: string
}

export function emptyFog(p: Projection, unitsPerMeter: number): Fog {
  const spanEast = p.maxEast - p.minEast
  const spanNorth = p.maxNorth - p.minNorth
  const cell = Math.max(CELL_METERS * unitsPerMeter, spanEast / MAX_SIDE, spanNorth / MAX_SIDE)
  const width = Math.ceil(spanEast / cell)
  const height = Math.ceil(spanNorth / cell)
  return { cell, minEast: p.minEast, minNorth: p.minNorth, width, height, bits: new Uint8Array(Math.ceil((width * height) / 8)) }
}

export function isExplored(fog: Fog, col: number, row: number): boolean {
  if (col < 0 || row < 0 || col >= fog.width || row >= fog.height) return false
  const i = row * fog.width + col
  return (fog.bits[i >> 3] & (1 << (i & 7))) !== 0
}

/**
 * Reveals the cells within `radius` world units of (east, north). Returns whether any
 * cell was newly revealed.
 */
export function reveal(fog: Fog, east: number, north: number, radius: number): boolean {
  const cx = (east - fog.minEast) / fog.cell
  const cy = (north - fog.minNorth) / fog.cell
  const r = radius / fog.cell
  let changed = false
  for (let row = Math.max(0, Math.floor(cy - r)); row <= Math.min(fog.height - 1, Math.ceil(cy + r)); row++) {
    for (let col = Math.max(0, Math.floor(cx - r)); col <= Math.min(fog.width - 1, Math.ceil(cx + r)); col++) {
      const dx = col + 0.5 - cx
      const dy = row + 0.5 - cy
      if (dx * dx + dy * dy > r * r) continue
      const i = row * fog.width + col
      const mask = 1 << (i & 7)
      if (!(fog.bits[i >> 3] & mask)) {
        fog.bits[i >> 3] |= mask
        changed = true
      }
    }
  }
  return changed
}

/** Whether the world point (east, north) is in an explored cell. Outside the map counts as unexplored. */
export function exploredAt(fog: Fog, east: number, north: number): boolean {
  return isExplored(fog, Math.floor((east - fog.minEast) / fog.cell), Math.floor((north - fog.minNorth) / fog.cell))
}

/** Fraction of the map revealed, 0..1. */
export function exploredFraction(fog: Fog): number {
  let n = 0
  for (const byte of fog.bits) {
    let b = byte
    while (b) {
      b &= b - 1
      n++
    }
  }
  return n / (fog.width * fog.height)
}

export function saveFog(fog: Fog): SavedFog {
  let binary = ''
  for (let i = 0; i < fog.bits.length; i += 0x8000) binary += String.fromCharCode(...fog.bits.subarray(i, i + 0x8000))
  return { cell: fog.cell, minEast: fog.minEast, minNorth: fog.minNorth, width: fog.width, height: fog.height, bits: btoa(binary) }
}

/** A saved fog as it was saved, whatever map it fits. */
export function savedToFog(saved: SavedFog): Fog {
  const binary = atob(saved.bits)
  const bits = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bits[i] = binary.charCodeAt(i)
  return { cell: saved.cell, minEast: saved.minEast, minNorth: saved.minNorth, width: saved.width, height: saved.height, bits }
}

// A fog's file (see `src-tauri/src/fog.rs`), little-endian throughout: "GMFG", the
// format's version (u32), `cell`, `minEast`, `minNorth` (f64 each), `width`, `height`
// (u32 each), then the bits.
const FILE_MAGIC = 0x4746_4d47
const FILE_VERSION = 1
const FILE_HEADER = 40

export function encodeFog(fog: Fog): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(FILE_HEADER + fog.bits.length))
  const view = new DataView(out.buffer)
  view.setUint32(0, FILE_MAGIC, true)
  view.setUint32(4, FILE_VERSION, true)
  view.setFloat64(8, fog.cell, true)
  view.setFloat64(16, fog.minEast, true)
  view.setFloat64(24, fog.minNorth, true)
  view.setUint32(32, fog.width, true)
  view.setUint32(36, fog.height, true)
  out.set(fog.bits, FILE_HEADER)
  return out
}

/** A fog's file, if it still fits `blank` (the map's extent may change with a map update). */
export function decodeFog(file: Uint8Array | null | undefined, blank: Fog): Fog {
  if (!file || file.length !== FILE_HEADER + blank.bits.length) return blank
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const fits =
    view.getUint32(0, true) === FILE_MAGIC &&
    view.getUint32(4, true) === FILE_VERSION &&
    view.getFloat64(8, true) === blank.cell &&
    view.getFloat64(16, true) === blank.minEast &&
    view.getFloat64(24, true) === blank.minNorth &&
    view.getUint32(32, true) === blank.width &&
    view.getUint32(36, true) === blank.height
  return fits ? { ...blank, bits: file.slice(FILE_HEADER) } : blank
}

/**
 * Two fog files of one world as one: what either has explored. Files that don't fit each
 * other (the map's extent changed between them) can't be joined, and `file` stays as it is.
 */
export function joinFogFiles(file: Uint8Array<ArrayBuffer>, other: Uint8Array): Uint8Array<ArrayBuffer> {
  if (other.length !== file.length || file.length < FILE_HEADER) return file
  for (let i = 0; i < FILE_HEADER; i++) if (file[i] !== other[i]) return file
  const out = file.slice()
  for (let i = FILE_HEADER; i < out.length; i++) out[i] |= other[i]
  return out
}

/** Adds what `other` has explored to `fog`; true if that revealed anything. */
export function mergeFog(fog: Fog, other: Fog): boolean {
  if (other.bits.length !== fog.bits.length) return false
  let changed = false
  for (let i = 0; i < fog.bits.length; i++) {
    const merged = fog.bits[i] | other.bits[i]
    if (merged !== fog.bits[i]) {
      fog.bits[i] = merged
      changed = true
    }
  }
  return changed
}

/** A saved fog, if it still fits `blank` (the map's extent may change with a map update). */
export function loadFog(saved: SavedFog | null | undefined, blank: Fog): Fog {
  if (!saved || saved.cell !== blank.cell || saved.minEast !== blank.minEast || saved.minNorth !== blank.minNorth || saved.width !== blank.width || saved.height !== blank.height) {
    return blank
  }
  const binary = atob(saved.bits)
  if (binary.length !== blank.bits.length) return blank
  const bits = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bits[i] = binary.charCodeAt(i)
  return { ...blank, bits }
}

/**
 * The fog as RGBA pixels, north up (row 0 is the map's north edge): unexplored cells
 * opaque, explored ones clear.
 */
export function fogPixels(fog: Fog, rgb: [number, number, number], target?: Uint8ClampedArray<ArrayBuffer>): Uint8ClampedArray<ArrayBuffer> {
  const { width, height, bits } = fog
  const out = target ?? new Uint8ClampedArray(new ArrayBuffer(width * height * 4))
  const r = rgb[0]
  const g = rgb[1]
  const b = rgb[2]
  for (let row = 0; row < height; row++) {
    const bitRow = row * width
    let o = (height - 1 - row) * width * 4
    for (let col = 0; col < width; col++) {
      const idx = bitRow + col
      out[o] = r
      out[o + 1] = g
      out[o + 2] = b
      out[o + 3] = (bits[idx >> 3] & (1 << (idx & 7))) !== 0 ? 0 : 255
      o += 4
    }
  }
  return out
}
