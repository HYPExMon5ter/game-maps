import { describe, expect, it } from 'vitest'
import { depthMeters, depthText } from './depth'
import type { Projection } from './projection'

const projection = { east: 'x', north: 'z', up: 'y' } as Projection
const sea = { seaLevel: 0, unitsPerMeter: 1 }

describe('depth', () => {
  it('is how far under the sea level a position is', () => {
    expect(depthMeters(sea, projection, { x: 5, y: -120.4, z: 9 })).toBeCloseTo(120.4)
    expect(depthMeters({ seaLevel: 50, unitsPerMeter: 100 }, projection, { x: 0, y: -150, z: 0 })).toBeCloseTo(2)
  })

  it('is nothing at the surface, above it, or in a game with no sea level', () => {
    expect(depthMeters(sea, projection, { x: 0, y: -0.4, z: 0 })).toBeNull()
    expect(depthMeters(sea, projection, { x: 0, y: 12, z: 0 })).toBeNull()
    expect(depthMeters({ unitsPerMeter: 1 }, projection, { x: 0, y: -80, z: 0 })).toBeNull()
  })

  it('reads in the player’s units', () => {
    expect(depthText(sea, projection, { x: 0, y: -120.4, z: 0 }, 'metric')).toBe('120 m deep')
    expect(depthText(sea, projection, { x: 0, y: -100, z: 0 }, 'imperial')).toBe('328 ft deep')
    expect(depthText(sea, projection, null, 'metric')).toBeNull()
    expect(depthText(null, projection, { x: 0, y: -5, z: 0 }, 'metric')).toBeNull()
  })
})
