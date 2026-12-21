import { GuideMatches } from '../addons/GuideMatches'
import { activeLocale, t, useLanguage } from '../i18n'
import { pinName } from '../i18n/pins'
import { BiomeTools } from './BiomeTools'
import { MapPinPlus, Navigation } from 'lucide-react'
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react'
import { customPinAtPlayer, flyToPin, openGameMarker, teleportToLive } from '../lib/actions'
import { areaAt } from '../lib/areas'
import { formatDistance } from '../lib/compass'
import { useController } from '../lib/controller'
import { LAYER_LABELS, type Category, type Pin } from '../lib/game'
import { foundSet, pinById } from '../lib/lookup'
import { isPeerOnly, personLabel, searchPeople, usePeople } from '../lib/party/people'
import { useCanTeleport, useTeleportOffered } from '../lib/teleport'
import { groundDistance, type Projection } from '../lib/projection'
import type { Vec3 } from '../lib/protocol'
import { logUiError } from '../lib/errors'
import { useTouch } from '../lib/touch'
import { nearestOfEachName } from '../lib/searchOrder'
import { EMPTY_USER_DATA, selectAllPins, useStore } from '../state/store'
import { CategoryMatches, CategoryTree, GameMarkerRows, OnlyBanner } from './CategoryTree'
import { matchingMarkers } from '../lib/markers'
import { CategoryIcon } from './CategoryIcon'
import { Button, SearchField, Segmented, Slider, Switch } from './controls'
import { Face } from './people/Face'
import { PersonButton } from './people/PeopleList'
import { showPerson } from './people/showPerson'
import { FilterSets } from './FilterSets'
import { Progress, UnexploredNote } from './Progress'
import { usePinFog } from '../state/fog'
import { useSettings } from '../settings/store'

const MAX_SEARCH_RESULTS = 200

/** The search itself, loaded once something is searched for. */
let loadedSearch: typeof import('../lib/search') | null = null

/** What's searched: the game's pins, with their names in one language. */
interface Searched {
  gamePins: Pin[]
  categories: Category[]
  revision: number
}

/**
 * Searches the game's pins and `own`, best first; null until they can be searched. When the
 * game's pins or the language change, the search goes on in the ones before until the new are
 * ready: the results don't go away in the meantime.
 */
function useSearchPins(wanted: boolean, gamePins: Pin[], categories: Category[] | undefined, revision: number): ((own: Pin[], query: string) => string[]) | null {
  const [ready, setReady] = useState<Searched | null>(() => (categories && loadedSearch?.searchReady(gamePins, categories, revision) ? { gamePins, categories, revision } : null))
  // Another game's pins are no use, and there can be a lot of them.
  if (ready && ready.categories !== categories) setReady(null)
  const upToDate = ready?.gamePins === gamePins && ready.categories === categories && ready.revision === revision
  useEffect(() => {
    if (!wanted || upToDate || !categories) return
    const abort = new AbortController()
    import('../lib/search')
      .then(async (search) => {
        loadedSearch = search
        if (await search.prepareSearch(gamePins, categories, revision, abort.signal)) setReady({ gamePins, categories, revision })
      })
      .catch((e: unknown) => logUiError(`could not load the search: ${String(e)}`))
    return () => abort.abort()
  }, [wanted, upToDate, gamePins, categories, revision])
  return useMemo(() => (ready && loadedSearch ? (own, query) => loadedSearch!.searchPins(ready.gamePins, own, ready.categories, query, ready.revision) : null), [ready])
}

/** How often the results may take a new order as the player moves (ms). */
const REORDER_MS = 1000

/**
 * `found` with the nearest of each name first, from where the player is: as they search, and
 * again as they move, at most once a second and only when that changes the order. Not while
 * `held`, and the player's position is read, not followed: the list isn't drawn again for it.
 */
