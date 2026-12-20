import { detectLanguage, isBuiltin, type Language } from '../i18n/languages'
// What the user can set in the map UI, and how saved settings from older versions
// are read. Two scopes: `Settings` applies to every game; `GameSettings` is kept per
// game (under `Settings.games`). Settings the backend owns (keys, how each game
// connects, updates) are `AppSettings` in `lib/backend`.

import type { Units } from '../lib/compass'
import type { FractionRect } from '../lib/layout'
import type { ConsoleAction, Corner, Hotkey } from '../lib/protocol'

export type MinimapShape = 'round' | 'square'

export interface HudSettings {
  /** Keep a mini-map on screen while playing. */
  minimap: boolean
  /** Where it sits: 0..1 across the room on the screen (see `anchoredRect`). */
  anchor: { x: number; y: number }
  /** A round one is as wide and high as the smaller of the two sizes below. */
  shape: MinimapShape
  /** Mini-map size in logical pixels (capped at half the screen, see `hudSize`). */
  width: number
  height: number
  /** Mini-map zoom in levels relative to the default (about 1 screen pixel per world unit). */
  zoom: number
  opacity: number
  /** Rotate the mini-map so the player's view direction points up. */
  rotateWithPlayer: boolean
  /** Draw the tracked target over the game where it is in the world. */
  waypoint: boolean
  /** Fade the mini-map out while danger markers or pings are on or next to it. */
  autoHide: boolean
  /** Show the in-game time, day and weather on the mini-map. */
  clock: boolean
}

/** Where the mini-map sits and how big it is. */
export type MinimapLayout = Pick<HudSettings, 'anchor' | 'width' | 'height'>

/** Settings for one game; what a game shows or does differs between games. */
export interface GameSettings {
  /** This game's mini-map placement; null uses the one in `HudSettings`. */
  minimapLayout: MinimapLayout | null
  /** Collectibles are marked found when the player passes them. */
  autoFound: boolean
  /** Dots for creatures around the player (as far as the game simulates them). */
  showCreatures: boolean
  /** Include wildlife, not just enemies and companions. */
  showAnimals: boolean
  /** Connect with others running the app in the same multiplayer session. */
  playTogether: boolean
  /** Point toward hostile creatures close by, over the game. */
  dangerAlert: boolean
  /** How close hostiles must be for the danger alert, in meters. */
  dangerMeters: number
  /** Draw map pings over the game, like the waypoint. */
  pingsInGame: boolean
  /** Put the player's pins and pings on the game's own map too. */
  gameMap: boolean
  /** Grounded 2: offer one free survey slot to a resource tracked on the map. */
  surveyTracked: boolean
  /** Use the native orientation on maps that turn the artwork. */
  gameOrientation: boolean
  /** Valheim: show silver the player hasn't found with a wishbone. */
  showSilver: boolean
  /** Valheim: teleport with what portals don't let through. */
  teleportRestricted: boolean
  /** Valheim: a timer on picked berries and plants until they're back. */
  resourceTimers: boolean
  /** Valheim: send a hosted world's locations to friends who join. */
  shareLocations: boolean
  /** Share found items and explored areas with others in the same world. */
  shareProgress: boolean
  /** Show where other players are over the game. */
  friendMarkers: boolean
  /** Drop a pin where the player last died. */
  deathMarker: boolean
  /** The add-ons turned on for this game, by id (see `addons/registry`). One that's on is
   * installed too, whatever `installedAddons` says: 0.15.0 and older only had this list. */
  addons: string[]
  /** The add-ons installed for this game, on or off, by id: their data is downloaded and their
   * warning agreed to (see `addons/manage`). */
  installedAddons: string[]
  /** Guide entries the player starred (`<kind>:<id>`, see `addons/types`). */
  guideFavorites: string[]
  /** Guide entries opened last, the latest first. */
  guideRecent: string[]
  /** The Long Dark's console: what was run last, the latest first (see `addons/tld/console`). */
  consoleRecent: ConsoleAction[]
  /** Which of the map pack's looks the player's own marker has (`MarkerSet.players`); null: the
   * pack's own player marker. */
  playerMarker: string | null
}

