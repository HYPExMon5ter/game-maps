// Controls of the tilted 3D surface: how to move it, a way back to the starting view, and
// what's under it.

import { t } from '../i18n'
import { Info, Pickaxe, RotateCcw } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import type { Map3D } from '../lib/map3d'
import { useTouch } from '../lib/touch'
import { mapHandle } from '../map/handle'
import { START_PITCH, useUnderground } from '../state/view3d'
import { useDismiss } from './useDismiss'

/** How to get about, one line each: what to press, and what it does. */
const SURFACE_HELP: readonly [keys: string, does: string][] = [
  ['Drag', 'Move the map'],
  ['Right-drag', 'Turn and tilt'],
  ['Scroll', 'Zoom'],
  ['Click', "Open what's there"],
]
const SURFACE_TOUCH_HELP: readonly [keys: string, does: string][] = [
  ['Drag', 'Move the map'],
  ['Two fingers', 'Turn, tilt and zoom'],
  ['Tap', "Open what's there"],
]

const BUTTON = 'flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 touch:py-2 text-ink-dim transition-colors hover:bg-well hover:text-ink'

export function Surface3DControls({ data }: { data: Map3D }) {
  const [, showUnderground] = useUnderground(data)
  const help = useTouch() ? SURFACE_TOUCH_HELP : SURFACE_HELP
  const [helpOpen, setHelpOpen] = useState(false)
  const helpRef = useRef<HTMLDivElement>(null)
  const closeHelp = useCallback(() => setHelpOpen(false), [])
  useDismiss(helpOpen, helpRef, closeHelp)

  return (
    <div className="glass surface-in mb-1 flex items-center gap-2 rounded-card px-2.5 py-1.5 text-small">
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
          className={`grid size-7 touch:size-9 cursor-pointer place-items-center rounded-lg transition-colors ${helpOpen ? 'bg-raised text-ink' : 'text-ink-dim hover:bg-well hover:text-ink'}`}
          aria-label={t('3D surface controls help')}
          aria-expanded={helpOpen}
          onClick={() => setHelpOpen((o) => !o)}
        >
          <Info className="size-3.5" />
        </button>
        {helpOpen && (
          <dl className="glass surface-in absolute bottom-9 touch:bottom-11 left-0 z-20 grid w-max max-w-[280px] grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-card p-2.5 text-small">
            {help.map(([keys, does]) => (
              <div key={keys} className="contents">
                <dt className="font-semibold text-ink">{t(keys)}</dt>
                <dd className="text-ink-dim">{t(does)}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  )
}
