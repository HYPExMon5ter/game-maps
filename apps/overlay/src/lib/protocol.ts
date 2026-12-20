// Mirrors `crates/protocol` and the Tauri command/event payloads in `src-tauri`.
// Field names follow the Rust serde output (snake_case).

export interface Vec3 {
  x: number
  y: number
  z: number
}

export type WorldLayer = 'surface' | 'caves' | 'other'

export interface Capabilities {
  live_location: boolean
  teleport: boolean
  other_players: boolean
  hotkeys: boolean
  /** Pins can go on the game's own map. */
  game_map?: boolean
  /** The game has a ping of its own. */
  game_pings?: boolean
  resource_survey?: boolean
  /** The game's own waypoint can be set and cleared. */
  game_waypoint?: boolean
  /** Who can have the game move another player. */
  move_players?: 'nobody' | 'host' | 'anyone'
  /** A player who joined can bring everyone else to them, all at once. */
  gather_players?: boolean
  /** Things can be done in the game the way its developer console does (`backend.console`). */
  console?: boolean
}

export interface LocalPlayer {
  position: Vec3
  forward: Vec3 | null
  layer: WorldLayer
  /** The game's main camera (absent from older agents). */
  camera?: CameraView | null
  /** sRGB color assigned by the game. */
  color?: [number, number, number] | null
  /** Which of the game's characters they are (a key of `GameDefinition.playerIcons`). */
  character?: string | null
  /** The part of the world they're in, where parts overlap on the map (The Long Dark's regions). */
  scene?: string | null
}

/** A walking route from the game's navigation mesh (or the app's cave grids). */
export interface PathInfo {
  corners: Vec3[]
  /** False when the destination can't be reached; the route ends as close as it gets. */
  complete: boolean
  /**
   * How each leg between corners is travelled. Not from the game (its routes are all
   * walked): the app's own cave routes add it.
   */
  moves?: RouteMove[]
}

/** How a leg of a route is travelled. */
export type RouteMove = 'walk' | 'swim' | 'dive' | 'rope' | 'zipline'

/** Which legs of a route can't be walked right now (see `backend.checkRoute`). */
export interface RouteCheck {
  /** Indices `i` of blocked legs, from `points[i]` to `points[i + 1]`. */
  blocked: number[]
  /** Legs checked, from the start: long routes take several checks. */
  checked: number
}

/** The floor under a probed point (see `backend.probeGround`). */
export interface GroundPoint {
  /** Height of the floor nearest the point, if there's one close by. */
  y: number | null
  /** Whether the game camera can see that floor point. */
  visible: boolean
}

export interface CameraView {
  position: Vec3
  forward: Vec3
  up: Vec3
  /** Vertical field of view, degrees. */
  fov_y: number
  /** Width / height of the camera's image. */
  aspect: number
}

export interface RemotePlayer {
  id: string
  name: string
  color: [number, number, number] | null
  character?: string | null
  position: Vec3
  forward: Vec3 | null
}

export type MarkerKind = 'companion' | 'locator' | 'objective'

/** Live marker from the game's own map/GPS (companions, placed locators, vehicles). */
export interface Marker {
  id: string
  kind: MarkerKind
  label: string | null
  /** False for player names or text already translated by the game. */
  translate_label?: boolean
  /** The game's chosen symbol and tint for a player marker, when available. */
  appearance?: { group: string; variant: number; color_variant: number; color: [number, number, number] | null }
  /** Game icon name (`games/<id>/icons/game/<icon>.png`). */
  icon: string | null
  position: Vec3
}

export interface WorldSnapshot {
  frame: number
  local: LocalPlayer | null
  others: RemotePlayer[]
  /** Absent from older agents. */
  markers?: Marker[]
  /** Creatures the game has active around the player; absent when there are none. */
  creatures?: Creature[]
  /** The multiplayer session the player is in; absent in single player. */
  session?: MultiplayerSession
  /** The world or save that's loaded; absent in menus or when the game doesn't expose it. */
  world?: GameWorld
  /** AI companions the game reports details for; absent when there are none. */
  companions?: CompanionStatus[]
  /** Time, season and weather, for games that expose them. */
  environment?: Environment
  /** Where the player's things are after dying, while they're on the ground. */
  dropped_bag?: Vec3
  /** The player is dying or dead right now. */
  dying?: boolean
  /** Inside a dungeon, in games where that isn't its own map layer. */
  indoors?: boolean
  /** Milestones reached in this world, as the game's checklist names them. */
  progress?: string[]
  /** Places the game counts as discovered. */
  visited?: Vec3[]
  /** The colors of the game's own interface, for games that expose them. */
  palette?: Palette
  /** The last update's (see `SnapshotUpdate.moves`): `creatures` are where its list had them. */
  moves?: CreatureMove[]
}

/** Colors of a game's interface, each as "#rrggbb". */
export interface Palette {
  /** What the game highlights with. */
  accent: string
  /** What its panels are filled with. */
  surface?: string
  /** Text on them. */
  ink?: string
}

/** Where a creature is now. */
export interface CreatureMove {
  id: string
  position: Vec3
}

/**
 * What changed since the last snapshot. `markers`, `creatures`, `progress` and `visited`
 * only come when they changed; the rest is in every update, left out when there's none.
 */
export interface SnapshotUpdate {
  frame: number
  local: LocalPlayer | null
  others: RemotePlayer[]
  markers?: Marker[]
  creatures?: Creature[]
  companions?: CompanionStatus[]
  environment?: Environment
  dropped_bag?: Vec3
  dying?: boolean
  indoors?: boolean
  progress?: string[]
  visited?: Vec3[]
  palette?: Palette
  /** Creatures near the player that moved since they were last sent, in between two of the
   * `creatures` lists, which only come once something has moved about a meter. */
  moves?: CreatureMove[]
}

