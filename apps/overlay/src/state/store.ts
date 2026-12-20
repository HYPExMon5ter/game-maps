import { create } from 'zustand'
import { withGroundLayer } from '../lib/ground'
import type { FilterSet } from '../lib/filterSets'
import { GAME_MARKERS_CATEGORY } from '../lib/game'
import { withKindIcons } from '../lib/kindIcons'
import { pinById } from '../lib/lookup'
import { playerMarker } from '../lib/markerSet'
import { isCategoryVisible, isItemVisible, isPinVisible, isSection, onlyFilters, withCategories, withItem, withSection, type FilterItem, type FilterRow, type Filters, type FilterSection, type OnlyFilter } from '../lib/filters'
import type { GameDefinition, GameMap, Pin } from '../lib/game'
import type { LinkStatus, OverlayMode, PathInfo, Vec3, WorldLayer, WorldSnapshot } from '../lib/protocol'
import type { LngLat } from '../lib/projection'
import type { PinTimers } from '../lib/timers'
import { DEFAULT_WORLD_INFO, EMPTY_INDEX, type WorldIndex, type WorldInfo } from './worlds'

export interface GameUserData {
  customPins: Pin[]
  found: string[]
  hiddenCategories: string[]
  shownCategories: string[]
  /** Saved category filters, the same in every world. */
  filterSets: FilterSet[]
  /** Set while the map shows one thing only. */
  only: OnlyFilter | null
  /** Sidebar groups left open. */
  openGroups: string[]
  /** The player's notes, by pin id (any pin, not just their own). */
  notes: Record<string, string>
  /** When each pin's countdown ends (ms since the epoch), by pin id. */
  timers: PinTimers
}

/**
 * A pin, a live entity (player, companion, live marker; see `lib/movers`), or a spot
 * someone asked you to track.
 */
export type TrackTarget =
  | { kind: 'pin'; id: string }
  | { kind: 'live'; id: string }
  | { kind: 'point'; name: string; position: Vec3; layer?: WorldLayer }

/** A spot on the map with nothing marked on it, with its card open. */
export interface Spot {
  lngLat: LngLat
  position: Vec3
  layer: WorldLayer
  /** The height in `position` is the spot's own (picked in the 3D view). */
  exact: boolean
}

/** Where the full map was looking. */
export interface SavedMapView {
  center: [number, number]
  zoom: number
}

/**
 * The map as it was left, per game: restored whenever that game's map loads (app
 * start, game start, reconnects), so nothing is lost between sessions.
 */
export interface MapSession {
  tracked: TrackTarget | null
  selectedPinId: string | null
  selectedLiveId: string | null
  followId: string | null
  /** The full map keeps the player centered. */
  followPlayer: boolean
  viewLayerOverride: WorldLayer | null
  query: string
  showFound: boolean
  mapView: SavedMapView | null
}

export const EMPTY_SESSION: MapSession = {
  tracked: null,
  selectedPinId: null,
  selectedLiveId: null,
  followId: null,
  followPlayer: false,
  viewLayerOverride: null,
  query: '',
  showFound: true,
  mapView: null,
}

/** The current map session (see `MapSession`). */
export function selectSession(s: MapSession): MapSession {
  return {
    tracked: s.tracked,
    selectedPinId: s.selectedPinId,
    selectedLiveId: s.selectedLiveId,
    followId: s.followId,
    followPlayer: s.followPlayer,
    viewLayerOverride: s.viewLayerOverride,
    query: s.query,
    showFound: s.showFound,
    mapView: s.mapView,
  }
}

export const EMPTY_USER_DATA: GameUserData = { customPins: [], found: [], hiddenCategories: [], shownCategories: [], filterSets: [], only: null, openGroups: [], notes: {}, timers: {} }

