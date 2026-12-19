// What the add-ons that are on say about a pin, on its card. Only add-ons whose `pins` lets the
// pin through are loaded for it; with none, nothing is.

import { useMemo } from 'react'
import type { Pin } from '../lib/game'
import { useStore } from '../state/store'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { guideNav } from './nav'
import { useAddonsOn, useLoadedAddons } from './state'

export function AddonPinSections({ pin }: { pin: Pin }) {
  const game = useStore((s) => s.game)
  const on = useAddonsOn(game?.id)
  const addons = useMemo(() => on.filter((a) => a.pins?.(pin)), [on, pin])
  if (!game || !addons.length) return null
  return <Sections gameId={game.id} pin={pin} addons={addons} on={on} />
}

function Sections({ gameId, pin, addons, on }: { gameId: string; pin: Pin; addons: ReturnType<typeof useAddonsOn>; on: ReturnType<typeof useAddonsOn> }) {
  const game = useStore((s) => s.game)!
  const loading = useLoadedAddons(gameId, addons)
  const nav = useMemo(() => guideNav(gameId), [gameId])
  const ids = useMemo(() => new Set(on.map((a) => a.id)), [on])
  if (loading.state !== 'ready') return null
  return (
    <ErrorBoundary>
      {loading.loaded.map(({ addon, module, data }) => (module.PinSection ? <module.PinSection key={addon.id} game={game} pin={pin} data={data} on={ids} nav={nav} /> : null))}
    </ErrorBoundary>
  )
}
