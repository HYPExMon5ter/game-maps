// Guide entries that match the map's search, above the pins it finds: from the add-ons that are
// on and search (`AddonDef.searches`), loaded once something is searched for.

import { BookOpen } from 'lucide-react'
import { useMemo, useState } from 'react'
import { t } from '../i18n'
import { useStore } from '../state/store'
import { guideNav } from './nav'
import { useAddonsOn, useLoadedAddons } from './state'
import type { GuideHit } from './types'

/** At most this many entries, so the pins still show below. */
const MAX = 5

export function GuideMatches({ query }: { query: string }) {
  const gameId = useStore((s) => s.game?.id)
  const on = useAddonsOn(gameId)
  const addons = useMemo(() => on.filter((a) => a.searches), [on])
  if (!gameId || !addons.length || !query.trim()) return null
  return <Matches gameId={gameId} query={query} addons={addons} on={on} />
}

function Matches({ gameId, query, addons, on }: { gameId: string; query: string; addons: ReturnType<typeof useAddonsOn>; on: ReturnType<typeof useAddonsOn> }) {
  const loading = useLoadedAddons(gameId, addons)
  const ids = useMemo(() => new Set(on.map((a) => a.id)), [on])
  const hits = useMemo(() => {
    if (loading.state !== 'ready') return []
    const seen = new Set<string>()
    const all: GuideHit[] = []
    // Add-ons sharing their data and search are searched once (see `AddonModule.search`).
    const searched: { search: unknown; data: unknown }[] = []
    for (const { module, data } of loading.loaded) {
      const { search } = module
      if (!search || searched.some((s) => s.search === search && s.data === data)) continue
      searched.push({ search, data })
      for (const hit of search(data, query, ids)) {
        if (seen.has(hit.entry)) continue
        seen.add(hit.entry)
        all.push(hit)
      }
    }
    return all.slice(0, MAX)
  }, [loading, query, ids])
  if (!hits.length) return null
  const nav = guideNav(gameId)
  return (
    <section className="mb-1 border-b border-line pb-1" aria-label={t('In the guide')}>
      <p className="flex items-center gap-1.5 px-2 py-1 text-small font-semibold text-ink-dim">
        <BookOpen className="size-3.5" aria-hidden="true" /> {t('In the guide')}
      </p>
      <ul>
        {hits.map((hit) => (
          <li key={hit.entry}>
            <button type="button" className="flex w-full cursor-pointer items-center gap-2.5 rounded-field px-2 py-1 text-left hover:bg-hover touch:py-2" onClick={() => nav.open(hit.entry)}>
              <Picture src={hit.image} />
              <span className="min-w-0 flex-1 truncate font-semibold">{hit.title}</span>
              <span className="shrink-0 text-small text-ink-dim">{hit.kind}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Picture({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="grid size-[26px] shrink-0 place-items-center overflow-hidden rounded-md bg-well">
      {src && !failed ? <img src={src} alt="" loading="lazy" className="size-full object-contain" onError={() => setFailed(true)} /> : <BookOpen className="size-3.5 text-ink-dim" aria-hidden="true" />}
    </span>
  )
}