/** Someone the player always accepts requests from: who their app says they are, and the
 * name they last had in a game. */
export interface TrustedPlayer {
  id: string
  name: string
}

/** Which colours the interface has: the game's own, by the game's time of day, or always the same. */
export const THEMES = ['game', 'day', 'dark', 'light'] as const
export type ThemeChoice = (typeof THEMES)[number]

/** One-time messages already dealt with. */
export interface Onboarding {
  /** Chose how to play (see `lib/playStyle`). */
  welcomed: boolean
  /** Saw what the dark parts of the map are. */
  fogTip: boolean
  /** Answered the request to star the project. */
  star: boolean
  /** Saw that the launcher shows only the games found on the computer. */
  gamesFound: boolean
}

/** The edges of the full map that can be tucked away: its title, its tools, the row of people. */
export type TuckEdge = 'top' | 'right' | 'bottom'

/** Settings for every game. */
export interface Settings {
  /** A null choice is the first-launch language picker. */
  language: Language | null
  onboarding: Onboarding
  theme: ThemeChoice
  /** Offer teleporting, in games that can. */
  teleport: boolean
  /** Close the map once the player has teleported. */
  closeOnTeleport: boolean
  /** Opacity of the full map (the game shows through below 1). */
  opacity: number
  /** Where the floating map sits on the screen. */
  mapPanel: FractionRect
  /** The map fills the screen instead of floating; null: only in Steam's Game mode. */
  mapMaximized: boolean | null
  /** Interface scale; null picks one from the screen size. */
  uiScale: number | null
  /** Pin badge size multiplier (1 = default; badges also scale with zoom). */
  pinSize: number
  /** Extra scale for a selected pin, tracked destination or active objective. */
  focusSize: number
  /** Show ordinary pin names when zoomed in. */
  pinLabels: boolean
  /** Show pictures for selected locations and items. */
  pinPreviews: boolean
  /** Overlapping pins give way to more important ones, which leave a dot behind. */
  declutter: boolean
  units: Units
  /** Show the walking route to what you track (map and mini-map). */
  showRoute: boolean
  /** Show where you've walked this session. */
  showTrail: boolean
  /** Tint biomes and draw their borders and names, in games whose map pack has them. */
  showBiomes: boolean
  /** The full map in 3D: tilted terrain on the surface, cave and bunker models underground. */
  map3d: boolean
  /** Keep track of the parts of the map you've been near (see `fogHideMap`, `fogHidePins`). */
  fogOfWar: boolean
  /** Fog of war: cover unexplored parts of the map (else they're only shaded). */
  fogHideMap: boolean
  /** Fog of war: hide game pins in unexplored parts of the map. */
  fogHidePins: boolean
  /** Fog of war: how far around the player the map is revealed, in meters. */
  fogRadius: number
  /** Friends whose track requests and teleports go ahead without asking (see `lib/sync/trust`). */
  trustedPlayers: TrustedPlayer[]
  /** Names of players who always have a place in the row of people, however many there are. */
  keptPlayers: string[]
  /** When each game was last running, by game id (milliseconds): the launcher shows the latest first. */
  lastPlayed: Record<string, number>
  /** Games the launcher leaves out unless they're running, by game id. */
  hiddenGames: string[]
  /** The launcher shows every game, not only those installed (see `launcher/view`). */
  showAllGames: boolean
  /** Edges of the full map tucked away behind their tab, which they slide out of on hover. */
  tuckedEdges: TuckEdge[]
  hud: HudSettings
  /** Per game, by game id; missing values use `DEFAULT_GAME_SETTINGS`. */
  games: Record<string, Partial<GameSettings>>
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  minimapLayout: null,
  autoFound: true,
  showCreatures: true,
  showAnimals: true,
  playTogether: true,
  dangerAlert: true,
  dangerMeters: 30,
  pingsInGame: true,
  gameMap: true,
  surveyTracked: true,
  gameOrientation: true,
  showSilver: false,
  teleportRestricted: false,
  resourceTimers: false,
  shareLocations: true,
  shareProgress: false,
  friendMarkers: true,
  deathMarker: true,
  addons: [],
  installedAddons: [],
  guideFavorites: [],
  guideRecent: [],
  consoleRecent: [],
  playerMarker: null,
}

