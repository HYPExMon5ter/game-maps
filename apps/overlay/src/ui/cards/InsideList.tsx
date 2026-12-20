// On a building's card: what's inside it, by kind, and its floor plan on the map (see
// `lib/interiors`). For every player; add-ons don't change it.

import { DoorOpen } from 'lucide-react'
import { useMemo } from 'react'
import { t } from '../../i18n'
import { pinName } from '../../i18n/pins'
import type { Pin } from '../../lib/game'
import { interiorOf, tally, type Interior } from '../../lib/interiors'
import { fitMapHandle } from '../../map/handle'
import { selectViewLayer, useStore } from '../../state/store'
import { CategoryIcon } from '../CategoryIcon'
import { Button } from '../controls'

/** The building's floor plan, framed on the map, on the layer its pins are on. */
function showFloorPlan(interior: Interior) {
  const s = useStore.getState()
  const layer = interior.pins.find((p) => p.layer)?.layer ?? 'surface'
  if (selectViewLayer(s) !== layer && s.map?.layers.includes(layer)) s.setViewLayer(layer)
  s.selectPin(null)
  requestAnimationFrame(() => fitMapHandle.current?.(interior.area))
}

export function InsideList({ pin }: { pin: Pin }) {
  const game = useStore((s) => s.game)
  const map = useStore((s) => s.map)
  const gamePins = useStore((s) => s.gamePins)
  const interior = useMemo(() => (map && !pin.custom ? interiorOf(pin, gamePins, map.areas, map.projection) : null), [pin, gamePins, map])
  const groups = useMemo(() => {
    if (!interior || !game) return []
    const order = game.categories.map((c) => c.id)
    const by = new Map<string, Pin[]>()
    for (const p of interior.pins) {
      const list = by.get(p.category)
      if (list) list.push(p)
      else by.set(p.category, [p])
    }
    return [...by.entries()].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)).map(([id, pins]) => ({ category: game.categories.find((c) => c.id === id), id, pins, names: tally(pins, pinName) }))
  }, [interior, game])
  if (!interior || !game) return null
  return (
    <section className="grid gap-2" aria-label={t('Inside')}>
      {groups.length > 0 && (
        <>
          <p className="text-small font-semibold text-ink-dim">{t('Inside')}</p>
          <ul className="grid gap-1.5">
            {groups.map(({ category, id, pins, names }) => (
              <li key={id} className="flex items-start gap-2">
                <CategoryIcon gameId={game.id} category={category} size={22} />
                <div className="min-w-0 flex-1">
                  <p className="flex justify-between gap-2 font-semibold">
                    <span className="min-w-0 truncate">{t(category?.name ?? id)}</span>
                    <span className="text-ink-dim tabular-nums">{pins.length}</span>
                  </p>
                  <p className="line-clamp-2 text-small text-ink-dim">{names.map((n) => (n.count > 1 ? t('{{name}} ×{{count}}', { name: n.name, count: n.count }) : n.name)).join(', ')}</p>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <Button className="w-max" onClick={() => showFloorPlan(interior)}>
        <DoorOpen className="size-4" aria-hidden="true" /> {t('Show floor plan')}
      </Button>
    </section>
  )
}
