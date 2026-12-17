import { activeLocale, t, useLanguage } from '../i18n'
import { pinName } from '../i18n/pins'
import { BiomeTools } from './BiomeTools'
import { MapPinPlus, Search, X } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { customPinAtPlayer, flyToPin, openGameMarker } from '../lib/actions'
import { formatDistance } from '../lib/compass'
import { useController } from '../lib/controller'
import { iconStyle, iconUrl, LAYER_LABELS, type BadgeShape, type Category, type Pin } from '../lib/game'
import { foundSet, pinById } from '../lib/lookup'
import { glyphColor } from '../map/badges'
import { groundDistance } from '../lib/projection'
import { logUiError } from '../lib/errors'
import { useTouch } from '../lib/touch'
import type { searchPins } from '../lib/search'
import { EMPTY_USER_DATA, selectAllPins, useStore } from '../state/store'
import { CategoryMatches, CategoryTree, GameMarkerRows, OnlyBanner } from './CategoryTree'
import { matchingMarkers } from '../lib/markers'
import { Button, Switch } from './controls'
import { FilterSets } from './FilterSets'
import { Progress, UnexploredNote } from './Progress'
import { usePinFog } from '../state/fog'
import { useSettings } from '../settings/store'

const MAX_SEARCH_RESULTS = 200

type SearchPins = typeof searchPins

/** The search itself, loaded once something is searched for. */
let loadedSearch: SearchPins | null = null

function useSearchPins(wanted: boolean): SearchPins | null {
  const [search, setSearch] = useState<SearchPins | null>(() => loadedSearch)
  useEffect(() => {
    if (!wanted || search) return
    let cancelled = false
    import('../lib/search').then(
      (m) => {
        loadedSearch = m.searchPins
        if (!cancelled) setSearch(() => m.searchPins)
      },
      (e: unknown) => logUiError(`could not load the search: ${String(e)}`),
    )
    return () => {
      cancelled = true
    }
  }, [wanted, search])
  return search
}

/** Highlights the first matching query term inside `text` without regex escaping overhead. */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim()
  if (q.length < 2) return text
  const lower = text.toLowerCase()
  const idx = lower.indexOf(q.toLowerCase())
  if (idx === -1) return text
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded-xs bg-accent/30 text-ink">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  )
}

/** Badge shapes that aren't a rounded box, matching the ones on the map. */
const BADGE_CLIPS: Partial<Record<BadgeShape, string>> = {
  diamond: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)',
  hexagon: 'polygon(50% 0, 94% 25%, 94% 75%, 50% 100%, 6% 75%, 6% 25%)',
  shield: 'polygon(6% 4%, 94% 4%, 94% 60%, 50% 100%, 6% 60%)',
}

