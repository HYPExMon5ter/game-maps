// Paints the fog's clouds off the UI thread (see `fogCanvas.ts`): it takes a tenth of a
// second, in the middle of a map opening.

import { cloudPixels } from './clouds'

/** `size`: pixels per cloud. */
export interface CloudRequest {
  width: number
  height: number
  size: number
}

self.onmessage = ({ data }: MessageEvent<CloudRequest>) => {
  const pixels = cloudPixels(data.width, data.height, data.size)
  self.postMessage(pixels, { transfer: [pixels.buffer] })
}
