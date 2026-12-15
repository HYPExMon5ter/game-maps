// The sidebar's filters: groups that open into what's in them, each item with its own eye
// and an "Only" to see nothing else.

import { t } from '../i18n'
import { searchTerm } from '../i18n/search'
import { ChevronRight, Eye, EyeOff } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { openGameMarker } from '../lib/actions'
import { formatDistance } from '../lib/compass'
import { markerLook, markerName, matchingMarkers } from '../lib/markers'
import { groundDistance } from '../lib/projection'
import { useSettings } from '../settings/store'
import { filterGroups, isItemVisible, type FilterGroup, type FilterItem } from '../lib/filters'
import { GAME_MARKERS_CATEGORY, type Pin } from '../lib/game'
import { foundSet } from '../lib/lookup'
import { useStore } from '../state/store'
import { CategoryIcon } from './Sidebar'

const MAX_MATCHES = 6

function useGroups(pins: Pin[], gameMarkers: number): FilterGroup[] {
  const game = useStore((s) => s.game)
  const found = useStore((s) => s.user.found)
  const base = useMemo(() => (game ? filterGroups(game, pins, foundSet(found)) : []), [game, pins, found])
  return useMemo(() => {
    if (gameMarkers === 0) return base.filter((group) => group.id !== GAME_MARKERS_CATEGORY)
    let hasMarkersItem = false
    for (const group of base) {
      if (group.items.some((i) => i.key === GAME_MARKERS_CATEGORY)) {
        hasMarkersItem = true
        break
      }
    }
    if (!hasMarkersItem) return base
    // Live markers aren't pins, so patch their counts cheaply without rebuilding all groups.
    return base.map((group) => {
      if (!group.items.some((i) => i.key === GAME_MARKERS_CATEGORY)) return group
      return {
        ...group,
        total: group.total + gameMarkers,
        items: group.items.map((item) => (item.key === GAME_MARKERS_CATEGORY ? { ...item, total: gameMarkers } : item)),
      }
    })
  }, [base, gameMarkers])
}

const counted = ({ found, total }: { found: number; total: number }) => (total === 0 ? '' : found > 0 ? `${found}/${total}` : `${total}`)

