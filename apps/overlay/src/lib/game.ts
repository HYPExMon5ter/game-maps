// Game definitions (`games/<id>/game.json`) and pin data, served by the app's
// `gamemaps://` protocol.

import type { ChecklistEntry } from './checklist'
import { withKindIcons, packPicture } from './kindIcons'
import { glyphUrl } from './glyphs'
import { parseMarkerSet, type MarkerSet } from './markerSet'
import { IN_BROWSER, ON_LINUX } from './platform'
import type { Projection, WorldBounds } from './projection'
import type { Hotkey, Vec3, WorldLayer } from './protocol'

/** Base URL of the app's asset protocol. WebView2 only takes it as a web address. In a browser the dev server has the files. */
export const ASSET_BASE = IN_BROWSER ? location.origin : ON_LINUX ? 'gamemaps://localhost' : 'http://gamemaps.localhost'

export interface TileSource {
  url: string
  tileSize: number
  minNativeZoom: number
  /** The deepest level with pictures of the whole map. Past it they're enlarged, but in `parts`. */
  maxNativeZoom: number
  maxZoom: number
  /** Parts of the map with pictures past `maxNativeZoom` (The Long Dark's floor plans, which
   * lie beside its island). The same files: down to `maxNativeZoom` they're the map's own. */
  parts?: TilePart[]
}

/** Where a map's pictures go deeper than the rest of it, and how deep. */
export interface TilePart extends WorldBounds {
  maxNativeZoom: number
}

export interface GameMap {
  id: string
  name: string
  /** Direction at the top of the game's own map, clockwise from world north. */
  bearing?: number
  /** Separate play areas on one image. The first is framed until the player saves a view. */
  areas?: MapArea[]
  layers: WorldLayer[]
  background: string
  tiles: TileSource
  /** Extra imagery drawn over the base map while viewing a layer (e.g. cave layouts). */
  layerTiles?: Partial<Record<WorldLayer, TileSource>>
  projection: Projection
}

/**
 * One play area of a map (see `lib/areas`). Names are unique on a map. `parent`: the area
 * this one is inside of in the game (a building's floor plan, under its region), though it's
 * drawn elsewhere on the map.
 */
export interface MapArea extends WorldBounds {
  name: string
  /** What the game calls this part of its world (`LocalPlayer.scene`), where it has a name. */
  scene?: string
  parent?: string
  /** `[east, north]` corners of where the area ends inside its bounds, when that's not a
   * rectangle: The Long Dark's regions, which make one island between them. */
  outline?: [number, number][]
  /** Asked about before teleporting in from outside it. */
  travelWarning?: string
}

/** Display names for world layers ("caves" also covers bunkers and other underground areas). */
export const LAYER_LABELS: Record<WorldLayer, string> = { surface: 'Surface', caves: 'Underground', other: 'Other' }

/** A badge's outline: what kind of thing a pin is, before reading its symbol. */
export type BadgeShape = 'circle' | 'square' | 'diamond' | 'hexagon' | 'shield' | 'waypoint'

/** How much a category's pins stand out: places over what lies around them. */
export type PinSize = 'small' | 'normal' | 'large'

export interface Category {
  id: string
  name: string
  color: string
  icon: string
  /** Circle when left out. */
  shape?: BadgeShape
  /** Normal when left out. */
  size?: PinSize
  visible: boolean
  /** Collectibles: marked found automatically when the player passes them. */
  autoFound?: boolean
  /** Entrances to underground areas: routes to underground targets lead through them. */
  entrance?: boolean
  /** Dungeons: marked found once the player has been inside. */
  visitInside?: boolean
  /** Filled in as the player goes, not known for the whole world. */
  remembered?: boolean
  /** Places the game has details on: scavenged share and what's there (see `PlaceDetails`). */
  placeInfo?: boolean
  /** Portals: pins with the same name link up. */
  linksByName?: boolean
  /** Listed and filtered by kind of thing, going by pin names (see `lib/filters`). */
  split?: boolean
  /** Pin names that count as another kind in a split category. */
  mergeNames?: Record<string, string>
  /** Headings for a split category with too many kinds for one list. Kinds in none of them
   * are listed under the category's own name. */
  kindGroups?: { name: string; kinds: string[] }[]
  /** Shown on the card of each of its game pins, under the pin's own description: what's true
   * of them all, said once rather than on each (where the search would find every one). */
  note?: string
}

