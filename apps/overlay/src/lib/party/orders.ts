// Getting people to a place, each in their own way: the player travels, others are moved or
// asked, and companions who take orders are told to walk there. Nobody teleports those.

import { errorText, t } from '../../i18n'
import { useStore } from '../../state/store'
import { travelTo } from '../actions'
import { backend } from '../backend'
import { companionStatus } from '../companions'
import { movePeople, type Place } from './party'
import { selectPeople, YOU, type Person } from './people'

/** Whether a companion can be told to go somewhere. */
export function canWalk(companion: Pick<Person, 'kind' | 'name'>): boolean {
  const { game, snapshot } = useStore.getState()
  return companion.kind === 'companion' && !!game?.sendCompanions && !!companionStatus(snapshot, companion.name)?.alive
}

/** Tells a companion to walk to a place. */
export function walkTo(companion: Pick<Person, 'kind' | 'name'>, to: Place) {
  const { map, snapshot, notify } = useStore.getState()
  const at = to.destination.position
  const status = companionStatus(snapshot, companion.name)
  if (!map || !at || !status || !canWalk(companion)) return
  const { east, north } = map.projection
  backend.companionOrder(status.id, `go:${at[east]},${at[north]}`).then(
    () => notify(t('{{name}} is on the way', { name: status.name })),
    (e) => notify(t("{{name}} can't go there: {{error}}", { name: status.name, error: errorText(e) }), 'error'),
  )
}

/** Sends people to a place; the player, and companions who take orders, in their own way. */
export function goTo(ids: string[], to: Place | null) {
  const companions = selectPeople(useStore.getState()).filter((p) => p.kind === 'companion' && ids.includes(p.id))
  if (to) for (const companion of companions) walkTo(companion, to)
  const players = ids.filter((id) => id !== YOU && !companions.some((c) => c.id === id))
  const self = ids.includes(YOU)
  if (players.length) movePeople(players, to, { self })
  else if (self && to) void travelTo(to.destination)
}
