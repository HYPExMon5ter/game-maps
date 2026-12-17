// Dragging a face onto a place: a pin, a spot on the map, another person, or the player. It
// works from any face: on the map, in the row at the bottom and in the list.

import type { PointerEvent as ReactPointerEvent } from 'react'
import { goTo } from '../../lib/party/orders'
import { openPlace, personPlace, placeOf, useParty, type Place } from '../../lib/party/party'
import { YOU } from '../../lib/party/people'
import { mapHandle, view3dHandle } from '../../map/handle'
import { targetAt } from '../../map/hit'
import { useMapUi, type Drop } from '../../state/mapUi'

/** How far a face is pulled before it comes along (CSS pixels): less is a click. */
const PULL = 8

function placeAt(x: number, y: number): { to: Place; here: boolean } | null {
  const map = mapHandle.current
  if (!map || view3dHandle.current) return null
  const box = map.getCanvas().getBoundingClientRect()
  const at = targetAt(map, { x: x - box.left, y: y - box.top })
  const to = at && placeOf(at)
  return to && { to, here: at.kind === 'spot' }
}

/** Where `ids` would go if they were let go at a point of the screen. */
function dropAt(ids: string[], x: number, y: number): Drop | null {
  const over = document.elementFromPoint(x, y)
  const personId = over?.closest<HTMLElement>('[data-person]')?.dataset.person
  if (personId === YOU) return ids[0] === YOU ? null : { to: null, here: false, personId }
  if (personId) {
    const to = ids.includes(personId) ? null : personPlace(personId)
    return to && { to, here: false, personId }
  }
  // The open card stands for the place it's about.
  if (over?.closest('[data-area="card"]')) {
    const to = openPlace()
    return to && { to, here: false }
  }
  return mapHandle.current?.getCanvasContainer().contains(over) ? placeAt(x, y) : null
}

/** For a press on a face. Below `PULL` it stays a click. */
export function dragPeople(e: PointerEvent | ReactPointerEvent, id: string) {
  if (e.button !== 0) return
  const { clientX, clientY, pointerId } = e
  const { picked } = useParty.getState()
  // Someone who's ticked takes the others along.
  const ids = picked.includes(id) ? picked : [id]
  let pulled = false
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return
    pulled ||= Math.hypot(ev.clientX - clientX, ev.clientY - clientY) >= PULL
    if (pulled) useMapUi.setState({ drag: { ids, x: ev.clientX, y: ev.clientY, drop: dropAt(ids, ev.clientX, ev.clientY) } })
  }
  const end = (ev: Event) => {
    if (ev instanceof PointerEvent && ev.pointerId !== pointerId) return
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('gm:dismiss', cancel)
    if (!pulled) return
    const drop = useMapUi.getState().drag?.drop
    // The click that follows isn't one.
    const swallow = (click: Event) => {
      click.stopPropagation()
      click.preventDefault()
    }
    window.addEventListener('click', swallow, true)
    setTimeout(() => window.removeEventListener('click', swallow, true))
    useMapUi.setState({ drag: null })
    if (ev.type === 'pointerup' && drop) goTo(ids, drop.to)
  }
  const cancel = (ev: Event) => {
    ev.preventDefault()
    end(ev)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('gm:dismiss', cancel)
}
