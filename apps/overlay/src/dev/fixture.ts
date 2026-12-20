// A made-up game, for working on the interface in a normal browser (see docs/development.md).
// It answers what the pages ask the app's backend, sends them the world as the app does, and
// stands in for friends' copies of the app. Only loaded by development builds outside Tauri.

import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import app from '../../package.json'
import { controllerUsed } from '../lib/controller'
import type { AppSettings, Detection, ExtraStatus, GameEntry, PackStatus, SetupChecks, UpdateState, ZoomKeys } from '../lib/backend'
import { areaAt, areaNamed, hasInteriors, islandOf } from '../lib/areas'
import { loadGame, type GameDefinition, type MapArea, type Pin } from '../lib/game'
import type { CameraView, Capabilities, CompanionOrderOption, Creature, Hotkey, HotkeyAction, LinkStatus, OverlayMode, SnapshotUpdate, TeleportTarget, Vec3, WorldLayer, WorldSnapshot } from '../lib/protocol'
import type { SyncMessage } from '../lib/sync/messages'
import { SYNC_VERSION } from '../lib/sync/messages'
import { attachRoom, handlers } from '../lib/sync/sync'
import { IS_MAP_WINDOW } from '../lib/view'
import { selectCanTeleport, useStore } from '../state/store'
import { makeCreatures } from './creatures'
import { readOptions, type Options } from './options'
import { makePeople, stroll, type MadeUp } from './people'

const GAME_IDS = ['sons-of-the-forest', 'grounded-2', 'valheim', 'enshrouded', 'sunkenland', 'subnautica-2', 'stranded-deep', 'the-long-dark']
/** How long an app takes to answer, and a game to move someone. */
const ANSWER_MS = 1200
const TRAVEL_MS = 1500

/** What each game can do, as its agent says it. */
const CAPABILITIES: Record<string, Partial<Capabilities>> = {
  'grounded-2': { move_players: 'host', gather_players: true, game_pings: true, resource_survey: true },
  'subnautica-2': { move_players: 'host', game_pings: true },
  valheim: { move_players: 'anyone', game_map: true, game_pings: true },
  enshrouded: { game_pings: true, game_waypoint: true },
  sunkenland: { game_map: true },
  'the-long-dark': { game_map: true, game_pings: true },
}

const key = (action: HotkeyAction, vk: number): Hotkey => ({ action, vk })

/** Which way is east and north in the made-up games: all of them are Unity's or made to look it. */
const PROJECTION_AXES = { east: 'x', north: 'z' } as const

const ZOOM_KEYS: ZoomKeys = { zoom_in: [key('zoom_in', 0x6b), key('zoom_in', 0xbb)], zoom_out: [key('zoom_out', 0x6d), key('zoom_out', 0xbd)] }

const appSettings: AppSettings = {
  default_hook_mode: 'auto',
  hook_modes: {},
  map_hotkeys: {},
  zoom_keys: ZOOM_KEYS,
  back_key: key('teleport_back', 0x08),
  action_keys: { quick_mark: key('quick_mark', 0x75), nearest_unfound: key('nearest_unfound', 0x76), accept_request: key('accept_request', 0x77), dismiss_request: key('dismiss_request', 0x78), bring_everyone: key('bring_everyone', 0x79) },
  controller_opens_map: true,
  auto_update: true,
  map_window: null,
  analytics: false,
  game_folders: [],
}

/** The games installed, as `options.installed` says; a folder added here holds Sunkenland. */
function detection(): Detection {
  const { installed } = options
  if (installed === 'failed') return { installs: [], missing_folders: [], millis: 0, failed: true }
  const ids = installed === 'all' ? GAME_IDS : installed === 'none' ? [] : installed
  const steam = ids.map((game_id) => ({ game_id, store: 'steam' as const, path: `D:\\SteamLibrary\\steamapps\\common\\${game_id}`, offline: false }))
  const folders = appSettings.game_folders.map((folder) => ({ game_id: 'sunkenland', store: 'folder' as const, path: `${folder}\\Sunkenland.exe`, offline: false }))
  return { installs: [...steam, ...folders], missing_folders: [], millis: 21, failed: false }
}

