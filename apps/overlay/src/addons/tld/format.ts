// How the guide's numbers read: values with their units, ranges, amounts, times and lists, in
// the language shown.

import { activeLocale, t } from '../../i18n'
import type { Amount, Guide, GuideStat, Weight } from './guide'
import { duration } from './guide'

const numbers = new Map<string, Intl.NumberFormat>()

/** A number as the language writes it, with at most two decimals. */
export function formatNumber(n: number): string {
  const locale = activeLocale()
  let format = numbers.get(locale)
  if (!format) numbers.set(locale, (format = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })))
  return format.format(n)
}

/** A value in a unit of the guide's (`kg`, `cal`, `%/day`, `C`...). */
function withUnit(value: string, unit: string | undefined): string {
  switch (unit) {
    case 'kg':
      return t('{{value}} kg', { value })
    case 'cal':
      return t('{{value}} cal', { value })
    case 'cal/kg':
      return t('{{value}} cal/kg', { value })
    case '%':
      return t('{{value}}%', { value })
    case '%/day':
      return t('{{value}}% a day', { value })
    case '%/h':
      return t('{{value}}% an hour', { value })
    case 'C':
      return t('{{value}} °C', { value })
    case 'min':
      return t('{{value}} min', { value })
    case 'h':
      return t('{{value}} h', { value })
    case 's':
      return t('{{value}} s', { value })
    case 'L':
      return t('{{value}} L', { value })
    case 'L/h':
      return t('{{value}} L an hour', { value })
    case 'x':
      return t('×{{value}}', { value })
    default:
      // `hp` (damage) and plain counts read best as the number alone.
      return value
  }
}

/** A number or the least and most, in a unit. */
export function formatValue(value: number | [number, number], unit?: string): string {
  const text = Array.isArray(value) ? (value[0] === value[1] ? formatNumber(value[0]) : t('{{min}}–{{max}}', { min: formatNumber(value[0]), max: formatNumber(value[1]) })) : formatNumber(value)
  return withUnit(text, unit)
}

export const formatWeight = (kg: Weight) => formatValue(kg, 'kg')

/** A stat's value: a number in its unit, a text, or a yes for one that has none. */
export function formatStat(guide: Guide, stat: GuideStat): string {
  if (stat.value === undefined || stat.value === null) return t('Yes')
  if (typeof stat.value === 'string') return guide.text(stat.value)
  return formatValue(stat.value, stat.unit)
}

/** Whether a stat is a yes (it stops bleeding) rather than a number. */
export const isFlag = (stat: GuideStat) => stat.value === undefined || stat.value === null

/** How much of an item: "×2", or the kg or litres of what it holds. */
export function formatAmount(amount: Amount): string {
  if (amount.kg !== undefined) return formatValue(amount.kg, 'kg')
  if (amount.liters !== undefined) return formatValue(amount.liters, 'L')
  return t('×{{value}}', { value: formatNumber(amount.count ?? 1) })
}

/** "1 h 30 min" */
export function formatMinutes(minutes: number): string {
  const { hours, minutes: rest } = duration(minutes)
  if (!hours) return t('{{minutes}} min', { minutes: formatNumber(minutes) })
  return rest ? t('{{hours}} h {{minutes}} min', { hours, minutes: rest }) : t('{{hours}} h', { hours })
}

const lists = new Map<string, Intl.ListFormat>()

function listFormat(type: 'or' | 'and'): Intl.ListFormat {
  const locale = activeLocale()
  const key = `${locale}|${type}`
  let format = lists.get(key)
  if (!format) lists.set(key, (format = new Intl.ListFormat(locale, { type: type === 'or' ? 'disjunction' : 'conjunction' })))
  return format
}

/** "A, B or C" (`or`) or "A, B and C", as the language joins lists. */
export function formatList(parts: string[], type: 'or' | 'and' = 'and'): string {
  return listFormat(type).format(parts)
}

/** A list of `count` things joined as the language joins them: each thing's index, and the
 * words between them. */
export function listParts(count: number, type: 'or' | 'and' = 'and'): (number | string)[] {
  return listFormat(type)
    .formatToParts(Array.from({ length: count }, (_, i) => String(i)))
    .map((p) => (p.type === 'element' ? Number(p.value) : p.value))
}
