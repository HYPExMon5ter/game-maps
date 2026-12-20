// Every setting, where it's filed and how it's changed. The settings panel lists these page by
// page and searches them, so a new setting only needs an entry here. The controls that are more
// than a switch or a slider are in the `*Controls.tsx` files beside this one.
//
// `scope: 'game'` settings are kept per game (shown for the panel's game); the rest apply to
// every game.
//
// The registry is data with its controls alongside; edits reload the page in development.
// oxlint-disable react/only-export-components

import type { ComponentType } from 'react'
import { AddonsSetting } from '../addons/AddonsButton'
import { ADDONS, hasAddons } from '../addons/registry'
import type { GameEntry } from '../lib/backend'
import { playerLooks } from '../lib/markerSet'
import { ON_LINUX } from '../lib/platform'
import { useStore } from '../state/store'
import { ConnectionCheck } from '../ui/ConnectionCheck'
import { Analytics, Autostart, AutoUpdate, ConnectGames, GameMode, InterfaceSize, MapData, MapWindow, ThemeSetting, Units } from './appControls'
import { Friends, PlayTogether } from './friendControls'
import { GameFolders, ShowAllGames } from './gameListControls'
import { Diagnostics, ForDevelopers, ProblemReport } from './helpControls'
import { actionKey, BackKey, ControllerOpensMap, MapKey, ResetZoomKeys, zoomKey } from './keyControls'
import { LanguageControl } from './LanguageControl'
import { Creatures, DangerAlert, MapLayout, MapOpacity, MinimapOpacity, MinimapPlace, MinimapShapeChoice, MinimapSize, PinFiles, PlayerMarker, StartOver, Unexplored } from './mapControls'
import type { RowProps } from './rows'
import { gameToggle, hudToggle, pinSizeSlider, uiToggle } from './toggles'

export type PageId = 'map' | 'playing' | 'friends' | 'keys' | 'app'

export const PAGES: { id: PageId; title: string }[] = [
  { id: 'map', title: 'Map' },
  { id: 'playing', title: 'Playing' },
  { id: 'friends', title: 'Friends' },
  { id: 'keys', title: 'Keys' },
  { id: 'app', title: 'App' },
]

/** Where the panel is shown, and for which game. */
export interface SettingsContext {
  /** The game per-game settings are shown for. */
  game: GameEntry | null
  /** The map window (with a game loaded) or the launcher. */
  window: 'map' | 'launcher'
  /** Shows an error from a backend call. */
  onError(message: string): void
}

export interface ControlProps extends RowProps {
  ctx: SettingsContext
}

export interface SettingDef {
  id: string
  page: PageId
  /** The heading it's under. Null for what only one game has (`only`): the heading names it. */
  group: string | null
  /** Per game, or the same for every game. */
  scope: 'all' | 'game'
  label: string
  hint?: string
  /** Other words people might search for. */
  keywords?: string
  /** The one game that has it. */
  only?: string
  /** Hidden where it doesn't apply (e.g. a game without live features). */
  applies?: (ctx: SettingsContext) => boolean
  Control: ComponentType<ControlProps>
}

const live = (ctx: SettingsContext) => !!ctx.game?.liveFeatures
/** A live game others can play in with you; a single-player one has no friends to share with. */
const together = (ctx: SettingsContext) => live(ctx) && !ctx.game?.singlePlayer
const solo = (ctx: SettingsContext) => live(ctx) && !!ctx.game?.singlePlayer
/** Only on the map: what it does needs the map in front of the player. */
const onMap = (ctx: SettingsContext) => ctx.window === 'map'
/** The map pack of the game on the map has several looks for the player's own marker (see `playerLooks`). */
const severalLooks = (ctx: SettingsContext) => {
  const game = useStore.getState().game
  return onMap(ctx) && game?.id === ctx.game?.id && playerLooks(game?.markerSet).length > 1
}