/** A pack may supply the game's ordered map symbols and colors for player markers. */
export interface MarkerArt {
  flags: Record<string, (string | null)[]>
  palette: string[]
  /** The gray frame the game's HUD draws a marker's picture in and tints, by its name in `icons/game`. */
  frame?: string
}

export interface GameDefinition {
  markerArt?: MarkerArt
  /** The pack's marker set: the game's own icons for the categories, the player and friends. */
  markerSet?: MarkerSet
  /** Portraits of the characters players pick from, by name. */
  playerIcons?: Record<string, string>
  id: string
  name: string
  process: string
  unitsPerMeter: number
  defaultHotkeys: Hotkey[]
  maps: GameMap[]
  categories: Category[]
  /** How the sidebar groups the categories. */
  groups?: { id: string; name: string; categories: string[] }[]
  /** What the player's things are called where they fall when they die. */
  bagName?: string
  /** The height of the sea's surface, in games played under it: heights are shown as
   * depths (see `lib/depth.ts`). */
  seaLevel?: number
  /** Companions can be sent to a spot on the map. */
  sendCompanions?: boolean
  /** Heading of `checklist`. */
  checklistName?: string
  /** The biomes in `biomes.bin` (a generated world's, or the map pack's), with the colour
   * the biome layer tints each with. */
  biomes?: { id: number; name: string; color?: string }[]
  /**
   * The agent can't tell when the player is underground: the app does, from the map pack's
   * ground (`ground.bin`, see `lib/ground.ts`).
   */
  layerFromGround?: boolean
  /** Worlds are generated: each world's map and pins come from the running game. */
  worldMaps?: boolean
  /** The definition is available but a first download is still needed for tiles and pins. */
  pendingPack?: boolean
  /** The game supports native map actions such as pins, pings and resource tracking (see `Capabilities.game_map`). */
  gameMap?: boolean
  /** Nobody else can play in it (see `GameEntry.singlePlayer`). */
  singlePlayer?: boolean
  /** Key items worth a list of their own. */
  checklist?: ChecklistEntry[]
  /** Pin icons shown as another: game icons that don't read on a one-color badge. */
  iconAliases?: Record<string, string>
}

export interface Pin {
  id: string
  category: string
  name: string
  description?: string
  position: Vec3
  layer?: WorldLayer
  /** Basename of the optional inspection photo in the pack's previews folder. */
  photo?: string
  /** Grounded 2 item table row for the native resource tracker. */
  resourceRow?: string
  /** Icon reference overriding the category icon (see `iconUrl`). */
  icon?: string
  color?: string
  custom?: boolean
  /** A custom pin its owner shares with others in the multiplayer session. */
  shared?: boolean
  /** Display metadata from the current peer, separate from their own text. */
  sharedBy?: string
  /** Height is unknown (placed on the map); teleports resolve the ground height. */
  snapToGround?: boolean
  /** Only shown if the player chooses to, until they've found it the game's way. */
  hidden?: boolean
  /** When it can be gathered again (ms since the epoch). */
  respawnAt?: number
  /** The id of the pin this one leads to: a door to the inside of its building, an exit to
   * where it comes out in the next area. */
  link?: string
}

/** A generated world's discoveries work independently of this optional art pack. */
export const loadWorldIcons = (id: string) => iconFile(id, 'kinds')

/** Pictures of a game's creatures, by what the agent reports (see `Creature.species`).
 * Packs from before 0.11 have none. */
export const loadCreatureIcons = (id: string) => iconFile(id, 'creatures')

/** Inventory pictures of a game's items by their English name, for the items a pin lists
 * (see `i18n/pins` `ITEM_LIST`). Packs from before 0.14 have none. */
