import { afterAll, describe, expect, it } from 'vitest'
import { selectLanguage } from '../../i18n'
import { formatAmount, formatList, formatMinutes, formatNumber, formatStat, formatValue, formatWeight, isFlag, listParts } from './format'
import { makeGuide } from './guide'

const guide = makeGuide('g', { version: 1 }, { STAT: 'Fixture text' })

afterAll(() => selectLanguage('en', null))

describe('in English', () => {
  it('writes values in their units, ranges and decimals', async () => {
    await selectLanguage('en', null)
    expect(formatNumber(1234.567)).toBe('1,234.57')
    expect(formatValue(2.5, 'C')).toBe('2.5 °C')
    expect(formatValue(0.25, '%/day')).toBe('0.25% a day')
    expect(formatValue(30, 'hp')).toBe('30')
    expect(formatValue([24, 48], 'h')).toBe('24–48 h')
    expect(formatValue([3, 3], 'x')).toBe('×3')
    expect(formatWeight([2.5, 4])).toBe('2.5–4 kg')
  })

  it('writes stats with no value as a yes, and text stats as their text', async () => {
    await selectLanguage('en', null)
    expect(isFlag({ label: 'x' })).toBe(true)
    expect(formatStat(guide, { label: 'x' })).toBe('Yes')
    expect(formatStat(guide, { label: 'x', value: 'STAT' })).toBe('Fixture text')
    expect(formatStat(guide, { label: 'x', value: 1, unit: 'cal' })).toBe('1 cal')
  })

  it('writes amounts, times and lists', async () => {
    await selectLanguage('en', null)
    expect(formatAmount({ item: 'a' })).toBe('×1')
    expect(formatAmount({ item: 'a', count: 2 })).toBe('×2')
    expect(formatAmount({ item: 'a', kg: 0.1 })).toBe('0.1 kg')
    expect(formatAmount({ item: 'a', liters: 0.25 })).toBe('0.25 L')
    expect(formatMinutes(12.5)).toBe('12.5 min')
    expect(formatMinutes(60)).toBe('1 h')
    expect(formatMinutes(90)).toBe('1 h 30 min')
    expect(formatList(['A', 'B', 'C'], 'or')).toBe('A, B, or C')
    expect(listParts(2, 'or')).toEqual([0, ' or ', 1])
  })
})

describe('in Russian', () => {
  it('writes numbers, units and lists as Russian does', async () => {
    await selectLanguage('ru', null)
    expect(formatNumber(2.5)).toBe('2,5')
    expect(formatValue(2.5, 'kg')).toMatch(/^2,5 кг$/)
    expect(formatList(['А', 'Б'], 'or')).toBe('А или Б')
    expect(formatStat(guide, { label: 'x' })).not.toBe('Yes')
  })
})
