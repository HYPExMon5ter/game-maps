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

function describe(line: string): string {
  const items = /^(Drops |Contains: |Teaches: )(.+)$/.exec(line)
  if (items) {
    const names = items[2].split(', ').map((name) => t(name)).join(activeLocale() === 'zh-CN' ? '、' : ', ')
    if (items[1] === 'Drops ') return t('Drops {{items}}', { items: names })
    if (items[1] === 'Contains: ') return t('Contains: {{items}}', { items: names })
    return t('Teaches: {{items}}', { items: names })
  }
  const level = /^Level (\d+)$/.exec(line)
  if (level) return t('Level {{level}}', { level: level[1] })
  const scan = /^Scan (\d+) to unlock$/.exec(line)
  if (scan) return t('Scan {{count}} to unlock', { count: scan[1] })
  const depth = /^Underwater, (\d+) m deep$/.exec(line)
  if (depth) return t('Underwater, {{depth}} m deep', { depth: depth[1] })
  return t(line)
}