export function CategoryIcon({ gameId, category, icon, color, shape: own, size = 22 }: { gameId: string; category?: Category; icon?: string; color?: string; shape?: BadgeShape; size?: number }) {
  const ref = icon ?? category?.icon ?? 'builtin:pin'
  const url = iconUrl(gameId, ref)
  const style = iconStyle(ref)
  if (url && style === 'symbol') return <img src={url} width={size} height={size} alt="" className="shrink-0 object-contain" draggable={false} />
  const background = color ?? category?.color ?? '#ffffff'
  if (url && style === 'tinted') {
    const tinted = (px: number) => (
      <span className="isolate shrink-0" style={{ width: px, height: px, background, maskImage: `url("${url}")`, maskSize: 'contain' }}>
        <img src={url} alt="" className="size-full object-contain mix-blend-multiply" draggable={false} />
      </span>
    )
    if (own !== 'waypoint') return tinted(size)
    return (
      <span className="inline-grid shrink-0 place-items-center rounded-full bg-[#16202d]" style={{ width: size, height: size, boxShadow: `inset 0 0 0 1.5px ${background}` }}>
        {tinted(size * 0.75)}
      </span>
    )
  }
  const darkGlyph = glyphColor(background) !== '#ffffff'
  const item = style === 'item'
  const shape = own ?? category?.shape ?? 'circle'
  const rounding = shape === 'circle' ? 'rounded-full' : shape === 'square' ? 'rounded-[22%]' : ''
  const clipPath = BADGE_CLIPS[shape]
  return (
    <span
      className={`relative inline-grid shrink-0 place-items-center overflow-hidden ${rounding} ${rounding && !item ? 'ring-1 ring-white/70' : ''}`}
      style={{ width: size, height: size, background, clipPath }}
    >
      {/* An item sits on a dark badge, which leaves the category's colour as the rim. */}
      {item && <span className={`absolute ${clipPath ? 'inset-[2px]' : 'inset-[1.5px]'} bg-[#16202d] ${rounding}`} style={{ clipPath }} />}
      {url ? (
        <img
          // An opened group can list hundreds.
          loading="lazy"
          decoding="async"
          src={url}
          alt=""
          className={style === 'picture' ? `size-[86%] object-cover ${shape === 'circle' ? 'rounded-full' : ''}` : item ? `relative object-contain ${shape === 'diamond' ? 'size-[62%]' : 'size-[85%]'}` : `size-[61%] object-contain ${darkGlyph ? 'brightness-0 opacity-85' : ''}`}
          style={style === 'picture' ? { clipPath } : undefined}
          draggable={false}
        />
      ) : (
        <span className={`size-[35%] rounded-full ${darkGlyph ? 'bg-[#1d232a]' : 'bg-white'}`} />
      )}
    </span>
  )
}