export const loadItemIcons = (id: string) => iconFile(id, 'items')

async function iconFile(id: string, file: string): Promise<Record<string, string>> {
  const response = await fetch(`${ASSET_BASE}/games/${encodeURIComponent(id)}/icons/${file}.json`)
  if (!response.ok) return {}
  const icons: unknown = await response.json()
  if (!icons || typeof icons !== 'object' || Array.isArray(icons)) return {}
  return Object.fromEntries(
    Object.entries(icons).filter((entry): entry is [string, string] => packPicture(entry[1])),
  )
}

/** The pack's marker set (see `lib/markerSet`). Packs from before 0.16 have none. */
async function loadMarkerSet(id: string): Promise<MarkerSet | null> {
  const response = await fetch(`${ASSET_BASE}/games/${encodeURIComponent(id)}/icons/markers.json`).catch(() => null)
  return response?.ok ? parseMarkerSet(await response.json().catch(() => null)) : null
}

/** `game` with its categories in the marker set's icons, where it has one. */
export function withMarkerSet(game: GameDefinition, set: MarkerSet | null): GameDefinition {
  if (!set) return game
  const categories = game.categories.map((c) => (set.categories[c.id] ? { ...c, icon: set.categories[c.id] } : c))
  return { ...game, categories, markerSet: set }
}

export async function loadGame(id: string, installed: boolean): Promise<{ game: GameDefinition; pins: Pin[] }> {
  const base = `${ASSET_BASE}/games/${encodeURIComponent(id)}`
  const gameRes = await fetch(`${base}/game.json`)
  if (!gameRes.ok) throw new Error(`game definition for "${id}" not found`)
  let game = withFriendsCategory((await gameRes.json()) as GameDefinition)
  // A generated world's pack holds pictures only, and is optional.
  if (game.worldMaps) return { game: installed ? withMarkerSet(game, await loadMarkerSet(id)) : game, pins: [] }
  if (!installed) {
    // The category list is usable during the download. A failed <img> won't
    // retry an unchanged URL once the file arrives, so defer pack artwork.
    const categories = game.categories.map((c) => c.icon.startsWith('game:') ? { ...c, icon: 'builtin:map-pin' } : c)
    return { game: { ...game, categories, pendingPack: true }, pins: [] }
  }
  const [pack, tileIndex, markers] = await Promise.all([
    pinPack(`${base}/pins.json`),
    // Optional: old packs and worlds made by the game work without this file.
    fetch(`${base}/tiles/tiles.json`).then((r) => r.ok ? r.json() as Promise<TileIndex> : null).catch(() => null),
    loadMarkerSet(id),
  ])
  if (tileIndex) {
    for (const map of game.maps) map.tiles = packTiles(map.tiles, map.projection, tileIndex)
  }
  // Keep built-in symbols until the pack that supplies their replacements is installed.
  if (pack?.categoryIcons) {
    for (const category of game.categories) {
      const symbol = pack.categoryIcons[category.id]
      if (symbol && /^game:T_UI_MapMarker_\w+$/.test(symbol)) category.icon = symbol
    }
  }
  if (pack?.markerArt) game.markerArt = pack.markerArt
  if (pack?.playerIcons) game.playerIcons = pack.playerIcons
  game = withMarkerSet(game, markers)
  const pins = pack?.pins ?? []
  return { game, pins: withKindIcons(id, withIconAliases(pins, game.iconAliases)) }
}

/** Where a generated world's map files are served from. */
export function worldMapBase(gameId: string, worldId: string): string {
  return `${ASSET_BASE}/worlds/${encodeURIComponent(gameId)}/${encodeURIComponent(worldId)}`
}

type TileIndex = Record<string, Pick<TileSource, 'tileSize' | 'minNativeZoom' | 'maxNativeZoom'> &
  Required<Pick<Projection, 'tileZoom' | 'tileX' | 'tileY'>>>

/** Packs are updated separately from the app. Use finer imagery only when the
 * installed layer describes the very same tile grid, keeping the same URL and view. The index
 * has one depth for a layer, its deepest part's: a map in parts keeps its own. */