export interface AppState {
  status: LinkStatus | null
  mode: OverlayMode
  snapshot: WorldSnapshot | null
  game: GameDefinition | null
  map: GameMap | null
  gamePins: Pin[]
  /** Pins other players in the session share (see `lib/sync`). */
  friendPins: Pin[]
  /** Category filters for the game plus the current world's pins and found items. */
  user: GameUserData
  /** The world whose data is shown (see `state/worlds`). */
  world: WorldInfo
  /** The game's known worlds. */
  worldIndex: WorldIndex
  /** The shown generated world has a map (see `GameDefinition.worldMaps`). */
  worldMapReady: boolean
  /** Inventory pictures for the current game's discoveries, shared by its worlds. */
  worldIcons?: Record<string, string>
  /** Pictures of the game's creatures (see `loadCreatureIcons`). */
  creatureIcons?: Record<string, string>
  /** Inventory pictures of the game's items, by English name (see `loadItemIcons`). */
  itemIcons?: Record<string, string>
  /** Bumped when a generated world's map files change. */
  worldMapVersion: number
  /** How many teleports "teleport back" can undo. */
  backSteps: number
  /** Walking route to the tracked target, refreshed while tracking. */
  route: PathInfo | null
  selectedPinId: string | null
  /** Selected live entity (its details card is open). */
  selectedLiveId: string | null
  selectedSpot: Spot | null
  /** Ids of the people standing together whose card is open. */
  selectedCrowd: string[] | null
  /** Live entity the full map keeps centered on (excludes `followPlayer`). */
  followId: string | null
  followPlayer: boolean
  tracked: TrackTarget | null
  query: string
  showFound: boolean
  /** Layer the map shows; null follows the player's current layer. */
  viewLayerOverride: WorldLayer | null
  /** Where the full map was last looking (restored when it opens). */
  mapView: SavedMapView | null
  /** Pending only while this map is open in the same world. Never persisted. */
  travelPrompt: { area: string; warning: string; proceed: () => void } | null
  toast: { id: number; text: string; tone: 'info' | 'error' } | null
  /** Moving and resizing the map and mini-map (see `ui/LayoutEditor`). */
  editingLayout: boolean

  setEditingLayout(editing: boolean): void
  setStatus(s: LinkStatus): void
  setMode(m: OverlayMode): void
  setSnapshot(s: WorldSnapshot | null): void
  setGame(game: GameDefinition, pins: Pin[], user: GameUserData, world: WorldInfo, index: WorldIndex, session: MapSession, worldMapReady?: boolean): void
  /** Shows another world of the current game. */
  /** `worldPins`: for generated worlds, the world's pins (null if it has no map yet). */
  setWorld(world: WorldInfo, index: WorldIndex, user: GameUserData, session: MapSession, worldPins?: Pin[] | null): void
  /** A generated world's map files changed; `tiles` if not only its pins did. */
  setWorldMap(pins: Pin[], tiles: boolean): void
  setWorldIcons(gameId: string, icons: Record<string, string>): void
  setCreatureIcons(gameId: string, icons: Record<string, string>): void
  setItemIcons(gameId: string, icons: Record<string, string>): void
  setWorldIndex(index: WorldIndex): void
  setBackSteps(steps: number): void
  setRoute(route: PathInfo | null): void
  selectPin(id: string | null): void
  selectLive(id: string | null): void
  selectSpot(spot: Spot): void
  selectCrowd(ids: string[]): void
  /** Closes whatever card is open. */
  clearSelection(): void
  setFollow(id: string | null): void
  setFollowPlayer(follow: boolean): void
  setTracked(t: TrackTarget | null): void
  setQuery(q: string): void
  setShowFound(v: boolean): void
  setViewLayer(layer: WorldLayer | null): void
  setFriendPins(pins: Pin[]): void
  setMapView(view: SavedMapView): void
  toggleItem(item: FilterItem): void
  setSectionVisible(section: FilterSection, visible: boolean): void
  setCategoriesVisible(ids: string[], visible: boolean): void
  showOnly(row: FilterRow): void
  /** Shows only what `keys` (filters, see `lib/filters`) let through, named `label` in the legend. */
  showOnlyKeys(key: string, label: string, keys: string[]): void
  showAllAgain(): void
  toggleGroupOpen(id: string): void
  setAllCategories(visible: boolean): void
  toggleFound(id: string): void
  markFound(ids: string[]): void
  upsertCustomPin(pin: Pin): void
  deleteCustomPin(id: string): void
  /** Sets a pin's note; an empty one removes it. */
  setPinNote(id: string, note: string): void
  /** Starts a pin's countdown, or stops it (`null`). */
  setPinTimer(id: string, endsAt: number | null): void
  setPinTimers(timers: PinTimers): void
  notify(text: string, tone?: 'info' | 'error'): void
  dismissToast(id: number): void
}