export function Sidebar({ onEditPin, onPinMenu }: { onEditPin: (pin: Pin) => void; onPinMenu: (pin: Pin, e: ReactMouseEvent) => void }) {
  const game = useStore((s) => s.game)
  const gamePins = useStore((s) => s.gamePins)
  const customPins = useStore((s) => s.user.customPins)
  const userFound = useStore((s) => s.user.found)
  const query = useStore((s) => s.query)
  const setQuery = useStore((s) => s.setQuery)
  const showFound = useStore((s) => s.showFound)
  const setShowFound = useStore((s) => s.setShowFound)
  const setAllCategories = useStore((s) => s.setAllCategories)
  const selectPin = useStore((s) => s.selectPin)
  const map = useStore((s) => s.map)
  const hasLocation = useStore((s) => !!s.snapshot?.local)
  // Not subscribed: distances in the results don't need the sidebar redrawn 30 times a second.
  const local = useStore.getState().snapshot?.local ?? null
  const units = useSettings((s) => s.ui.units)
  const [view, setView] = useState<'categories' | 'progress'>('categories')
  const [activeState, setActiveState] = useState<{ query: string; index: number }>({ query: '', index: 0 })
  const activeItemRef = useRef<HTMLButtonElement>(null)
  const touch = useTouch()
  const controller = useController((s) => s.inUse)

  const friendPins = useStore((s) => s.friendPins)
  const pins = useMemo(() => selectAllPins({ gamePins, user: { ...EMPTY_USER_DATA, customPins }, friendPins }), [gamePins, customPins, friendPins])
  const ownPins = useMemo(() => [...customPins, ...friendPins], [customPins, friendPins])
  // Typing comes first: the results follow a moment later when there are many.
  const searched = useDeferredValue(query)
  const searchPins = useSearchPins(query.trim().length > 0)
  const hiddenByFog = usePinFog()
  const gameMarkers = useStore((s) => {
    const markers = s.snapshot?.markers
    if (!markers) return 0
    let n = 0
    for (let i = 0; i < markers.length; i++) if (markers[i].kind !== 'companion') n++
    return n
  })
  const gameCategories = game?.categories
  const revision = useLanguage()
  const search = useMemo(() => {
    if (!searchPins || !gameCategories || !searched.trim()) return null
    const matches: Pin[] = []
    for (const id of searchPins(gamePins, ownPins, gameCategories, searched, revision)) {
      const p = pinById(pins, id)
      if (p) matches.push(p)
    }
    const shown = hiddenByFog ? matches.filter((p) => !hiddenByFog(p)) : matches
    return {
      results: shown.slice(0, MAX_SEARCH_RESULTS),
      total: shown.length,
      unexplored: matches.length - shown.length,
    }
  }, [revision, searchPins, searched, gamePins, ownPins, gameCategories, pins, hiddenByFog])
  const results = search?.results ?? null
  const rawActive = activeState.query === query ? activeState.index : 0
  const clampedActive = results && results.length > 0 ? Math.min(rawActive, results.length - 1) : 0

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [clampedActive])

  const categories = useMemo(() => new Map(game?.categories.map((c) => [c.id, c]) ?? []), [game?.categories])

  if (!game) return null
  const found = foundSet(userFound)

  const open = (pin: Pin) => {
    selectPin(pin.id)
    flyToPin(pin)
  }

  return (
    <aside className="glass flex h-full w-[300px] shrink-0 flex-col rounded-2xl">
      <div className="p-3 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
          <input
            id="pin-search"
            type="search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(touch || controller ? 'Search {{count}} locations…' : 'Search {{count}} locations…  ( / )', { count: pins.length.toLocaleString(activeLocale()) })}
            className="w-full rounded-xl border border-line bg-black/30 py-2 pl-9 pr-8 touch:pr-11 text-[13px] outline-none transition-colors placeholder:text-ink-faint focus:border-accent/60"
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'ArrowDown' && results && results.length > 0) {
                e.preventDefault()
                setActiveState({ query, index: Math.min(clampedActive + 1, results.length - 1) })
              } else if (e.key === 'ArrowUp' && results && results.length > 0) {
                e.preventDefault()
                setActiveState({ query, index: Math.max(clampedActive - 1, 0) })
              } else if (e.key === 'Enter' && results?.[clampedActive]) {
                e.preventDefault()
                open(results[clampedActive])
              } else if (e.key === 'Enter' && results && !results.length) {
                const first = matchingMarkers(useStore.getState().snapshot?.markers, query)[0]
                if (first) {
                  e.preventDefault()
                  openGameMarker(first.id)
                }
              } else if (e.key === 'Escape') {
                setQuery('')
                e.currentTarget.blur()
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="absolute right-2 touch:right-0 top-1/2 -translate-y-1/2 cursor-pointer rounded p-0.5 touch:p-2.5 text-ink-faint hover:text-ink"
              onClick={() => setQuery('')}
              aria-label={t('Clear search')}
              title={t('Clear search')}
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <OnlyBanner />
        {results ? null : (
          <div className="mb-1 flex rounded-lg bg-black/30 p-0.5 text-[12px] font-semibold" role="tablist" aria-label={t('Sidebar view')}>
            {(['categories', 'progress'] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                className={`flex-1 cursor-pointer rounded-md py-1 touch:py-2 transition-colors ${view === v ? 'bg-white/15 text-ink' : 'text-ink-dim hover:text-ink'}`}
                onClick={() => setView(v)}
              >
                {v === 'categories' ? t('Categories') : t('Progress')}
              </button>
            ))}
          </div>
        )}
        {results ? (
          <>
            <CategoryMatches pins={pins} gameMarkers={gameMarkers} query={query} />
            {search && search.total > 0 && (
              <div className="flex items-center justify-between px-2 py-1 text-[11px] tabular-nums text-ink-faint">
                <span>
                  {search.total > MAX_SEARCH_RESULTS
                    ? t('Showing {{shown}} of {{total}} matches', { shown: MAX_SEARCH_RESULTS, total: search.total.toLocaleString(activeLocale()) })
                    : search.total === 1 ? t('1 match') : t('{{count}} matches', { count: search.total.toLocaleString(activeLocale()) })}
                </span>
                <span className="touch:hidden text-[10.5px]">{t('↑↓ · Enter')}</span>
              </div>
            )}
            <ul>
              <GameMarkerRows query={searched} empty={results.length === 0 && !search?.unexplored} />
              {results.map((pin, idx) => {
                const cat = categories.get(pin.category)
                const dist = local && map ? groundDistance(map.projection, local.position, pin.position) / game.unitsPerMeter : null
                const isActive = idx === clampedActive
                return (
                  <li key={pin.id}>
                    <button
                      ref={isActive ? activeItemRef : undefined}
                      type="button"
                      className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 touch:py-2 text-left transition-colors ${
                        isActive ? 'bg-accent/20 ring-1 ring-accent/40' : 'hover:bg-panel-raised'
                      }`}
                      onMouseEnter={() => setActiveState({ query, index: idx })}
                      onClick={() => open(pin)}
                      onContextMenu={(e) => onPinMenu(pin, e)}
                    >
                      <CategoryIcon gameId={game.id} category={cat} icon={pin.icon} color={pin.color} />
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-[13px] ${found.has(pin.id) ? 'text-ink-faint line-through' : ''}`}>
                          <Highlight text={pinName(pin)} query={query} />
                        </span>
                        <span className="block truncate text-[11px] text-ink-faint">
                          {t(cat?.name ?? pin.category)}
                          {pin.layer && pin.layer !== 'surface' ? ` · ${t(LAYER_LABELS[pin.layer])}` : ''}
                        </span>
                      </span>
                      {dist !== null && <span className="text-[11px] tabular-nums text-ink-faint">{formatDistance(dist, units)}</span>}
                    </button>
                  </li>
                )
              })}
              {!!search?.unexplored && <UnexploredNote count={search.unexplored} />}
            </ul>
          </>
        ) : view === 'progress' ? (
          <Progress onOpen={open} />
        ) : (
          <>
            <div className="flex items-center justify-between px-2 pb-1 pt-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('Categories')}</span>
              <span className="flex gap-2 touch:gap-0 touch:-mr-2 text-[11px] touch:text-[12px]">
                <button type="button" className="cursor-pointer touch:px-3 touch:py-2 text-ink-dim hover:text-ink" onClick={() => setAllCategories(true)}>
                  {t('All')}
                </button>
                <button type="button" className="cursor-pointer touch:px-3 touch:py-2 text-ink-dim hover:text-ink" onClick={() => setAllCategories(false)}>
                  {t('None')}
                </button>
              </span>
            </div>
            <FilterSets />
            <CategoryTree pins={pins} gameMarkers={gameMarkers} />
            <BiomeTools />
            {customPins.length > 0 && (
              <>
                <div className="flex items-center justify-between px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
                  <span>{t('My pins')}</span>
                  <span className="tabular-nums">{customPins.length}</span>
                </div>
                <ul>
                  {customPins.map((pin) => {
                    const dist = local && map ? groundDistance(map.projection, local.position, pin.position) / game.unitsPerMeter : null
                    return (
                      <li key={pin.id}>
                        <button
                          type="button"
                          className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 touch:py-2 text-left transition-colors hover:bg-panel-raised"
                          onClick={() => open(pin)}
                          onContextMenu={(e) => onPinMenu(pin, e)}
                        >
                          <CategoryIcon gameId={game.id} category={categories.get(pin.category)} icon={pin.icon} color={pin.color} />
                          <span className="min-w-0 flex-1 truncate text-[13px]">{pin.name}</span>
                          {dist !== null && <span className="text-[11px] tabular-nums text-ink-faint">{formatDistance(dist, units)}</span>}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line p-3">
        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-ink-dim">
          <Switch checked={showFound} onChange={setShowFound} />
          {t('Show found')}
        </label>
        <Button
          disabled={!hasLocation}
          title={hasLocation ? t('Drop a pin where you are standing') : t('Join a game to pin your location')}
          onClick={() => {
            const pin = customPinAtPlayer()
            if (pin) onEditPin(pin)
          }}
        >
          <MapPinPlus className="size-4" /> {t('Pin here')}
        </Button>
      </div>
    </aside>
  )
}
