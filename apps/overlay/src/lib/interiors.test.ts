import { describe, expect, it } from 'vitest'
import type { MapArea, Pin } from './game'
import { doorOutside, doorsInto, interiorOf, nearestDoor, sceneOf, tally } from './interiors'

const p = { east: 'x', north: 'z' } as const
const at = (x: number, z: number) => ({ x, y: 0, z })
const pin = (id: string, x: number, z: number, more: Partial<Pin> = {}): Pin => ({ id, category: id.split(':')[0], name: id.split(':')[2] ?? id, position: at(x, z), ...more })

// A region, and the floor plan of one of its buildings laid out below it.
const lake: MapArea = { name: 'Mystery Lake', minEast: 0, maxEast: 1000, minNorth: 0, maxNorth: 1000 }
const office: MapArea = { name: 'Camp Office', parent: 'Mystery Lake', minEast: 0, maxEast: 40, minNorth: -200, maxNorth: -160 }
const areas = [lake, office]

const door = pin('building:LakeRegion:camp-office@500,500', 500, 500, { name: 'Camp Office', link: 'exit:CampOffice:exit-to-mystery-lake@2,0' })
const exit = pin('exit:CampOffice:exit-to-mystery-lake@2,0', 20, -199, { link: door.id })
const hatchet = pin('gear:CampOffice:hatchet@1,1', 10, -180)
const knife = pin('gear:CampOffice:knife@2,2', 12, -182)
// Inside the plan's rectangle but of another scene: a pin of the region that happens to be there.
const stray = pin('gear:LakeRegion:rope@3,3', 30, -170)
const outside = pin('gear:LakeRegion:hatchet@600,600', 600, 600)
const pins = [door, exit, hatchet, knife, stray, outside]

describe('sceneOf', () => {
  it("reads the scene a game pin's id names", () => {
    expect(sceneOf('exit:CampOffice:exit-to-mystery-lake@2,0')).toBe('CampOffice')
    expect(sceneOf('custom-123')).toBeNull()
    expect(sceneOf('a::b')).toBeNull()
  })
})

describe('interiorOf', () => {
  it('finds the plan and its pins through the link and the scene in the ids', () => {
    const inside = interiorOf(door, pins, areas, p)
    expect(inside?.area).toBe(office)
    expect(inside?.pins.map((x) => x.id)).toEqual([hatchet.id, knife.id])
  })

  it('still finds them when the plan is laid out somewhere else', () => {
    const moved = { ...office, minEast: 2000, maxEast: 2040 }
    const shift = (x: Pin): Pin => ({ ...x, position: at(x.position.x + 2000, x.position.z) })
    const inside = interiorOf(door, [door, shift(exit), shift(hatchet), shift(knife), outside], [lake, moved], p)
    expect(inside?.area).toBe(moved)
    expect(inside?.pins).toHaveLength(2)
  })

  it('goes by what lies on the plan when the ids name no scene', () => {
    const plain = (x: Pin, id: string): Pin => ({ ...x, id })
    const d = { ...door, link: 'e' }
    const inside = interiorOf(d, [d, plain(exit, 'e'), plain(hatchet, 'h'), plain(outside, 'o')], areas, p)
    expect(inside?.pins.map((x) => x.id)).toEqual(['h'])
  })

  it('finds a plan by name in its region for a place without a link', () => {
    const landmark = pin('landmark:LakeRegion:camp-office@510,510', 510, 510, { name: 'Camp Office' })
    const inside = interiorOf(landmark, pins, areas, p)
    expect(inside?.area).toBe(office)
    // On the plan: what's there, the ways out left out.
    expect(inside?.pins.map((x) => x.id)).toEqual([hatchet.id, knife.id, stray.id])
  })

  it('has none for a link to another region, an exit, or without areas', () => {
    const railroad: MapArea = { name: 'Broken Railroad', minEast: 1200, maxEast: 2000, minNorth: 0, maxNorth: 800 }
    const across = pin('road:LakeRegion:to-railroad@990,500', 990, 500, { link: 'road:RailroadRegion:to-lake@1210,500' })
    const there = pin('road:RailroadRegion:to-lake@1210,500', 1210, 500)
    expect(interiorOf(across, [across, there], [lake, railroad], p)).toBeNull()
    expect(interiorOf(exit, pins, areas, p)).toBeNull()
    expect(interiorOf(door, pins, undefined, p)).toBeNull()
    expect(interiorOf(outside, pins, areas, p)).toBeNull()
  })
})

describe('doorOutside', () => {
  // A second house with the same floor plan, and a cave between two places apart from the land.
  const twin = pin('building:LakeRegion:camp-office@900,900', 900, 900, { name: 'Camp Office', link: exit.id })
  const tunnel = pin('exit:LakeCave:to-camp-office@3,3', -500, -500, { link: exit.id })
  const all = [...pins, twin, tunnel]

  it('finds the door on the land into a place', () => {
    expect(doorOutside('CampOffice', pins, new Set(), null, p)).toBe(door)
  })

  it('takes the door nearest where the player last was outside', () => {
    expect(doorOutside('CampOffice', all, new Set(['LakeCave']), at(850, 850), p)).toBe(twin)
    expect(doorOutside('CampOffice', all, new Set(['LakeCave']), at(400, 400), p)).toBe(door)
  })

  it('leaves out ways in from other places apart from the land, and has none for a place without', () => {
    expect(doorOutside('CampOffice', [exit, tunnel], new Set(['LakeCave']), null, p)).toBeUndefined()
    expect(doorOutside('Nowhere', pins, new Set(), null, p)).toBeUndefined()
  })
})

describe('doorsInto', () => {
  it('finds the doors on the land whose way in lies on the plan', () => {
    const twin = pin('building:LakeRegion:camp-office@900,900', 900, 900, { name: 'Camp Office', link: exit.id })
    expect(doorsInto(office, [...pins, twin], areas, p)).toEqual([door, twin])
  })

  it('leaves out ways in from another plan', () => {
    const cellar: MapArea = { name: 'Cellar', parent: 'Mystery Lake', minEast: 100, maxEast: 140, minNorth: -200, maxNorth: -160 }
    const stairs = pin('exit:Cellar:to-camp-office@120,-180', 120, -180, { link: exit.id })
    expect(doorsInto(office, [...pins, stairs], [...areas, cellar], p)).toEqual([door])
  })
})

describe('nearestDoor', () => {
  const twin = pin('building:LakeRegion:camp-office@900,900', 900, 900)
  it('takes the door nearest a spot, or the first without one', () => {
    expect(nearestDoor([door, twin], at(850, 850), p)).toBe(twin)
    expect(nearestDoor([door, twin], null, p)).toBe(door)
    expect(nearestDoor([], at(0, 0), p)).toBeUndefined()
  })
})

describe('tally', () => {
  it('counts each name once, the most first', () => {
    const rows = tally([hatchet, knife, { ...hatchet, id: 'h2' }], (x) => x.name)
    expect(rows.map((r) => [r.name, r.count])).toEqual([
      ['hatchet@1,1', 2],
      ['knife@2,2', 1],
    ])
  })
})
