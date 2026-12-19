// Controls of the tilted 3D surface: how to move it, a way back to the starting view, and
// what's under it. In the tab on the bar of people (see `FullMap`).

import { t } from '../i18n'
import { House, Info, Pickaxe, RotateCcw } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import type { Map3D } from '../lib/map3d'
import { useTouch } from '../lib/touch'
import { turnView, useStartBearing, useUnderground } from '../state/view3d'
import { FlyHint, FlyKeys } from './FlyKeys'
import { useDismiss } from './useDismiss'

/** How to get about, one line each: what to press, and what it does. The keys to fly come after. */
const SURFACE_HELP: readonly [keys: string, does: string][] = [
  ['Drag', 'Move the map'],
  ['Right-drag', 'Look around'],
  ['Scroll', 'Zoom'],
  ['Click', "Open what's there"],
]
const SURFACE_TOUCH_HELP: readonly [keys: string, does: string][] = [
  ['Drag', 'Move the map'],
  ['Two fingers', 'Turn, tilt and zoom'],
  ['Tap', "Open what's there"],
]

const BUTTON = 'flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 touch:py-2 text-ink-dim transition-colors hover:bg-hover hover:text-ink'

export function Surface3DControls({ data }: { data: Map3D }) {
  const [, showUnderground] = useUnderground(data)
  const start = useStartBearing()
  const touch = useTouch()
  const help = touch ? SURFACE_TOUCH_HELP : SURFACE_HELP
  const [helpOpen, setHelpOpen] = useState(false)
  const helpRef = useRef<HTMLDivElement>(null)
  const closeHelp = useCallback(() => setHelpOpen(false), [])
  useDismiss(helpOpen, helpRef, closeHelp)

  return (
    <div className="relative flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-small">
      <FlyHint />
      <button
        type="button"
        className={BUTTON}
        title={t('Back to how the map faced and tilted at the start')}
        onClick={() => turnView(start)}
      >
        <RotateCcw className="size-3.5" /> {t('Reset view')}
      </button>
      {/* The Long Dark's buildings, caves and mines are beside its land, not under it. */}
      {data.underground && (
        <button
          type="button"
          className={BUTTON}
          title={data.underground.apart ? t('Show the insides of buildings, caves and mines') : t('Show the caves, burrows and buildings under the ground')}
          onClick={() => showUnderground(true)}
        >
          {data.underground.apart ? <House className="size-3.5" /> : <Pickaxe className="size-3.5" />}{' '}
          {data.underground.apart ? t('Interiors') : t('Underground')}
        </button>
      )}
      {/* With a controller, the bar at the bottom says this. */}
      <div ref={helpRef} className="controller:hidden">
        <button
          type="button"
          className={`grid size-7 touch:size-9 cursor-pointer place-items-center rounded-lg transition-colors ${helpOpen ? 'bg-raised text-ink' : 'text-ink-dim hover:bg-hover hover:text-ink'}`}
          aria-label={t('3D surface controls help')}
          aria-expanded={helpOpen}
          onClick={() => setHelpOpen((o) => !o)}
        >
          <Info className="size-3.5" />
        </button>
        {helpOpen && (
          <div className="glass surface-in absolute bottom-full left-1/2 z-20 mb-3 w-max max-w-[300px] -translate-x-1/2 rounded-card p-2.5 text-small">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {help.map(([keys, does]) => (
                <div key={keys} className="contents">
                  <dt className="font-semibold text-ink">{t(keys)}</dt>
                  <dd className="text-ink-dim">{t(does)}</dd>
                </div>
              ))}
            </dl>
            {!touch && (
              <div className="mt-2 text-ink-dim">
                <FlyKeys mouse={false} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
