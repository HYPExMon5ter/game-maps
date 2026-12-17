// A marker over the game at a place in its world: an icon with a label under it, or an arrow
// at the screen edge while the place is off screen. Moves with the camera, so it's placed
// straight on the page with each frame (see `state/live`).

import { useRef, type ReactNode } from 'react'
import type { ScreenPoint } from '../lib/waypoint'
import { setText, useGliding } from '../state/live'
import type { useStore } from '../state/store'

/** Where a marker goes right now and what it says there. */
export interface Placement {
  screen: ScreenPoint
  distance: string
  opacity?: number
}

export function ScreenMarker({
  place,
  icon,
  arrow,
  name,
  className = '',
  labelClassName,
}: {
  /** Null while there's nowhere to put it. */
  place: (s: ReturnType<typeof useStore.getState>) => Placement | null
  icon: ReactNode
  /** Pointing up: it's turned towards the place. */
  arrow: ReactNode
  name: string
  className?: string
  labelClassName: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const iconRef = useRef<HTMLDivElement>(null)
  const arrowRef = useRef<HTMLDivElement>(null)
  const distanceRef = useRef<HTMLSpanElement>(null)
  useGliding((s) => {
    const el = root.current
    if (!el || !iconRef.current || !arrowRef.current) return false
    const at = place(s)
    el.style.display = at ? '' : 'none'
    if (!at) return false
    const { x, y, onScreen, angle } = at.screen
    el.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`
    el.style.opacity = String(at.opacity ?? 1)
    iconRef.current.style.display = onScreen ? '' : 'none'
    arrowRef.current.style.display = onScreen ? 'none' : ''
    if (!onScreen) arrowRef.current.style.transform = `rotate(${angle}deg)`
    setText(distanceRef.current, at.distance)
    return true
  })
  return (
    <div ref={root} className={`pointer-events-none absolute left-0 top-0 flex flex-col items-center gap-1 ${className}`}>
      <div ref={iconRef} className="grid">
        {icon}
      </div>
      <div ref={arrowRef} className="grid">
        {arrow}
      </div>
      <div className={`truncate rounded-full bg-black/65 py-0.5 font-semibold text-white shadow ${labelClassName}`}>
        {name}{' '}
        <span className="font-normal tabular-nums text-white/75">
          · <span ref={distanceRef} />
        </span>
      </div>
    </div>
  )
}
