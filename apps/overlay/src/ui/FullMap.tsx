// The full map: one sheet of paper with the legend at its left, the map inset in it, and the
// settings at its right while they're open. Over the game (sized and see-through as the
// settings say), or filling the map window.

import { AlertCircle, Check, X } from 'lucide-react'
import { Activity, Children, lazy, Suspense, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AddonsManagerHost } from '../addons/AddonsManager'
import { GuideHost } from '../addons/GuideHost'
import { closeGuide, useGuide, useGuideShown } from '../addons/state'
import { t } from '../i18n'
import type { Pin } from '../lib/game'
import { fitRect, HANDLES, minMapPanel, moveRect, resizeRect, toFractions, toPixels, type Handle, type Rect, type Size } from '../lib/layout'
import { bottomTab, mapArea } from '../lib/mapEdges'
import { personLabel, selectPeople, YOU } from '../lib/party/people'
import { toastMs } from '../lib/toast'
import { useUiScale, useWindowSize } from '../lib/uiScale'
import { IS_MAP_WINDOW } from '../lib/view'
import { Cave3DView } from '../map/Cave3DView'
import { MapView } from '../map/MapView'
import { centeredPanel } from '../settings/model'
import { useMapFills, useSettings } from '../settings/store'
import { closeList, stopPlacing, useMapUi, type PeopleDrag } from '../state/mapUi'
import { selectHasCard, useStore } from '../state/store'
import { use3DMode, use3DUpdateToast, useMap3D, useView3D } from '../state/view3d'
import { MapCard } from './cards/MapCard'
import { Cave3DControls } from './Cave3DControls'
import { Surface3DControls } from './Surface3DControls'
import { Button, Kbd } from './controls'
import { ControllerCursor, ControllerHints } from './ControllerHints'
import { applyRect, trackDrag } from './dragRect'
import { Download3D } from './Download3D'
import { EdgeDrawer } from './EdgeDrawer'
import { MapScale } from './MapScale'
import { CornerTab, LegendHandle, TitleTab, ViewTab } from './MapTabs'
import { MissingMap } from './MissingMap'
import { FogTip } from './Onboarding'
import { Tray } from './people/Tray'
import { SettingsPanel } from './SettingsPanel'
import { Sidebar } from './Sidebar'
import { SyncRequests } from './SyncRequests'
import { TravelPrompt } from './TravelPrompt'
import { LinkProblem } from './WorldMenu'

const LayoutEditor = lazy(() => import('./LayoutEditor').then((m) => ({ default: m.LayoutEditor })))
const PinEditor = lazy(() => import('./PinEditor').then((m) => ({ default: m.PinEditor })))

/** The sheet's parts, in interface pixels: the legend's width, the map's inset, the settings' width. */
const LEGEND = 290
const INSET = 10
const SETTINGS = 620
/** The map keeps at least this much room (interface pixels) beside the settings: the legend makes way. */
const MAP_BESIDE_SETTINGS = 640
/** What the tabs at the map's edges cover, for fitting things into view (interface pixels), and
 * what's left of one tucked away. */
const TABS = { top: 48, bottom: 90, left: 20, right: 60 }
const TUCKED = 24

/**
 * Where the map is as nobody has moved it: nearly the whole screen, but on a wide one no wider
 * than a map wants, so the game stays in sight beside it.
 */
function defaultRect(screen: Size): Rect {
  const height = screen.height * 0.9
  const width = Math.min(screen.width * 0.94, height * 1.86)
  return { left: (screen.width - width) / 2, top: (screen.height - height) / 2, width, height }
}

const DEFAULT_PANEL = JSON.stringify(centeredPanel(0.8))

