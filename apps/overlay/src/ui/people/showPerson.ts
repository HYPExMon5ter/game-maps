// Finding someone: on the map, or in the list of everyone.

import { findMover } from '../../lib/movers'
import { YOU } from '../../lib/party/people'
import { frame } from '../../map/frame'
import { mapHandle, view3dHandle } from '../../map/handle'
import { closeList, toggleList } from '../../state/mapUi'
import { selectHasCard, useStore } from '../../state/store'

/** Shows someone on the map, with their card open. */
export function showPerson(id: string) {
  const state = useStore.getState()
  const at = id === YOU ? state.snapshot?.local?.position : findMover(state.snapshot, id)?.position
  if (!at || !state.map) return
  closeList()
  state.selectLive(id)
  if (view3dHandle.current) view3dHandle.current.show(at)
  else if (mapHandle.current) frame([id], mapHandle.current, state.map.projection)
}

/** Opens or closes the list of everyone: in the open card where there is one, about its place. */
export function togglePeople() {
  const state = useStore.getState()
  toggleList(selectHasCard(state) && state.selectedLiveId !== YOU ? 'card' : 'tray')
}