/** A map panel in the middle of the screen, `scale` of its size. */
export function centeredPanel(scale: number): FractionRect {
  return { x: (1 - scale) / 2, y: (1 - scale) / 2, width: scale, height: scale }
}

/** The anchor of a screen corner. */
export function cornerAnchor(corner: Corner): { x: number; y: number } {
  return { x: corner.endsWith('right') ? 1 : 0, y: corner.startsWith('bottom') ? 1 : 0 }
}

export const DEFAULT_SETTINGS: Settings = {
  language: 'en',
  onboarding: { welcomed: false, fogTip: false, star: false, gamesFound: false },
  theme: 'game',
  teleport: true,
  closeOnTeleport: false,
  opacity: 0.96,
  mapPanel: centeredPanel(0.8),
  mapMaximized: null,
  uiScale: null,
  pinSize: 1,
  focusSize: 1.35,
  pinLabels: true,
  pinPreviews: true,
  declutter: true,
  units: 'imperial',
  showRoute: true,
  showTrail: true,
  showBiomes: true,
  map3d: false,
  fogOfWar: true,
  fogHideMap: true,
  fogHidePins: true,
  fogRadius: 100,
  trustedPlayers: [],
  keptPlayers: [],
  lastPlayed: {},
  hiddenGames: [],
  showAllGames: false,
  tuckedEdges: [],
  hud: { minimap: false, anchor: { x: 1, y: 0 }, shape: 'round', width: 300, height: 300, zoom: 0, opacity: 0.92, rotateWithPlayer: false, waypoint: true, autoHide: true, clock: true },
  games: {},
}

/** Settings with the defaults filled in, by what the user chose: asked with every snapshot. */
const filledIn = new WeakMap<Partial<GameSettings>, Readonly<GameSettings>>()

/** A game's settings, defaults filled in. */
export function gameSettings(settings: Settings, gameId: string | null | undefined): Readonly<GameSettings> {
  const own = gameId ? settings.games[gameId] : undefined
  if (!own) return DEFAULT_GAME_SETTINGS
  let filled = filledIn.get(own)
  if (!filled) {
    filled = { ...DEFAULT_GAME_SETTINGS, ...own }
    filledIn.set(own, filled)
  }
  return filled
}

/** The HUD settings for a game: its own mini-map placement over the shared ones. */
export function gameHud(hud: HudSettings, layout: MinimapLayout | null | undefined): HudSettings {
  return layout ? { ...hud, ...layout } : hud
}

export function withGameSettings(settings: Settings, gameId: string, patch: Partial<GameSettings>): Settings {
  return { ...settings, games: { ...settings.games, [gameId]: { ...settings.games[gameId], ...patch } } }
}

// Choices made of several settings ----------------------------------------------------
//
// What's saved stays as older versions have it, so nothing has to be converted, and a choice
// nobody made is never saved over what was.

/** Creatures on the map: `showCreatures` and `showAnimals` in one. */
export const CREATURE_CHOICES = ['all', 'no-animals', 'none'] as const
export type CreatureChoice = (typeof CREATURE_CHOICES)[number]

export function creatureChoice({ showCreatures, showAnimals }: Pick<GameSettings, 'showCreatures' | 'showAnimals'>): CreatureChoice {
  if (!showCreatures) return 'none'
  return showAnimals ? 'all' : 'no-animals'
}

/** `none` leaves the animals as they were, for when creatures come back. */
export function withCreatures(choice: CreatureChoice): Partial<GameSettings> {
  return choice === 'none' ? { showCreatures: false } : { showCreatures: true, showAnimals: choice === 'all' }
}

/** What the map does with places the player hasn't been to: all three switches of the fog of war in one. */
export const UNEXPLORED_CHOICES = ['show', 'shade', 'shade-hide-pins', 'cover', 'cover-hide-pins'] as const
export type UnexploredChoice = (typeof UNEXPLORED_CHOICES)[number]

