// Typed wrappers around Tauri commands and events exposed by `src-tauri`.

import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import type { Pin } from './game'
import type { AgentLog, CompanionOrderOption, ControllerState, GroundPoint, Hotkey, HotkeyAction, LinkStatus, OverlayMode, PathInfo, PinConfig, PlaceInfo, RouteCheck, SnapshotUpdate, TeleportNote, TeleportTarget, Vec3, WorldSnapshot } from './protocol'

/** A supported game as bundled with the app (subset of `game.json`). */
export interface GameEntry {
  id: string
  name: string
  process: string
  steamAppId: number | null
  defaultHotkeys: Hotkey[]
  /** Has live location and teleport; otherwise a static map. */
  liveFeatures: boolean
  /** The game supplies the terrain and discoveries. Its pack only supplies icons. */
  worldMaps?: boolean
  /** Pins and pings can go on the game's own map. */
  gameMap?: boolean
  /** Nobody else can play in it: nothing to share with friends. */
  singlePlayer?: boolean
}

/** What the player looks at. The last two are Steam's Game mode (see `lib/screen`). */
export type ScreenKind = 'desktop' | 'handheld' | 'tv'

export type HookMode = 'auto' | 'manual'

/** Two slots per action; `null` turns a slot off. The same for every game. */
export interface ZoomKeys {
  zoom_in: [Hotkey | null, Hotkey | null]
  zoom_out: [Hotkey | null, Hotkey | null]
}

export interface ActionKeys {
  quick_mark: Hotkey | null
  nearest_unfound: Hotkey | null
  accept_request: Hotkey | null
  dismiss_request: Hotkey | null
  bring_everyone: Hotkey | null
}

export interface AppSettings {
  /** For games without a choice of their own in `hook_modes`. */
  default_hook_mode: HookMode
  hook_modes: Record<string, HookMode>
  /** Per-game map hotkey; absent uses the game's default. */
  map_hotkeys: Record<string, Hotkey>
  zoom_keys: ZoomKeys
  /** Returns to where you were before your last teleport (all games); null = off. */
  back_key: Hotkey | null
  /** Keys for what the map does itself (all games); null = off. */
  action_keys: ActionKeys
  /** Holding both of a controller's sticks down opens the map. */
  controller_opens_map: boolean
  auto_update: boolean
  /** Monitor the map window is kept open on; null when it's off. */
  map_window: string | null
  /** Whether anonymous usage counts may be sent; null until the player has answered. */
  analytics: boolean | null
  /** Folders the player added for games no store knows about. */
  game_folders: string[]
}

/** Where a game was found: a store, or a folder the player added. */
export type Store = 'steam' | 'epic' | 'xbox' | 'folder'

export interface Install {
  game_id: string
  store: Store
  /** The game's folder; for one in an added folder, its exe. */
  path: string
  /** On a drive that isn't connected right now. */
  offline: boolean
}

/** Which supported games are installed, as the app last found (see `installs` in `src-tauri`). */
export interface Detection {
  /** One game can be in more than one place. */
  installs: Install[]
  /** Added folders that aren't there now. */
  missing_folders: string[]
  millis: number
  /** It went wrong: nothing is known about what's installed. */
  failed: boolean
}

export interface MonitorInfo {
  name: string
  width: number
  height: number
  primary: boolean
}

export interface RemotePack {
  version: string
  url: string
  sha256: string
  size: number
  /** Optional parts of the map published for download on request, by name (`3d`). */
  extras?: Record<string, RemotePack>
}

/** An optional part of a map (see `RemotePack.extras`) on this computer. */
export interface ExtraStatus {
  /** Installed version (`"development"` from the repository); null until asked for. */
  installed: string | null
  downloading: { received: number; total: number } | null
  error: string | null
}

export interface PackStatus {
  game_id: string
  /** Installed pack version; `"development"` when map data comes from the repository. */
  installed: string | null
  available: RemotePack | null
  downloading: { received: number; total: number } | null
  error: string | null
  extras: Record<string, ExtraStatus>
}

export type UpdateState =
  | { state: 'disabled' | 'idle' | 'checking' | 'up_to_date' | 'installing' }
  | { state: 'available'; version: string; notes: string | null }
  | { state: 'downloading'; received: number; total: number | null }
  | { state: 'error'; message: string }

