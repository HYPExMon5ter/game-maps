// Favorites and what was opened lately, on an old terminal: one page that every one of The Long
// Dark's guide add-ons brings, listing the entries of those that are on.
// An add-on module: its default export and pages are data, not components.
// oxlint-disable react/only-export-components

import { Star } from 'lucide-react'
import { useState } from 'react'
import { t } from '../../i18n'
import { useGameSetting } from '../../settings/store'
import type { GuidePage, GuidePageProps } from '../types'
import { describe, KINDS, parseEntry } from './entries'
import type { Guide } from './guide'
import './journal.css'

function Starred({ game, data: guide, on, nav }: GuidePageProps<Guide>) {
  const favorites = useGameSetting(game.id, 'guideFavorites')
  const recent = useGameSetting(game.id, 'guideRecent')
  const [tab, setTab] = useState<'favorites' | 'recent'>(() => (favorites.length || !recent.length ? 'favorites' : 'recent'))
  const shown = (tab === 'favorites' ? [...favorites].reverse() : recent).filter((key) => {
    const e = parseEntry(key)
    return e && on.has(KINDS[e.kind].addon)
  })
  const rows = shown.flatMap((key) => {
    const d = describe(guide, key)
    return d ? [{ key, ...d }] : []
  })
  return (
    <div className="tld-journal grid size-full place-items-center p-2">
      <div className="tld-terminal h-full">
        <div className="tld-screen">
          <div className="tld-screen-body">
            <div className="flex items-baseline justify-between gap-4 border-b border-current/30 pb-[1.5cqh]" role="tablist" aria-label={t('Favorites')}>
              {(['favorites', 'recent'] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  className={`cursor-pointer text-[max(16px,6cqh)] ${tab === id ? 'underline underline-offset-4' : 'opacity-60 hover:opacity-100'}`}
                  onClick={() => setTab(id)}
                >
                  {id === 'favorites' ? t('Favorites') : t('Recent')}
                </button>
              ))}
              <span className="ml-auto text-[max(12px,4cqh)] tabular-nums opacity-70">{rows.length}</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]" role="tabpanel">
              {rows.length === 0 && (
                <p className="flex items-center gap-2 py-[4cqh] text-[max(13px,4.4cqh)] opacity-75">
                  {tab === 'favorites' ? (
                    <>
                      <Star className="size-4 shrink-0" aria-hidden="true" /> {t('Star an entry to keep it here.')}
                    </>
                  ) : (
                    t('Entries you open show here.')
                  )}
                </p>
              )}
              {rows.map((row) => (
                <button key={row.key} type="button" className="tld-screen-row" onClick={() => nav.open(row.key)}>
                  {row.image ? <img src={row.image} alt="" loading="lazy" className={row.mono ? 'tld-screen-mono' : undefined} /> : <span className="w-[max(22px,8cqh)]" />}
                  <span className="min-w-0 flex-1 truncate">{row.title}</span>
                  <span className="shrink-0 text-[max(11px,3.6cqh)] opacity-70">{row.kind}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export const starredPage: GuidePage<Guide> = { id: 'starred', title: 'Favorites', icon: Star, Component: Starred }
