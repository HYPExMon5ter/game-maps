// Edit mode: move and resize the floating map and the mini-map by dragging them or their
// corners, or with sliders. While dragging, only the elements' styles change; settings are
// saved when the drag ends, so nothing but the element itself has to keep up.

import { t } from '../i18n'
import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { useControllerFocus } from '../lib/focusNav'
import { HUD_MARGIN } from '../lib/hudLayout'
import { anchoredRect, anchorOf, fitRect, HANDLES, moveRect, resizeRect, resizeSquare, scaleRect, toFractions, type Handle, type Rect, type Size } from '../lib/layout'
import { maxMinimapSize, MIN_MINIMAP_SIZE, minimapSize, scaledMinimap } from '../lib/minimap'
import { useUiScale } from '../lib/uiScale'
import { DEFAULT_SETTINGS } from '../settings/model'
import { setMinimapLayout, useGameHud, useMapFills, useSettings } from '../settings/store'
import { useStore } from '../state/store'
import { Button, Switch } from './controls'
import { applyRect, trackDrag } from './dragRect'

const HANDLE_STYLE: Record<Handle, string> = {
  nw: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize',
  n: 'left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize',
  ne: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize',
  e: 'right-0 top-1/2 translate-x-1/2 -translate-y-1/2 cursor-ew-resize',
  se: 'right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize',
  s: 'left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-ns-resize',
  sw: 'left-0 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize',
  w: 'left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize',
}

/** A box the user can drag around and resize by its edges. */
function EditBox({
  boxRef,
  rect,
  screen,
  min,
  max,
  label,
  round = false,
  onCommit,
}: {
  /** What moves along with the box, besides the box. */
  boxRef?: RefObject<HTMLElement | null>
  rect: Rect
  screen: Size
  min: Size
  max: Size
  label: string
  /** A circle, which stays as wide as it is high. */
  round?: boolean
  onCommit: (r: Rect) => void
}) {
  const resize = round ? resizeSquare : resizeRect
  const self = useRef<HTMLDivElement>(null)
  const begin = (e: ReactPointerEvent, next: (start: Rect, dx: number, dy: number) => Rect) => {
    let current = rect
    // A handle's drag isn't also a drag of the box it sits on.
    e.stopPropagation()
    trackDrag(
      e,
      (dx, dy) => {
        current = next(rect, dx, dy)
        applyRect(self.current, current)
        applyRect(boxRef?.current ?? null, current)
      },
      () => onCommit(current),
    )
  }
  return (
    <div
      ref={self}
      className={`pointer-events-auto absolute cursor-move touch-none outline-3 outline-you ${round ? 'rounded-full' : 'rounded-card'}`}
      style={rect}
      onPointerDown={(e) => begin(e, (s, dx, dy) => moveRect(s, dx, dy, screen))}
    >
      <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-panel px-3 py-1 text-body font-semibold whitespace-nowrap text-ink shadow-surface select-none">{label}</span>
      {HANDLES.map((h) => (
        <span
          key={h}
          data-handle={h}
          className={`absolute size-5 rounded-full border-3 border-you bg-white touch:size-7 touch:before:absolute touch:before:-inset-2.5 ${HANDLE_STYLE[h]}`}
          onPointerDown={(e) => begin(e, (s, dx, dy) => resize(s, h, dx, dy, min, max, screen))}
        />
      ))}
    </div>
  )
}

