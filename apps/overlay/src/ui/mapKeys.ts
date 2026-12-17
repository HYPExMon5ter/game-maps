// Single keys on the open map for what's done most: about the open card, or else what's under
// the mouse. The keys that move the map itself are in App.tsx.

import { findPin, teleportBack, travelTo } from '../lib/actions'
import { openPlace, placeOf } from '../lib/party/party'
import { sendPing } from '../lib/sync/sync'
import { underPointer, type MapTarget } from '../map/hit'
import { useSettings } from '../settings/store'
import { selectCanTeleport, selectHasCard, selectViewLayer, useStore } from '../state/store'
import { togglePeople } from './people/showPerson'

/** What the open card is about; else what's under the mouse. */
function target(): MapTarget | null {
  const { selectedPinId, selectedLiveId, selectedSpot } = useStore.getState()
  if (selectedPinId) return { kind: 'pin', id: selectedPinId }
  if (selectedSpot) return { kind: 'spot', spot: selectedSpot }
  if (selectedLiveId) return { kind: 'live', id: selectedLiveId }
  return underPointer()
}

const canTeleport = () => useSettings.getState().ui.teleport && selectCanTeleport(useStore.getState())

/** Presses a numbered button in the open card's row of people. */
function pressSlot(slot: string): boolean {
  const button = document.querySelector<HTMLButtonElement>(`[data-area="card"] [data-slot="${slot}"]`)
  if (!button) return false
  if (!button.disabled) button.click()
  return true
}

/** Does what `key` (lower case) stands for. Whether it was one of these keys. */
export function mapKey(key: string): boolean {
  const s = useStore.getState()
  switch (key) {
    case 'g':
      togglePeople()
      return true
    case 't': {
      if (!canTeleport()) return false
      if (pressSlot('you')) return true
      const at = target()
      const place = selectHasCard(s) ? openPlace() : at && placeOf(at)
      if (place) void travelTo(place.destination)
      return !!place
    }
    case 'backspace':
      if (!canTeleport() || s.backSteps === 0) return false
      void teleportBack()
      return true
    case 'x':
    case 'r': {
      const at = target()
      if (at?.kind !== 'pin' || !findPin(at.id)) return false
      if (key === 'x') s.toggleFound(at.id)
      else s.setTracked(s.tracked?.kind === 'pin' && s.tracked.id === at.id ? null : { kind: 'pin', id: at.id })
      return true
    }
    case 'p': {
      const at = target()
      const place = at && placeOf(at)
      const position = place?.destination.position
      if (!position || !s.snapshot?.local) return false
      sendPing(position, place.target.layer ?? selectViewLayer(s))
      return true
    }
  }
  // The people in the open card's row, by their number.
  return /^[1-9]$/.test(key) && pressSlot(key)
}
