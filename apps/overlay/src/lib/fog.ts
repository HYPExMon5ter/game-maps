// Fog of war: which parts of a map the player has been near, as a bitmap over the map's
// world rectangle (one bit per cell). Pure data; see `state/fog` for recording and
// saving, `map/MapView` for drawing.

import type { Projection, WorldBounds } from './projection'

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

/**
 * How many cells each bitmap has explored, kept up to date by what changes one (`reveal`,
 * `mergeFog`, `clearFog`): counting half a megabyte of bits again for every step is wasted.
 */
const exploredCounts = new WeakMap<Uint8Array, number>()

function countBits(bits: Uint8Array): number {
  let n = 0
  for (let i = 0; i < bits.length; i++) {
    let b = bits[i]
    if (b === 0) continue
    b -= (b >> 1) & 0x55
    b = (b & 0x33) + ((b >> 2) & 0x33)
    n += (b + (b >> 4)) & 0x0f
  }
  return n
}

/** How many cells have been explored. Counted once per bitmap, then kept. */
export function exploredCount(fog: Fog): number {
  let count = exploredCounts.get(fog.bits)
  if (count === undefined) {
    count = countBits(fog.bits)
    exploredCounts.set(fog.bits, count)
  }
  return count
}

/** A copy that stays as it is while `fog` goes on changing. */
export function copyFog(fog: Fog): Fog {
  const bits = fog.bits.slice()
  exploredCounts.set(bits, exploredCount(fog))
  return { ...fog, bits }
}

/** Forgets everything explored, in place. */
export function clearFog(fog: Fog) {
  fog.bits.fill(0)
  exploredCounts.set(fog.bits, 0)
}

export function isExplored(fog: Fog, col: number, row: number): boolean {
  if (col < 0 || row < 0 || col >= fog.width || row >= fog.height) return false
  const i = row * fog.width + col
  return (fog.bits[i >> 3] & (1 << (i & 7))) !== 0
}

/** The cells a rectangle of the world touches, last ones included, within the fog's grid. */
function cellsOf(fog: Fog, b: WorldBounds) {
  return {
    left: Math.max(0, Math.floor((b.minEast - fog.minEast) / fog.cell)),
    right: Math.min(fog.width - 1, Math.ceil((b.maxEast - fog.minEast) / fog.cell) - 1),
    bottom: Math.max(0, Math.floor((b.minNorth - fog.minNorth) / fog.cell)),
    top: Math.min(fog.height - 1, Math.ceil((b.maxNorth - fog.minNorth) / fog.cell) - 1),
  }
}

/**
 * Reveals the cells within `radius` world units of (east, north), and only those of them in
 * `within` when it's given (the play area the player is in, see `lib/areas`). Returns whether
 * any cell was newly revealed.
 */
export function reveal(fog: Fog, east: number, north: number, radius: number, within?: WorldBounds): boolean {
  const cx = (east - fog.minEast) / fog.cell
  const cy = (north - fog.minNorth) / fog.cell
  const r = radius / fog.cell
  const bounds = within ? cellsOf(fog, within) : { left: 0, right: fog.width - 1, bottom: 0, top: fog.height - 1 }
  const before = exploredCount(fog)
  let revealed = 0
  for (let row = Math.max(bounds.bottom, Math.floor(cy - r)); row <= Math.min(bounds.top, Math.ceil(cy + r)); row++) {
    for (let col = Math.max(bounds.left, Math.floor(cx - r)); col <= Math.min(bounds.right, Math.ceil(cx + r)); col++) {
      const dx = col + 0.5 - cx
      const dy = row + 0.5 - cy
      if (dx * dx + dy * dy > r * r) continue
      const i = row * fog.width + col
      const mask = 1 << (i & 7)
      if (!(fog.bits[i >> 3] & mask)) {
        fog.bits[i >> 3] |= mask
        revealed++
      }
    }
  }
  if (revealed > 0) exploredCounts.set(fog.bits, before + revealed)
  return revealed > 0
}

