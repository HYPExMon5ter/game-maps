// What controls are on: cards and popovers.

import { useRef, type HTMLAttributes, type ReactNode } from 'react'
import { useDismiss } from './useDismiss'

/** A card, like the one for a place. Its parts set their own padding. */
export function Card({ className = '', ...rest }: HTMLAttributes<HTMLElement>) {
  return <section className={`glass surface-in flex w-[360px] max-w-full min-h-0 flex-col overflow-hidden rounded-card ${className}`} {...rest} />
}

/**
 * A button and what it opens, closed by a click elsewhere or Esc. `trigger` draws the button
 * (give it `aria-expanded={open}`); `className` places the popover next to it.
 */
export function Popover({
  open,
  onClose,
  trigger,
  label,
  className = 'top-full right-0 mt-2',
  children,
}: {
  open: boolean
  onClose: () => void
  trigger: ReactNode
  label: string
  className?: string
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  useDismiss(open, root, onClose)
  return (
    <div ref={root} className="relative min-w-0">
      {trigger}
      {open && (
        <div data-menu role="dialog" aria-label={label} className={`glass surface-in scroll-thin absolute z-30 max-h-[min(70vh,560px)] overflow-y-auto rounded-popover p-3 ${className}`}>
          {children}
        </div>
      )}
    </div>
  )
}