function Item({ item, gameId }: { item: FilterItem; gameId: string }) {
  const visible = useStore((s) => isItemVisible(item, s.user))
  const solo = useStore((s) => s.user.only?.key === item.key)
  const { toggleItem, showOnly, showAllAgain } = useStore.getState()
  return (
    <li className={`group/item flex items-center rounded-lg pr-2 transition-colors hover:bg-panel-raised ${visible ? '' : 'opacity-45'}`}>
      <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pl-[30px] text-left" onClick={() => toggleItem(item)} aria-pressed={visible}>
        <CategoryIcon gameId={gameId} category={item.category} icon={item.icon} color={item.color} size={16} />
        <span className="truncate text-[12.5px]">{t(item.label)}</span>
      </button>
      <button
        type="button"
        className={`shrink-0 cursor-pointer px-1.5 text-[11px] hover:underline group-hover/item:inline-flex group-has-focus-visible/item:inline-flex ${
          solo ? 'inline-flex font-semibold text-accent' : 'hidden text-ink-dim hover:text-ink'
        }`}
        onClick={() => (solo ? showAllAgain() : showOnly(item))}
        aria-label={solo ? t('Show everything again') : t('Only show {{name}}', { name: t(item.label) })}
        title={solo ? t('Show everything again') : t('Only show {{name}}', { name: t(item.label) })}
      >
        {t('Only')}
      </button>
      <span className="shrink-0 text-[11px] tabular-nums text-ink-faint">{counted(item)}</span>
      <button type="button" className="ml-2 cursor-pointer text-ink-faint hover:text-ink" onClick={() => toggleItem(item)} aria-label={t(visible ? 'Hide {{name}}' : 'Show {{name}}', { name: t(item.label) })} title={t(visible ? 'Hide {{name}}' : 'Show {{name}}', { name: t(item.label) })}>
        {visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
      </button>
    </li>
  )
}

/** React to changed flags immediately. Sample only the moving player's distances. */
export function GameMarkerRows({ query = '', empty = false }: { query?: string; empty?: boolean }) {
  const game = useStore((s) => s.game)
  const map = useStore((s) => s.map)
  const units = useSettings((s) => s.ui.units)
  const live = useStore((s) => s.snapshot?.markers)
  const hasMarkers = !!live?.length
  const [local, setLocal] = useState(() => useStore.getState().snapshot?.local)
  useEffect(() => {
    if (!hasMarkers) return
    const timer = setInterval(() => setLocal(useStore.getState().snapshot?.local), 500)
    return () => clearInterval(timer)
  }, [hasMarkers])
  if (!game || !map) return null
  const markers = matchingMarkers(live, query)
  if (!markers.length) return empty ? <li className="px-2 py-6 text-center text-[13px] text-ink-faint">{t('No matches')}</li> : null
  return (
    <>
      {markers.map((marker) => {
        const distance = local ? groundDistance(map.projection, local.position, marker.position) / game.unitsPerMeter : null
        const name = markerName(marker)
        const look = markerLook(marker, game.markerArt)
        return (
          <li key={marker.id}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg py-1.5 pl-[30px] pr-2 text-left hover:bg-panel-raised"
              onClick={() => openGameMarker(marker.id)}
              title={name}
            >
              <CategoryIcon gameId={game.id} color={marker.kind === 'objective' ? '#78f2e1' : look.color} icon={look.icon} size={18} />
              <span className="min-w-0 flex-1 truncate text-[12.5px]">{name}</span>
              {distance !== null && <span className="text-[11px] tabular-nums text-ink-dim">{formatDistance(distance, units)}</span>}
            </button>
          </li>
        )
      })}
    </>
  )
}

function Group({ group, gameId }: { group: FilterGroup; gameId: string }) {
  const open = useStore((s) => s.user.openGroups.includes(group.id))
  const shown = useStore((s) => {
    let n = 0
    for (const item of group.items) if (isItemVisible(item, s.user)) n++
    return n
  })
  const { setCategoriesVisible, toggleGroupOpen } = useStore.getState()
  const partly = shown > 0 && shown < group.items.length
  return (
    <li>
      <div className={`flex items-center rounded-lg pr-2 transition-colors hover:bg-panel-raised ${shown > 0 ? '' : 'opacity-45'}`}>
        <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pl-1.5 text-left" onClick={() => toggleGroupOpen(group.id)} aria-expanded={open}>
          <ChevronRight className={`size-3.5 shrink-0 text-ink-faint transition-transform ${open ? 'rotate-90' : ''}`} />
          <CategoryIcon gameId={gameId} category={group.categories[0]} />
          <span className="truncate text-[13px]">{t(group.name)}</span>
        </button>
        <span className="shrink-0 text-[11px] tabular-nums text-ink-faint">
          {partly && <span className="text-accent">{shown}/{group.items.length}</span>}
          {partly && counted(group) ? ' · ' : ''}
          {counted(group)}
        </span>
        <button
          type="button"
          className="ml-2 cursor-pointer text-ink-faint hover:text-ink"
          onClick={() => setCategoriesVisible(group.categories.map((c) => c.id), shown === 0)}
          aria-label={t(shown > 0 ? 'Hide {{name}}' : 'Show {{name}}', { name: t(group.name) })}
          title={t(shown > 0 ? 'Hide {{name}}' : 'Show {{name}}', { name: t(group.name) })}
        >
          {shown > 0 ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        </button>
      </div>
      {open && (
        <ul>
          {group.id === GAME_MARKERS_CATEGORY && group.total > 0 ? <GameMarkerRows /> : group.items.map((item) => (
            <Item key={item.key} item={item} gameId={gameId} />
          ))}
        </ul>
      )}
    </li>
  )
}

export function CategoryTree({ pins, gameMarkers }: { pins: Pin[]; gameMarkers: number }) {
  const gameId = useStore((s) => s.game?.id)
  const groups = useGroups(pins, gameMarkers)
  if (!gameId) return null
  return (
    <ul>
      {groups.map((group) => (
        <Group key={group.id} group={group} gameId={gameId} />
      ))}
    </ul>
  )
}

/** Says when the map is down to one thing, and goes back. */
export function OnlyBanner() {
  const only = useStore((s) => s.user.only)
  const showAllAgain = useStore((s) => s.showAllAgain)
  if (!only) return null
  return (
    <div className="mb-1.5 flex items-center justify-between gap-2 rounded-lg bg-accent/20 px-2.5 py-1.5 text-[12px]">
      <span className="min-w-0 truncate">
        {t('Only showing')} <b className="font-semibold">{t(only.label)}</b>
      </span>
      <button className="shrink-0 font-semibold text-ink hover:underline" onClick={showAllAgain}>
        {t('Show all')}
      </button>
    </div>
  )
}

/** Filters matching a search, above the pins it found. */
export function CategoryMatches({ pins, gameMarkers, query }: { pins: Pin[]; gameMarkers: number; query: string }) {
  const gameId = useStore((s) => s.game?.id)
  const showOnly = useStore((s) => s.showOnly)
  const setQuery = useStore((s) => s.setQuery)
  const groups = useGroups(pins, gameMarkers)
  const text = searchTerm(query.trim())
  const matches = groups.flatMap((group) => {
    const includes = (label: string) => searchTerm(label).includes(text) || searchTerm(t(label)).includes(text)
    const items = includes(group.name) ? group.items : group.items.filter((item) => includes(item.label))
    return items.map((item) => ({ group, item }))
  }).slice(0, MAX_MATCHES)
  if (!gameId || matches.length === 0) return null
  return (
    <ul className="mb-1 border-b border-line pb-1">
      {matches.map(({ group, item }) => (
        <li key={item.key}>
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1 text-left transition-colors hover:bg-panel-raised"
            onClick={() => {
              showOnly(item)
              setQuery('')
            }}
          >
            <CategoryIcon gameId={gameId} category={item.category} icon={item.icon} color={item.color} size={18} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px]">{t(item.label)}</span>
              <span className="block truncate text-[11px] text-ink-faint">{t(group.name)}</span>
            </span>
            <span className="text-[11px] text-ink-dim">{t('Only')}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