let options: Options
let games: GameEntry[] = []
let here: Vec3 = { x: 0, y: 0, z: 0 }
/** Above ground, or in a cave after teleporting into one. */
let layer: WorldLayer = 'surface'
let others: MadeUp[] = []
/** The game's map areas: being in one inside another (a building) is being indoors. */
let areas: MapArea[] = []
let frame = 0
const before: { at: Vec3; layer: WorldLayer }[] = []
const peerOf = (person: MadeUp) => `fixture-${person.id}`

// Events, as Tauri has them ---------------------------------------------------------------

const listeners = new Map<number, { event: string; handler: number }>()
let lastListener = 0

function tell(event: string, payload: unknown) {
  const { runCallback } = (window as unknown as { __TAURI_INTERNALS__: { runCallback(id: number, data: unknown): void } }).__TAURI_INTERNALS__
  for (const [id, l] of listeners) if (l.event === event) runCallback(l.handler, { event, id, payload })
}

// The world -------------------------------------------------------------------------------

const status = (): LinkStatus => {
  const off = { pid: null, capabilities: null, message: null }
  if (options.link === 'waiting') return { state: 'waiting_for_game', game_id: null, ...off }
  if (options.link !== 'connected') return { state: options.link, game_id: options.game, ...off, message: options.link === 'error' ? 'The game closed the connection' : null }
  return {
    state: 'connected',
    game_id: options.game,
    pid: 21460,
    capabilities: { live_location: true, teleport: true, other_players: true, hotkeys: true, move_players: 'nobody', ...CAPABILITIES[options.game] },
    message: null,
  }
}

function environment(): WorldSnapshot['environment'] {
  if (!options.clock) return undefined
  const [hour, minute] = options.clock.split(':').map(Number)
  return { day: 11, hour, minute, season: null, weather: null }
}

/** Looking from behind the player's eyes, or wherever `look` and `pitch` say. */
function camera(position: Vec3, forward: Vec3): CameraView {
  const turn = options.look === null ? Math.atan2(forward.x, forward.z) : (options.look * Math.PI) / 180
  const down = (options.pitch * Math.PI) / 180
  const [level, drop] = [Math.cos(down), Math.sin(down)]
  return {
    position: { ...position, y: position.y + 1.7 },
    forward: options.look === null && !down ? forward : { x: Math.sin(turn) * level, y: -drop, z: Math.cos(turn) * level },
    up: { x: Math.sin(turn) * drop, y: level, z: Math.cos(turn) * drop },
    fov_y: 60,
    aspect: window.innerWidth / window.innerHeight,
  }
}

/** Kelvin, who needs help, Virginia, busy and well, and a few things left in the world. */
function markers(): Pick<WorldSnapshot, 'markers' | 'companions'> {
  const at = (x: number, z: number) => ({ x: here.x + x, y: here.y, z: here.z + z })
  const stats = (health: number, food: number) => [
    { name: 'Health', value: health, max: 100 },
    { name: 'Food', value: food, max: 100 },
  ]
  return {
    markers: [
      { id: 'm-kelvin', kind: 'companion', label: 'Kelvin', icon: null, position: at(-14, 32) },
      { id: 'm-virginia', kind: 'companion', label: 'Virginia', icon: null, position: at(60, -40) },
      { id: 'm-locator', kind: 'locator', label: 'Locator', icon: 'builtin:flag', position: at(30, 12) },
      { id: 'm-camp', kind: 'locator', label: 'Camp', icon: 'builtin:flag', position: at(-80, -55) },
      { id: 'm-objective', kind: 'objective', label: 'Objective', icon: null, position: at(120, 90) },
    ],
    companions: [
      { id: 'm-kelvin', name: 'Kelvin', position: at(-14, 32), alive: true, injured: true, activity: null, stats: stats(22, 60) },
      { id: 'm-virginia', name: 'Virginia', position: at(60, -40), alive: true, injured: false, activity: 'Gathering', stats: stats(95, 80) },
    ],
  }
}

