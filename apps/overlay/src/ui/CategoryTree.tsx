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
import { filterGroups, isItemVisible, isSection, type FilterGroup, type FilterItem, type FilterRow, type Filters, type FilterSection } from '../lib/filters'
import { GAME_MARKERS_CATEGORY, type Pin } from '../lib/game'
import { foundSet } from '../lib/lookup'
import { useStore } from '../state/store'
import { CategoryIcon } from './CategoryIcon'

const MAX_MATCHES = 6

/** Nothing of it is on the map. Where the controller is has to be seen all the same. */
const HIDDEN_ROW = 'opacity-45 controller:focus-within:opacity-100'
/** At the end of a row. For fingers it reaches to the row's edges. */
const EYE_BUTTON = 'ml-2 touch:ml-0 touch:-mr-2 touch:px-3 touch:py-2.5 cursor-pointer text-ink-dim hover:text-ink'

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
        rows: group.rows.map((row) => (row.key === GAME_MARKERS_CATEGORY ? { ...row, total: gameMarkers } : row)),
        items: group.items.map((item) => (item.key === GAME_MARKERS_CATEGORY ? { ...item, total: gameMarkers } : item)),
      }
    })
  }, [base, gameMarkers])
}

const counted = ({ found, total }: { found: number; total: number }) => (total === 0 ? '' : found > 0 ? `${found}/${total}` : `${total}`)

/** A line of an open group: its eye, and "Only" to see nothing else. A heading also opens. */
function Line({ row, gameId, indent, visible, partly, open, onClick, onToggle }: {
  row: FilterRow
  gameId: string
  indent: string
  visible: boolean
  /** "3/8" while only some of what's under a heading shows. */
  partly?: string | null
  open?: boolean
  onClick: () => void
  onToggle: () => void
}) {
  const solo = useStore((s) => s.user.only?.key === row.key)
  const { showOnly, showAllAgain } = useStore.getState()
  const name = t(row.label)
  const only = solo ? t('Show everything again') : t('Only show {{name}}', { name })
  const toggle = t(visible ? 'Hide {{name}}' : 'Show {{name}}', { name })
  const heading = open !== undefined
  return (
    <div className={`group/item flex items-center rounded-lg pr-2 transition-colors hover:bg-hover ${visible ? '' : HIDDEN_ROW}`}>
      <button
        type="button"
        className={`flex min-w-0 flex-1 cursor-pointer items-center py-1.5 touch:py-2.5 text-left ${heading ? 'gap-1.5' : 'gap-2'} ${indent}`}
        onClick={onClick}
        {...(heading ? { 'aria-expanded': open } : { 'aria-pressed': visible })}
      >
        {heading && <ChevronRight className={`size-3.5 shrink-0 text-ink-dim transition-transform ${open ? 'rotate-90' : ''}`} />}
        <CategoryIcon gameId={gameId} category={row.category} icon={row.icon} color={row.color} size={16} />
        <span className={`truncate text-small ${heading ? 'ml-0.5' : ''}`}>{name}</span>
      </button>
      <button
        type="button"
        className={`shrink-0 cursor-pointer px-1.5 touch:px-2 touch:py-2.5 text-small hover:underline touch:inline-flex group-hover/item:inline-flex group-has-focus-visible/item:inline-flex controller:group-focus-within/item:inline-flex ${
          solo ? 'inline-flex font-semibold text-ink' : 'hidden text-ink-dim hover:text-ink'
        }`}
        onClick={() => (solo ? showAllAgain() : showOnly(row))}
        aria-label={only}
        title={only}
      >
        {t('Only')}
      </button>
      <span className="shrink-0 text-small tabular-nums text-ink-dim">
        {partly && <span className="text-ink">{partly} · </span>}
        {counted(row)}
      </span>
      <button type="button" className={EYE_BUTTON} onClick={onToggle} aria-label={toggle} title={toggle}>
        {visible ? <Eye className="size-3.5 touch:size-4" /> : <EyeOff className="size-3.5 touch:size-4" />}
      </button>
    </div>
  )
}

function Item({ item, gameId, indent = 'pl-[30px]' }: { item: FilterItem; gameId: string; indent?: string }) {
  const visible = useStore((s) => isItemVisible(item, s.user))
  const toggle = () => useStore.getState().toggleItem(item)
  return (
    <li>
      <Line row={item} gameId={gameId} indent={indent} visible={visible} onClick={toggle} onToggle={toggle} />
    </li>
  )
}

function Section({ section, gameId }: { section: FilterSection; gameId: string }) {
  const open = useStore((s) => s.user.openGroups.includes(section.key))
  const shown = useStore((s) => countShown(section.items, s.user))
  const { toggleGroupOpen, setSectionVisible } = useStore.getState()
  const partly = shown > 0 && shown < section.items.length ? `${shown}/${section.items.length}` : null
  return (
    <li>
      <Line
        row={section}
        gameId={gameId}
        indent="pl-[10px]"
        visible={shown > 0}
        partly={partly}
        open={open}
        onClick={() => toggleGroupOpen(section.key)}
        onToggle={() => setSectionVisible(section, shown === 0)}
      />
      {open && (
        <ul>
          {section.items.map((item) => (
            <Item key={item.key} item={item} gameId={gameId} indent="pl-[50px]" />
          ))}
        </ul>
      )}
    </li>
  )
}

function countShown(items: FilterItem[], filters: Filters): number {
  let n = 0
  for (const item of items) if (isItemVisible(item, filters)) n++
  return n
}

