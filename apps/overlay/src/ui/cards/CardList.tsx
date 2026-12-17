// The list of everyone, in a card: to find who to send to its place, or to pick several.

import type { Place } from '../../lib/party/party'
import { closeList, openList, useMapUi } from '../../state/mapUi'
import { PeopleList } from '../people/PeopleList'
import { showPerson } from '../people/showPerson'
import { PicksBar } from '../people/TripBar'

/** `ids`: only these people. `except`: the person the card is about. */
export function CardList({ to, ids, except }: { to: Place | null; ids?: string[]; except?: string }) {
  const view = useMapUi((s) => s.view)
  return (
    <>
      <PeopleList
        to={to}
        ids={ids}
        except={except}
        view={view}
        onView={(next) => openList('card', next)}
        onShow={showPerson}
        onClose={ids ? undefined : closeList}
        className="min-h-0 shrink border-t border-line [&>div]:max-h-[min(440px,50vh)]"
      />
      <PicksBar to={to} className="shrink-0 border-t border-line" />
    </>
  )
}