export function unexploredChoice({ fogOfWar, fogHideMap, fogHidePins }: Pick<Settings, 'fogOfWar' | 'fogHideMap' | 'fogHidePins'>): UnexploredChoice {
  if (!fogOfWar) return 'show'
  return `${fogHideMap ? 'cover' : 'shade'}${fogHidePins ? '-hide-pins' : ''}`
}

/** `show` leaves how they were hidden as it was, for when the fog comes back. */
export function withUnexplored(choice: UnexploredChoice): Partial<Settings> {
  if (choice === 'show') return { fogOfWar: false }
  return { fogOfWar: true, fogHideMap: choice.startsWith('cover'), fogHidePins: choice.endsWith('hide-pins') }
}

/** Per-game settings older versions kept for all games. */
const LEGACY_GAME_KEYS = ['autoFound', 'showCreatures', 'showAnimals', 'playTogether'] as const
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]

/** Saved settings as older versions may have left them. */
export type SavedSettings = Partial<Omit<Settings, 'hud' | 'onboarding'>> & Partial<GameSettings> & { onboarding?: Partial<Onboarding>; hud?: SavedHud; hotkey?: Hotkey | null; followPlayer?: boolean; panelScale?: number }

/** Saved HUD settings: older versions had one `size`, and a `corner` to sit in. */
type SavedHud = Partial<HudSettings> & { size?: number; corner?: Corner }

/**
 * Reads saved settings. Older versions kept the per-game settings for all games at the
 * top level: those become each known game's own (unless it already has its own). Also
 * returns the map hotkey older versions stored here, which now lives per game in the
 * backend's settings.
 */
export function readSettings(saved: SavedSettings | null | undefined, gameIds: string[], locale = 'en'): { settings: Settings; legacyHotkey: Hotkey | null } {
  const raw = saved ?? {}
  const settings: Settings = { ...DEFAULT_SETTINGS }
  for (const key of SETTING_KEYS) {
    if (raw[key] !== undefined) (settings as unknown as Record<string, unknown>)[key] = raw[key]
  }
  // Never switch an existing English installation to a different UI language.
  if (!saved) settings.language = detectLanguage(locale)
  else if (settings.language !== 'custom' && settings.language !== null && !isBuiltin(settings.language)) settings.language = 'en'
  // From a newer version, or edited by hand.
  if (!THEMES.includes(settings.theme)) settings.theme = DEFAULT_SETTINGS.theme
  settings.hud = migrateHud(raw.hud)
  // From before there were round ones: whoever made theirs wide or high keeps it so.
  const sizes = [raw.hud, ...Object.values(settings.games).map((g) => g.minimapLayout)]
  if (!raw.hud?.shape && sizes.some((s) => s && s.width !== s.height)) settings.hud.shape = 'square'
  // Settings from before these messages: this isn't a first run. Messages added since are
  // new to everyone: the launcher showing only installed games, as of 0.16.0.
  if (saved && !raw.onboarding) settings.onboarding = { welcomed: true, fogTip: true, star: false, gamesFound: false }
  else settings.onboarding = { ...DEFAULT_SETTINGS.onboarding, ...raw.onboarding }
  // Older versions scaled the map around the screen's center.
  if (!raw.mapPanel && raw.panelScale !== undefined && raw.panelScale < 1) settings.mapPanel = centeredPanel(raw.panelScale)
  const legacy: Partial<GameSettings> = {}
  for (const key of LEGACY_GAME_KEYS) {
    const value = raw[key]
    if (typeof value === 'boolean') legacy[key] = value
  }
  if (Object.keys(legacy).length) {
    const games = { ...settings.games }
    for (const id of gameIds) games[id] = { ...legacy, ...games[id] }
    settings.games = games
  }
  return { settings, legacyHotkey: raw.hotkey ?? null }
}

/** Saved HUD settings with defaults filled in. */
export function migrateHud(saved: SavedHud | undefined): HudSettings {
  const { size, corner, ...rest } = saved ?? {}
  const square = size === undefined ? {} : { width: size, height: size }
  const anchor = corner ? { anchor: cornerAnchor(corner) } : {}
  return { ...DEFAULT_SETTINGS.hud, ...square, ...anchor, ...rest }
}