/** Where each edge and corner of the floating map is grabbed to resize it. */
const GRIP_STYLE: Record<Handle, string> = {
  n: 'inset-x-4 top-0 h-1.5 touch:h-3 cursor-ns-resize',
  s: 'inset-x-4 bottom-0 h-1.5 touch:h-3 cursor-ns-resize',
  e: 'inset-y-4 right-0 w-1.5 touch:w-3 cursor-ew-resize',
  w: 'inset-y-4 left-0 w-1.5 touch:w-3 cursor-ew-resize',
  nw: 'left-0 top-0 size-4 touch:size-6 cursor-nwse-resize',
  ne: 'right-0 top-0 size-4 touch:size-6 cursor-nesw-resize',
  se: 'bottom-0 right-0 size-4 touch:size-6 cursor-nwse-resize',
  sw: 'bottom-0 left-0 size-4 touch:size-6 cursor-nesw-resize',
}

/** What in the title does something itself, so pressing it doesn't move the map. */
const BAR_CONTROLS = 'button, a, input, select, textarea, [data-menu]'

/**
 * The floating map moves and resizes like a window: dragged by its title, resized by its
 * edges and corners. Saved when the drag ends (see `ui/dragRect`).
 */
function usePanelDrag(panelRef: RefObject<HTMLDivElement | null>, rect: Rect, screen: Size, min: Size) {
  const begin = (e: ReactPointerEvent, next: (dx: number, dy: number) => Rect) => {
    let current = rect
    trackDrag(
      e,
      (dx, dy) => {
        current = next(dx, dy)
        applyRect(panelRef.current, current)
      },
      () => {
        if (current !== rect) useSettings.getState().setUi({ mapPanel: toFractions(current, screen) })
      },
    )
  }
  return {
    move: (e: ReactPointerEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest(BAR_CONTROLS)) return
      begin(e, (dx, dy) => moveRect(rect, dx, dy, screen))
    },
    resize: (handle: Handle) => (e: ReactPointerEvent) => {
      if (e.button !== 0) return
      begin(e, (dx, dy) => resizeRect(rect, handle, dx, dy, min, screen, screen))
    },
  }
}

/** Takes back the last thing opened, as Esc and the controller's back button do. */
function useDismissals(editing: Pin | null, closeEditor: () => void, settingsOpen: boolean, closeSettings: () => void) {
  useEffect(() => {
    const onDismiss = (e: Event) => {
      const ui = useMapUi.getState()
      const s = useStore.getState()
      const view = useView3D.getState()
      const steps: [boolean, () => void][] = [
        [ui.placing !== null, stopPlacing],
        [ui.list !== null, closeList],
        [editing !== null, closeEditor],
        [useGuide.getState().open, closeGuide],
        [view.offer !== null, () => view.setOffer(null)],
        [settingsOpen, closeSettings],
        [s.editingLayout, () => s.setEditingLayout(false)],
        [selectHasCard(s), s.clearSelection],
      ]
      const step = steps.find(([open]) => open)
      if (!step) return
      step[1]()
      e.preventDefault()
    }
    window.addEventListener('gm:dismiss', onDismiss)
    return () => window.removeEventListener('gm:dismiss', onDismiss)
  }, [editing, closeEditor, settingsOpen, closeSettings])
}

