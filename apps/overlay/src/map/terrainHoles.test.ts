import library from 'maplibre-gl/dist/maplibre-gl.mjs?raw'
import { expect, it } from 'vitest'
import { withHoles } from './terrainHoles'

it('fits the terrain shader of the MapLibre the app ships, and only that', () => {
  const shaders = library.split('void main()').slice(1)
  expect(shaders.length).toBeGreaterThan(20)
  const changed = shaders.filter((s) => withHoles(s) !== s)
  expect(changed).toHaveLength(1)
  expect(changed[0]).toContain('u_fog_ground_blend')
})
