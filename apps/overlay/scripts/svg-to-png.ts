// Draws SVG files as square PNGs, for the map tools (tools/mapgen/markers.py), which have no SVG
// renderer of their own.
//
//   bun scripts/svg-to-png.ts <size> <in.svg> <out.png> [<in.svg> <out.png> …]

import sharp from 'sharp'

const [size, ...files] = process.argv.slice(2)
const side = Number(size)
if (!Number.isInteger(side) || side < 1 || files.length === 0 || files.length % 2) {
  console.error('usage: bun scripts/svg-to-png.ts <size> <in.svg> <out.png> [<in.svg> <out.png> …]')
  process.exit(2)
}
for (let i = 0; i < files.length; i += 2) {
  // Drawn large and made smaller, for smooth edges at any size.
  await sharp(files[i], { density: 288 }).resize(side, side, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toFile(files[i + 1])
}