const NO_SELECTION = { selectedPinId: null, selectedLiveId: null, selectedSpot: null, selectedCrowd: null }

let toastSeq = 0

export const useStore = create<AppState>((set, get) => ({
  status: null,
  mode: 'hidden',
  snapshot: null,
  game: null,
  map: null,
  gamePins: [],
  friendPins: [],
  user: EMPTY_USER_DATA,
  world: DEFAULT_WORLD_INFO,
  worldIndex: EMPTY_INDEX,
  worldMapReady: false,
  worldMapVersion: 0,
  backSteps: 0,
  route: null,
  selectedPinId: null,
  selectedLiveId: null,
  selectedSpot: null,
  selectedCrowd: null,
  followId: null,
  followPlayer: false,
  tracked: null,
  query: '',
  showFound: true,
  viewLayerOverride: null,
  mapView: null,
  toast: null,
  travelPrompt: null,
  editingLayout: false,

  setEditingLayout: (editingLayout) => set({ editingLayout }),
  setStatus: (status) => set({ status }),
  setMode: (mode) => set(mode === 'open' ? { mode } : { mode, travelPrompt: null }),
  // A pinned surface/underground view lasts until the player changes layer themselves
  // (enters or leaves a cave); then the map follows them again.
  setSnapshot: (reported) =>
    set((s) => {
      const snapshot = s.game?.layerFromGround && !s.game.pendingPack && s.map ? withGroundLayer(reported, s.game.id, s.map.projection, s.game.unitsPerMeter) : reported
      const layer = snapshot?.local?.layer
      const changed = layer !== undefined && s.snapshot?.local?.layer !== undefined && layer !== s.snapshot.local.layer
      return { snapshot, viewLayerOverride: changed ? null : s.viewLayerOverride }
    }),
  setGame: (game, gamePins, user, world, worldIndex, session, worldMapReady = false) =>
    set({
      game, travelPrompt: null, map: game.maps[0] ?? null,
      gamePins: game.worldMaps ? withKindIcons(game.id, gamePins) : gamePins,
      worldIcons: undefined, creatureIcons: undefined, itemIcons: undefined, worldMapReady,
      user, world, worldIndex, route: null, ...NO_SELECTION, ...session,
    }),
  setWorld: (world, worldIndex, user, session, worldPins) =>
    set((s) => ({
      world,
      worldIndex,
      user,
      travelPrompt: null,
      route: null,
      ...NO_SELECTION,
      ...session,
      ...(worldPins === undefined ? {} : { gamePins: withKindIcons(s.game?.id ?? '', worldPins ?? [], s.worldIcons), worldMapReady: worldPins !== null }),
    })),
  setWorldMap: (pins, tiles) => set((s) => ({
    gamePins: withKindIcons(s.game?.id ?? '', pins, s.worldIcons),
    worldMapReady: true,
    worldMapVersion: s.worldMapVersion + (tiles ? 1 : 0),
  })),
  setWorldIcons: (gameId, worldIcons) => set((s) => {
    if (s.game?.id !== gameId || !s.game.worldMaps) return s
    return { worldIcons, gamePins: withKindIcons(gameId, s.gamePins, worldIcons) }
  }),
  setCreatureIcons: (gameId, creatureIcons) => set((s) => (s.game?.id === gameId ? { creatureIcons } : s)),
  setItemIcons: (gameId, itemIcons) => set((s) => (s.game?.id === gameId ? { itemIcons } : s)),
  setWorldIndex: (worldIndex) => set({ worldIndex }),
  setBackSteps: (backSteps) => set({ backSteps }),
  setRoute: (route) => set({ route }),
  // One card at a time.
  selectPin: (selectedPinId) => set({ ...NO_SELECTION, selectedPinId }),
  selectLive: (selectedLiveId) => set({ ...NO_SELECTION, selectedLiveId }),
  selectSpot: (selectedSpot) => set({ ...NO_SELECTION, selectedSpot }),
  selectCrowd: (selectedCrowd) => set({ ...NO_SELECTION, selectedCrowd }),
  clearSelection: () => set(NO_SELECTION),
  // Following yourself and following someone else exclude each other.
  setFollow: (followId) => set((s) => ({ followId, followPlayer: followId ? false : s.followPlayer })),
  setFollowPlayer: (followPlayer) => set((s) => ({ followPlayer, followId: followPlayer ? null : s.followId })),
  setTracked: (tracked) => set({ tracked, route: null }),
  setQuery: (query) => set({ query }),
  setShowFound: (showFound) => set({ showFound }),
  setViewLayer: (viewLayerOverride) => set({ viewLayerOverride }),
  setMapView: (mapView) => set({ mapView }),
  setFriendPins: (friendPins) => set({ friendPins }),
  toggleItem: (item) =>
    set((s) => {
      // Changing anything while showing one thing goes back to what was there first.
      const filters = s.user.only?.before ?? s.user
      return { user: { ...s.user, ...withItem(filters, item.key, !isItemVisible(item, filters)), only: null } }
    }),
  setSectionVisible: (section, visible) => set((s) => ({ user: { ...s.user, ...withSection(s.user.only?.before ?? s.user, section, visible), only: null } })),
  setCategoriesVisible: (ids, visible) => set((s) => ({ user: { ...s.user, ...withCategories(s.user.only?.before ?? s.user, ids, visible), only: null } })),
  showOnly: (row) => get().showOnlyKeys(row.key, row.label, isSection(row) ? row.keys : [row.key]),
  showOnlyKeys: (key, label, keys) =>
    set((s) => {
      if (!s.game) return {}
      const before: Filters = s.user.only?.before ?? { hiddenCategories: s.user.hiddenCategories, shownCategories: s.user.shownCategories }
      const filters = onlyFilters(s.game.categories, keys)
      // Keep a matching card, never a different location over the results.
      // Tracking is independent of the selection and stays active.
      const pin = s.selectedPinId ? pinById(selectAllPins(s), s.selectedPinId) : undefined
      const category = pin && s.game.categories.find((c) => c.id === pin.category)
      return {
        selectedPinId: pin && isPinVisible(category, pin, filters) ? pin.id : null,
        selectedLiveId: key === GAME_MARKERS_CATEGORY ? s.selectedLiveId : null,
        selectedSpot: null,
        selectedCrowd: null,
        user: { ...s.user, ...filters, only: { key, label, before } },
      }
    }),
  showAllAgain: () => set((s) => (s.user.only ? { user: { ...s.user, ...s.user.only.before, only: null } } : {})),
  toggleGroupOpen: (id) =>
    set((s) => {
      const open = s.user.openGroups.includes(id)
      return { user: { ...s.user, openGroups: open ? s.user.openGroups.filter((g) => g !== id) : [...s.user.openGroups, id] } }
    }),
  setAllCategories: (visible) =>
    set((s) => {
      const ids = s.game?.categories.map((c) => c.id) ?? []
      return {
        user: { ...s.user, hiddenCategories: visible ? [] : ids, shownCategories: visible ? ids : [], only: null },
      }
    }),
  markFound: (ids) =>
    set((s) => {
      const known = new Set(s.user.found)
      const added = ids.filter((id) => !known.has(id))
      // Nothing new: no change, so nothing to save or send.
      return added.length ? { user: { ...s.user, found: [...s.user.found, ...new Set(added)] } } : s
    }),
  toggleFound: (id) =>
    set((s) => {
      const found = new Set(s.user.found)
      if (found.has(id)) found.delete(id)
      else found.add(id)
      return { user: { ...s.user, found: [...found] } }
    }),
  upsertCustomPin: (pin) =>
    set((s) => {
      const rest = s.user.customPins.filter((p) => p.id !== pin.id)
      return { user: { ...s.user, customPins: [...rest, { ...pin, custom: true }] } }
    }),
  deleteCustomPin: (id) =>
    set((s) => ({
      user: { ...s.user, customPins: s.user.customPins.filter((p) => p.id !== id) },
      selectedPinId: s.selectedPinId === id ? null : s.selectedPinId,
      tracked: s.tracked?.kind === 'pin' && s.tracked.id === id ? null : s.tracked,
    })),
  setPinNote: (id, note) =>
    set((s) => {
      const { [id]: _old, ...rest } = s.user.notes
      return { user: { ...s.user, notes: note ? { ...rest, [id]: note } : rest } }
    }),
  setPinTimer: (id, endsAt) =>
    set((s) => {
      const { [id]: _old, ...rest } = s.user.timers
      return { user: { ...s.user, timers: endsAt === null ? rest : { ...rest, [id]: endsAt } } }
    }),
  setPinTimers: (timers) => set((s) => ({ user: { ...s.user, timers } })),
  notify: (text, tone = 'info') => set({ toast: { id: ++toastSeq, text, tone } }),
  dismissToast: (id) => set((s) => (s.toast?.id === id ? { toast: null } : {})),
}))

