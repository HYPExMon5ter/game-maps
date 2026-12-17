import { expect, test } from 'vitest'
import { fitTray } from './fitTray'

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
