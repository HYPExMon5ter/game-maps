import { describe, expect, it } from 'vitest'
import { apart, areaAt, areaMiddle, areaNear, areaOf, areaOfBox, areaShown, areasInside, areaTrail, fittedArea, followsIntoArea, hasInteriors, interiors, linkedArea, onFloorPlan, regionOf, regions } from './areas'
import type { MapArea, Pin } from './game'

const p = { east: 'x', north: 'z' } as const
const at = (x: number, z: number) => ({ x, y: 0, z })

// Two regions side by side, and the floor plans of two buildings of the first one below them.
const lake: MapArea = { name: 'Mystery Lake', minEast: 0, maxEast: 1000, minNorth: 0, maxNorth: 1000 }
const railroad: MapArea = { name: 'Broken Railroad', minEast: 1200, maxEast: 2000, minNorth: 0, maxNorth: 800 }
const office: MapArea = { name: 'Camp Office', parent: 'Mystery Lake', minEast: 0, maxEast: 40, minNorth: -200, maxNorth: -160 }
const dam: MapArea = { name: 'Carter Hydro Dam', parent: 'Mystery Lake', minEast: 100, maxEast: 300, minNorth: -300, maxNorth: -160 }
const areas = [lake, railroad, office, dam]

const pin = (id: string, x: number, z: number, link?: string): Pin => ({ id, category: 'door', name: id, position: at(x, z), ...(link && { link }) })

describe('areaAt', () => {
  it('finds the area a spot is in, and none between them', () => {
    expect(areaAt(areas, p, at(500, 500))).toBe(lake)
    expect(areaAt(areas, p, at(20, -180))).toBe(office)
    expect(areaAt(areas, p, at(1100, 500))).toBeUndefined()
    expect(areaAt(undefined, p, at(0, 0))).toBeUndefined()
  })

  it('takes a building drawn inside its region as the building', () => {
    const inside = { ...office, minNorth: 400, maxNorth: 440 }
    expect(areaAt([lake, inside], p, at(20, 420))).toBe(inside)
  })

  it('takes the first of those of one size', () => {
    const [first, second] = [{ ...office, name: 'First' }, { ...office, name: 'Second' }]
    expect(areaAt([lake, first, second], p, at(20, -180))).toBe(first)
    expect(areaAt([lake, second, first], p, at(20, -180))).toBe(second)
  })
})

describe('areaOf', () => {
  // Winding River's dam is in a corner that the outlines give to the Ravine.
  const ravine: MapArea = { ...lake, name: 'Ravine', scene: 'RavineTransitionZone' }
  const river: MapArea = { ...railroad, name: 'Winding River', scene: 'DamRiverTransitionZoneB' }
  const dam = at(900, 500)

  it('is the one the game has the player in, wherever the outlines put them', () => {
    expect(areaOf([ravine, river], p, { position: dam, scene: 'DamRiverTransitionZoneB' })).toBe(river)
  })

  it('goes by the outlines without a scene, or with one the map has no area for', () => {
    expect(areaOf([ravine, river], p, { position: dam })).toBe(ravine)
    expect(areaOf([ravine, river], p, { position: dam, scene: null })).toBe(ravine)
    expect(areaOf([ravine, river], p, { position: dam, scene: 'MainMenu' })).toBe(ravine)
    expect(areaOf([lake, railroad], p, { position: dam, scene: 'LakeRegion' })).toBe(lake)
    expect(areaOf(undefined, p, { position: dam, scene: 'LakeRegion' })).toBeUndefined()
  })

  it('names the view after the player while they are in its middle', () => {
    const player = { position: dam, scene: 'DamRiverTransitionZoneB' }
    expect(areaShown([ravine, river], p, at(910, 510), player, 50)).toBe(river)
    expect(areaShown([ravine, river], p, at(700, 500), player, 50)).toBe(ravine)
    expect(areaShown([ravine, river], p, at(910, 510), null, 50)).toBe(ravine)
    expect(areaShown([ravine, river], p, at(1150, 500), { position: at(1150, 500) }, 50)).toBe(river) // the nearest
  })
})

describe('onFloorPlan', () => {
  it('tells floor plans from the land and the empty sea between them', () => {
    const inside = onFloorPlan(areas, p)
    expect(inside(at(20, -180))).toBe(true)
    expect(inside(at(200, -200))).toBe(true)
    expect(inside(at(70, -180))).toBe(false) // between the two
    expect(inside(at(500, 500))).toBe(false)
  })

  it('is nowhere on a map without any', () => {
    expect(onFloorPlan([lake, railroad], p)(at(500, 500))).toBe(false)
    expect(onFloorPlan(undefined, p)(at(20, -180))).toBe(false)
  })
})

describe('areaOfBox', () => {
  it('finds the area a box is in by its middle', () => {
    expect(areaOfBox(areas, p, [110, -5, -290], [290, 20, -170])).toBe(dam)
    expect(areaOfBox(areas, p, [1100, 0, 400], [1150, 10, 500])).toBeUndefined()
  })
})