/** A slider on one line with its name. It applies its value as it moves; `onCommit` saves what's only shown until it's released. */
function LineSlider({ label, name, value, min, max, onInput, onCommit }: { label: string; /** What it's for, where `label` alone doesn't say. */ name: string; value: number; min: number; max: number; onInput: (v: number) => void; onCommit?: (v: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null)
  const shown = draft ?? value
  const commit = () => {
    if (draft === null) return
    setDraft(null)
    onCommit?.(draft)
  }
  return (
    <label className="flex items-center gap-3 text-body">
      <span className="min-w-20 flex-1">{label}</span>
      <input
        type="range"
        aria-label={name}
        aria-valuetext={`${Math.round(shown * 100)}%`}
        className="w-32 shrink-0"
        style={{ '--fill': `${((shown - min) / (max - min)) * 100}%` } as CSSProperties}
        min={min}
        max={max}
        step={0.005}
        value={shown}
        onChange={(e) => {
          const v = Number(e.target.value)
          setDraft(v)
          onInput(v)
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
    </label>
  )
}

/** `title`: it switches everything below it. */
function LineSwitch({ label, title, checked, onChange }: { label: string; title?: boolean; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-7 cursor-pointer items-center justify-between gap-3 text-body touch:min-h-10">
      {title ? <h3 className="font-display text-title font-semibold">{label}</h3> : label}
      <Switch label={label} checked={checked} onChange={onChange} />
    </label>
  )
}

/** Everything edit mode draws, above the map. `panelRef` is the floating map itself. */
export function LayoutEditor({ panelRef, panel, screen, minPanel }: { panelRef: RefObject<HTMLDivElement | null>; panel: Rect; screen: Size; minPanel: Size }) {
  const uiScale = useUiScale()
  const { setUi, setHud } = useSettings.getState()
  const gameId = useStore((s) => s.game?.id)
  const gameName = useStore((s) => s.game?.name)
  const opacity = useSettings((s) => s.ui.opacity)
  const hud = useGameHud(gameId)
  const maximized = useMapFills()
  const controls = useRef<HTMLDivElement>(null)
  useControllerFocus(controls)
  const close = () => useStore.getState().setEditingLayout(false)
  const miniRef = useRef<HTMLDivElement>(null)
  const size = minimapSize(hud, screen)
  const mini = anchoredRect(hud.anchor, size, screen, HUD_MARGIN)
  const miniMax = maxMinimapSize(screen)
  const miniMin = { width: MIN_MINIMAP_SIZE, height: MIN_MINIMAP_SIZE }

  const savePanel = (r: Rect) => setUi({ mapPanel: toFractions(r, screen) })
  const saveMini = (r: Rect) => setMinimapLayout(gameId, { width: Math.round(r.width), height: Math.round(r.height), anchor: anchorOf(r, screen, HUD_MARGIN) })
  const panelAt = (share: number) => {
    const width = share * screen.width
    return fitRect(scaleRect(panel, width, Math.max(minPanel.height, (panel.height / panel.width) * width), screen), screen)
  }
  const miniAt = (share: number) => anchoredRect(hud.anchor, scaledMinimap(size, share, screen), screen, HUD_MARGIN)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const reset = () => {
    setUi({ mapPanel: DEFAULT_SETTINGS.mapPanel, mapMaximized: DEFAULT_SETTINGS.mapMaximized })
    setMinimapLayout(gameId, { anchor: DEFAULT_SETTINGS.hud.anchor, width: DEFAULT_SETTINGS.hud.width, height: DEFAULT_SETTINGS.hud.height })
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-50">
      <div className="absolute inset-0 bg-shade" />
      {!maximized && <EditBox boxRef={panelRef} rect={panel} screen={screen} min={minPanel} max={screen} label={t('Map')} onCommit={savePanel} />}
      {hud.minimap && (
        <div ref={miniRef}>
          <EditBox rect={mini} screen={screen} min={miniMin} max={miniMax} label={t('Mini-map')} round={hud.shape === 'round'} onCommit={saveMini} />
        </div>
      )}
      {/* Outside the map's own scaled layer, so it takes the interface size itself. In the
          middle, where neither of them has its corners. */}
      <div
        ref={controls}
        data-modal
        role="group"
        aria-label={t('Size and position')}
        className="glass scroll-thin pointer-events-auto absolute bottom-6 left-1/2 max-h-[calc(100%-48px)] w-[620px] max-w-[calc(100%-24px)] -translate-x-1/2 overflow-y-auto rounded-card px-4 pt-3 pb-3.5 controller:bottom-16"
        style={{ zoom: uiScale }}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line pb-3">
          <p className="min-w-48 flex-1">
            <b className="block text-name font-semibold">{t('Drag things where you want them')}</b>
            {gameName && <span className="block text-small text-ink-dim">{t("The mini-map's place is kept for {{game}}", { game: gameName })}</span>}
          </p>
          <Button onClick={reset}>
            <RotateCcw className="size-4" /> {t('Reset')}
          </Button>
          <Button tone="primary" data-first onClick={close}>
            {t('Done')}
          </Button>
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-x-8 gap-y-3 pt-2.5">
          <section className="space-y-1">
            <h3 className="flex min-h-7 items-center font-display text-title font-semibold">{t('Map')}</h3>
            {!maximized && (
              <LineSlider
                label={t('Size')}
                name={t('Map size')}
                value={panel.width / screen.width}
                min={Math.min(minPanel.width / screen.width, 1)}
                max={1}
                onInput={(v) => applyRect(panelRef.current, panelAt(v))}
                onCommit={(v) => savePanel(panelAt(v))}
              />
            )}
            <LineSlider label={t('See-through')} name={t('See-through map')} value={1 - opacity} min={0} max={0.6} onInput={(v) => setUi({ opacity: 1 - v })} />
            <LineSwitch label={t('Fill the screen')} checked={maximized} onChange={(mapMaximized) => setUi({ mapMaximized })} />
          </section>
          <section className="space-y-1">
            <LineSwitch title label={t('Mini-map')} checked={hud.minimap} onChange={(minimap) => setHud({ minimap })} />
            {hud.minimap && (
              <>
                <LineSlider
                  label={t('Size')}
                  name={t('Mini-map size')}
                  value={size.width / miniMax.width}
                  min={MIN_MINIMAP_SIZE / miniMax.width}
                  max={1}
                  onInput={(v) => applyRect(miniRef.current?.firstElementChild as HTMLElement, miniAt(v))}
                  onCommit={(v) => saveMini(miniAt(v))}
                />
                <LineSlider label={t('See-through')} name={t('See-through mini-map')} value={1 - hud.opacity} min={0} max={0.7} onInput={(v) => setHud({ opacity: 1 - v })} />
                <LineSwitch label={t('Turn with your view')} checked={hud.rotateWithPlayer} onChange={(rotateWithPlayer) => setHud({ rotateWithPlayer })} />
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