function useNearestFirst(found: Pin[] | null, projection: Projection | undefined, held: RefObject<boolean>): Pin[] | null {
  const order = useCallback((here: Vec3) => (found && projection ? nearestOfEachName(found, pinName, (p) => groundDistance(projection, here, p.position)) : found), [found, projection])
  const first = useMemo(() => {
    const here = useStore.getState().snapshot?.local?.position
    return here ? order(here) : found
  }, [order, found])
  const [later, setLater] = useState<{ from: Pin[] | null; to: Pin[] } | null>(null)
  const shown = later?.from === first ? later.to : first
  const showing = useRef(shown)
  useEffect(() => {
    showing.current = shown
  }, [shown])
  useEffect(() => {
    if (!found || !projection) return
    let from = useStore.getState().snapshot?.local?.position
    const timer = setInterval(() => {
      const here = useStore.getState().snapshot?.local?.position
      if (!here || held.current || (from && here.x === from.x && here.y === from.y && here.z === from.z)) return
      from = here
      const next = order(here)
      const now = showing.current
      if (next && now && next.some((pin, i) => pin !== now[i])) setLater({ from: first, to: next })
    }, REORDER_MS)
    return () => clearInterval(timer)
  }, [found, projection, order, first, held])
  return shown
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
      <mark className="rounded-xs bg-well-strong font-semibold text-ink">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  )
}

/** A pin found by a search. Of up to 200: going over them with the mouse redraws only two. */
const ResultRow = memo(function ResultRow({
  ref,
  pin,
  active,
  query,
  gameId,
  category,
  found,
  distance,
  area,
  onHover,
  onOpen,
}: {
  ref?: Ref<HTMLButtonElement>
  pin: Pin
  active: boolean
  query: string
  gameId: string
  category: Category | undefined
  found: boolean
  distance: string | null
  /** The name of the area of the map it's in, on a map of several. */
  area?: string
  onHover: (id: string) => void
  onOpen: (pin: Pin) => void
}) {
  return (
    <li>
      <button
        ref={ref}
        type="button"
        className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 touch:py-2 text-left transition-colors ${
          active ? 'bg-well-strong ring-1 ring-line-strong' : 'hover:bg-hover'
        }`}
        onMouseEnter={() => onHover(pin.id)}
        onClick={() => onOpen(pin)}
      >
        <CategoryIcon gameId={gameId} category={category} icon={pin.icon} color={pin.color} />
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-body ${found ? 'text-ink-dim line-through' : ''}`}>
            <Highlight text={pinName(pin)} query={query} />
          </span>
          <span className="block truncate text-small text-ink-dim">
            {t(category?.name ?? pin.category)}
            {area ? ` · ${t(area)}` : ''}
            {pin.layer && pin.layer !== 'surface' ? ` · ${t(LAYER_LABELS[pin.layer])}` : ''}
          </span>
        </span>
        {distance !== null && <span className="text-small tabular-nums text-ink-dim">{distance}</span>}
      </button>
    </li>
  )
})

/** Players whose name matches a search, with the one thing to do with each. */
function PeopleMatches({ query }: { query: string }) {
  const people = usePeople()
  const offered = useTeleportOffered()
  const canTeleport = useCanTeleport()
  const found = searchPeople(people, query).slice(0, 4)
  if (!query.trim() || found.length === 0 || found.length === people.length) return null
  return (
    <ul className="mb-1 border-b border-line pb-1">
      {found.map((person) => (
        <li key={person.id} className="flex items-center gap-1 rounded-field pr-1 hover:bg-hover">
          <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-2 py-1 text-left touch:py-2" disabled={isPeerOnly(person.id)} onClick={() => showPerson(person.id)}>
            <Face person={person} size={26} />
            <span className="min-w-0 flex-1 truncate font-semibold">{personLabel(person)}</span>
          </button>
          {offered && (
            <fieldset disabled={!canTeleport} className="contents">
              <PersonButton person={person} to={null} />
              {!isPeerOnly(person.id) && (
                <Button small tone="plain" onClick={() => void teleportToLive(person.id, person.name)}>
                  {t('Go to')}
                </Button>
              )}
            </fieldset>
          )}
        </li>
      ))}
    </ul>
  )
}