export { isCategoryVisible }

export function selectViewLayer(s: Pick<AppState, 'viewLayerOverride' | 'snapshot'>): WorldLayer {
  return s.viewLayerOverride ?? (s.snapshot?.local?.layer === 'caves' ? 'caves' : 'surface')
}

/**
 * Whether what the game reports is about the world the map shows. Not while the map is
 * still switching to the game's world, or to the game itself: what's found, explored or
 * discovered meanwhile belongs to the other one.
 */
export function selectInShownWorld(s: Pick<AppState, 'status' | 'game' | 'world' | 'snapshot'>): boolean {
  const playing = s.status?.game_id
  if (playing && playing !== s.game?.id) return false
  const world = s.snapshot?.world
  return !world || world.id === s.world.id
}

/** A game can stay connected at a menu or while a different save is loading. */
export function selectCanTeleport(s: AppState): boolean {
  return !!(s.status?.state === 'connected' && s.status.capabilities?.teleport && s.game &&
    s.snapshot?.local && !s.snapshot.dying && selectInShownWorld(s))
}

/** Whether the player can have the game move others: anyone in some games, the host in others. */
export function selectMovesPlayers(s: Pick<AppState, 'status' | 'snapshot'>): boolean {
  const who = s.status?.capabilities?.move_players
  return who === 'anyone' || (who === 'host' && s.snapshot?.world?.kind === 'hosted')
}