export function packTiles(source: TileSource, projection: Projection, index: TileIndex): TileSource {
  if (source.parts?.length) return source
  const layer = /^tiles\/([^/]+)\/\{z\}\/\{x\}\/\{y\}\.webp$/.exec(source.url)?.[1]
  const meta = layer ? index[layer] : null
  if (!meta || meta.tileSize !== source.tileSize || meta.minNativeZoom !== source.minNativeZoom ||
    meta.tileZoom !== projection.tileZoom || meta.tileX !== projection.tileX || meta.tileY !== projection.tileY ||
    !Number.isInteger(meta.maxNativeZoom) || meta.maxNativeZoom <= source.maxNativeZoom ||
    meta.maxNativeZoom > source.maxZoom) return source
  return { ...source, maxNativeZoom: meta.maxNativeZoom }
}

interface PinPack {
  pins: Pin[]
  categoryIcons?: Record<string, string>
  markerArt?: MarkerArt
  playerIcons?: Record<string, string>
}

async function pinPack(url: string): Promise<PinPack | null> {
  const res = await fetch(url)
  return res.ok ? (await res.json()) as PinPack : null
}

async function pinFile(url: string): Promise<Pin[] | null> {
  return (await pinPack(url))?.pins ?? null
}

/** Everything the player has seen in a world, out of the game's list of locations. */
async function rememberedPins(base: string): Promise<Pin[]> {
  const res = await fetch(`${base}/resources.json`)
  if (!res.ok) return []
  return Object.values(((await res.json()) as { zones: Record<string, Pin[]> }).zones ?? {}).flat()
}

/**
 * A generated world's pins, or null if its map hasn't been made yet: the game's locations,
 * what its host shared, and what's been seen. `showHidden`: also what the game keeps hidden.
 */
export async function loadWorldPins(gameId: string, worldId: string, showHidden: boolean): Promise<Pin[] | null> {
  const base = worldMapBase(gameId, worldId)
  const [own, host, seen] = await Promise.all([pinFile(`${base}/pins.json`), pinFile(`${base}/host-pins.json`), rememberedPins(base)])
  if (!own) return null
  return mergeWorldPins(own, host ?? [], seen, showHidden)
}

/** The world's pins from each source, each once. */
export function mergeWorldPins(own: Pin[], host: Pin[], seen: Pin[], showHidden: boolean): Pin[] {
  const ids = new Set(own.map((p) => p.id))
  return [...own, ...host.filter((p) => !ids.has(p.id)), ...seen.filter((p) => showHidden || !p.hidden)]
}

/** `pins` with icons swapped as `aliases` says (pin data comes with the map pack). */
export function withIconAliases(pins: Pin[], aliases: Record<string, string> = {}): Pin[] {
  return pins.map((pin) => (pin.icon && aliases[pin.icon] ? { ...pin, icon: aliases[pin.icon] } : pin))
}

/** Category of the pins friends share in multiplayer (added to every game). */
export const FRIENDS_CATEGORY = 'friends'

/**
 * Category of what the game itself puts on its map at runtime (flags, GPS markers,
 * vehicles): no pins, but listed so it can be hidden like any other.
 */
export const GAME_MARKERS_CATEGORY = 'game-markers'

/** Include each shared category once, even in older definitions that supply their own. */
export function withFriendsCategory(game: GameDefinition): GameDefinition {
  const existing = new Set(game.categories.map((c) => c.id))
  const shared: Category[] = [
    { id: 'custom', name: 'My Pins', color: '#ffffff', icon: 'builtin:pin', visible: true },
    { id: GAME_MARKERS_CATEGORY, name: 'In-game markers', color: '#475569', icon: 'builtin:radar', visible: true },
    { id: FRIENDS_CATEGORY, name: "Friends' pins", color: '#f472b6', icon: 'builtin:friends', visible: true },
  ]
  const added = shared.filter((c) => !existing.has(c.id))
  return added.length ? { ...game, categories: [...game.categories, ...added] } : game
}

