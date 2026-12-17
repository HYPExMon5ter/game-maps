import { useState } from 'react'
import { useParty } from '../../lib/party/party'
import { takeSeats, type Person } from '../../lib/party/people'
import { useSettings } from '../../settings/store'

/** `people` in the order of a row that shows the first `row` of them: nobody in it changes places while it's there. */
export function useSeats(people: Person[], row: number): Person[] {
  const recent = useParty((s) => s.recent)
  const kept = useSettings((s) => s.ui.keptPlayers)
  const [seats, setSeats] = useState<string[]>([])
  const next = takeSeats(seats, people, row, { recent, kept })
  if (next !== seats) setSeats(next)
  return next.map((id) => people.find((p) => p.id === id)).filter((p): p is Person => !!p)
}

/** Keeps a player in the row, or no longer. */
export function setKept(name: string, keep: boolean) {
  const { ui, setUi } = useSettings.getState()
  const others = ui.keptPlayers.filter((other) => other !== name)
  setUi({ keptPlayers: keep ? [...others, name] : others })
}