export interface CompanionStat {
  name: string
  value: number
  max: number
}

export interface CompanionStatus {
  id: string
  name: string
  position: Vec3 | null
  alive: boolean
  injured: boolean
  /** What they're doing, when the game says. */
  activity: string | null
  stats: CompanionStat[]
}

/** Something a companion can be told to do. */
export interface PlaceItem {
  name: string
  /** Only known for one-off finds. */
  taken: boolean
}

export interface PlaceLoot {
  title: string
  items: PlaceItem[]
}

/** What the game's own map says about a place. */
export interface PlaceInfo {
  name: string
  level: number
  /** Percent scavenged; null if there's nothing to scavenge. */
  scavenged: number | null
  loot: PlaceLoot[]
}

/** Something to do in the game the way its developer console does (see `crates/protocol`).
 * Items, skills, afflictions, weathers and animals are named as `ConsoleOffers` lists them. */
export type ConsoleAction =
  | { action: 'status' }
  | { action: 'add_item'; item: string; count: number; condition: number | null }
  | { action: 'set_skill'; skill: string; level: number }
  | { action: 'set_stat'; stat: ConsoleStat; percent: number }
  | { action: 'cure'; affliction: string | null }
  | { action: 'set_time'; hour: number }
  | { action: 'set_weather'; weather: string }
  | { action: 'spawn'; animal: string }
  | { action: 'reveal_map' }

/** One of the player's bars, as the game shows them: full is good. */
export type ConsoleStat = 'condition' | 'hunger' | 'thirst' | 'fatigue' | 'cold'

/** What the console can do in the game as it is now. */
export interface ConsoleOffers {
  items: boolean
  skills: string[]
  stats: ConsoleStat[]
  cures: string[]
  cure_all: boolean
  time: boolean
  weathers: string[]
  animals: string[]
  reveal_map: boolean
}

/** The player after a console action. */
export interface ConsoleStatus {
  stats: { stat: ConsoleStat; percent: number }[]
  skills: { skill: string; level: number; max: number }[]
  offers: ConsoleOffers
}

export interface CompanionOrderOption {
  id: string
  /** Heading it's listed under. */
  group: string
  label: string
}

export interface Environment {
  /** Days survived, when the game counts them. */
  day: number | null
  hour: number
  minute: number
  season: string | null
  weather: string | null
  /** For games with wind that matters. */
  wind?: { degrees: number; strength: number }
}

export type WorldKind = 'single_player' | 'hosted' | 'joined'

/** A world or save (see `state/worlds`). */
export interface GameWorld {
  /** Stable for this world, unique within the game. */
  id: string
  name: string | null
  kind: WorldKind
}

export interface MultiplayerSession {
  /** The same for everyone in the session. */
  id: string
  /** This player's name as the others see it. */
  player_name: string | null
}

export type CreatureKind = 'hostile' | 'animal' | 'friendly'

export interface Creature {
  id: string
  kind: CreatureKind
  /** The game's type name (e.g. "Fingers", "Deer"). */
  name: string
  /** What it is in any language, if its name is in the game's: either is its key in the
   * pack's `icons/creatures.json`. */
  species?: string | null
  position: Vec3
}

export type HotkeyAction = 'toggle_map' | 'zoom_in' | 'zoom_out' | 'teleport_back' | 'quick_mark' | 'nearest_unfound' | 'accept_request' | 'dismiss_request' | 'bring_everyone'

export interface Hotkey {
  action: HotkeyAction
  vk: number
  ctrl?: boolean
  shift?: boolean
  alt?: boolean
}

export type TeleportNote =
  | { kind: 'awaiting_ground' }
  | { kind: 'sea_surface' }
  | { kind: 'via' | 'nearest' | 'nearest_unlocked'; destination: string; meters: number }
  | { kind: 'loading_area'; destination: string }

export type TeleportTarget =
  /** `scene`: the part of the world a pin belongs to, as its id names it (see the agent's `TeleportTarget`). */
  | { kind: 'position'; position: Vec3; snap_to_ground: boolean; layer?: WorldLayer; scene?: string }
  | { kind: 'player'; id: string }

/** `ready`: the game is running but not connected (manual hooking, or disconnected). */
export type LinkState = 'waiting_for_game' | 'ready' | 'connecting' | 'connected' | 'error'

export interface LinkStatus {
  state: LinkState
  game_id: string | null
  pid: number | null
  capabilities: Capabilities | null
  message: string | null
}

export type OverlayMode = 'hidden' | 'open' | 'pinned'

export type Corner = 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right'

export interface PinConfig {
  enabled: boolean
  /** Where the HUD sits: 0..1 across the room left on the screen inside the margin. */
  anchor_x: number
  anchor_y: number
  width: number
  height: number
  margin: number
  /** Cover the game's whole screen (click-through) to draw waypoints over it. */
  fullscreen: boolean
  /** Something is drawn over the game that moves with its camera: sampled at its frame rate. */
  over_game: boolean
}

/** What the player's controller is doing. Sticks and triggers are exactly 0 at rest. */
export interface ControllerState {
  /** One bit per button, as XInput has them (see `lib/controller`). */
  buttons: number
  /** Right and up are positive, up to 1. */
  left: [number, number]
  right: [number, number]
  /** Left and right, 0 to 1. */
  triggers: [number, number]
}

export interface AgentLog {
  level: 'debug' | 'info' | 'warn' | 'error'
  message: string
}