/** Whether the player, as a guest, can have the game bring everyone to them at once. */
export const selectGathersPlayers = (s: Pick<AppState, 'status' | 'snapshot'>): boolean => !!s.status?.capabilities?.gather_players && s.snapshot?.world?.kind === 'joined'

/** Whether a card is open on the map. */
export const selectHasCard = (s: Pick<AppState, 'selectedPinId' | 'selectedLiveId' | 'selectedSpot' | 'selectedCrowd'>): boolean =>
  !!(s.selectedPinId || s.selectedLiveId || s.selectedSpot || s.selectedCrowd)

/** Game pins plus the user's custom pins. */
export function selectAllPins(s: Pick<AppState, 'gamePins' | 'user' | 'friendPins'>): Pin[] {
  if (!s.user.customPins.length && !s.friendPins.length) return s.gamePins
  // Asked for several times per snapshot while tracking; the lists rarely change.
  const last = mergedPins
  if (last && last.game === s.gamePins && last.custom === s.user.customPins && last.friends === s.friendPins) return last.all
  const all = [...s.gamePins, ...s.user.customPins, ...s.friendPins]
  mergedPins = { game: s.gamePins, custom: s.user.customPins, friends: s.friendPins, all }
  return all
}

let mergedPins: { game: Pin[]; custom: Pin[]; friends: Pin[]; all: Pin[] } | null = null

/** The picture of a player's character or of a companion (see `Mover.character`). */
export const selectPortrait = (character: string | null | undefined) => (s: AppState): string | undefined =>
  character ? (s.game?.playerIcons?.[character] ?? s.creatureIcons?.[character]) : undefined

/**
 * The game's own marker for the player (`you`, in the look they `picked`, see
 * `GameSettings.playerMarker`) or for another player, from the pack's marker set.
 */
export const selectPlayerMarker = (you: boolean, picked?: string | null) => (s: Pick<AppState, 'game'>): string | undefined =>
  you ? playerMarker(s.game?.markerSet, picked) : s.game?.markerSet?.friend
