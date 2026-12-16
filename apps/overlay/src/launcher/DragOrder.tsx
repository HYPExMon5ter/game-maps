// Changing the order of the pinned games: by a grip on each, with a mouse, a finger or the
// keyboard.

import { Accessibility, type DragDropManagerInput } from '@dnd-kit/dom'
import { DragDropProvider, KeyboardSensor, PointerSensor } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { GripVertical } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { t } from '../i18n'

/** Moves as soon as the pointer does: a grip has nothing else to do, not even for a finger. */
const SENSORS: DragDropManagerInput['sensors'] = [PointerSensor.configure({ activationConstraints: () => undefined }), KeyboardSensor]

/** Without the library's announcements, which are in English: the grip's label has the place. */
const PLUGINS: DragDropManagerInput['plugins'] = (defaults) => defaults.filter((plugin) => plugin !== Accessibility)

/** Around everything that has a `DragGrip`. `onMove` gets the old and the new place, from 0. */
export function DragOrder({ onMove, children }: { onMove: (from: number, to: number) => void; children: ReactNode }) {
  return (
    <DragDropProvider
      sensors={SENSORS}
      plugins={PLUGINS}
      onDragEnd={({ canceled, operation: { source } }) => {
        if (!canceled && isSortable(source) && source.index !== source.initialIndex) onMove(source.initialIndex, source.index)
      }}
    >
      {children}
    </DragDropProvider>
  )
}

/**
 * What a `DragGrip` inside moves. The library places it in screen pixels, which the page's CSS
 * `zoom` would scale again: the card itself goes without, and only what's in it is scaled.
 */
export function DragCard({ zoom, children }: { zoom: number; children: (card: Element | null) => ReactNode }) {
  const [card, setCard] = useState<Element | null>(null)
  return (
    <div ref={setCard} style={{ zoom: 1 / zoom }}>
      <div style={{ zoom }}>{children(card)}</div>
    </div>
  )
}

/** Moves `card`, which is at `place` (from 0) of `total`. */
export function DragGrip({ id, name, place, total, card }: { id: string; name: string; place: number; total: number; card: Element }) {
  const { handleRef } = useSortable({ id, index: place, element: card })
  return (
    <button
      ref={handleRef}
      type="button"
      className="-my-2 -ml-2.5 grid h-9 w-5 shrink-0 cursor-grab touch-none place-items-center rounded text-ink-faint hover:text-ink touch:h-11 touch:w-8"
      title={t('Drag to change the order, or press Space and use the arrow keys')}
      aria-label={t('Move {{game}}, {{position}} of {{total}}', { game: name, position: place + 1, total })}
    >
      <GripVertical className="size-4" />
    </button>
  )
}
