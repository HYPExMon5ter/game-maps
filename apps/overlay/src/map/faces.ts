// Where each face is on the full map, for what goes by it: the card beside someone, lines from
// and to them, and the arrow keys. Changed with every layout (see `MapPeople`).

import type { Piece } from './peopleLayout'

/** By person: the piece they're shown as, alone or in a ring. */
export const faces = new Map<string, Piece>()

const listeners = new Set<() => void>()

/** Calls `listener` after each time the map moved or the people on it did. */
export function onFaces(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function facesMoved(pieces: readonly Piece[]) {
  faces.clear()
  for (const piece of pieces) for (const id of piece.ids) faces.set(id, piece)
  for (const listener of listeners) listener()
}