/** Reveals every cell a rectangle of the world touches, such as a whole building. Whether any was new. */
export function revealArea(fog: Fog, area: WorldBounds): boolean {
  const { left, right, bottom, top } = cellsOf(fog, area)
  const before = exploredCount(fog)
  let revealed = 0
  for (let row = bottom; row <= top; row++) {
    for (let col = left; col <= right; col++) {
      const i = row * fog.width + col
      const mask = 1 << (i & 7)
      if (!(fog.bits[i >> 3] & mask)) {
        fog.bits[i >> 3] |= mask
        revealed++
      }
    }
  }
  if (revealed > 0) exploredCounts.set(fog.bits, before + revealed)
  return revealed > 0
}

/** Whether any cell a rectangle of the world touches is explored. */
export function exploredIn(fog: Fog, area: WorldBounds): boolean {
  const { left, right, bottom, top } = cellsOf(fog, area)
  for (let row = bottom; row <= top; row++) for (let col = left; col <= right; col++) if (isExplored(fog, col, row)) return true
  return false
}

/** Whether the world point (east, north) is in an explored cell. Outside the map counts as unexplored. */
export function exploredAt(fog: Fog, east: number, north: number): boolean {
  return isExplored(fog, Math.floor((east - fog.minEast) / fog.cell), Math.floor((north - fog.minNorth) / fog.cell))
}

/** Fraction of the map revealed, 0..1. */
export function exploredFraction(fog: Fog): number {
  return exploredCount(fog) / (fog.width * fog.height)
}

export function saveFog(fog: Fog): SavedFog {
  let binary = ''
  for (let i = 0; i < fog.bits.length; i += 0x8000) binary += String.fromCharCode(...fog.bits.subarray(i, i + 0x8000))
  return { cell: fog.cell, minEast: fog.minEast, minNorth: fog.minNorth, width: fog.width, height: fog.height, bits: btoa(binary) }
}

/** Base64 as bytes, or null if it isn't base64: it may have come from another player. */
function base64Bytes(text: string): Uint8Array<ArrayBuffer> | null {
  let binary: string
  try {
    binary = atob(text)
  } catch {
    return null
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** A saved fog as it was saved, whatever map it fits. Damaged bits count as nothing explored. */
export function savedToFog(saved: SavedFog): Fog {
  const bits = base64Bytes(saved.bits) ?? new Uint8Array(Math.ceil((saved.width * saved.height) / 8))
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
  const { bits } = fog
  if (other.bits.length !== bits.length) return false
  let changed = false
  for (let i = 0; i < bits.length; i++) {
    const merged = bits[i] | other.bits[i]
    if (merged !== bits[i]) {
      bits[i] = merged
      changed = true
    }
  }
  if (changed) exploredCounts.delete(bits)
  return changed
}

/** A saved fog, if it still fits `blank` (the map's extent may change with a map update). */
export function loadFog(saved: SavedFog | null | undefined, blank: Fog): Fog {
  if (!saved || saved.cell !== blank.cell || saved.minEast !== blank.minEast || saved.minNorth !== blank.minNorth || saved.width !== blank.width || saved.height !== blank.height) {
    return blank
  }
  const bits = base64Bytes(saved.bits)
  return bits && bits.length === blank.bits.length ? { ...blank, bits } : blank
}

/** A block of cells: `right` and `bottom` are one past the last. Row 0 is the south edge. */
export interface CellRect {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * The smallest block holding every cell that differs between two bitmaps of the same grid,
 * or null when none does.
 */
export function changedCells(a: Uint8Array, b: Uint8Array, width: number, height: number): CellRect | null {
  let left = width
  let right = 0
  let top = height
  let bottom = 0
  for (let i = 0; i < a.length; i++) {
    let diff = a[i] ^ b[i]
    for (let cell = i * 8; diff !== 0; diff >>= 1, cell++) {
      if (!(diff & 1)) continue
      const col = cell % width
      const row = (cell - col) / width
      if (row >= height) break // padding after the last cell
      if (col < left) left = col
      if (col >= right) right = col + 1
      if (row < top) top = row
      if (row >= bottom) bottom = row + 1
    }
  }
  return right > left ? { left, top, right, bottom } : null
}
