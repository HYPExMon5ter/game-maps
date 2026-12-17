// A spot on the map with nothing marked on it: to put a pin there, go there, or send people.

import { MapPinPlus, Navigation } from 'lucide-react'
import { useMemo, useRef } from 'react'
import { t } from '../../i18n'
import { pinName } from '../../i18n/pins'
import { navigateTo, newCustomPinAt } from '../../lib/actions'
import { pinFilter } from '../../lib/filters'
import { useControllerFocus } from '../../lib/focusNav'
import { LAYER_LABELS, type Pin } from '../../lib/game'
import { spotPlace } from '../../lib/party/party'
import { groundDistance, toLngLat } from '../../lib/projection'
import { useMapUi } from '../../state/mapUi'
import { useStore, type Spot } from '../../state/store'
import { Strip } from '../people/Strip'
import { CardList } from './CardList'
import { CardBody, CardHead, Coordinates, PingTile, Tile, Tiles } from './parts'
import { useDistance, usePings } from './hooks'
import type { Anchor } from './placeCard'
import { PlacedCard } from './PlacedCard'

/** A spot is named after the nearest pin on the map this close to it (meters). */
const NEAR_METERS = 400

/** The nearest pin shown on the map, to say where a spot is. */
function nearestName(spot: Spot): string | null {
  const { game, map, gamePins, user } = useStore.getState()
  if (!game || !map) return null
  const shown = pinFilter(new Map(game.categories.map((c) => [c.id, c])), user)
  let best: Pin | null = null
  let far = NEAR_METERS * game.unitsPerMeter
  for (const pin of gamePins) {
    if ((pin.layer ?? 'surface') !== spot.layer || !shown(pin)) continue
    const d = groundDistance(map.projection, pin.position, spot.position)
    if (d < far) {
      far = d
      best = pin
    }
  }
  return best && pinName(best)
}

export function SpotCard({ spot, onEdit }: { spot: Spot; onEdit: (pin: Pin) => void }) {
  const listing = useMapUi((s) => s.list === 'card')
  const projection = useStore((s) => s.map?.projection)
  const live = useStore((s) => !!s.snapshot?.local)
  // Tracking works its height out: the spot is the same where it's above the same point.
  const tracked = useStore((s) => {
    const p = s.map?.projection
    const at = s.tracked?.kind === 'point' ? s.tracked.position : null
    return !!p && !!at && Math.abs(at[p.east] - spot.position[p.east]) < 0.01 && Math.abs(at[p.north] - spot.position[p.north]) < 0.01
  })
  const distance = useDistance(spot.position)
  const pings = usePings()
  const name = useMemo(() => nearestName(spot), [spot])
  const place = useMemo(() => spotPlace(spot), [spot])
  const anchor = useMemo<Anchor | null>(() => (projection ? (map) => map.project(toLngLat(projection, spot.position)) : null), [projection, spot])
  const body = useRef<HTMLDivElement>(null)
  useControllerFocus(body, spot)
  const title = name ? t('Near {{place}}', { place: name }) : t('This spot')
  const sub = [spot.layer !== 'surface' ? t(LAYER_LABELS[spot.layer]) : null, distance && t('{{distance}} away', { distance })].filter(Boolean).join(' · ')
  const { setTracked, clearSelection } = useStore.getState()
  return (
    <PlacedCard anchor={anchor} label={title} wide={listing}>
      <CardHead title={title} sub={sub || undefined} onClose={clearSelection} />
      {listing ? (
        <CardList to={place} />
      ) : (
        <>
          <div ref={body} className="contents">
            <CardBody>
              <Tiles>
                <Tile icon={MapPinPlus} label={t('Add pin')} onClick={() => onEdit(newCustomPinAt(spot.lngLat, spot.exact ? spot.position : undefined))} />
                {live && (
                  <Tile
                    icon={Navigation}
                    label={tracked ? t('Tracking') : t('Track')}
                    on={tracked}
                    tone="route"
                    onClick={() => (tracked ? setTracked(null) : void navigateTo(spot.lngLat, spot.exact ? spot.position : undefined, spot.layer))}
                  />
                )}
                {pings && live && <PingTile at={() => spot.position} layer={spot.layer} />}
              </Tiles>
              <Coordinates position={spot.position} height={spot.exact} />
            </CardBody>
          </div>
          <Strip to={place} title={t('Teleport here')} />
        </>
      )}
    </PlacedCard>
  )
}
