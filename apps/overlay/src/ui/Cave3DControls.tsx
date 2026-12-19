// Controls of the underground 3D view: which place to look at, how much to cut away from
// above (to see the levels under the one you're on), and the ground surface. In the tab on the
// bar of people (see `FullMap`), which grows a row where they don't fit in one.

import { t, useNameOrder } from '../i18n'
import { Box, Info, Mountain, RotateCcw, Square } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { undergroundAreas, type Map3D } from '../lib/map3d'
import { useTouch } from '../lib/touch'
import { lookOutside } from '../state/outside'
import { useStore } from '../state/store'
import { clipAbove, clipHeight, isUnderground, useUnderground, useView3D, type Clip } from '../state/view3d'
import { Switch } from './controls'
import { FlyHint, FlyKeys } from './FlyKeys'
import { useDismiss } from './useDismiss'

const HELP = 'Drag to move · Shift-drag to turn · Right-drag to look around · Scroll to zoom · Double-click to look at a spot · Right-click for the menu'
const TOUCH_HELP = 'Drag to turn · Two fingers to move and zoom · Double-tap to look at a spot · Press and hold for the menu'

/** Cut short where the tab is narrow, with the whole name on hover. */
const SELECT = 'min-w-0 truncate cursor-pointer rounded-md bg-well px-1.5 py-1 touch:py-2 text-small text-ink outline-none'

/** How much is cut away from above, to see the levels below. */
const CUT_AWAY: { id: Clip['mode']; label: string; title: string }[] = [
  { id: 'auto', label: 'Above me', title: 'Hide what is above your level while you are underground, else above where you look' },
  { id: 'height', label: 'Height', title: 'Hide everything above a height you pick' },
  { id: 'off', label: 'Nothing', title: 'Show every level' },
]

const VIEW_BUTTON = 'flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 touch:py-2 text-ink-dim transition-colors hover:bg-hover hover:text-ink'

export function Cave3DControls({ data }: { data: Map3D }) {
  const { clip, ground, current, tilt, setClip, setGround, focusArea, tiltTo } = useView3D()
  const [, showUnderground] = useUnderground(data)
  const up = useStore((s) => s.map?.projection.up ?? 'y')
  const areas = undergroundAreas(data)
  const apart = !!data.underground?.apart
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
    const from = (clip.mode === 'auto' ? clipHeight(clip, player, game?.unitsPerMeter ?? 1, clipAbove(data)) : null) ?? (low + high) / 2
    setClip({ mode: 'height', height: Math.round(Math.min(Math.max(from, low), high)) })
  }

  const look = (id: string) => {
    focusArea(id)
    // A height from one place can cut all of another away.
    const top = areas.find((a) => a.id === id)?.max[axis]
    if (clip.mode === 'height' && id !== current && top !== undefined) setClip({ mode: 'height', height: Math.ceil(top) })
  }

  const goOutside = () => {
    showUnderground(false)
    if (apart && area) lookOutside(data, area)
  }

  const activeTilt = tilt?.view ?? 'angled'
  const cutAway = CUT_AWAY.find((o) => o.id === clip.mode)!

  return (
    // A pixel more than the row needs: with the interface scaled by a fraction (1440p fits it
    // 1.155 times) the row came out a fraction of a pixel short of itself, and its last button
    // wrapped alone. Narrower than that, it still wraps where it must. WebKit (Linux) doesn't
    // know calc-size() and lays it out as before.
    <div className="relative flex w-[calc-size(max-content,size_+_1px)] max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 text-small">
      <FlyHint />
      {/* Elsewhere the map's own layers are what's switched (see the view tab). */}
      {data.underground && (
        <button type="button" className={VIEW_BUTTON} title={apart ? t('Back to the land outside') : t('Back above the ground')} onClick={goOutside}>
          <Mountain className="size-3.5" /> {apart ? t('Outside') : t('Surface')}
        </button>
      )}

      <select
        value={current ?? ''}
        onChange={(e) => e.target.value && look(e.target.value)}
        aria-label={t('Place to look at')}
        title={area ? t(area.name) : undefined}
        className={`${SELECT} max-w-[260px]`}
      >
        {!current && <option value="">{t('Pick a place…')}</option>}
        {sorted.map((a) => (
          <option key={a.id} value={a.id} className="bg-panel">
            {t(a.name)}
          </option>
        ))}
      </select>

      <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
        <span className="text-ink-dim">{t('Cut away')}</span>
        {/* A list rather than a row of buttons: it fits the tab however narrow the map is. */}
        <select
          value={clip.mode}
          onChange={(e) => setMode(e.target.value as Clip['mode'])}
          aria-label={t('Cut away from above')}
          title={`${t(cutAway.label)}: ${t(cutAway.title)}`}
          className={`${SELECT} max-w-[180px]`}
        >
          {CUT_AWAY.map((o) => (
            <option key={o.id} value={o.id} title={t(o.title)} className="bg-panel">
              {t(o.label)}
            </option>
          ))}
        </select>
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
            <span className="w-9 text-right text-small tabular-nums text-ink-dim">{Math.round(clip.height)}</span>
          </div>
        )}
      </div>

      {/* Places apart from the land have no ground over them. */}
      {!apart && (
        <label className="flex cursor-pointer items-center gap-2">
          <span className="text-ink-dim">{t('Ground')}</span>
          <Switch checked={ground} onChange={setGround} label={t('Show the ground surface')} />
        </label>
      )}

      <div className="flex items-center gap-1 rounded-lg bg-well p-0.5">
        <button
          type="button"
          className={`flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 touch:py-2 transition-colors ${activeTilt === 'top' ? 'bg-raised text-accent' : 'text-ink-dim hover:text-ink'}`}
          title={t('Look straight down, north up')}
          aria-pressed={activeTilt === 'top'}
          onClick={() => tiltTo('top')}
        >
          <Square className="size-3.5" /> {t('Top')}
        </button>
        <button
          type="button"
          className={`flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 touch:py-2 transition-colors ${activeTilt === 'angled' ? 'bg-raised text-accent' : 'text-ink-dim hover:text-ink'}`}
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

      {/* Over the whole tab, wherever the controls wrap. With a controller, the bar at the
          bottom says this. */}
      <div ref={helpRef} className="controller:hidden">
        <button
          type="button"
          className={`grid size-7 touch:size-9 cursor-pointer place-items-center rounded-lg transition-colors ${helpOpen ? 'bg-raised text-ink' : 'text-ink-dim hover:bg-hover hover:text-ink'}`}
          title={help}
          aria-label={t('3D controls help')}
          aria-expanded={helpOpen}
          onClick={() => setHelpOpen((o) => !o)}
        >
          <Info className="size-3.5" />
        </button>
        {helpOpen && (
          <div className="glass surface-in absolute bottom-full left-1/2 z-20 mb-3 w-[260px] -translate-x-1/2 rounded-field p-2.5 text-small leading-relaxed text-ink-dim">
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
