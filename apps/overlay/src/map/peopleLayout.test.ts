import { expect, test } from 'vitest'
import { layoutPeople, type Area, type PersonPoint } from './peopleLayout'

const area: Area = { width: 1000, height: 600, scale: 1, tabs: [], keepClear: [], nameWidth: (name) => name.length * 8 }
const at = (id: string, x: number, y: number, apart = false): PersonPoint => ({ id, x, y, name: id, apart })
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

test('a few people in one spot stand side by side', () => {
  const pieces = layoutPeople([at('you', 500, 300, true), at('Maya', 500, 300), at('Jonas', 505, 300)], area, [])
  expect(pieces.map((p) => p.key)).toEqual(['you', 'Maya', 'Jonas'])
  for (const a of pieces) for (const b of pieces) if (a !== b) expect(near(a, b)).toBeGreaterThan(37)
})

test('from five on they share one ring, without the player', () => {
  const crowd = ['a', 'b', 'c', 'd', 'e'].map((id, i) => at(id, 500 + i * 4, 300))
  const pieces = layoutPeople([at('you', 500, 300, true), ...crowd], area, [])
  expect(pieces).toHaveLength(2)
  expect(pieces[1].ids.sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
  expect(pieces[1].name).toMatch(/\+4$/)
})

test('a ring holds together a little longer, under the same key', () => {
  const crowd = (reach: number) => ['a', 'b', 'c', 'd', 'e'].map((id, i) => at(id, 500 + (i === 0 ? 0 : reach * Math.cos(i)), 300 + (i === 0 ? 0 : reach * Math.sin(i))))
  expect(layoutPeople(crowd(32), area, [])).toHaveLength(5)
  const before = layoutPeople(crowd(20), area, [])
  const after = layoutPeople(crowd(32), area, before)
  expect(after).toHaveLength(1)
  expect(after[0].key).toBe(before[0].key)
})

test('who is out of sight is on the frame, on their side', () => {
  const [east, north] = layoutPeople([at('east', 4000, 300), at('north', 500, -900)], area, [])
  expect(east).toMatchObject({ x: 973, y: 300, nameSide: 'left' })
  expect(east.turn).toBeCloseTo(90, 0)
  expect(north).toMatchObject({ y: 27, nameSide: 'below' })
  expect(north.turn).toBeCloseTo(0, 0)
})

test('they stand before what reaches into the map', () => {
  const title = { left: 300, right: 700, top: 0, bottom: 50, side: 'top' as const }
  const [north] = layoutPeople([at('north', 500, -900)], { ...area, tabs: [title] }, [])
  expect(north.y).toBe(71)
})

test('many out of sight share a few pieces', () => {
  const people = Array.from({ length: 40 }, (_, i) => at(`p${i}`, 500 + 3000 * Math.cos(i), 300 + 3000 * Math.sin(i)))
  const pieces = layoutPeople(people, area, [])
  expect(pieces.length).toBeLessThanOrEqual(10)
  expect(pieces.reduce((sum, p) => sum + p.ids.length, 0)).toBe(40)
  for (const p of pieces) expect(p.name).toBe('')
})

test('a name goes where nobody stands', () => {
  const [a, b] = layoutPeople([at('Maya', 500, 300), at('Jonas', 500, 340)], area, [])
  expect(a.nameSide).toBe('above')
  expect(b.nameSide).toBe('below')
})
