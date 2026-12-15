import { Vector3, type PerspectiveCamera } from 'three'
import { usablePadding, type Insets } from '../lib/layout'

/** Aim between the UI panels. The projection and the picking ray must agree. */
export function caveViewport(camera: PerspectiveCamera, width: number, height: number, insets: Insets) {
  const p = usablePadding(insets, width, height)
  camera.setViewOffset(width, height, (p.right - p.left) / 2, (p.bottom - p.top) / 2, width, height)
  const focal = height / (2 * Math.tan((camera.getEffectiveFOV() * Math.PI) / 360))
  return { x: (width - p.left - p.right) / (2 * focal), y: (height - p.top - p.bottom) / (2 * focal) }
}

/** Project the eight corners in the viewing direction. A single bounding
 * sphere cuts off long caves on narrow displays and wastes space on wide ones. */
export function frameDistance(a: Vector3, b: Vector3, tilt: number, azimuth: number, view: { x: number; y: number }): number {
  const half = a.clone().sub(b).multiplyScalar(0.5)
  const right = new Vector3(Math.cos(azimuth), 0, -Math.sin(azimuth))
  const back = new Vector3(Math.sin(tilt) * Math.sin(azimuth), Math.cos(tilt), Math.sin(tilt) * Math.cos(azimuth))
  const up = new Vector3().crossVectors(back, right)
  let distance = 40
  const corner = new Vector3()
  for (const x of [-half.x, half.x]) for (const y of [-half.y, half.y]) for (const z of [-half.z, half.z]) {
    corner.set(x, y, z)
    const reach = Math.max(Math.abs(corner.dot(right)) / view.x, Math.abs(corner.dot(up)) / view.y)
    distance = Math.max(distance, corner.dot(back) + reach * 1.06)
  }
  return distance
}
