// Where the guide panel goes over the map, and the map's button for it. The panel's code loads
// the first time it opens; with no add-on on, neither shows.

import { BookOpen } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef } from 'react'
import { t } from '../i18n'
import { useStore } from '../state/store'
import { IconButton } from '../ui/controls'
import { toggleGuide, useAddonsOn, useGuide } from './state'

const GuidePanel = lazy(() => import('./GuidePanel').then((m) => ({ default: m.GuidePanel })))

/** The guide over the map, below its top bar. As wide as two journal pages read well, no wider. */
export function GuideHost() {
  const open = useGuide((s) => s.open)
  const game = useStore((s) => s.game)
  const on = useAddonsOn(game?.id).length > 0
  // Another game's pages and entries mean nothing in this one.
  const gameId = game?.id
  const last = useRef(gameId)
  useEffect(() => {
    if (last.current === gameId) return
    last.current = gameId
    useGuide.setState({ open: false, page: null, entry: null, history: [] })
  }, [gameId])
  if (!open || !game || !on) return null
  return (
    <div className="pointer-events-none absolute inset-x-3 top-12 bottom-3 z-[25] flex justify-center touch:top-14">
      <div className="h-full w-full max-w-[1680px]">
        <Suspense fallback={null}>
          <GuidePanel game={game} />
        </Suspense>
      </div>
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
