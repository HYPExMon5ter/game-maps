// Who's playing along, in their colours. Loaded once a game is connected: who people are takes
// everything about playing together, which the launcher has no other use for.

import { usePeople } from '../lib/party/people'
import { Face, ManyFaces } from '../ui/people/Face'

/** How many there's room for beside the world's name. */
const MAX_FACES = 5

export default function Faces() {
  const people = usePeople().filter((p) => p.kind === 'player')
  if (!people.length) return null
  const shown = people.length > MAX_FACES ? people.slice(0, MAX_FACES - 1) : people
  return (
    <span className="flex shrink-0 items-center" role="img" aria-label={people.map((p) => p.name).join(', ')} title={people.map((p) => p.name).join(', ')}>
      {shown.map((p, i) => (
        <span key={p.id} className={i ? '-ml-2' : ''}>
          <Face person={p} size={36} />
        </span>
      ))}
      {shown.length < people.length && (
        <span className="-ml-2">
          <ManyFaces people={people} size={36} />
        </span>
      )}
    </span>
  )
}
