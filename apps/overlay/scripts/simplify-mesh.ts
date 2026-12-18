// Simplifies a coloured mesh with meshoptimizer, for map generators written in Python (the
// Python packages that do this can't be installed here). Run by `tools/mapgen/sotf_underground.py`:
//
//   bun scripts/simplify-mesh.ts <in.bin> <out.bin> <error in metres> [weight of the marks]
//
// Both files (little-endian): u32 vertex count, u32 index count, then f32 x, y, z of each
// vertex, u8 r, g, b of each (padded to 4 bytes), and u32 indices, three a triangle. The input
// may end with a u8 mark of each vertex (0 or 1). The output keeps only the vertices still used.
//
// Colour counts as much as shape: a surface may move by `error`, and its colour change by about
// a tenth of its range for the same cost. Pieces smaller than `error` are dropped. A vertex's
// mark is an attribute like its colour, as much as a move of a metre times its weight: marked
// and unmarked vertices are only merged where little else moves (`sotf_underground.py` marks
// what players see, so the line between it and the rock no one sees stays where it is).

import { readFileSync, writeFileSync } from 'node:fs'
import { MeshoptSimplifier } from 'meshoptimizer/simplifier'

/** How much a colour change (0..1 a channel) weighs against a move of one metre. */
const COLOR_WEIGHT = 0.1

const [input, output, error, markWeight = '0'] = process.argv.slice(2)
if (!input || !output || !error) throw new Error('usage: bun scripts/simplify-mesh.ts <in.bin> <out.bin> <error> [mark weight]')

await MeshoptSimplifier.ready

const file = readFileSync(input)
const source = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer
const [vertexCount, indexCount] = new Uint32Array(source, 0, 2)
const positions = new Float32Array(source, 8, vertexCount * 3)
const colorBytes = Math.ceil((vertexCount * 3) / 4) * 4
const colors = new Uint8Array(source, 8 + vertexCount * 12, vertexCount * 3)
const indicesAt = 8 + vertexCount * 12 + colorBytes
const indices = new Uint32Array(source, indicesAt, indexCount)
const marksAt = indicesAt + indexCount * 4
const marks = file.byteLength > marksAt ? new Uint8Array(source, marksAt, vertexCount) : null

const stride = marks ? 4 : 3
const attributes = new Float32Array(vertexCount * stride)
for (let v = 0; v < vertexCount; v++) {
  for (let c = 0; c < 3; c++) attributes[v * stride + c] = colors[v * 3 + c] / 255
  if (marks) attributes[v * stride + 3] = marks[v]
}
const weights = [COLOR_WEIGHT, COLOR_WEIGHT, COLOR_WEIGHT]
if (marks) weights.push(Number(markWeight))
const [simplified] = MeshoptSimplifier.simplifyWithAttributes(
  indices,
  positions,
  3,
  attributes,
  stride,
  weights,
  null,
  0,
  Number(error),
  ['ErrorAbsolute', 'Prune'],
)

// Only the vertices left, in the order they're first used.
const remap = new Int32Array(vertexCount).fill(-1)
let kept = 0
const outIndices = new Uint32Array(simplified.length)
for (let i = 0; i < simplified.length; i++) {
  const v = simplified[i]
  if (remap[v] < 0) remap[v] = kept++
  outIndices[i] = remap[v]
}
const outColorBytes = Math.ceil((kept * 3) / 4) * 4
const out = new ArrayBuffer(8 + kept * 12 + outColorBytes + outIndices.byteLength)
new Uint32Array(out, 0, 2).set([kept, outIndices.length])
const outPositions = new Float32Array(out, 8, kept * 3)
const outColors = new Uint8Array(out, 8 + kept * 12, kept * 3)
for (let v = 0; v < vertexCount; v++) {
  const to = remap[v]
  if (to < 0) continue
  outPositions.set(positions.subarray(v * 3, v * 3 + 3), to * 3)
  outColors.set(colors.subarray(v * 3, v * 3 + 3), to * 3)
}
new Uint32Array(out, 8 + kept * 12 + outColorBytes, outIndices.length).set(outIndices)
writeFileSync(output, new Uint8Array(out))