export function FullMap() {
  const opacity = useSettings((s) => (IS_MAP_WINDOW ? 1 : s.ui.opacity))
  const fills = useMapFills() || IS_MAP_WINDOW
  const mapPanel = useSettings((s) => s.ui.mapPanel)
  const screen = useWindowSize()
  const panelRef = useRef<HTMLDivElement>(null)
  const editingLayout = useStore((s) => s.editingLayout)
  const uiScale = useUiScale()
  const minPanel = useMemo(() => minMapPanel(uiScale), [uiScale])
  const rect = useMemo(() => {
    if (fills) return { left: 0, top: 0, ...screen }
    const r = JSON.stringify(mapPanel) === DEFAULT_PANEL ? defaultRect(screen) : fitRect(toPixels(mapPanel, screen), screen)
    return fitRect({ ...r, width: Math.max(r.width, minPanel.width), height: Math.max(r.height, minPanel.height) }, screen)
  }, [mapPanel, screen, fills, minPanel])
  const [editing, setEditing] = useState<Pin | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [legendOpen, setLegendOpen] = useState(true)
  const shown = useStore((s) => IS_MAP_WINDOW || s.mode === 'open')
  const closeEditor = useMemo(() => () => setEditing(null), [])
  const closeSettings = useMemo(() => () => setSettingsOpen(false), [])
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        // Something was picked (on the map, in a list, from search): its card is on the map,
        // which the settings make room for.
        if (selectHasCard(s) && (s.selectedPinId !== prev.selectedPinId || s.selectedLiveId !== prev.selectedLiveId || s.selectedSpot !== prev.selectedSpot)) setSettingsOpen(false)
        // The map was closed with its key: it comes back as a map, not mid-task.
        if (!IS_MAP_WINDOW && prev.mode === 'open' && s.mode !== 'open') {
          useMapUi.setState({ placing: null, list: null, drag: null })
          useView3D.getState().setOffer(null)
          if (s.editingLayout) s.setEditingLayout(false)
        }
      }),
    [],
  )
  // From the keys in App.tsx and the controller.
  useEffect(() => {
    const onToggleLegend = () => setLegendOpen((open) => !open)
    const onToggleSettings = () => setSettingsOpen((open) => !open)
    window.addEventListener('gm:toggle-sidebar', onToggleLegend)
    window.addEventListener('gm:toggle-settings', onToggleSettings)
    return () => {
      window.removeEventListener('gm:toggle-sidebar', onToggleLegend)
      window.removeEventListener('gm:toggle-settings', onToggleSettings)
    }
  }, [])
  useDismissals(editing, closeEditor, settingsOpen, closeSettings)

  // The settings are always beside the map: what they change is on it. Without room for both,
  // they take the legend's room.
  const legendShown = legendOpen && !(settingsOpen && rect.width / uiScale - LEGEND - SETTINGS - 3 * INSET < MAP_BESIDE_SETTINGS)
  const left = (legendShown ? LEGEND : INSET) * uiScale
  const right = (settingsOpen ? SETTINGS + 2 * INSET : INSET) * uiScale
  const room = (rect.width - left - right) / uiScale
  const tucked = useSettings((s) => s.ui.tuckedEdges)
  const fitPadding = useMemo(() => {
    const edge = (side: 'top' | 'bottom' | 'right') => (tucked.includes(side) ? TUCKED : TABS[side]) * uiScale
    return { top: edge('top'), bottom: edge('bottom'), left: TABS.left * uiScale, right: edge('right') }
  }, [uiScale, tucked])
  const drag = usePanelDrag(panelRef, rect, screen, minPanel)
  // The map window is moved and resized by its own frame.
  const floating = !fills
  const toggleFill = (e: ReactMouseEvent) => {
    if (!(e.target as HTMLElement).closest(BAR_CONTROLS)) useSettings.getState().setUi({ mapMaximized: !fills })
  }
  const mode3d = use3DMode()
  const data3d = useMap3D()
  const caves = mode3d === 'caves' && !!data3d
  use3DUpdateToast(shown && mode3d !== null)
  const guideShown = useGuideShown(useStore((s) => s.game?.id))

  return (
    <div className="relative h-full w-full">
      <div ref={panelRef} className="sheet absolute overflow-hidden bg-panel text-ink" style={{ ...rect, opacity, borderRadius: fills ? 0 : `calc(var(--radius-panel) * ${uiScale})` }}>
        <Activity mode={shown ? 'visible' : 'hidden'}>
          {legendShown && (
            <div data-interface data-area="sidebar" className="absolute inset-y-0 left-0" style={{ width: LEGEND * uiScale }}>
              <div className="h-full w-[290px]" style={{ zoom: uiScale }}>
                <Sidebar onEditPin={setEditing} />
              </div>
            </div>
          )}
          {settingsOpen && (
            <div data-interface className="absolute flex" style={{ top: INSET * uiScale, right: INSET * uiScale, bottom: INSET * uiScale, width: SETTINGS * uiScale }}>
              <div className="flex h-full w-[620px] [&>*]:h-full!" style={{ zoom: uiScale }}>
                <SettingsPanel onClose={closeSettings} />
              </div>
            </div>
          )}
        </Activity>

        <div ref={mapArea} className="absolute bg-well" style={{ left, right, top: INSET * uiScale, bottom: INSET * uiScale, borderRadius: `calc(var(--radius-panel) * ${0.65 * uiScale})` }}>
          {/* Only the map is cut to the frame's curve. What reaches in from its edges reaches a
              little past it, onto the paper, so no map shows at the seam at any scale. */}
          <div className="absolute inset-0 overflow-hidden rounded-[inherit]">
            <MapView variant="full" fitPadding={fitPadding} />
            {caves && <Cave3DView data={data3d} fitPadding={fitPadding} />}
            <MapScale uiScale={uiScale} />
          </div>
          {/* The interface, scaled for the screen; the map under it is not. Paused while the
              map is closed: it would keep up with every snapshot for nobody. */}
          <Activity mode={shown ? 'visible' : 'hidden'}>
            <div data-interface className="pointer-events-none absolute inset-0 tv:[&>.map-tab]:m-2" style={{ zoom: uiScale }}>
              <ControllerCursor />
              <EdgeDrawer edge="top" className="tv:m-2">
                <TitleTab onMove={floating ? drag.move : undefined} onToggleFill={IS_MAP_WINDOW ? undefined : toggleFill} />
              </EdgeDrawer>
              <GuideHost />
              <AddonsManagerHost />
              <CornerTab settingsOpen={settingsOpen} onSettings={() => setSettingsOpen(!settingsOpen)} />
              <LinkProblem />
              <LegendHandle open={legendOpen} onToggle={() => setLegendOpen(!legendOpen)} />
              <EdgeDrawer edge="right" className="top-16 touch:top-18 tv:m-2">
                <ViewTab />
              </EdgeDrawer>
              <MapCard onEdit={setEditing} />
              <PlacingPill />
              {/* Along the bottom: requests and notices, what the controller does, and the bar of
                  people with the 3D view's controls on it. */}
              <div className="absolute inset-x-0 bottom-0 flex flex-col items-center">
                <div className="flex w-full flex-col items-center gap-2 px-4 pb-2 empty:hidden [&>*]:max-w-[min(100%,480px)]">
                  <SyncRequests />
                  <Toast />
                </div>
                <div className="max-w-full px-4 pb-2 empty:hidden">
                  {/* The guide shows them under itself. */}
                  {!guideShown && <ControllerHints turns={mode3d !== null} />}
                </div>
                <EdgeDrawer edge="bottom">
                  <BottomBar room={room}>
                    {caves && <Cave3DControls data={data3d} />}
                    {mode3d === 'surface' && data3d && <Surface3DControls data={data3d} />}
                  </BottomBar>
                </EdgeDrawer>
              </div>
              <MissingMap />
              <Download3D />
              <FogTip />
            </div>
          </Activity>
        </div>

        <div data-interface className="pointer-events-none absolute inset-0" style={{ zoom: uiScale }}>
          {editing && (
            <Suspense fallback={null}>
              <PinEditor pin={editing} onClose={closeEditor} />
            </Suspense>
          )}
          <TravelPrompt />
        </div>
        {floating && !editingLayout && HANDLES.map((h) => <div key={h} className={`absolute z-40 touch-none transition-colors hover:bg-focus/25 ${GRIP_STYLE[h]}`} onPointerDown={drag.resize(h)} />)}
      </div>
      <DragGhost />
      {editingLayout && !IS_MAP_WINDOW && (
        <Suspense fallback={null}>
          <LayoutEditor panelRef={panelRef} panel={rect} screen={screen} minPanel={minPanel} />
        </Suspense>
      )}
    </div>
  )
}

