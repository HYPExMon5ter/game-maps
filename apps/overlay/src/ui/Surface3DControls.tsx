// Controls of the tilted 3D surface: how to move it, and a way back to the starting view.

import { t } from '../i18n'
import { Info, RotateCcw } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { useTouch } from '../lib/touch'
import { mapHandle } from '../map/handle'
import { START_PITCH } from '../state/view3d'
import { useDismiss } from './useDismiss'

const SURFACE_HELP = 'Drag to move · Right-drag to turn and tilt · Scroll to zoom'
const SURFACE_TOUCH_HELP = 'Drag to move · Two fingers to turn, tilt and zoom · Press and hold for the menu'

export function Surface3DControls() {
  const help = t(useTouch() ? SURFACE_TOUCH_HELP : SURFACE_HELP)
  const [helpOpen, setHelpOpen] = useState(false)
  const helpRef = useRef<HTMLDivElement>(null)
  const closeHelp = useCallback(() => setHelpOpen(false), [])
  useDismiss(helpOpen, helpRef, closeHelp)

  return (
    <div className="glass surface-in mb-1 flex items-center gap-2 rounded-2xl px-2.5 py-1.5 text-[12.5px]">
      <button
        type="button"
        className="flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 touch:py-2 text-ink-dim transition-colors hover:bg-white/10 hover:text-ink"
        title={t('North up, at the starting tilt')}
        onClick={() => mapHandle.current?.easeTo({ bearing: 0, pitch: START_PITCH, duration: 400 })}
      >
        <RotateCcw className="size-3.5" /> {t('Reset view')}
      </button>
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
          <div className="glass surface-in absolute bottom-9 touch:bottom-11 right-0 z-20 w-[230px] rounded-xl p-2.5 text-[11.5px] leading-relaxed text-ink-dim">
            {help}
          </div>
        )}
      </div>
    </div>
  )
}