export interface SetupChecks {
  needs_admin: boolean
  exclusive_fullscreen: boolean
  map_outdated: boolean
  /** Linux: nothing see-through can be drawn over the game. */
  no_compositor: boolean
  /** Linux: the game running as its Linux version, which can't be connected to. */
  linux_build: string | null
}

export const backend = {
  systemLocale: () => invoke<string | null>('system_locale'),
  setNativeText: (labels: Record<string, string>) => invoke<void>('set_native_text', { labels }),
  status: () => invoke<LinkStatus>('get_status'),
  lastSnapshot: () => invoke<WorldSnapshot | null>('get_last_snapshot'),
  /** Resolves to the game's note on what it did instead of an exact teleport, if any. */
  teleport: (target: TeleportTarget) => invoke<TeleportNote | null>('teleport', { target }),
  /** Moves another player to `to`, or to the player (`null`). Whether they're there already: their own game may still be taking them. */
  movePlayer: (player: string, to: TeleportTarget | null) => invoke<boolean>('move_player', { player, to }),
  /** Brings everyone else in the world to the player. */
  gatherPlayers: () => invoke<void>('gather_players'),
  /** Back to where the player was before their last teleport (one step per call). */
  teleportBack: () => invoke<TeleportNote | null>('teleport_back'),
  /** Brings the game's own map in line with the player's pins. */
  setGamePins: (pins: GamePin[]) => invoke<void>('set_game_pins', { pins }),
  /** The player's options for this game that the agent acts on. */
  setGameOptions: (options: Record<string, boolean>) => invoke<void>('set_game_options', { options }),
  /** Keeps the locations this world's host shared. */
  saveHostPins: (pins: Pin[]) => invoke<void>('save_host_pins', { pins }),
  /** Pings a spot the way the game does, for everyone in the world. */
  surveyResource: (world: string, row: string | null) => invoke<void>('survey_resource', { world, row }),
  gamePing: (position: Vec3) => invoke<void>('game_ping', { position }),
  setGameWaypoint: (position: Vec3 | null) => invoke<void>('set_game_waypoint', { position }),
  /** A walking route from the player to `to`, on the game's navigation mesh. */
  findPath: (to: Vec3) => invoke<PathInfo>('find_path', { to }),
  /** Which legs of a route (floor points about a meter apart) can't be walked right now. */
  checkRoute: (points: Vec3[]) => invoke<RouteCheck>('check_route', { points }),
  /** The floor under points near the player, and whether the game camera sees them. */
  probeGround: (points: Vec3[]) => invoke<GroundPoint[]>('probe_ground', { points }),
  /** What the game says about the place at `position`. */
  placeInfo: (position: Vec3) => invoke<PlaceInfo>('place_info', { position }),
  /** What a companion can be told to do right now. */
  companionOrders: (companion: string) => invoke<CompanionOrderOption[]>('companion_orders', { companion }),
  companionOrder: (companion: string, order: string) => invoke<void>('companion_order', { companion, order }),
  /** How many teleports `teleportBack` can undo. */
  teleportBackSteps: () => invoke<number>('teleport_back_steps'),
  /** Dev tooling: scans the loaded world; resolves to the saved file path. */
  exportWorld: () => invoke<string>('export_world'),
  overlayMode: () => invoke<OverlayMode>('get_overlay_mode'),
  requestedMap: () => invoke<string | null>('requested_map'),
  openMap: (gameId: string) => invoke<void>('open_map', { gameId }),
  closeOverlay: () => invoke<void>('close_overlay'),
  setPinConfig: (config: PinConfig) => invoke<void>('set_pin_config', { config }),
  listGames: () => invoke<GameEntry[]>('list_games'),
  /** Which games are installed; waits for the first look when the app has just started. */
  installedGames: () => invoke<Detection>('installed_games'),
  /** Asks for a folder with games in it and adds it; null when the player cancels. */
  addGameFolder: () => invoke<AppSettings | null>('add_game_folder'),
  removeGameFolder: (folder: string) => invoke<AppSettings>('remove_game_folder', { folder }),
  saveUserIcon: (fileName: string, bytes: Uint8Array) =>
    invoke<string>('save_user_icon', { fileName, bytes: Array.from(bytes) }),

  appSettings: () => invoke<AppSettings>('get_app_settings'),
  setHookMode: (gameId: string, mode: HookMode) => invoke<AppSettings>('set_hook_mode', { gameId, mode }),
  setAllHookModes: (mode: HookMode) => invoke<AppSettings>('set_all_hook_modes', { mode }),
  openProjectPage: () => invoke<void>('open_project_page'),
  openPrivacyPage: () => invoke<void>('open_privacy_page'),
  openPosthogPage: () => invoke<void>('open_posthog_page'),
  /** `null` resets to the game's default key. */
  setMapHotkey: (gameId: string, hotkey: Hotkey | null) => invoke<AppSettings>('set_map_hotkey', { gameId, hotkey }),
  /** `null` restores the default zoom keys. */
  setZoomKeys: (keys: ZoomKeys | null) => invoke<AppSettings>('set_zoom_keys', { keys }),
  /** `null` turns the teleport back key off. */
  setBackKey: (key: Hotkey | null) => invoke<AppSettings>('set_back_key', { key }),
  /** `null` turns the action's key off. */
  setActionKey: (action: HotkeyAction, key: Hotkey | null) => invoke<AppSettings>('set_action_key', { action, key }),
  setControllerOpensMap: (enabled: boolean) => invoke<AppSettings>('set_controller_opens_map', { enabled }),
  screenKind: () => invoke<ScreenKind>('screen_kind'),
  /** Asks where to save a text file; false when the user cancels. */
  saveTextFile: (name: string, contents: string) => invoke<boolean>('save_text_file', { name, contents }),
  saveReport: (ui: string) => invoke<boolean>('save_report', { ui }),
  openIssuePage: () => invoke<void>('open_issue_page'),
  setAutoUpdate: (enabled: boolean) => invoke<AppSettings>('set_auto_update', { enabled }),
  setAnalytics: (enabled: boolean) => invoke<AppSettings>('set_analytics', { enabled }),
  /** Notes a feature used during play, for the session's usage counts. */
  countFeature: (feature: 'tracked' | 'multiplayer') => invoke<void>('count_feature', { feature }),
  /** Writes a UI error to the app's log. */
  logUiError: (message: string) => invoke<void>('log_ui_error', { message }),
  /** Writes a UI event to the app's log. */
  logUiInfo: (message: string) => invoke<void>('log_ui_info', { message }),
  listMonitors: () => invoke<MonitorInfo[]>('list_monitors'),
  /** Keeps the map window open on a monitor, or closes it (`null`). */
  setMapWindow: (monitor: string | null) => invoke<AppSettings>('set_map_window', { monitor }),
  autostart: () => invoke<boolean>('get_autostart'),
  setAutostart: (enabled: boolean) => invoke<boolean>('set_autostart', { enabled }),
  connectGame: () => invoke<void>('connect_game'),
  disconnectGame: () => invoke<void>('disconnect_game'),
  launchGame: (gameId: string) => invoke<void>('launch_game', { gameId }),
  /** Linux: what starts Game Maps with a game, for the game's launch options in Steam. */
  launchOption: () => invoke<string | null>('launch_option'),
  /** Shows the game's properties in Steam. */
  openSteamProperties: (gameId: string) => invoke<void>('open_steam_properties', { gameId }),
  setupChecks: () => invoke<SetupChecks>('get_setup_checks'),
  mapPacks: () => invoke<PackStatus[]>('get_map_packs'),
  installMapPack: (gameId: string) => invoke<void>('install_map_pack', { gameId }),
  /** Downloads an optional part of a game's map (`3d`). */
  installMapExtra: (gameId: string, extra: string) => invoke<void>('install_map_extra', { gameId, extra }),
  removeMapExtra: (gameId: string, extra: string) => invoke<void>('remove_map_extra', { gameId, extra }),
  updateState: () => invoke<UpdateState>('get_update_state'),
  checkForUpdates: () => invoke<void>('check_for_updates'),
  installUpdate: () => invoke<void>('install_update'),
  openLogsFolder: () => invoke<void>('open_logs_folder'),
  quit: () => invoke<void>('quit'),
  /** A world's explored areas as saved (see `lib/fog`); empty when it has none. */
  loadFog: async (gameId: string, worldId: string) => new Uint8Array(await invoke<ArrayBuffer>('load_fog', { game: gameId, world: worldId })),
  saveFog: (gameId: string, worldId: string, file: Uint8Array<ArrayBuffer>) =>
    invoke<void>('save_fog', file, { headers: { game: encodeURIComponent(gameId), world: encodeURIComponent(worldId) } }),
  deleteFog: (gameId: string, worldId: string) => invoke<void>('delete_fog', { game: gameId, world: worldId }),
  /** Forgets the explored areas of every new game of `gameId` that was never saved. */
  deleteUnsavedFog: (gameId: string) => invoke<void>('delete_unsaved_fog', { game: gameId }),
}

