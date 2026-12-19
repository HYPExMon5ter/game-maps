import type { Pin } from '../lib/game'
import { activeLocale, t } from '.'

/** Localize shipped data at display time. Filters, save keys and player text
 * always keep their original spelling, even when a name matches a message. */
function playerText(pin: Pin): boolean {
  return !!pin.custom || pin.category === 'friends' || pin.category === 'portal'
}

export function pinName(pin: Pin): string {
  return playerText(pin) ? pin.name : t(pin.name)
}

export function pinDescription(pin: Pin): string {
  const text = pin.description ?? ''
  if (pin.category === 'friends' && pin.sharedBy) {
    return [t('Shared by {{name}}', { name: pin.sharedBy }), text].filter(Boolean).join('\n')
  }
  if (!text || playerText(pin)) return text
  return text.split('\n').map(describe).join('\n')
}

/** A line that lists items, each with `×2` after it when there's more than one. After `May hold: `,
 * that's the most there can be. */
export const ITEM_LIST = /^(Drops |Contains: |Also there: |Teaches: |May hold: )(.+)$/
export const ITEM_COUNT = / ×\d+$/
/** Where an animal appears, its size and how often it's used: "Spawn area, about 40 m across, 50% chance it's in use". */
export const SPAWN_AREA = /^Spawn area(?:, about (\d+) m across)?(?:, (\d+)% chance it's in use)?$/
/** Description lines worded with their numbers (`describe`), not as they are. */
export const WORDED_LINES = /^(?:Underwater, \d+ m deep|Scan \d+ to unlock|Level \d+|Journal entry \d+)$|^Spawn area, /

export interface ListedItem {
  /** As the pack has it: what its picture is found by (see `loadItemIcons`). */
  name: string
  count: number
}

/** A line of a pin's description that lists items, taken apart. */
export interface ItemLine {
  /** What the items are to the place: dropped by it, in it, … */
  label: string
  items: ListedItem[]
  /** The whole line, for where the items have no pictures. */
  text: string
  /** The counts are the most there can be. */
  upTo: boolean
}

function listedItem(item: string): ListedItem {
  const count = ITEM_COUNT.exec(item)?.[0] ?? ''
  return { name: item.slice(0, item.length - count.length), count: count ? Number(count.slice(2)) : 1 }
}

/** A listed item's name in the player's language, with its count. */
export function itemText({ name, count }: ListedItem): string {
  return count > 1 ? `${t(name)} ×${count}` : t(name)
}

function itemLine(line: string): ItemLine | null {
  const items = ITEM_LIST.exec(line)
  if (!items) return null
  const labels: Record<string, string> = {
    'Drops ': t('Drops'),
    'Contains: ': t('Contains'),
    'Also there: ': t('Also there'),
    'Teaches: ': t('Teaches'),
    'May hold: ': t('May hold'),
  }
  return { label: labels[items[1]], items: items[2].split(', ').map(listedItem), text: describe(line), upTo: items[1] === 'May hold: ' }
}

/** A pin's description line by line, with the lines that list items taken apart. */
export function pinLines(pin: Pin): (string | ItemLine)[] {
  if (!pin.description || pin.sharedBy || playerText(pin)) return [pinDescription(pin)]
  return pin.description.split('\n').map((line) => itemLine(line) ?? describe(line))
}

function describe(line: string): string {
  const items = ITEM_LIST.exec(line)
  if (items) {
    const names = items[2].split(', ').map((item) => itemText(listedItem(item))).join(activeLocale() === 'zh-CN' ? '、' : ', ')
    if (items[1] === 'Drops ') return t('Drops {{items}}', { items: names })
    if (items[1] === 'Contains: ') return t('Contains: {{items}}', { items: names })
    if (items[1] === 'Also there: ') return t('Also there: {{items}}', { items: names })
    if (items[1] === 'May hold: ') return t('May hold: {{items}}', { items: names })
    return t('Teaches: {{items}}', { items: names })
  }
  const level = /^Level (\d+)$/.exec(line)
  if (level) return t('Level {{level}}', { level: level[1] })
  const scan = /^Scan (\d+) to unlock$/.exec(line)
  if (scan) return t('Scan {{count}} to unlock', { count: scan[1] })
  const depth = /^Underwater, (\d+) m deep$/.exec(line)
  if (depth) return t('Underwater, {{depth}} m deep', { depth: depth[1] })
  const entry = /^Journal entry (\d+)$/.exec(line)
  if (entry) return t('Journal entry {{number}}', { number: entry[1] })
  const spawn = SPAWN_AREA.exec(line)
  if (spawn) {
    const [, size, chance] = spawn
    if (size && chance) return t("Spawn area, about {{size}} m across, {{chance}}% chance it's in use", { size, chance })
    if (size) return t('Spawn area, about {{size}} m across', { size })
    if (chance) return t("Spawn area, {{chance}}% chance it's in use", { chance })
  }
  return t(line)
}
