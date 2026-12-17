// Controls of the tilted 3D surface: how to move it, a way back to the starting view, and
// what's under it.

import { t } from '../i18n'
import { Info, Pickaxe, RotateCcw } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import type { Map3D } from '../lib/map3d'
import { useTouch } from '../lib/touch'
import { mapHandle } from '../map/handle'
import { START_PITCH, useUnderground } from '../state/view3d'
import { FlyHint, FlyKeys } from './FlyKeys'
import { useDismiss } from './useDismiss'

const SURFACE_HELP = 'Drag to move · Right-drag to look around · Scroll to zoom'
const SURFACE_TOUCH_HELP = 'Drag to move · Two fingers to turn, tilt and zoom · Press and hold for the menu'

const BUTTON = 'flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 touch:py-2 text-ink-dim transition-colors hover:bg-white/10 hover:text-ink'

export function Surface3DControls({ data }: { data: Map3D }) {
  const [, showUnderground] = useUnderground(data)
  const touch = useTouch()
  const help = t(touch ? SURFACE_TOUCH_HELP : SURFACE_HELP)
  const [helpOpen, setHelpOpen] = useState(false)
  const helpRef = useRef<HTMLDivElement>(null)
  const closeHelp = useCallback(() => setHelpOpen(false), [])
  useDismiss(helpOpen, helpRef, closeHelp)

  return (
    <div className="glass surface-in relative mb-1 flex items-center gap-2 rounded-2xl px-2.5 py-1.5 text-[12.5px]">
      <FlyHint />
      <button
        type="button"
        className={BUTTON}
        title={t('North up, at the starting tilt')}
        onClick={() => mapHandle.current?.easeTo({ bearing: 0, pitch: START_PITCH, duration: 400 })}
      >
        <RotateCcw className="size-3.5" /> {t('Reset view')}
      </button>
      {data.underground && (
        <button type="button" className={BUTTON} title={t('Show the caves, burrows and buildings under the ground')} onClick={() => showUnderground(true)}>
          <Pickaxe className="size-3.5" /> {t('Underground')}
        </button>
      )}
      {/* With a controller, the bar at the bottom says this. */}
      <div ref={helpRef} className="relative controller:hidden">
        <button
          type="button"
          className={`grid size-7 touch:size-9 cursor-pointer place-items-center rounded-lg transition-colors ${helpOpen ? 'bg-white/15 text-ink' : 'text-ink-faint hover:bg-white/10 hover:text-ink'}`}
          title={help}
          aria-label={t('3D surface controls help')}
          aria-expanded={helpOpen}
          onClick={() => setHelpOpen((o) => !o)}
        >
          <Info className="size-3.5" />
        </button>
        {helpOpen && (
          <div className="glass surface-in absolute bottom-9 touch:bottom-11 right-0 z-20 w-[260px] rounded-xl p-2.5 text-[11.5px] leading-relaxed text-ink-dim">
            {help}
            {!touch && (
              <div className="mt-2">
                <FlyKeys mouse={false} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