/** A pin for the game's own map. */
export interface GamePin {
  name: string
  position: Vec3
}

export interface WorldMapReady {
  game_id: string
  world_id: string
  /** The tiles are new, not only the pins. */
  tiles: boolean
  /** There's a new `explored.bin`. */
  explored: boolean
}

export const events = {
  status: (cb: (s: LinkStatus) => void): Promise<UnlistenFn> => listen<LinkStatus>('agent-status', (e) => cb(e.payload)),
  // The world is sent to each window by name, as much as that window shows (see
  // `deliveries` in `link.rs`): heard as this window only, or every window would get
  // what's meant for the others too.
  snapshot: (cb: (s: WorldSnapshot) => void): Promise<UnlistenFn> =>
    getCurrentWebviewWindow().listen<WorldSnapshot>('world-snapshot', (e) => cb(e.payload)),
  snapshotUpdate: (cb: (u: SnapshotUpdate) => void): Promise<UnlistenFn> =>
    getCurrentWebviewWindow().listen<SnapshotUpdate>('world-update', (e) => cb(e.payload)),
  overlayMode: (cb: (m: OverlayMode) => void): Promise<UnlistenFn> =>
    listen<OverlayMode>('overlay-mode', (e) => cb(e.payload)),
  agentLog: (cb: (l: AgentLog) => void): Promise<UnlistenFn> => listen<AgentLog>('agent-log', (e) => cb(e.payload)),
  mapPacks: (cb: (p: PackStatus[]) => void): Promise<UnlistenFn> => listen<PackStatus[]>('map-packs', (e) => cb(e.payload)),
  mapPackInstalled: (cb: (gameId: string) => void): Promise<UnlistenFn> =>
    listen<string>('map-pack-installed', (e) => cb(e.payload)),
  mapExtraInstalled: (cb: (e: { game_id: string; extra: string }) => void): Promise<UnlistenFn> =>
    listen<{ game_id: string; extra: string }>('map-extra-installed', (e) => cb(e.payload)),
  appSettings: (cb: (s: AppSettings) => void): Promise<UnlistenFn> => listen<AppSettings>('app-settings', (e) => cb(e.payload)),
  updateState: (cb: (s: UpdateState) => void): Promise<UnlistenFn> => listen<UpdateState>('update-state', (e) => cb(e.payload)),
  /** The installed games changed (see `backend.installedGames`). */
  installedGames: (cb: (d: Detection) => void): Promise<UnlistenFn> => listen<Detection>('installed-games', (e) => cb(e.payload)),
  /** A world's map files changed (see `state/worldMaps`). */
  worldMapReady: (cb: (r: WorldMapReady) => void): Promise<UnlistenFn> => listen<WorldMapReady>('world-map-ready', (e) => cb(e.payload)),
  /** The launcher asked for this game's map. */
  showGame: (cb: (gameId: string) => void): Promise<UnlistenFn> => listen<string>('show-game', (e) => cb(e.payload)),
  /** The teleport back key was used in the game; the payload is the error, if any. */
  teleportBack: (cb: (result: { error: string | null; note: TeleportNote | null }) => void): Promise<UnlistenFn> =>
    listen<{ error: string | null; note: TeleportNote | null }>('teleport-back', (e) => cb(e.payload)),
  /** A key for something the map does itself was pressed in the game. */
  hotkeyAction: (cb: (action: HotkeyAction) => void): Promise<UnlistenFn> => listen<HotkeyAction>('hotkey-action', (e) => cb(e.payload)),
  /** The player's controller, while the map is open. */
  controller: (cb: (state: ControllerState) => void): Promise<UnlistenFn> =>
    getCurrentWebviewWindow().listen<ControllerState>('controller', (e) => cb(e.payload)),
  /** A zoom key was pressed in the game while the mini-map is shown; `steps` is +1 or -1. */
  mapZoom: (cb: (steps: number) => void): Promise<UnlistenFn> => listen<number>('map-zoom', (e) => cb(e.payload)),
}
