// What to say about a person next to their face, and the one thing to do with them there.

import { t } from '../../i18n'
import { askAgain, cancelMove, movePeople, sendBack, type Move, type Place } from './party'
import type { Person } from './people'

export type PersonAction = 'bring' | 'send' | 'cancel' | 'again' | 'back' | null

export interface PersonStatus {
  /** `null`: nothing is going on, so it's where they are that matters. */
  text: string | null
  tone: 'plain' | 'bad'
  action: PersonAction
  /** The action makes no sense right now, but keeps its place. */
  off?: boolean
}

/**
 * `to`: the name of the place it's about; `null` when it's about bringing them here.
 * `there`: they're at it already. `canReturn`: where they were before is known.
 */
export function personStatus(person: Pick<Person, 'kind' | 'way'>, move: Move | undefined, { to, there, canReturn }: { to: string | null; there: boolean; canReturn: boolean }): PersonStatus {
  const go: PersonAction = to === null ? 'bring' : 'send'
  const here = to === null ? t('With you') : t('There already')
  // Answers about another place aren't about this one.
  if (move && (to === null || move.to === to || move.state === 'asked' || move.state === 'soon')) {
    switch (move.state) {
      case 'asked':
        return { text: t('Asked'), tone: 'plain', action: 'cancel' }
      case 'soon':
        return { text: t('Going soon'), tone: 'plain', action: 'cancel' }
      case 'going':
        return { text: t('On the way'), tone: 'plain', action: go, off: true }
      case 'declined':
        return { text: t('Said no'), tone: 'bad', action: 'again' }
      case 'missed':
        return { text: t('No answer'), tone: 'bad', action: 'again' }
      case 'failed':
        return { text: move.error ?? t("Didn't work"), tone: 'bad', action: 'again' }
      case 'arrived':
        if (move.back) return { text: t('Back where they were'), tone: 'plain', action: go }
        // Walked off since: then it's where they are that matters again.
        if (there) return { text: to === null ? t('With you') : t('Arrived'), tone: 'plain', action: canReturn ? 'back' : go, off: !canReturn }
        break
      case 'left':
        return { text: t('Left the game'), tone: 'plain', action: null }
    }
  }
  if (person.kind === 'companion') return { text: there ? here : null, tone: 'plain', action: null }
  if (!person.way) return { text: t("Can't be moved"), tone: 'plain', action: null }
  return { text: there ? here : null, tone: 'plain', action: go, off: there }
}

const ONLY_TO_LOADED = ['grounded-2']

/**
 * What to say before sending people to a place, in games that take those without the app only
 * to what's loaded around the player; `null` where that's no concern.
 */
export function loadedOnlyNote(gameId: string | undefined, people: Pick<Person, 'way'>[]): string | null {
  if (!gameId || !ONLY_TO_LOADED.includes(gameId) || !people.some((p) => p.way !== null && p.way !== 'ask')) return null
  return t("Players without Game Maps can only go to places your game has loaded. If this one isn't, go there first, then bring them to you.")
}

/** What the one button next to a person does. */
export const PERSON_ACTIONS: Record<Exclude<PersonAction, null>, { label: string; name: string; run: (id: string, to: Place | null) => void }> = {
  bring: { label: 'Bring', name: 'Bring {{name}}', run: (id) => movePeople([id], null) },
  send: { label: 'Send', name: 'Send {{name}}', run: (id, to) => movePeople([id], to) },
  cancel: { label: 'Cancel', name: "Don't move {{name}}", run: (id) => cancelMove(id) },
  again: { label: 'Ask again', name: 'Ask {{name}} again', run: (id) => askAgain([id]) },
  back: { label: 'Send back', name: 'Send {{name}} back', run: (id) => sendBack([id]) },
}