/** The legend beside the map: search, what's shown on it, and progress. */
export function Sidebar({ onEditPin }: { onEditPin: (pin: Pin) => void }) {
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
  const pinSize = useSettings((s) => s.ui.pinSize)
  const setUi = useSettings((s) => s.setUi)
  const [view, setView] = useState<'categories' | 'progress'>('categories')
  const [activeState, setActiveState] = useState<{ query: string; id: string | null }>({ query: '', id: null })
  const activeItemRef = useRef<HTMLButtonElement>(null)
  const touch = useTouch()
  const controller = useController((s) => s.inUse)

  const friendPins = useStore((s) => s.friendPins)
  const pins = useMemo(() => selectAllPins({ gamePins, user: { ...EMPTY_USER_DATA, customPins }, friendPins }), [gamePins, customPins, friendPins])
  const ownPins = useMemo(() => [...customPins, ...friendPins], [customPins, friendPins])
  // Typing comes first: the results follow a moment later when there are many.
  const searched = useDeferredValue(query)
  const gameCategories = game?.categories
  const revision = useLanguage()
  const searchPins = useSearchPins(query.trim().length > 0, gamePins, gameCategories, revision)
  const hiddenByFog = usePinFog()
  const gameMarkers = useStore((s) => {
    const markers = s.snapshot?.markers
    if (!markers) return 0
    let n = 0
    for (let i = 0; i < markers.length; i++) if (markers[i].kind !== 'companion') n++
    return n
  })
  // Searched apart from the fog, which changes with every pin clicked and as the player explores.
  const matches = useMemo(() => {
    if (!searchPins || !searched.trim()) return null
    const out: Pin[] = []
    for (const id of searchPins(ownPins, searched)) {
      const p = pinById(pins, id)
      if (p) out.push(p)
    }
    return out
  }, [searchPins, searched, ownPins, pins])
  // Not under the pointer: what's there would change as it clicks.
  const overResults = useRef(false)
  const ordered = useNearestFirst(matches, map?.projection, overResults)
  const search = useMemo(() => {
    if (!ordered) return null
    const shown = hiddenByFog ? ordered.filter((p) => !hiddenByFog(p)) : ordered
    return {
      all: shown,
      results: shown.slice(0, MAX_SEARCH_RESULTS),
      total: shown.length,
      unexplored: ordered.length - shown.length,
    }
  }, [ordered, hiddenByFog])
  const results = search?.results ?? null
  // The area each result is in, for its row and to tell whether a distance to it means anything:
  // found once for the results, not for every row each time the list is drawn.
  const resultAreas = useMemo(() => (results && map?.areas?.length ? results.map((pin) => areaAt(map.areas, map.projection, pin.position)) : null), [results, map])
  const playerArea = local && map?.areas?.length ? areaAt(map.areas, map.projection, local.position) : undefined
  // The result picked with the arrows stays picked as the results take a new order.
  const picked = activeState.query === query
  const clampedActive = results && picked ? Math.max(0, results.findIndex((p) => p.id === activeState.id)) : 0

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [clampedActive])

  const categories = useMemo(() => new Map(game?.categories.map((c) => [c.id, c]) ?? []), [game?.categories])
  const open = useCallback(
    (pin: Pin) => {
      selectPin(pin.id)
      flyToPin(pin)
    },
    [selectPin],
  )
  const hover = useCallback((id: string) => setActiveState({ query, id }), [query])

  if (!game) return null
  const found = foundSet(userFound)

  /** The result nearest to the player, tracked and opened. */
  const trackNearest = () => {
    const here = useStore.getState().snapshot?.local?.position
    if (!here || !map || !search?.all.length) return
    let nearest = search.all[0]
    let far = Infinity
    for (const pin of search.all) {
      const d = groundDistance(map.projection, here, pin.position)
      if (d < far) [nearest, far] = [pin, d]
    }
    useStore.getState().setTracked({ kind: 'pin', id: nearest.id })
    open(nearest)
  }

  return (
    <aside className="flex h-full min-h-0 flex-col">
      <div className="px-3 pt-3 pb-2">
        <SearchField
          id="pin-search"
          label={t('Find anything')}
          placeholder={touch || controller ? t('Find anything') : `${t('Find anything')}  ( / )`}
          title={t('{{count}} places, players and kinds', { count: pins.length.toLocaleString(activeLocale()) })}
          value={query}
          onChange={setQuery}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'ArrowDown' && results && results.length > 0) {
              e.preventDefault()
              setActiveState({ query, id: results[picked ? Math.min(clampedActive + 1, results.length - 1) : 0].id })
            } else if (e.key === 'ArrowUp' && results && results.length > 0) {
              e.preventDefault()
              setActiveState({ query, id: results[Math.max(clampedActive - 1, 0)].id })
            } else if (e.key === 'Enter' && results?.length && hasLocation && !picked) {
              // Before a result is picked with the arrows, Enter goes for the nearest.
              e.preventDefault()
              trackNearest()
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
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {results && <PeopleMatches query={searched} />}
        {results && <GuideMatches query={searched} />}
        <OnlyBanner />
        {results ? null : (
          <div className="mb-1.5 grid">
            <Segmented<'categories' | 'progress'> fill label={t('Sidebar view')} value={view} onChange={setView} options={[{ id: 'categories', label: 'Categories' }, { id: 'progress', label: 'Progress' }]} />
          </div>
        )}
        {results ? (
          <>
            <CategoryMatches pins={pins} gameMarkers={gameMarkers} query={query} />
            {search && search.total > 0 && (
              <div className="flex items-center justify-between px-2 py-1 text-small tabular-nums text-ink-dim">
                <span>
                  {search.total > MAX_SEARCH_RESULTS
                    ? t('Showing {{shown}} of {{total}} matches', { shown: MAX_SEARCH_RESULTS, total: search.total.toLocaleString(activeLocale()) })
                    : search.total === 1 ? t('1 match') : t('{{count}} matches', { count: search.total.toLocaleString(activeLocale()) })}
                </span>
                {hasLocation && (
                  <Button small tone="plain" className="-my-1" title={t('Tracks the one nearest to you (Enter)')} onClick={trackNearest}>
                    <Navigation className="size-3.5" aria-hidden="true" /> {t('Track nearest')}
                  </Button>
                )}
              </div>
            )}
            <ul onPointerEnter={() => (overResults.current = true)} onPointerLeave={() => (overResults.current = false)}>
              <GameMarkerRows query={searched} empty={results.length === 0 && !search?.unexplored} />
              {results.map((pin, idx) => {
                const area = resultAreas?.[idx]
                // In different areas a distance says nothing (as `apart` in lib/areas has it).
                const elsewhere = !!playerArea && !!area && playerArea !== area
                const dist = local && map && !elsewhere ? groundDistance(map.projection, local.position, pin.position) / game.unitsPerMeter : null
                const isActive = idx === clampedActive
                return (
                  <ResultRow
                    key={pin.id}
                    ref={isActive ? activeItemRef : undefined}
                    pin={pin}
                    active={isActive}
                    query={query}
                    gameId={game.id}
                    category={categories.get(pin.category)}
                    found={found.has(pin.id)}
                    distance={dist !== null ? formatDistance(dist, units) : null}
                    area={(map?.areas?.length ?? 0) > 1 ? area?.name : undefined}
                    onHover={hover}
                    onOpen={open}
                  />
                )
              })}
              {!!search?.unexplored && <UnexploredNote count={search.unexplored} />}
            </ul>
          </>
        ) : view === 'progress' ? (
          <Progress onOpen={open} />
        ) : (
          <>
            <div className="flex items-center gap-1 px-1 pt-0.5 pb-1">
              <Button small tone="plain" onClick={() => setAllCategories(true)}>
                {t('Show all')}
              </Button>
              <Button small tone="plain" onClick={() => setAllCategories(false)}>
                {t('Hide all')}
              </Button>
            </div>
            <FilterSets />
            <CategoryTree pins={pins} gameMarkers={gameMarkers} />
            <BiomeTools />
            {customPins.length > 0 && (
              <>
                <div className="flex items-center justify-between px-2 pb-1 pt-3 text-small font-semibold uppercase tracking-wider text-ink-dim">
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
                          className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 touch:py-2 text-left transition-colors hover:bg-hover"
                          onClick={() => open(pin)}
                            >
                          <CategoryIcon gameId={game.id} category={categories.get(pin.category)} icon={pin.icon} color={pin.color} />
                          <span className="min-w-0 flex-1 truncate text-body">{pin.name}</span>
                          {dist !== null && <span className="text-small tabular-nums text-ink-dim">{formatDistance(dist, units)}</span>}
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

      <div className="grid gap-2 border-t border-line px-3 pt-2 pb-3">
        <Slider label={t('Pin size')} value={pinSize} min={0.6} max={1.6} step={0.1} format={(v) => `${Math.round(v * 100)}%`} onChange={(next) => setUi({ pinSize: next })} />
        <div className="flex items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-2 text-ink-dim">
            <Switch checked={!showFound} onChange={(hide) => setShowFound(!hide)} />
            {t('Hide found')}
          </label>
          <Button
            small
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
      </div>
    </aside>
  )
}