/** What the companions can be told to do. */
const ORDERS: CompanionOrderOption[] = [
  { id: 'follow', group: 'Orders', label: 'Follow me' },
  { id: 'stay', group: 'Orders', label: 'Stay here' },
  { id: 'logs', group: 'Gather', label: 'Logs' },
  { id: 'stones', group: 'Gather', label: 'Stones' },
]

function world(): WorldSnapshot {
  const seconds = options.still ? 0 : performance.now() / 1000
  const { position, forward } = stroll(here, seconds / 2, 0)
  const view = camera(position, forward)
  return {
    frame: ++frame,
    local: { position, forward: view.forward, camera: view, layer },
    others: others.map(({ home, usesApp: _usesApp, ...person }, i) => ({ ...person, ...stroll(home, seconds, i + 1) })),
    world: { id: options.id, name: options.name, kind: options.world },
    ...(options.clock && { environment: environment() }),
    ...(options.palette && { palette: options.palette }),
    ...(options.progress.length && { progress: options.progress }),
    creatures: makeCreatures(options.game, options.creatures, here, seconds),
    ...(areas.length && { indoors: !!areaAt(areas, PROJECTION_AXES, position)?.parent }),
    ...(options.markers && markers()),
    ...(options.dead && { dying: true }),
  }
}

/** Tracks what `track` says, once the map has it. */
function track() {
  const { gamePins, snapshot, setTracked } = useStore.getState()
  const away = (p: { position: Vec3 }) => Math.hypot(p.position.x - here.x, p.position.z - here.z)
  const id = {
    place: gamePins.filter((p) => away(p) > 20).toSorted((a, b) => away(a) - away(b))[0]?.id,
    long: gamePins.toSorted((a, b) => b.name.length - a.name.length)[0]?.id,
    player: others[0]?.id, companion: snapshot?.creatures?.find((c) => c.kind === 'friendly')?.id }
  if (!options.track) return setTracked(null)
  const target = id[options.track]
  if (target) setTracked({ kind: options.track === 'place' || options.track === 'long' ? 'pin' : 'live', id: target })
}

/**
 * Somewhere worth looking at: the pin nearest the middle of them all, or of the area `area`
 * names, or else of the first one on a map with buildings of their own.
 */
async function start(gameId: string, area: string | null): Promise<Vec3> {
  const { game, pins: all } = await loadGame(gameId, true)
  areas = game.maps[0]?.areas ?? []
  const p = game.maps[0]?.projection ?? PROJECTION_AXES
  // On an island, all of it; on separate places side by side, the first.
  const there = areaNamed(areas, area ?? undefined) ?? (hasInteriors(areas) && !islandOf(areas).length ? areas[0] : undefined)
  const pins = all.filter((pin) => (pin.layer ?? 'surface') === 'surface' && (!there || areaAt(areas, p, pin.position) === there))
  if (!pins.length) return { x: 0, y: 30, z: 0 }
  const mean = (axis: 'x' | 'z') => pins.reduce((sum, p) => sum + p.position[axis], 0) / pins.length
  const [x, z] = [mean('x'), mean('z')]
  const off = (p: Pin) => Math.hypot(p.position.x - x, p.position.z - z)
  return { ...pins.reduce((a, b) => (off(b) < off(a) ? b : a)).position }
}

function placeOf(target: TeleportTarget): Vec3 {
  return target.kind === 'position' ? target.position : (others.find((p) => p.id === target.id)?.home ?? here)
}

