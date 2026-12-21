import library from 'maplibre-gl/dist/maplibre-gl.mjs?raw'
import { expect, it } from 'vitest'
import { withHoles, withShortSkirts } from './terrainShaders'

const shaders = library.split('void main()').slice(1)

it('fits the terrain shader of the MapLibre the app ships, and only that', () => {
  expect(shaders.length).toBeGreaterThan(20)
  const changed = shaders.filter((s) => withHoles(s) !== s)
  expect(changed).toHaveLength(1)
  expect(changed[0]).toContain('u_fog_ground_blend')
})

it('shortens the strips at the edges of its terrain, as drawn and as measured', () => {
  const changed = shaders.filter((s) => withShortSkirts(s) !== s)
  expect(changed).toHaveLength(2)
  for (const s of changed) expect(withShortSkirts(s)).toContain('? 0.03*u_ele_delta : 0.0')
})