/**
 * The bar of people, always in the middle of the map, and the 3D view's controls in a tab that
 * rises from it. The bar is at least as wide as the tab with its curves on either side. Beside
 * it the map's edge stays clear for its own curves, as `fitTray` counts. With its list open it
 * reaches up the map, and stays clear of the tabs on the map's sides as well.
 */
function BottomBar({ room, children }: { room: number; children: ReactNode }) {
  const list = useMapUi((s) => s.list === 'tray')
  const tab = Children.toArray(children).length > 0
  return (
    <div className={`grid grid-cols-[minmax(0,auto)] justify-items-center ${list ? 'max-w-[calc(100%-144px)] min-w-[min(calc(100%-144px),840px)]' : 'max-w-[calc(100%-90px)]'}`}>
      {tab && (
        <div ref={bottomTab} data-area="tools" data-side="bottom" className="map-tab pointer-events-auto relative! z-20 mx-8 max-w-[calc(100%-64px)] px-2 pt-1.5 pb-1">
          {children}
        </div>
      )}
      <Tray room={room} />
    </div>
  )
}

function Toast() {
  const toast = useStore((s) => s.toast)
  const dismiss = useStore((s) => s.dismissToast)
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => dismiss(toast.id), toastMs(toast.text, toast.tone))
    return () => clearTimeout(timer)
  }, [toast, dismiss])
  if (!toast) return null
  // As wide as its text up to a limit, then it wraps: an error can run to a few lines.
  const isError = toast.tone === 'error'
  return (
    <div role="status" className={`glass surface-in pointer-events-none flex w-max items-center gap-2 rounded-card px-4 py-2 text-center ${isError ? 'bg-danger-wash! font-semibold text-danger' : ''}`}>
      {isError ? <AlertCircle className="size-4 shrink-0" /> : <Check className="size-4 shrink-0 text-live" />}
      <span>{toast.text}</span>
    </div>
  )
}

