// A part of the full map at its edge that can be tucked away behind a tab, as the legend can.
// Tucked away, it slides out while the mouse is on its tab or on it, and back once the mouse has
// left; clicking the tab keeps it out, or tucks it away again. Only the compositor's work moves:
// it slides and fades, and nothing is laid out again.

import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { t } from '../i18n'
import { bottomTab, refreshMapEdges, rightTab, topTab } from '../lib/mapEdges'
import type { TuckEdge } from '../settings/model'
import { useSettings } from '../settings/store'

/** How long the mouse may be off it before it slides back: long enough to cross a small gap. */
const LINGER = 250

interface Side {
  /** The drawer: where its tab is, and how it's laid out. */
  wrap: string
  /** What holds the part that's tucked away. */
  body: string
  /** How far it slides to leave its tab (`--tab` thick) at the edge. */
  away: string
  tab: string
  /** Lets faces and cards on the map keep clear of the tab (`lib/mapEdges`). */
  mark: (el: HTMLElement | null) => (() => void) | undefined
  /** The tab's icon while it's out, and while it's tucked away. */
  icons: [LucideIcon, LucideIcon]
  /** What clicking the tab does while it's out, and while it's tucked away. */
  labels: () => [string, string]
}

const SIDES: Record<TuckEdge, Side> = {
  top: {
    wrap: 'absolute inset-x-0 top-0 z-20 flex-col items-center has-[[data-menu]]:z-30',
    body: 'flex w-full justify-center',
    away: '0 calc(var(--tab) - 100%)',
    tab: 'relative -top-px h-(--tab) w-13 rounded-b-field touch:w-16',
    mark: topTab,
    icons: [ChevronUp, ChevronDown],
    labels: () => [t('Hide the top bar'), t('Show the top bar')],
  },
  right: {
    wrap: 'absolute right-0 z-20 flex-row-reverse items-center has-[[data-menu]]:z-30',
    body: 'flex',
    away: 'calc(100% - var(--tab)) 0',
    tab: 'h-13 w-(--tab) rounded-l-field touch:h-16',
    mark: rightTab,
    icons: [ChevronRight, ChevronLeft],
    labels: () => [t('Hide the map tools'), t('Show the map tools')],
  },
  bottom: {
    wrap: 'w-full flex-col-reverse items-center',
    body: 'flex w-full justify-center',
    away: '0 calc(100% - var(--tab))',
    tab: 'relative top-px h-(--tab) w-13 rounded-t-field touch:w-16',
    mark: bottomTab,
    icons: [ChevronDown, ChevronUp],
    labels: () => [t('Hide the bottom bar'), t('Show the bottom bar')],
  },
}

export function EdgeDrawer({ edge, className = '', children }: { edge: TuckEdge; className?: string; children: ReactNode }) {
  const { wrap, body, away, tab, mark, icons, labels } = SIDES[edge]
  const tucked = useSettings((s) => s.ui.tuckedEdges.includes(edge))
  const [peek, setPeek] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const inside = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const out = !tucked || peek

  // Tucked away, it leaves its room on the map at once; brought back, it takes it once it's out.
  useEffect(refreshMapEdges, [tucked])
  useEffect(() => () => clearTimeout(timer.current), [])

  const toggle = () => {
    const { ui, setUi } = useSettings.getState()
    const others = ui.tuckedEdges.filter((e) => e !== edge)
    setUi({ tuckedEdges: tucked ? others : [...others, edge] })
    setPeek(false)
  }
  const enter = (e: ReactPointerEvent) => {
    // A finger has no hover: its tap is a click.
    if (e.pointerType === 'touch') return
    inside.current = true
    clearTimeout(timer.current)
    if (tucked) setPeek(true)
  }
  const leave = () => {
    inside.current = false
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      // A menu opened from it stays until it's dismissed, by a click somewhere else.
      if (!root.current?.querySelector('[data-menu]')) return setPeek(false)
      document.addEventListener('pointerup', () => !inside.current && setPeek(false), { once: true, capture: true })
    }, LINGER)
  }

  const label = labels()[tucked ? 1 : 0]
  const Icon = icons[tucked ? 1 : 0]
  return (
    <div
      ref={root}
      className={`pointer-events-none flex [--tab:22px] transition-[translate] duration-200 ease-out touch:[--tab:32px] ${wrap} ${className}`}
      style={{ translate: out ? undefined : away }}
      onPointerEnter={enter}
      onPointerLeave={leave}
      onTransitionEnd={(e) => e.target === e.currentTarget && refreshMapEdges()}
    >
      <div data-tucked={tucked || undefined} inert={!out} className={`transition-opacity duration-200 ${out ? '' : 'opacity-0'} ${body}`}>
        {children}
      </div>
      <button
        type="button"
        ref={mark}
        data-area="tools"
        title={tucked ? `${label}. ${t('It also slides out while the mouse is on this tab.')}` : label}
        aria-label={label}
        aria-expanded={!tucked}
        className={`pointer-events-auto grid shrink-0 cursor-pointer place-items-center bg-panel text-ink-dim hover:text-ink ${tab}`}
        onClick={toggle}
      >
        <Icon className="size-4.5" aria-hidden="true" />
      </button>
    </div>
  )
}
