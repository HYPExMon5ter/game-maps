// Where the guide panel goes over the map, and the map's button for it. The panel's code loads
// shortly after an add-on is on; with no add-on on, neither shows and nothing loads.

import { BookOpen } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { logUiError } from '../lib/errors'
import { useStore } from '../state/store'
import { ControllerHints } from '../ui/ControllerHints'
import { IconButton } from '../ui/controls'
import { toggleGuide, useAddonsOn, useGuide } from './state'

type Panel = typeof import('./GuidePanel').GuidePanel

// The panel's own code is small: with an add-on on, it's loaded ahead and then shown at once.
// It isn't `lazy`, because React holds back what suspended for 300 ms before showing it, even
// when its code is already here. The add-ons' code and data still load when it first opens.
let panel: Panel | null = null
let loading: Promise<Panel> | null = null
function loadPanel(): Promise<Panel> {
  loading ??= import('./GuidePanel').then(
    (m) => (panel = m.GuidePanel),
    (e: unknown) => {
      loading = null
      throw e
    },
  )
  return loading
}

/** The panel's component, once it's loaded; loads it while `wanted`. */
function usePanel(wanted: boolean, ahead: boolean): Panel | null {
  const [loaded, setLoaded] = useState(() => panel)
  useEffect(() => {
    if (loaded || !(wanted || ahead)) return
    let current = true
    const load = () => void loadPanel().then((p) => current && setLoaded(() => p), (e: unknown) => logUiError(`could not load the guide: ${String(e)}`))
    const timer = setTimeout(load, wanted ? 0 : 2000)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [loaded, wanted, ahead])
  return loaded ?? panel
}

/** The guide over the map, below its top bar. As wide as two journal pages read well, no wider. */
export function GuideHost() {
  const open = useGuide((s) => s.open)
  const game = useStore((s) => s.game)
  const on = useAddonsOn(game?.id).length > 0
  const GuidePanel = usePanel(open && on, on)
  // Another game's pages and entries mean nothing in this one.
  const gameId = game?.id
  const last = useRef(gameId)
  useEffect(() => {
    if (last.current === gameId) return
    last.current = gameId
    useGuide.setState({ open: false, page: null, entry: null, history: [] })
  }, [gameId])
  if (!open || !game || !on || !GuidePanel) return null
  return (
    <div data-covering className="pointer-events-none absolute inset-x-3 top-12 bottom-3 z-[25] flex flex-col items-center gap-2 touch:top-14">
      <div className="min-h-0 w-full max-w-[1680px] flex-1">
        {/* oxlint-disable-next-line react/static-components -- one component, loaded once and kept */}
        <GuidePanel game={game} />
      </div>
      {/* The map's own are under the guide. */}
      <ControllerHints turns={false} />
    </div>
  )
}

/** The map's button for the guide, while an add-on is on. */
export function GuideButton() {
  const game = useStore((s) => s.game)
  const on = useAddonsOn(game?.id).length > 0
  const open = useGuide((s) => s.open)
  if (!on) return null
  return (
    <IconButton label={`${t('Guide')} (J)`} active={open} onClick={toggleGuide}>
      <BookOpen className="size-5" />
    </IconButton>
  )
}
