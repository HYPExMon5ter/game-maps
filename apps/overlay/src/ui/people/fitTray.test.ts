import { expect, test } from 'vitest'
import { fitTray, shareRoom } from './fitTray'

test('a few friends fit with everything there is to them', () => {
  expect(fitTray(1600, 3, 0, true)).toMatchObject({ size: 'wide', players: 3, list: false })
})

test('with less room the row gets tighter before anyone leaves it', () => {
  expect(fitTray(1050, 3, 0, true)).toMatchObject({ size: 'tight', players: 3, list: false })
  expect(fitTray(950, 3, 0, true)).toMatchObject({ size: 'small', players: 3, list: false })
})

test('those who are too many are in the list', () => {
  const some = fitTray(1500, 15, 0, true)
  expect(some).toMatchObject({ size: 'small', list: true, short: false })
  expect(some.players).toBeGreaterThanOrEqual(4)
  expect(some.players).toBeLessThan(15)
  expect(fitTray(1500, 39, 0, true).players).toBe(some.players)
})

test('several companions share one place', () => {
  expect(fitTray(1300, 10, 3, true).foldCompanions).toBe(true)
  expect(fitTray(1300, 10, 1, true).foldCompanions).toBe(false)
})

test('on a very small map the rest is still one click away', () => {
  const tiny = fitTray(480, 15, 2, true)
  expect(tiny).toMatchObject({ bare: true, list: true, short: true })
  expect(tiny.players).toBeGreaterThanOrEqual(0)
})

test('with some in the list, what the player tracks is whole before one more face is in the row', () => {
  const none = fitTray(1500, 15, 0, true)
  const long = fitTray(1500, 15, 0, true, 160)
  expect(long.you).toBe(160)
  expect(long.players).toBeLessThan(none.players)
  expect(long.players).toBeGreaterThanOrEqual(4)
  // Not if it would leave fewer than a few in the row.
  const tight = fitTray(1000, 15, 0, true, 160)
  expect(tight.you).toBe(0)
  expect(tight.players).toBe(fitTray(1000, 15, 0, true).players)
  // Without anyone in the list, it shares what's left over with the others' names.
  expect(fitTray(1600, 3, 0, true, 160).you).toBe(0)
})

test('what the row has left over goes to the names that need it', () => {
  expect(fitTray(1600, 3, 0, true).spare).toBeGreaterThan(0)
  expect(shareRoom([0, 10, 50], 40)).toEqual([0, 10, 30])
  expect(shareRoom([20, 20], 100)).toEqual([20, 20])
  expect(shareRoom([-5, 30], 0)).toEqual([0, 0])
})
