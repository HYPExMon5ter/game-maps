import { describe, expect, it } from 'vitest'
import { PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three'
import { usablePadding } from '../lib/layout'
import { caveViewport, frameDistance } from './caveFraming'

describe('cave camera', () => {
  const insets = { left: 318, top: 83, right: 24, bottom: 78 }
  for (const [width, height] of [[420, 360], [800, 1280], [1280, 760], [3440, 1440]]) {
    it(`fits every corner and picks through the visible center at ${width} × ${height}`, () => {
      const camera = new PerspectiveCamera(45, 1, 0.5, 12000)
      const view = caveViewport(camera, width, height, insets)
      const p = usablePadding(insets, width, height)
      for (const tilt of [0.01, 0.75, 1.35]) for (const angle of [0, 1.1, Math.PI / 2, -2.3]) {
        const a = new Vector3(-180, -36, -84)
        const b = new Vector3(180, 36, 84)
        const d = frameDistance(a, b, tilt, angle, view)
        camera.position.setFromSphericalCoords(d, tilt, angle)
        camera.lookAt(0, 0, 0)
        camera.updateMatrixWorld()
        for (const x of [a.x, b.x]) for (const y of [a.y, b.y]) for (const z of [a.z, b.z]) {
          const ndc = new Vector3(x, y, z).project(camera)
          const px = (1 + ndc.x) * width / 2
          const py = (1 - ndc.y) * height / 2
          expect(px).toBeGreaterThan(p.left)
          expect(px).toBeLessThan(width - p.right)
          expect(py).toBeGreaterThan(p.top)
          expect(py).toBeLessThan(height - p.bottom)
        }
        const ray = new Raycaster()
        ray.setFromCamera(new Vector2((p.left - p.right) / width, (p.bottom - p.top) / height), camera)
        expect(ray.ray.distanceToPoint(new Vector3())).toBeLessThan(1e-6)
      }
    })
  }
})