/** Names of a few people, for a short line. */
function namesOf(ids: string[]): string {
  const people = selectPeople(useStore.getState())
  const names = ids.map((id) => (id === YOU ? t('You') : personLabel(people.find((p) => p.id === id) ?? { name: '?', nth: null })))
  return names.length > 3 ? t('{{count}} people', { count: names.length }) : names.join(', ')
}

/** While the player picks where people go. */
function PlacingPill() {
  const placing = useMapUi((s) => s.placing)
  if (!placing) return null
  return (
    <div role="status" className="glass surface-in pointer-events-auto absolute top-16 left-1/2 z-20 flex w-max max-w-[calc(100%-40px)] -translate-x-1/2 items-center gap-3 rounded-full py-1.5 pr-1.5 pl-4 font-semibold">
      <span className="min-w-0 truncate">{t('Click where {{names}} should go', { names: namesOf(placing) })}</span>
      <Button small tone="plain" onClick={stopPlacing}>
        <X className="size-4" aria-hidden="true" /> {t('Cancel')} <Kbd>Esc</Kbd>
      </Button>
    </div>
  )
}

/** What letting go of the people being dragged would do. */
function dropText({ ids, drop }: PeopleDrag): string {
  const self = ids.length === 1 && ids[0] === YOU
  const names = namesOf(ids)
  if (!drop) return t('Let go on a place')
  if (drop.to === null) return t('Bring {{names}} to you', { names })
  const place = drop.personId ? namesOf([drop.personId]) : drop.here ? null : drop.to.destination.name
  if (self) return place ? t('Teleport to {{place}}', { place }) : t('Teleport here')
  return place ? t('Send {{names}} to {{place}}', { names, place }) : t('Send {{names}} here', { names })
}

/** Beside the pointer while people are dragged. On the page itself, not in the scaled interface. */
function DragGhost() {
  const drag = useMapUi((s) => s.drag)
  if (!drag) return null
  return createPortal(
    <div className="glass pointer-events-none fixed top-0 left-0 z-50 w-max max-w-[320px] rounded-full px-3 py-1 font-semibold" style={{ translate: `${drag.x + 16}px ${drag.y + 14}px` }}>
      {dropText(drag)}
    </div>,
    document.body,
  )
}
