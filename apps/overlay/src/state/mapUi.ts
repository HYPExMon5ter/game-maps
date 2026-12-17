// What's open on the full map besides the card itself (see `state/store` for that), and what
// the player is in the middle of there. Nothing of it is kept.

import { create } from 'zustand'
import type { Place } from '../lib/party/party'
import type { PeopleView } from '../ui/people/PeopleList'

/** Where people being dragged would go: a place, or to the player. */
export interface Drop {
  to: Place | null
  /** A spot without a name of its own. */
  here: boolean
  /** Whose face it is, if any: they're shown as the one it's about. */
  personId?: string
}

export interface PeopleDrag {
  ids: string[]
  x: number
  y: number
  drop: Drop | null
}

interface MapUi {
  /** The list of everyone: over the row at the bottom, or in the open card, about its place. */
  list: 'tray' | 'card' | null
  view: PeopleView
  /** These people go where the player clicks next. */
  placing: string[] | null
  drag: PeopleDrag | null
}

export const useMapUi = create<MapUi>(() => ({ list: null, view: 'everyone', placing: null, drag: null }))

export const openList = (list: 'tray' | 'card', view: PeopleView = 'everyone') => useMapUi.setState({ list, view })
export const closeList = () => useMapUi.setState({ list: null, view: 'everyone' })
export const toggleList = (list: 'tray' | 'card') => (useMapUi.getState().list === list ? closeList() : openList(list))

/** Has the player click where these people should go. */
export const startPlacing = (placing: string[]) => useMapUi.setState({ placing, list: null })
export const stopPlacing = () => useMapUi.setState({ placing: null })