describe('areaNear', () => {
  it('takes the area whose edge is nearest outside all of them', () => {
    expect(areaNear(areas, p, at(1150, 500))).toBe(railroad)
    expect(areaNear(areas, p, at(1050, 500))).toBe(lake)
    // Nearer the dam's edge than the middle of the lake, which is far.
    expect(areaNear(areas, p, at(200, -100))).toBe(dam)
  })
})

describe('regions and what is inside them', () => {
  it('lists regions in the map order, and their buildings by name', () => {
    expect(regions(areas)).toEqual([lake, railroad])
    expect(areasInside(areas, lake)).toEqual([office, dam])
    expect(areasInside(areas, railroad)).toEqual([])
    expect(interiors(areas)).toEqual([office, dam])
    expect(hasInteriors(areas)).toBe(true)
    expect(hasInteriors([lake, railroad])).toBe(false)
  })

  it('makes a breadcrumb from the region down', () => {
    expect(areaTrail(areas, office)).toEqual([lake, office])
    expect(areaTrail(areas, lake)).toEqual([lake])
    expect(areaTrail(areas, undefined)).toEqual([])
    expect(regionOf(areas, dam)).toBe(lake)
  })

  it('takes an area whose parent is missing, or loops, as a region', () => {
    const lost = { ...office, parent: 'Nowhere' }
    expect(regions([lake, lost])).toEqual([lake, lost])
    const a: MapArea = { ...office, name: 'A', parent: 'B' }
    const b: MapArea = { ...dam, name: 'B', parent: 'A' }
    expect(areaTrail([a, b], a)).toEqual([b, a])
  })
})

describe('apart', () => {
  it('tells spots in different areas apart, and a spot outside them from neither', () => {
    expect(apart(areas, p, at(10, 10), at(900, 900))).toBe(false)
    expect(apart(areas, p, at(10, 10), at(20, -180))).toBe(true)
    expect(apart(areas, p, at(10, 10), at(1100, 10))).toBe(false)
    expect(apart(undefined, p, at(10, 10), at(1500, 10))).toBe(false)
  })
})

describe('linkedArea', () => {
  it('names the area a door leads into, or nothing when it stays in the same one', () => {
    const door = pin('door', 30, 30, 'inside')
    const inside = pin('inside', 20, -195, 'door')
    expect(linkedArea(areas, p, door, inside)).toBe(office)
    expect(linkedArea(areas, p, inside, door)).toBe(lake)
    expect(linkedArea(areas, p, door, pin('rope', 60, 60))).toBeUndefined()
    expect(linkedArea(undefined, p, door, inside)).toBeUndefined()
  })
})

describe('followsIntoArea', () => {
  it('goes along when following, or when the map showed where the player was', () => {
    expect(followsIntoArea(true, railroad, lake, office)).toBe(true)
    expect(followsIntoArea(false, lake, lake, office)).toBe(true)
    expect(followsIntoArea(false, office, office, lake)).toBe(true)
  })

  it('stays where the player looks at another area on purpose, or already shows where they arrived', () => {
    expect(followsIntoArea(false, railroad, lake, office)).toBe(false)
    expect(followsIntoArea(false, lake, office, lake)).toBe(false)
    expect(followsIntoArea(true, office, lake, office)).toBe(false)
    expect(followsIntoArea(false, lake, undefined, office)).toBe(false)
  })
})

// Two regions of one island whose rectangles overlap, split along a diagonal, and a building.
const west: MapArea = { name: 'West', minEast: 0, maxEast: 100, minNorth: 0, maxNorth: 100, outline: [[0, 0], [100, 0], [0, 100]] }
const east: MapArea = { name: 'East', minEast: 0, maxEast: 200, minNorth: 0, maxNorth: 100, outline: [[100, 0], [200, 0], [200, 100], [0, 100]] }
const hut: MapArea = { name: 'Hut', parent: 'West', minEast: 0, maxEast: 10, minNorth: -50, maxNorth: -40 }
const island = [west, east, hut]

describe('an island of regions', () => {
  it('finds the region whose outline has a spot, not just its rectangle', () => {
    expect(areaAt(island, p, at(10, 10))).toBe(west)
    expect(areaAt(island, p, at(90, 90))).toBe(east)
    expect(areaAt(island, p, at(5, -45))).toBe(hut)
    expect(areaAt(island, p, at(300, 50))).toBeUndefined()
  })

  it('takes the region whose outline is nearest outside all of them', () => {
    expect(areaNear(island, p, at(-10, 20))).toBe(west)
    expect(areaNear(island, p, at(150, 120))).toBe(east)
  })

  it('fits the whole island for a region, and a building on its own', () => {
    expect(fittedArea(island, west)).toEqual({ minEast: 0, maxEast: 200, minNorth: 0, maxNorth: 100 })
    expect(fittedArea(island, hut)).toBe(hut)
    expect(fittedArea(areas, lake)).toBe(lake)
    expect(fittedArea(island, undefined)).toBeUndefined()
  })

  it('names a region in the middle of its outline', () => {
    const [x, z] = areaMiddle(west)
    expect(x).toBeCloseTo(100 / 3)
    expect(z).toBeCloseTo(100 / 3)
    expect(areaMiddle(lake)).toEqual([500, 500])
  })
})
