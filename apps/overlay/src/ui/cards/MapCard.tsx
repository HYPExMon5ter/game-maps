// The one card open on the map, for whatever was picked: a pin, someone, a spot or a crowd.

import type { Pin } from '../../lib/game'
import { useStore } from '../../state/store'
import { CrowdCard, LiveCard } from './LiveCards'
import { PinCard } from './PinCard'
import { SpotCard } from './SpotCard'

export function MapCard({ onEdit }: { onEdit: (pin: Pin) => void }) {
  const pinId = useStore((s) => s.selectedPinId)
  const liveId = useStore((s) => s.selectedLiveId)
  const spot = useStore((s) => s.selectedSpot)
  const crowd = useStore((s) => s.selectedCrowd)
  if (pinId) return <PinCard key={pinId} id={pinId} onEdit={onEdit} />
  if (liveId) return <LiveCard key={liveId} id={liveId} onEdit={onEdit} />
  if (spot) return <SpotCard key={`${spot.lngLat.lng},${spot.lngLat.lat}`} spot={spot} onEdit={onEdit} />
  if (crowd) return <CrowdCard key={crowd.join()} ids={crowd} />
  return null
}
