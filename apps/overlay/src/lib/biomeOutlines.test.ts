import { describe, expect, it } from 'vitest'
import { biomeFeatures, type BiomeOutlines } from './biomeOutlines'
import { toLngLat, type Projection } from './projection'

const P: Projection = { east: 'x', north: 'z', up: 'y', minEast: 0, maxEast: 100, minNorth: 0, maxNorth: 100, tileZoom: 3, tileX: 3, tileY: 3 }

const OUTLINES: BiomeOutlines = {
  version: 1,
  cell: 8,
  biomes: {
    '1': { name: 'Springlands', polygons: [[[[0, 0], [50, 0], [50, 50], [0, 50], [0, 0]]]], label: [25, 25] },
    '7': { name: 'Blackmire', polygons: [[[[50, 50], [100, 50], [100, 100], [50, 50]]]], label: [80, 70] },
  },
}

describe('biomeFeatures', () => {
  it('gives each biome its area and its name, in its colour', () => {
    const fc = biomeFeatures(OUTLINES, P, new Map([[1, '#9ccc65']]))
    const areas = fc.features.filter((f) => f.properties.kind === 'area')
    const labels = fc.features.filter((f) => f.properties.kind === 'label')
    expect(areas.map((f) => f.properties.name)).toEqual(['Springlands', 'Blackmire'])
    expect(labels).toHaveLength(2)
    expect(areas[0].properties.color).toBe('#9ccc65')
    // A biome the game gives no colour still shows.
    expect(areas[1].properties.color).toMatch(/^#/)
  })

  it('places outlines and names where the world has them', () => {
    const fc = biomeFeatures(OUTLINES, P, new Map())
    const label = fc.features.find((f) => f.properties.kind === 'label')!
    const at = toLngLat(P, { x: 25, y: 0, z: 25 })
    expect(label.geometry).toEqual({ type: 'Point', coordinates: [at.lng, at.lat] })
    const area = fc.features[0].geometry
    expect(area.type).toBe('MultiPolygon')
    if (area.type === 'MultiPolygon') expect(area.coordinates[0][0]).toHaveLength(5)
  })
})