/** React to changed flags immediately. Sample only the moving player's distances. */
export function GameMarkerRows({ query = '', empty = false }: { query?: string; empty?: boolean }) {
  const game = useStore((s) => s.game)
  const map = useStore((s) => s.map)
  const units = useSettings((s) => s.ui.units)
  const live = useStore((s) => s.snapshot?.markers)
  const hasMarkers = !!live?.length
  const [here, setHere] = useState(() => useStore.getState().snapshot?.local?.position)
  // Less than this doesn't show in whole metres, and a player standing still sways.
  const step = 0.5 * (game?.unitsPerMeter ?? 1)
  useEffect(() => {
    if (!hasMarkers) return
    const timer = setInterval(() => {
      const now = useStore.getState().snapshot?.local?.position
      setHere((was) => (was && now && Math.hypot(now.x - was.x, now.y - was.y, now.z - was.z) < step ? was : now))
    }, 500)
    return () => clearInterval(timer)
  }, [hasMarkers, step])
  if (!game || !map) return null
  const markers = matchingMarkers(live, query)
  if (!markers.length) return empty ? <li className="px-2 py-6 text-center text-body text-ink-dim">{t('No matches')}</li> : null
  return (
    <>
      {markers.map((marker) => {
        const distance = here ? groundDistance(map.projection, here, marker.position) / game.unitsPerMeter : null
        const name = markerName(marker)
        const look = markerLook(marker, game.markerArt)
        return (
          <li key={marker.id}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg py-1.5 touch:py-2.5 pl-[30px] pr-2 text-left hover:bg-hover"
              onClick={() => openGameMarker(marker.id)}
              title={name}
            >
              <CategoryIcon gameId={game.id} color={marker.kind === 'objective' ? '#78f2e1' : look.color} icon={look.icon} shape={look.shape} size={18} />
              <span className="min-w-0 flex-1 truncate text-small">{name}</span>
              {distance !== null && <span className="text-small tabular-nums text-ink-dim">{formatDistance(distance, units)}</span>}
            </button>
          </li>
        )
      })}
    </>
  )
}

function Group({ group, gameId }: { group: FilterGroup; gameId: string }) {
  const open = useStore((s) => s.user.openGroups.includes(group.id))
  const shown = useStore((s) => countShown(group.items, s.user))
  const { setCategoriesVisible, toggleGroupOpen } = useStore.getState()
  const partly = shown > 0 && shown < group.items.length
  return (
    <li>
      <div className={`flex items-center rounded-lg pr-2 transition-colors hover:bg-hover ${shown > 0 ? '' : HIDDEN_ROW}`}>
        <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 touch:py-2.5 pl-1.5 text-left" onClick={() => toggleGroupOpen(group.id)} aria-expanded={open}>
          <ChevronRight className={`size-3.5 shrink-0 text-ink-dim transition-transform ${open ? 'rotate-90' : ''}`} />
          <CategoryIcon gameId={gameId} category={group.categories[0]} />
          <span className="truncate text-body">{t(group.name)}</span>
        </button>
        <span className="shrink-0 text-small tabular-nums text-ink-dim">
          {partly && <span className="text-ink">{shown}/{group.items.length}</span>}
          {partly && counted(group) ? ' · ' : ''}
          {counted(group)}
        </span>
        <button
          type="button"
          className={EYE_BUTTON}
          onClick={() => setCategoriesVisible(group.categories.map((c) => c.id), shown === 0)}
          aria-label={t(shown > 0 ? 'Hide {{name}}' : 'Show {{name}}', { name: t(group.name) })}
          title={t(shown > 0 ? 'Hide {{name}}' : 'Show {{name}}', { name: t(group.name) })}
        >
          {shown > 0 ? <Eye className="size-3.5 touch:size-4" /> : <EyeOff className="size-3.5 touch:size-4" />}
        </button>
      </div>
      {open && (
        <ul>
          {group.id === GAME_MARKERS_CATEGORY && group.total > 0 ? <GameMarkerRows /> : group.rows.map((row) =>
            isSection(row) ? <Section key={row.key} section={row} gameId={gameId} /> : <Item key={row.key} item={row} gameId={gameId} />,
          )}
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
    <div className="mb-1.5 flex items-center justify-between gap-2 rounded-lg bg-well-strong px-2.5 py-1.5 text-small">
      <span className="min-w-0 truncate">
        {t('Only showing')} <b className="font-semibold">{t(only.label)}</b>
      </span>
      <button className="shrink-0 touch:-my-1.5 touch:py-2.5 font-semibold text-ink hover:underline" onClick={showAllAgain}>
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
    // A heading stands for the kinds under it, unless the search is for one of them.
    const rows = includes(group.name) ? group.rows : group.rows.flatMap((row): FilterRow[] => (includes(row.label) ? [row] : isSection(row) ? row.items.filter((item) => includes(item.label)) : []))
    return rows.map((item) => ({ group, item }))
  }).slice(0, MAX_MATCHES)
  if (!gameId || matches.length === 0) return null
  return (
    <ul className="mb-1 border-b border-line pb-1">
      {matches.map(({ group, item }) => (
        <li key={item.key}>
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1 touch:py-2 text-left transition-colors hover:bg-hover"
            onClick={() => {
              showOnly(item)
              setQuery('')
            }}
          >
            <CategoryIcon gameId={gameId} category={item.category} icon={item.icon} color={item.color} size={18} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-small">{t(item.label)}</span>
              <span className="block truncate text-small text-ink-dim">{t(group.name)}</span>
            </span>
            <span className="text-small text-ink-dim">{t('Only')}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