function goTo(position: Vec3, to: WorldLayer = 'surface') {
  before.push({ at: here, layer })
  here = { ...position }
  layer = to
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Friends' copies of the app --------------------------------------------------------------

const answering = new Map<string, ReturnType<typeof setTimeout>>()

function answer(person: MadeUp, message: Extract<SyncMessage, { type: 'teleport' }>) {
  const nth = others.indexOf(person)
  const said = options.answers === 'mixed' ? (['yes', 'yes', 'no', 'yes', 'none'] as const)[(nth / 2) % 5 | 0] : options.answers
  const { ask } = message
  if (said === 'none' || !ask) return
  answering.set(ask, setTimeout(() => {
    handlers.onMessage(peerOf(person), { type: 'answer', ask, answer: said })
    if (said === 'yes') setTimeout(() => (person.home = message.toSender ? here : message.target.position), TRAVEL_MS)
  }, ANSWER_MS + nth * 90))
}

function connectFriends() {
  attachRoom(
    {
      send(message, peerId) {
        if (message.type === 'cancel') clearTimeout(answering.get(message.ask))
        if (message.type !== 'teleport') return
        for (const person of others) if (person.usesApp && (!peerId || peerId === peerOf(person))) answer(person, message)
      },
      leave: () => Promise.resolve(),
      probe: () => Promise.resolve({ ms: 42, route: null }),
    },
    'fixture',
  )
  const friends = others.filter((p) => p.usesApp)
  for (const person of friends) {
    handlers.onPeerJoin(peerOf(person))
    handlers.onMessage(peerOf(person), { type: 'hello', version: SYNC_VERSION, name: person.name, player: `player-${person.id}`, teleports: true })
  }
  for (let i = 0; i < options.requests && friends.length; i++) {
    const from = friends[i % friends.length]
    const target = { name: 'Marked spot', position: from.home, layer: 'surface' as const }
    handlers.onMessage(peerOf(from), i % 3 === 2 ? { type: 'track', target } : { type: 'teleport', target, toSender: i % 2 === 0, ask: `fixture-${frame}-${i}` })
  }
  for (let i = 0; i < options.pings && friends.length; i++) {
    const from = friends[i % friends.length]
    handlers.onMessage(peerOf(from), { type: 'ping', position: { ...from.home, x: from.home.x + 15 + i * 50 }, layer: 'surface' })
  }
}

/** Something behind what's drawn over the game. The launcher is a window of its own. */
function showBehind() {
  if (location.pathname.includes('launcher')) return
  document.documentElement.style.background = options.behind ? `center / cover url("${options.behind}")` : 'linear-gradient(#7d97a6, #a9b49b 45%, #3f4a35)'
}

// What the pages ask ----------------------------------------------------------------------

const saved = new Map<string, unknown>()
const MB = 1024 * 1024
const newest = (size: number) => ({ version: '2', url: '', sha256: '', size: size * MB })
/** `packs=mixed`: one map is old, one missing, one on its way, one failed and one isn't made yet,
 * and The Long Dark's guide data is still to download. */
const MIXED: Record<string, Partial<PackStatus>> = {
  'sons-of-the-forest': { installed: '1', available: newest(42) },
  'subnautica-2': { installed: null, available: newest(310) },
  enshrouded: { installed: null, available: newest(88), downloading: { received: 35 * MB, total: 88 * MB } },
  sunkenland: { installed: null, available: newest(12), error: 'The download stopped. Check your connection.' },
  'stranded-deep': { installed: null },
}
/** What every map has installed, as a published pack's version reads. The data itself is this checkout's. */
const INSTALLED = '2026.12.17.041336'
/** Downloaded while the page is open. */
const downloads: Record<string, Partial<PackStatus>> = {}
/** Optional parts downloaded while the page is open, by game and part. */
const extraDownloads: Record<string, ExtraStatus> = {}
const GUIDE_TO_GET = { available: { ...newest(1), extras: { guide: newest(24) } }, extras: { guide: { installed: null, downloading: null, error: null } } }
const packs = (): PackStatus[] =>
  GAME_IDS.map((game_id) => {
    const pack: PackStatus = {
      game_id,
      installed: INSTALLED,
      available: null,
      downloading: null,
      error: null,
      extras: { '3d': { installed: INSTALLED, downloading: null, error: null }, guide: { installed: INSTALLED, downloading: null, error: null } },
      ...(options.packs === 'mixed' && (game_id === 'the-long-dark' ? GUIDE_TO_GET : MIXED[game_id])),
      ...downloads[game_id],
    }
    for (const [key, status] of Object.entries(extraDownloads)) {
      const [id, part] = key.split('/')
      if (id === game_id) pack.extras = { ...pack.extras, [part]: status }
    }
    return pack
  })

async function downloadExtra(gameId: string, part: string) {
  const total = 24 * MB
  for (let received = 0; received < total; received += 2 * MB) {
    extraDownloads[`${gameId}/${part}`] = { installed: null, downloading: { received, total }, error: null }
    tell('map-packs', packs())
    await wait(150)
  }
  extraDownloads[`${gameId}/${part}`] = { installed: '2', downloading: null, error: null }
  tell('map-packs', packs())
  tell('map-extra-installed', { game_id: gameId, extra: part })
}

async function download(gameId: string) {
  const total = 80 * MB
  for (let received = 0; received < total; received += 4 * MB) {
    downloads[gameId] = { downloading: { received, total }, error: null }
    tell('map-packs', packs())
    await wait(150)
  }
  downloads[gameId] = { installed: '2', available: newest(80), downloading: null, error: null }
  tell('map-packs', packs())
}

function updateState(): UpdateState {
  const { update: state } = options
  if (state === 'available') return { state, version: '1.0.0', notes: 'The map, the launcher and the settings look new.\n\n- Settings have five pages\n- The game you played last comes first' }
  if (state === 'downloading') return { state, received: 24 * MB, total: 60 * MB }
  if (state === 'error') return { state, message: 'Could not check for updates' }
  return { state }
}

function setupChecks(): SetupChecks {
  const has = (check: string) => options.checks.includes(check)
  return { needs_admin: has('needs_admin'), exclusive_fullscreen: has('exclusive_fullscreen'), map_outdated: has('map_outdated'), no_compositor: has('no_compositor'), linux_build: has('linux_build') ? 'valheim' : null }
}

function setMode(mode: OverlayMode) {
  options.mode = mode
  tell('overlay-mode', mode)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const commands: Record<string, (args: any) => unknown> = {
  'plugin:event|listen': ({ event, handler }: { event: string; handler: number }) => {
    listeners.set(++lastListener, { event, handler })
    return lastListener
  },
  'plugin:event|unlisten': ({ eventId }: { eventId: number }) => void listeners.delete(eventId),
  'plugin:event|emit': ({ event, payload }: { event: string; payload: unknown }) => tell(event, payload),
  'plugin:app|version': () => app.version,
  'plugin:store|load': () => 1,
  'plugin:store|get': ({ key }: { key: string }) => [saved.get(key) ?? null, saved.has(key)],
  'plugin:store|set': ({ key, value }: { key: string; value: unknown }) => void saved.set(key, value),
  'plugin:store|delete': ({ key }: { key: string }) => saved.delete(key),
  'plugin:store|keys': () => [...saved.keys()],
  'plugin:store|entries': () => [...saved.entries()],
  get_status: status,
  get_last_snapshot: world,
  get_overlay_mode: () => options.mode,
  get_app_settings: () => appSettings,
  get_map_packs: packs,
  install_map_pack: ({ gameId }: { gameId: string }) => void download(gameId),
  install_map_extra: ({ gameId, extra }: { gameId: string; extra: string }) => void downloadExtra(gameId, extra),
  remove_map_extra: ({ gameId, extra }: { gameId: string; extra: string }) => {
    extraDownloads[`${gameId}/${extra}`] = { installed: null, downloading: null, error: null }
    tell('map-packs', packs())
  },
  get_setup_checks: setupChecks,
  get_update_state: updateState,
  get_autostart: () => false,
  set_autostart: ({ enabled }: { enabled: boolean }) => enabled,
  launch_option: () => 'game-maps --with-game %command%',
  launch_game: () => change({ link: 'connected' }),
  connect_game: () => change({ link: 'connected' }),
  disconnect_game: () => change({ link: 'ready' }),
  list_games: () => games,
  installed_games: detection,
  // A browser has no folder picker: this one always picks the same folder.
  add_game_folder: () => {
    appSettings.game_folders = [...appSettings.game_folders.filter((f) => f !== 'E:\\Games'), 'E:\\Games']
    tell('installed-games', detection())
    return { ...appSettings }
  },
  remove_game_folder: ({ folder }: { folder: string }) => {
    appSettings.game_folders = appSettings.game_folders.filter((f) => f !== folder)
    tell('installed-games', detection())
    return { ...appSettings }
  },
  list_monitors: () => [{ name: 'Monitor 1', width: screen.width, height: screen.height, primary: true }],
  system_locale: () => navigator.language,
  screen_kind: () => options.screen,
  load_fog: () => new ArrayBuffer(0),
  close_overlay: () => setMode('pinned'),
  open_map: () => setMode('open'),
  teleport: ({ target }: { target: TeleportTarget }) => {
    goTo(placeOf(target), (target.kind === 'position' && target.layer) || 'surface')
    return null
  },
  teleport_back_steps: () => before.length,
  teleport_back: () => {
    ;({ at: here, layer } = before.pop() ?? { at: here, layer })
    return null
  },
  move_player: async ({ player, to }: { player: string; to: TeleportTarget | null }) => {
    const person = others.find((p) => p.id === player)
    if (!person) throw new Error('that player has left')
    const at = to ? placeOf(to) : here
    await wait(300)
    setTimeout(() => (person.home = at), TRAVEL_MS)
    return false
  },
  gather_players: () => void setTimeout(() => others.forEach((p) => (p.home = here)), TRAVEL_MS),
  companion_orders: () => (options.markers ? ORDERS : []),
  find_path: ({ to }: { to: Vec3 }) => ({ corners: [here, to], complete: true }),
  check_route: ({ points }: { points: Vec3[] }) => ({ blocked: [], checked: points.length }),
  probe_ground: ({ points }: { points: Vec3[] }) => points.map((p) => ({ y: p.y, visible: true })),
  log_ui_error: ({ message }: { message: string }) => console.error(message),
  log_ui_info: ({ message }: { message: string }) => console.info(message),
  // The Long Dark's console: a player who's well, whatever is asked; refused once they're dead.
  'plugin:console|run': () => {
    if (options.dead) throw new Error('You are dead.')
    return {
      stats: (['condition', 'hunger', 'thirst', 'fatigue', 'cold'] as const).map((stat, i) => ({ stat, percent: 90 - i * 15 })),
      skills: ['archery', 'cooking', 'fire_starting', 'ice_fishing', 'rifle'].map((skill, i) => ({ skill, level: 1 + (i % 5), max: 5 })),
      offers: {
        items: true,
        skills: ['archery', 'cooking', 'fire_starting', 'ice_fishing', 'rifle'],
        stats: ['condition', 'hunger', 'thirst', 'fatigue', 'cold'],
        cures: ['hypothermia', 'sprained_ankle', 'food_poisoning'],
        cure_all: true,
        time: true,
        weathers: ['clear', 'cloudy', 'light_snow', 'blizzard'],
        animals: ['wolf', 'timberwolf'],
        reveal_map: true,
      },
    }
  },
}
/** Settings the backend keeps: these answer with all of them. */
const SETTERS: Record<string, (args: never) => Partial<AppSettings>> = {
  set_auto_update: ({ enabled }: { enabled: boolean }) => ({ auto_update: enabled }),
  set_analytics: ({ enabled }: { enabled: boolean }) => ({ analytics: enabled }),
  set_controller_opens_map: ({ enabled }: { enabled: boolean }) => ({ controller_opens_map: enabled }),
  set_back_key: ({ key }: { key: Hotkey | null }) => ({ back_key: key }),
  set_map_hotkey: ({ gameId, hotkey }: { gameId: string; hotkey: Hotkey | null }) => {
    const { [gameId]: _old, ...others } = appSettings.map_hotkeys
    return { map_hotkeys: hotkey ? { ...others, [gameId]: hotkey } : others }
  },
  set_zoom_keys: ({ keys }: { keys: ZoomKeys | null }) => ({ zoom_keys: keys ?? ZOOM_KEYS }),
  set_action_key: ({ action, key }: { action: HotkeyAction; key: Hotkey | null }) => ({ action_keys: { ...appSettings.action_keys, [action]: key } }),
  set_map_window: ({ monitor }: { monitor: string | null }) => ({ map_window: monitor }),
  set_hook_mode: ({ gameId, mode }: { gameId: string; mode: AppSettings['default_hook_mode'] }) => ({ hook_modes: { ...appSettings.hook_modes, [gameId]: mode } }),
  set_all_hook_modes: ({ mode }: { mode: AppSettings['default_hook_mode'] }) => ({ default_hook_mode: mode, hook_modes: {} }),
}

function answerCommand(name: string, args: unknown): unknown {
  if (name in SETTERS) return { ...Object.assign(appSettings, SETTERS[name](args as never)) }
  if (name in commands) return commands[name](args)
  // Nothing a browser can do, or not made up yet.
  console.debug(`fixture: ${name}`, args)
  return null
}

// Starting it -----------------------------------------------------------------------------

async function listGames(): Promise<GameEntry[]> {
  return Promise.all(
    GAME_IDS.map(async (id) => {
      const game = (await (await fetch(`/games/${id}/game.json`)).json()) as GameDefinition & { steamAppId: number | null; liveFeatures?: boolean }
      const { name, process, steamAppId, defaultHotkeys, liveFeatures, worldMaps, gameMap, singlePlayer } = game
      return { id, name, process, steamAppId, defaultHotkeys, liveFeatures: !!liveFeatures, worldMaps, gameMap, singlePlayer }
    }),
  )
}

function gather() {
  others = options.world === 'single_player' ? [] : makePeople(options.people - 1, here, options.app)
}

/** Changes the made-up game while it runs, from the console: `fixture({ people: 40, clock: '23:00' })`. */
async function change(to: Partial<Options>) {
  const gone = to.game && to.game !== options.game
  Object.assign(options, to)
  if (gone || 'area' in to) [here, layer] = [await start(options.game, options.area), 'surface']
  if (gone || to.people || to.app || to.world) gather()
  if (gone || to.people || to.app || to.world || to.requests || to.pings) connectFriends()
  if ('track' in to) track()
  if ('behind' in to) showBehind()
  if (to.hz) send()
  tell('agent-status', status())
  tell('overlay-mode', options.mode)
  tell('world-snapshot', world())
}

let ticking = 0
let friends = false

/** How often Grounded 2 sends its whole list of creatures: once they've moved about a meter. */
const CREATURE_LIST_MS = 3000
let creaturesSent = 0

/**
 * The creatures as Grounded 2 sends them: the whole list now and then, and in between only
 * where they moved to. The other games send the list with every update.
 */
function creatureUpdate(creatures: Creature[] | undefined): Pick<SnapshotUpdate, 'creatures' | 'moves'> {
  const now = performance.now()
  if (options.game !== 'grounded-2' || now - creaturesSent >= CREATURE_LIST_MS) {
    creaturesSent = now
    return { creatures }
  }
  return { moves: creatures?.map(({ id, position }) => ({ id, position })) }
}

/** The world, as often as `hz` says; friends connect once the map shows it. */
function send() {
  clearInterval(ticking)
  ticking = window.setInterval(() => {
    if (![...listeners.values()].some((l) => l.event === 'world-update')) return
    if (!friends && selectCanTeleport(useStore.getState())) {
      friends = true
      connectFriends()
      track()
      // A generated world's map, as the app says once it has made it.
      if (games.find((g) => g.id === options.game)?.worldMaps) tell('world-map-ready', { game_id: options.game, world_id: options.id, tiles: false, explored: true })
    }
    const { world: _world, creatures, ...update } = world()
    tell('world-update', { ...update, ...creatureUpdate(creatures) })
  }, 1000 / options.hz)
}

export async function startFixture() {
  options = readOptions(location.search)
  saved.set('settings', options.settings)
  mockWindows(IS_MAP_WINDOW ? 'map' : location.pathname.includes('launcher') ? 'launcher' : 'overlay')
  mockIPC((name, args) => answerCommand(name, args))
  ;[games, here] = await Promise.all([listGames(), start(options.game, options.area)])
  gather()
  if (options.back) before.push({ at: here, layer })
  showBehind()
  if (options.controller) controllerUsed({ buttons: 1, left: [0, 0], right: [0, 0], triggers: [0, 0] })
  Object.assign(window, { fixture: change })
  send()
}
