// Controls of the underground 3D view: which place to look at, how much to cut away from
// above (to see the levels under the one you're on), and the ground surface.

import { t, useNameOrder } from '../i18n'
import { Box, Info, Mountain, RotateCcw, Square } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { undergroundAreas, type Map3D } from '../lib/map3d'
import { useTouch } from '../lib/touch'
import { useStore } from '../state/store'
import { clipHeight, isUnderground, useUnderground, useView3D, type Clip } from '../state/view3d'
import { Segmented, Switch } from './controls'
import { FlyHint, FlyKeys } from './FlyKeys'
import { useDismiss } from './useDismiss'

const HELP = 'Drag to move · Shift-drag to turn · Right-drag to look around · Scroll to zoom · Double-click to look at a spot · Right-click for the menu'
const TOUCH_HELP = 'Drag to turn · Two fingers to move and zoom · Double-tap to look at a spot · Press and hold for the menu'

const VIEW_BUTTON = 'flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 touch:py-2 text-ink-dim transition-colors hover:bg-white/10 hover:text-ink'

export function Cave3DControls({ data }: { data: Map3D }) {
  const { clip, ground, current, tilt, setClip, setGround, focusArea, tiltTo } = useView3D()
  const [, showUnderground] = useUnderground(data)
  const up = useStore((s) => s.map?.projection.up ?? 'y')
  const areas = undergroundAreas(data)
  const area = areas.find((a) => a.id === current) ?? null
  const axis = { x: 0, y: 1, z: 2 }[up]
  const low = area ? Math.floor(area.min[axis]) : 0
  const high = area ? Math.ceil(area.max[axis]) : 0
  const compare = useNameOrder()
  const sorted = useMemo(() => [...areas].sort((a, b) => compare(t(a.name), t(b.name))), [areas, compare])
  const touch = useTouch()
  const help = t(touch ? TOUCH_HELP : HELP)
  const [helpOpen, setHelpOpen] = useState(false)
  const helpRef = useRef<HTMLDivElement>(null)
  const closeHelp = useCallback(() => setHelpOpen(false), [])
  useDismiss(helpOpen, helpRef, closeHelp)

  const setMode = (mode: Clip['mode']) => {
    if (mode !== 'height') return setClip({ mode })
    // Start the slider where the cut is now, else halfway down the area in view.
    const { snapshot, game } = useStore.getState()
    const local = snapshot?.local
    const player = local && isUnderground(data, local) ? local.position[up] : null
    const from = (clip.mode === 'auto' ? clipHeight(clip, player, game?.unitsPerMeter ?? 1) : null) ?? (low + high) / 2
    setClip({ mode: 'height', height: Math.round(Math.min(Math.max(from, low), high)) })
  }

  const look = (id: string) => {
    focusArea(id)
    // A height from one place can cut all of another away.
    const top = areas.find((a) => a.id === id)?.max[axis]
    if (clip.mode === 'height' && id !== current && top !== undefined) setClip({ mode: 'height', height: Math.ceil(top) })
  }

  const activeTilt = tilt?.view ?? 'angled'

  return (
    <div className="glass surface-in relative mb-1 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl px-3 py-2 text-[12.5px]">
      <FlyHint />
      {/* Elsewhere the map's own layers are what's switched (see `TopBar`). */}
      {data.underground && (
        <button type="button" className={VIEW_BUTTON} title={t('Back above the ground')} onClick={() => showUnderground(false)}>
          <Mountain className="size-3.5" /> {t('Surface')}
        </button>
      )}

      <select
        value={current ?? ''}
        onChange={(e) => e.target.value && look(e.target.value)}
        aria-label={t('Place to look at')}
        className="max-w-[180px] cursor-pointer rounded-md bg-black/30 px-1.5 py-1 touch:py-2 text-[12.5px] text-ink outline-none"
      >
        {!current && <option value="">{t('Pick a place…')}</option>}
        {sorted.map((a) => (
          <option key={a.id} value={a.id} className="bg-panel-solid">
            {t(a.name)}
          </option>
        ))}
      </select>

      <div className="flex items-center gap-2">
        <span className="text-ink-dim">{t('Cut away')}</span>
        <Segmented
          label={t('Cut away from above')}
          value={clip.mode}
          onChange={setMode}
          options={[
            { id: 'auto', label: 'Above me', title: 'Hide what is above your level while you are underground' },
            { id: 'height', label: 'Height', title: 'Hide everything above a height you pick' },
            { id: 'off', label: 'Nothing', title: 'Show every level' },
          ]}
        />
        {clip.mode === 'height' && area && (
          <div className="flex items-center gap-1.5">
            <input
              type="range"
              aria-label={t('Cut height')}
              title={t('Cut at height {{height}}', { height: Math.round(clip.height) })}
              className="w-28"
              min={low}
              max={high}
              step={0.5}
              value={Math.min(Math.max(clip.height, low), high)}
              onChange={(e) => setClip({ mode: 'height', height: Number(e.target.value) })}
            />
            <span className="w-9 text-right text-[11.5px] tabular-nums text-ink-dim">{Math.round(clip.height)}</span>
          </div>
        )}
      </div>

      <label className="flex cursor-pointer items-center gap-2">
        <span className="text-ink-dim">{t('Ground')}</span>
        <Switch checked={ground} onChange={setGround} label={t('Show the ground surface')} />
      </label>

      <div className="flex items-center gap-1 rounded-lg bg-black/30 p-0.5">
        <button
          type="button"
          className={`flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 touch:py-2 transition-colors ${activeTilt === 'top' ? 'bg-white/15 text-ink' : 'text-ink-dim hover:text-ink'}`}
          title={t('Look straight down, north up')}
          aria-pressed={activeTilt === 'top'}
          onClick={() => tiltTo('top')}
        >
          <Square className="size-3.5" /> {t('Top')}
        </button>
        <button
          type="button"
          className={`flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 touch:py-2 transition-colors ${activeTilt === 'angled' ? 'bg-white/15 text-ink' : 'text-ink-dim hover:text-ink'}`}
          title={t('Look at an angle, to see the levels')}
          aria-pressed={activeTilt === 'angled'}
          onClick={() => tiltTo('angled')}
        >
          <Box className="size-3.5" /> {t('Angled')}
        </button>
      </div>

      <button
        type="button"
        className={`${VIEW_BUTTON} disabled:cursor-not-allowed disabled:opacity-40`}
        disabled={!current}
        title={t('Back to the whole place')}
        onClick={() => current && focusArea(current)}
      >
        <RotateCcw className="size-3.5" /> {t('Reset')}
      </button>

      {/* On a small screen the controls wrap and the button can be at their left end: there the
          text goes by the whole panel, or the sidebar would cover it. With a controller, the bar
          at the bottom says this. */}
      <div ref={helpRef} className="relative touch:static controller:hidden">
        <button
          type="button"
          className={`grid size-7 touch:size-9 cursor-pointer place-items-center rounded-lg transition-colors ${helpOpen ? 'bg-white/15 text-ink' : 'text-ink-faint hover:bg-white/10 hover:text-ink'}`}
          title={help}
          aria-label={t('3D controls help')}
          aria-expanded={helpOpen}
          onClick={() => setHelpOpen((o) => !o)}
        >
          <Info className="size-3.5" />
        </button>
        {helpOpen && (
          <div className="glass surface-in absolute bottom-9 touch:bottom-full right-0 z-20 touch:mb-2 w-[260px] rounded-xl p-2.5 text-[11.5px] leading-relaxed text-ink-dim">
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
