// A marker over the game at a place in its world: a drop with its tip there and a label over
// it, or at the screen's edge and pointing the way while the place is off screen. Moves with
// the camera, so it's placed straight on the page with each frame (see `state/live`): by
// transforms only, so the page is never laid out or painted again for it. Its looks are in
// `MarkerLook` and `markerTones`.

import { useRef, type CSSProperties, type ReactNode } from 'react'
import type { ScreenPoint } from '../lib/waypoint'
import { setText, useGliding } from '../state/live'
import type { useStore } from '../state/store'
import { Drop } from './MarkerLook'
import { labelPlace, TONES, type Tone } from './markerTones'

/** Where a marker goes right now and what it says there. */
export interface Placement {
  screen: ScreenPoint
  distance: string
  opacity?: number
  scale?: number
}

const LABEL_SIDES =
  'bottom-[26px] left-0 -translate-x-1/2 group-data-[side=under]:top-[26px] group-data-[side=under]:bottom-auto ' +
  'group-data-[side=left]:top-0 group-data-[side=left]:right-[27px] group-data-[side=left]:bottom-auto group-data-[side=left]:left-auto group-data-[side=left]:translate-x-0 group-data-[side=left]:-translate-y-1/2 ' +
  'group-data-[side=right]:top-0 group-data-[side=right]:bottom-auto group-data-[side=right]:left-[27px] group-data-[side=right]:translate-x-0 group-data-[side=right]:-translate-y-1/2'

export function ScreenMarker({
  place,
  tone,
  picture,
  mark,
  name,
  note,
  bare = false,
  lift = 0,
}: {
  /** Null while there's nowhere to put it. */
  place: (s: ReturnType<typeof useStore.getState>) => Placement | null
  tone: Tone
  picture: ReactNode
  /** A small sign on the drop's shoulder. */
  mark?: ReactNode
  name?: string
  /** Said after the distance. */
  note?: ReactNode
  /** Without a label. */
  bare?: boolean
  /** How much higher the label is, to be clear of others' (CSS pixels, unscaled). */
  lift?: number
}) {
  const root = useRef<HTMLDivElement>(null)
  const drop = useRef<HTMLDivElement>(null)
  const distanceRef = useRef<HTMLSpanElement>(null)
  // What was last written, so a frame that changes nothing writes nothing: each change to
  // `data-*` has the marker's styles worked out again.
  const shown = useRef({ display: '', transform: '', opacity: '', edge: '', side: '', turn: '' })
  useGliding((s) => {
    const el = root.current
    if (!el || !drop.current) return false
    const at = place(s)
    const was = shown.current
    const set = (key: keyof typeof was, value: string, write: (value: string) => void) => {
      if (was[key] === value) return
      was[key] = value
      write(value)
    }
    set('display', at ? '' : 'none', (v) => (el.style.display = v))
    if (!at) return false
    const { x, y, onScreen, angle } = at.screen
    set('transform', `translate3d(${x}px, ${y}px, 0) scale(${at.scale ?? 1})`, (v) => (el.style.transform = v))
    set('opacity', String(at.opacity ?? 1), (v) => (el.style.opacity = v))
    set('edge', String(!onScreen), (v) => (el.dataset.edge = v))
    set('side', labelPlace(at.screen), (v) => (el.dataset.side = v))
    set('turn', `rotate(${onScreen ? 180 : angle}deg)`, (v) => (drop.current!.style.transform = v))
    setText(distanceRef.current, at.distance)
    return true
  })
  const { label, distance } = TONES[tone]
  return (
    // Without a size of its own: everything is around the place it's put at. `--marker-scale`
    // comes from the HUD.
    <div ref={root} className="group pointer-events-none absolute top-0 left-0 size-0 will-change-transform">
      <div className="absolute [zoom:var(--marker-scale,1)] group-data-[edge=false]:-top-[33px]">
        {/* For the corner of the eye, where someone dangerous is out of sight. */}
        {tone === 'enemy' && <i className="absolute -top-[130px] -left-[130px] size-[260px] bg-[radial-gradient(circle,rgb(239_68_68/0.42),transparent_70%)] group-data-[edge=false]:hidden" />}
        <div ref={drop} className="absolute -top-[36px] -left-[36px]">
          <Drop tone={tone} />
        </div>
        <div className="absolute grid w-max -translate-1/2 place-items-center">{picture}</div>
        {mark && <div className="absolute -top-[25px] left-[8px]">{mark}</div>}
        {!bare && (
          <div className={`absolute flex h-[22px] w-max items-center gap-1.5 rounded-lg px-2 text-small leading-none whitespace-nowrap ${label} ${LABEL_SIDES}`} style={lift ? ({ marginBottom: lift } as CSSProperties) : undefined}>
            {name && <b className="max-w-[150px] truncate py-1 font-semibold">{name}</b>}
            <span ref={distanceRef} className={`tabular-nums ${distance}`} />
            {note}
          </div>
        )}
      </div>
    </div>
  )
}