/** `worldId`: the world shown, for games whose maps are per world. */
export function tileUrl(game: GameDefinition, map: GameMap, tiles: TileSource = map.tiles, worldId?: string): string {
  if (game.worldMaps && worldId) return `${worldMapBase(game.id, worldId)}/${tiles.url}`
  return `${ASSET_BASE}/games/${encodeURIComponent(game.id)}/${tiles.url}`
}

/**
 * How an icon is drawn, so that it looks on the map as it does in the game:
 * - `symbol`: the game's own map symbol in its own colours, with nothing around it
 * - `tinted`: a white map symbol with its own outline, in the colour the game gives it
 * - `picture`: fills the badge, ringed in the badge's colour
 * - `item`: inventory art or a creature in its own colours, on a dark badge
 * - `marker`: a symbol of the pack's marker set (`game:marker-*`), in the game's own style: on a
 *   badge in the category's colour, as the game draws it there, but dark on a light badge. The
 *   set's art in colours of its own (`game:item-marker-*`) is an `item`.
 * - `glyph`: a white silhouette on a badge in the category's colour
 */
export type IconStyle = 'symbol' | 'tinted' | 'picture' | 'item' | 'marker' | 'glyph'

const GAME_SYMBOL = /^game:T_UI_(?:MapMarker_(?:MilkMolar|ORCFlag)\w*|BChip_\w+)$/
const TINTED_SYMBOL = /^game:T_UI_(?:(?:Flag|PlayerIcon|Payback|PointDefense)_\w+|HUD_ObjectiveMarker|Map_Objective|MapMarker_(?:Lab|FieldStation|MIXR|POI|Respawn|Waypoint|Flag|Backpack\w*))$/

export function iconStyle(ref: string): IconStyle {
  if (ref.startsWith('user:') || ref.startsWith('game:card-')) return 'picture'
  if (/^game:(?:item|creature)-/.test(ref)) return 'item'
  if (ref.startsWith('game:marker-')) return 'marker'
  if (GAME_SYMBOL.test(ref)) return 'symbol'
  return TINTED_SYMBOL.test(ref) ? 'tinted' : 'glyph'
}

/** Only map-pack assets are eligible. Never fetch a URL from pin metadata. */
export function pinPreview(gameId: string, pin: Pin): { url: string; photo: boolean } | null {
  if (pin.custom || pin.shared) return null
  if (pin.photo && /^[A-Za-z0-9_-]+$/.test(pin.photo)) {
    return { url: `${ASSET_BASE}/games/${encodeURIComponent(gameId)}/previews/${pin.photo}.webp`, photo: true }
  }
  const ref = pin.icon
  if (!ref || !/^game:[A-Za-z0-9_-]+$/.test(ref)) return null
  // Sons of the Forest uses white inventory silhouettes. An ordinary category
  // glyph or a map brush would just repeat the legend at a larger size.
  const style = iconStyle(ref)
  if (style !== 'item' && style !== 'picture' && !(gameId === 'sons-of-the-forest' && ref.endsWith('Icon'))) return null
  const url = iconUrl(gameId, ref)
  return url ? { url, photo: false } : null
}

/**
 * Resolves an icon reference:
 * - `game:<Name>`  → icon extracted from the game (`games/<id>/icons/game/<Name>.png`)
 * - `user:<path>`  → user-uploaded file (`user/<path>`)
 * - `builtin:<n>`  → a symbol drawn by the app (see `lib/glyphs`)
 */
export function iconUrl(gameId: string, ref: string): string | null {
  const [kind, rest] = splitRef(ref)
  if (kind === 'game') return `${ASSET_BASE}/games/${encodeURIComponent(gameId)}/icons/game/${encodeURIComponent(rest)}.png`
  if (kind === 'user') return `${ASSET_BASE}/user/${rest.split('/').map(encodeURIComponent).join('/')}`
  return glyphUrl(rest)
}

function splitRef(ref: string): [string, string] {
  const i = ref.indexOf(':')
  return i < 0 ? ['builtin', ref] : [ref.slice(0, i), ref.slice(i + 1)]
}