export const SETTINGS: SettingDef[] = [
  // Map
  { id: 'pin-size', page: 'map', group: 'Pins', scope: 'all', label: 'Pin size', keywords: 'icon marker bigger smaller', Control: pinSizeSlider('pinSize', { min: 0.6, max: 1.6 }) },
  { id: 'focus-size', page: 'map', group: 'Pins', scope: 'all', label: 'Size of open and tracked pins', keywords: 'focus quest task objective selected target bigger smaller', Control: pinSizeSlider('focusSize', { min: 1, max: 1.8 }) },
  { id: 'pin-labels', page: 'map', group: 'Pins', scope: 'all', label: 'Names when zoomed in', hint: 'Open and tracked pins always have theirs', keywords: 'pin names labels text clutter', Control: uiToggle('pinLabels') },
  { id: 'declutter', page: 'map', group: 'Pins', scope: 'all', label: 'Dots where pins overlap', hint: 'The most important pins keep their symbol', keywords: 'declutter overlap clutter icons', Control: uiToggle('declutter') },
  { id: 'pin-previews', page: 'map', group: 'Pins', scope: 'all', label: 'Pictures on cards', hint: 'Photos of places and images of items, where there are any', keywords: 'pin previews photos preview image landmark item', Control: uiToggle('pinPreviews') },

  { id: 'theme', page: 'map', group: 'Look', scope: 'all', label: 'Colors', hint: "Match the game uses the game's own colors where it has them, and its time of day where it doesn't", keywords: 'theme dark light night day mode palette contrast colours panels', Control: ThemeSetting },
  { id: 'map-opacity', page: 'map', group: 'Look', scope: 'all', label: 'See-through map', hint: 'How much of the game shows through it', keywords: 'opacity transparency', Control: MapOpacity },
  { id: 'biomes', page: 'map', group: 'Look', scope: 'all', label: 'Biomes and their names', hint: 'Tints each one and draws its borders, in games whose map has them', keywords: 'place names region area zone border territory', Control: uiToggle('showBiomes') },
  { id: 'player-marker', page: 'map', group: 'Look', scope: 'game', label: 'Your marker', hint: 'How you show on the map, in the look the game has for its characters', keywords: 'player icon arrow character avatar gender', applies: severalLooks, Control: PlayerMarker },
  { id: 'map-layout', page: 'map', group: 'Look', scope: 'all', label: 'Size and position', hint: 'Drag the map and mini-map where you want them', keywords: 'move resize scale panel screen drag layout edit corner window fill', applies: onMap, Control: MapLayout },

  { id: 'teleport', page: 'map', group: 'Teleport', scope: 'all', label: 'Allow teleporting', hint: 'In games that support it. Turn it off to play without', keywords: 'jump travel fast cheat', Control: uiToggle('teleport') },
  { id: 'close-on-teleport', page: 'map', group: 'Teleport', scope: 'all', label: 'Close the map after teleporting me', hint: 'Otherwise it stays open, to bring friends along or go somewhere else', keywords: 'jump travel stay open hide', Control: uiToggle('closeOnTeleport') },

  { id: 'unexplored', page: 'map', group: 'Exploring', scope: 'all', label: "Places you haven't been to", hint: 'Each world remembers where you went. Your own, found and tracked pins always show', keywords: 'fog of war clouds explored unexplored discover reveal radius distance range spoiler spoil hide pins icons', Control: Unexplored },
  { id: 'trail', page: 'map', group: 'Exploring', scope: 'all', label: 'Your trail', hint: "Where you've walked since the app started", keywords: 'path history breadcrumbs route walked', Control: uiToggle('showTrail') },
  { id: 'start-over', page: 'map', group: 'Exploring', scope: 'all', label: 'Start over', hint: 'Places are only forgotten in this world', keywords: 'clear reset forget trail path history explored fog', Control: StartOver },
  { id: 'pin-files', page: 'map', group: 'Exploring', scope: 'all', label: 'Your pins as a file', hint: "Save this world's pins, or add pins someone sent you", keywords: 'import export share backup json', applies: onMap, Control: PinFiles },

  { id: 'map-orientation', page: 'map', group: null, only: 'grounded-2', scope: 'game', label: 'Turn the map like the one in the game', hint: 'Turn it off for north up', keywords: 'match in-game north orientation direction compass rotation', Control: gameToggle('gameOrientation') },
  { id: 'show-silver', page: 'map', group: null, only: 'valheim', scope: 'game', label: 'Show silver without the wishbone', hint: 'Silver you pass shows on the map even if you never found it with a wishbone', keywords: 'ore vein buried spoiler', Control: gameToggle('showSilver') },
  { id: 'teleport-restricted', page: 'map', group: null, only: 'valheim', scope: 'game', label: 'Teleport with ores and metals', hint: 'Teleports take what portals refuse to carry', keywords: 'portal restricted items cheat', Control: gameToggle('teleportRestricted') },

  // Add-ons: one row, for the manager where they're installed and turned on. Found by their names too.
  {
    id: 'addons',
    page: 'map',
    group: 'Add-ons',
    scope: 'game',
    label: 'Add-ons',
    keywords: `addon extension guide wiki journal plugin install remove ${ADDONS.map((a) => a.name).join(' ')}`,
    applies: (ctx) => hasAddons(ctx.game?.id),
    Control: AddonsSetting,
  },

  // Playing
  { id: 'minimap', page: 'playing', group: 'Mini-map', scope: 'all', label: 'Show the mini-map', hint: 'Clicks go through it to the game', keywords: 'minimap hud radar overlay', Control: hudToggle('minimap') },
  { id: 'minimap-place', page: 'playing', group: 'Mini-map', scope: 'game', label: 'Where it sits', hint: 'Click a corner, or drag it', keywords: 'minimap corner position place screen move layout edit', Control: MinimapPlace },
  { id: 'minimap-size', page: 'playing', group: 'Mini-map', scope: 'game', label: 'Mini-map size', keywords: 'minimap bigger smaller resize width height', Control: MinimapSize },
  { id: 'minimap-shape', page: 'playing', group: 'Mini-map', scope: 'all', label: 'Shape', keywords: 'minimap round circle square rectangle frame', Control: MinimapShapeChoice },
  { id: 'minimap-opacity', page: 'playing', group: 'Mini-map', scope: 'all', label: 'See-through mini-map', keywords: 'minimap opacity transparency', Control: MinimapOpacity },
  { id: 'minimap-rotate', page: 'playing', group: 'Mini-map', scope: 'all', label: 'Turn with your view', hint: 'The direction you face points up', keywords: 'minimap rotate heading north compass', Control: hudToggle('rotateWithPlayer') },
  { id: 'minimap-clock', page: 'playing', group: 'Mini-map', scope: 'all', label: 'Time and weather', hint: 'In games that report them', keywords: 'minimap clock day season', Control: hudToggle('clock') },
  { id: 'minimap-auto-hide', page: 'playing', group: 'Mini-map', scope: 'all', label: 'Fade when danger is behind it', hint: 'Also for pings on or next to it', keywords: 'minimap auto hide alerts fight enemies overlap', Control: hudToggle('autoHide') },

  { id: 'danger-alert', page: 'playing', group: 'Around you', scope: 'game', label: 'Warn me about enemies', hint: 'Marks hostiles close by with their picture, and points toward them from the screen edge when they are out of sight', keywords: 'danger alert warning threat nearby distance radius range cannibals hud', applies: live, Control: DangerAlert },
  { id: 'creatures', page: 'playing', group: 'Around you', scope: 'game', label: 'Creatures on the map', hint: 'As far around you as the game keeps them', keywords: 'animals wildlife deer enemies companions cannibals mutants npc radar nearby', applies: live, Control: Creatures },
  { id: 'auto-found', page: 'playing', group: 'Around you', scope: 'game', label: 'Mark things found when I reach them', hint: 'Items, weapons and notes', keywords: 'auto collected collectibles pickup', applies: live, Control: gameToggle('autoFound') },
  { id: 'death-marker', page: 'playing', group: 'Around you', scope: 'game', label: 'Pin where I die', hint: 'So you can get your gear back', keywords: 'death mark corpse grave', applies: live, Control: gameToggle('deathMarker') },

  { id: 'route', page: 'playing', group: 'What you track', scope: 'all', label: 'Route on the map', hint: 'The way there on foot, also on the mini-map', keywords: 'path navigation directions line', Control: uiToggle('showRoute') },
  { id: 'waypoint', page: 'playing', group: 'What you track', scope: 'all', label: 'Marker in the game', hint: 'With the distance to it', keywords: 'waypoint objective hud compass', Control: hudToggle('waypoint') },
  { id: 'pings-solo', page: 'playing', group: 'What you track', scope: 'game', label: 'Pings over the game', hint: 'For 30 seconds', keywords: 'ping marker hud', applies: solo, Control: gameToggle('pingsInGame') },
  { id: 'game-map-solo', page: 'playing', group: 'What you track', scope: 'game', label: "Use the game's own map too", hint: 'Puts your pins on it', keywords: 'marker in-game pins', applies: (ctx) => solo(ctx) && !!ctx.game?.gameMap, Control: gameToggle('gameMap') },

  { id: 'resource-timers', page: 'playing', group: null, only: 'valheim', scope: 'game', label: 'Regrowth timers', hint: "Starts a timer on berries and plants you've picked, so you know when they're back", keywords: 'respawn pick', Control: gameToggle('resourceTimers') },
  { id: 'survey-tracked', page: 'playing', group: null, only: 'grounded-2', scope: 'game', label: 'Track resources in PEEP.R', hint: "Uses one free survey slot while you track a resource. Needs the game's own map, under Friends", keywords: 'survey scanner', Control: gameToggle('surveyTracked', 'gameMap') },

  // Friends
  { id: 'play-together', page: 'friends', group: 'Playing together', scope: 'game', label: 'Share with friends', hint: 'What you track, your pings and the pins you share. They need Game Maps too', keywords: 'play together multiplayer sync coop co-op connect', applies: together, Control: PlayTogether },
  { id: 'share-progress', page: 'friends', group: 'Playing together', scope: 'game', label: 'Share what you found and explored', hint: 'With friends who also turned this on', keywords: 'progress fog merge', applies: together, Control: gameToggle('shareProgress', 'playTogether') },
  { id: 'friend-markers', page: 'friends', group: 'Playing together', scope: 'game', label: 'Friends over the game', hint: 'Where they are, with their name and distance', keywords: 'players teammates names marker hud', applies: together, Control: gameToggle('friendMarkers') },
  { id: 'pings-in-game', page: 'friends', group: 'Playing together', scope: 'game', label: 'Pings over the game', hint: 'Yours and those of friends, for 30 seconds', keywords: 'ping marker hud', applies: together, Control: gameToggle('pingsInGame') },
  { id: 'game-map', page: 'friends', group: 'Playing together', scope: 'game', label: "Use the game's own map too", hint: 'Sync supported pins, pings and tracked targets. In Grounded 2, a ping moves your shared waypoint.', keywords: 'marker in-game shared cartography table', applies: (ctx) => !!ctx.game?.gameMap && !ctx.game.singlePlayer, Control: gameToggle('gameMap') },
  { id: 'connection-check', page: 'friends', group: 'Playing together', scope: 'game', label: 'Connection to friends', hint: "Tests your connection to friends, and what's in the way if you can't reach them", keywords: 'check network firewall nat vpn troubleshoot cant connect', applies: (ctx) => together(ctx) && onMap(ctx), Control: ConnectionCheck },
  { id: 'trusted-players', page: 'friends', group: 'When a friend asks', scope: 'all', label: 'When a friend asks', hint: 'For teleports and what to track. With Always accept you still get 5 seconds to cancel a teleport.', keywords: 'trust trusted always accept auto party request', applies: (ctx) => !ctx.game?.singlePlayer, Control: Friends },
  { id: 'share-locations', page: 'friends', group: null, only: 'valheim', scope: 'game', label: 'Share this world with friends', hint: "When you host, friends who join get the world's locations, which the game doesn't give them", keywords: 'host pins', Control: gameToggle('shareLocations') },

  // Keys
  { id: 'map-key', page: 'keys', group: 'In the game', scope: 'game', label: 'Open and close the map', hint: "While Game Maps runs, the game doesn't see this key", keywords: 'hotkey keybind toggle', Control: MapKey },
  { id: 'back-key', page: 'keys', group: 'In the game', scope: 'all', label: 'Teleport back', hint: 'Back to where you were before your last teleport; press again to go further back', keywords: 'hotkey keybind undo return', Control: BackKey },
  { id: 'nearest-key', page: 'keys', group: 'In the game', scope: 'all', label: 'Track the nearest thing', hint: "Of what the map shows and you haven't found", keywords: 'hotkey keybind unfound collectible closest', Control: actionKey('nearest_unfound') },
  { id: 'quick-mark-key', page: 'keys', group: 'In the game', scope: 'all', label: 'Pin where I stand', hint: 'Without opening the map', keywords: 'hotkey keybind quick mark marker', Control: actionKey('quick_mark') },
  { id: 'accept-key', page: 'keys', group: 'In the game', scope: 'all', label: 'Say yes to a friend', hint: 'Tracks what a friend asked you to, or teleports right away, without opening the map', keywords: 'hotkey keybind accept request share multiplayer now', Control: actionKey('accept_request') },
  { id: 'dismiss-key', page: 'keys', group: 'In the game', scope: 'all', label: 'Say no, or cancel', hint: 'Also cancels a teleport a friend started', keywords: 'hotkey keybind turn down dismiss request share multiplayer ignore', Control: actionKey('dismiss_request') },
  { id: 'bring-everyone-key', page: 'keys', group: 'In the game', scope: 'all', label: 'Bring everyone', hint: 'Teleports everyone else to you. Players with Game Maps are asked first', keywords: 'hotkey keybind multiplayer friends gather summon teleport all', Control: actionKey('bring_everyone') },
  { id: 'zoom-in', page: 'keys', group: 'Zoom', scope: 'all', label: 'Zoom in', hint: 'The open map, or the mini-map while playing', keywords: 'hotkey keybind', Control: zoomKey('zoom_in') },
  { id: 'zoom-out', page: 'keys', group: 'Zoom', scope: 'all', label: 'Zoom out', hint: 'The mouse wheel also zooms the open map', keywords: 'hotkey keybind', Control: zoomKey('zoom_out') },
  { id: 'zoom-reset', page: 'keys', group: 'Zoom', scope: 'all', label: 'Default zoom keys', hint: 'Numpad + and −, and = and −', keywords: 'reset restore hotkey', Control: ResetZoomKeys },
  { id: 'controller-map', page: 'keys', group: 'Controller', scope: 'all', label: 'Open the map with a controller', hint: 'Hold both sticks in for a moment; the same closes it', keywords: 'gamepad xbox steam deck playstation thumbstick', Control: ControllerOpensMap },

  // App
  { id: 'language', page: 'app', group: 'General', scope: 'all', label: 'Language', hint: 'Save a JSON template, edit its name and messages, then import it. Missing messages use the base language.', keywords: 'translation translate locale 中文 русский español português custom', Control: LanguageControl },
  { id: 'units', page: 'app', group: 'General', scope: 'all', label: 'Distances', keywords: 'units metric imperial feet meters', Control: Units },
  { id: 'ui-scale', page: 'app', group: 'General', scope: 'all', label: 'Fit text and buttons to the screen', hint: 'Turn it off to choose their size', keywords: 'interface size ui scale zoom font bigger smaller auto', Control: InterfaceSize },
  { id: 'connect', page: 'app', group: 'General', scope: 'all', label: 'Connect when a game starts', hint: 'And get its map the first time. When off, nothing happens until you click Play or Connect', keywords: 'hook attach auto automatically manual inject download all games', Control: ConnectGames },
  { id: 'autostart', page: 'app', group: 'General', scope: 'all', label: ON_LINUX ? 'Start when you log in' : 'Start with Windows', hint: 'Runs quietly in the tray, so the map is ready whenever you play', keywords: 'startup boot login tray', Control: Autostart },
  { id: 'auto-update', page: 'app', group: 'General', scope: 'all', label: 'Install updates automatically', hint: 'Updates install while no game is running', keywords: 'version upgrade check', Control: AutoUpdate },
  { id: 'map-window', page: 'app', group: 'General', scope: 'all', label: 'Map window on another monitor', hint: 'Keeps the full map open on a second screen while you play; closing the window turns it off', keywords: 'second monitor screen display dual window always', Control: MapWindow },
  { id: 'map-data', page: 'app', group: 'General', scope: 'game', label: 'Map data', keywords: 'download update pack tiles storage', Control: MapData },
  { id: 'game-mode', page: 'app', group: 'General', scope: 'game', label: 'Game mode on Steam Deck and Steam Machine', hint: "Game mode shows one program at a time, so Game Maps has to start with the game. Paste this line into the game's launch options in Steam. If there's something there already, put the line in front of it and keep %command% only once.", keywords: 'launch option', applies: (ctx) => ON_LINUX && !!ctx.game?.steamAppId, Control: GameMode },

  { id: 'show-all-games', page: 'app', group: 'Games', scope: 'all', label: 'Show all games', hint: 'Otherwise the launcher shows the games installed on this computer, and the one running.', keywords: 'installed detect detection steam epic xbox game pass library hide list launcher', Control: ShowAllGames },
  { id: 'game-folders', page: 'app', group: 'Games', scope: 'all', label: 'Game folders', hint: "For a game installed where its store doesn't say, or without a store. Each folder is searched a few folders deep.", keywords: 'installed detect detection custom folder directory path location library missing not found', Control: GameFolders },

  { id: 'problem-report', page: 'app', group: 'Help', scope: 'all', label: 'Report a problem', hint: 'Saves your logs and setup to one file you can read first, then attach. Nothing is sent by itself', keywords: 'bug issue crash diagnostics logs help support', Control: ProblemReport },
  { id: 'diagnostics', page: 'app', group: 'Help', scope: 'all', label: 'Connection to the game', keywords: 'diagnostics logs debug agent status messages', Control: Diagnostics },
  { id: 'developers', page: 'app', group: 'Help', scope: 'all', label: 'For developers', hint: 'World data is every loaded item and point of interest, for map makers', keywords: 'diagnostics debug folder logs files export dump pins', Control: ForDevelopers },
  { id: 'analytics', page: 'app', group: 'Help', scope: 'all', label: 'Share anonymous usage counts', hint: 'Which games you play, how long, which features you use and what went wrong, with a random ID. Never your name, location, pins or worlds. The README lists everything', keywords: 'analytics telemetry privacy tracking data statistics', Control: Analytics },
]

/** The settings that apply in `ctx`, in panel order. */
export function applicableSettings(ctx: SettingsContext): SettingDef[] {
  return SETTINGS.filter((s) => (s.scope === 'all' || ctx.game) && (!s.only || s.only === ctx.game?.id) && (!s.applies || s.applies(ctx)))
}

export const pageTitle = (id: PageId): string => PAGES.find((p) => p.id === id)!.title
