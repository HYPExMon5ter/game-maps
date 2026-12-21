// User actions shared across components.

import { errorText, t } from '../i18n'
import { useSettings } from '../settings/store'
import { pinName } from '../i18n/pins'
import type { Map as MlMap } from 'maplibre-gl'
import { areaZoomHandle, mapHandle, OUTSIDE_STEPS, view3dHandle } from '../map/handle'
import { areaAt } from './areas'
import { sceneOf } from './interiors'
import { isCategoryVisible, selectAllPins, selectCanTeleport, useStore } from '../state/store'
import { doorOnLand } from '../state/outside'
import { pinFilter } from './filters'
import { backend } from './backend'
import { groundHeight, loadGround, packGroundAt } from './ground'
import { inShroud, loadShroud } from './shroud'
import { load3d } from './map3d'
import { terrainHeight } from './terrain'
import type { Pin } from './game'
import { LABEL_ZOOM } from '../map/style'
import { pinById } from './lookup'
import { findMover, liveDestination, type Mover } from './movers'
import { travelNotice, travelWarning } from './teleport'
import { nearestUnfound } from './nearest'
import { IS_MAP_WINDOW } from './view'
import { mapZoom, toLngLat, type LngLat, toWorld } from './projection'
import type { LocalPlayer, TeleportNote, TeleportTarget, Vec3, WorldLayer } from './protocol'

export const DEATH_PIN = 'custom-death'

function projection() {
  const map = useStore.getState().map
  if (!map) throw new Error('no map loaded')
  return map.projection
}

/** What the toast adds when a teleport aims into the Shroud (on the surface, where the map has it). */
const SHROUD_WARNING = 'The spot is in the Shroud: without enough Flame, it kills.'

/** Whether `at` (on the surface) is in the Shroud, where the map pack has it. */
async function aimsIntoShroud(at: Vec3 | undefined, layer: WorldLayer | undefined): Promise<boolean> {
  const { game } = useStore.getState()
  if (!at || !game || layer === 'caves') return false
  const p = projection()
  const grid = await loadShroud(game.id, p)
  return grid !== null && inShroud(grid, at[p.east], at[p.north])
}

function runTeleport(fn: () => Promise<TeleportNote | null>, what: string, at?: Vec3, layer?: WorldLayer) {
  return onceWarned(useStore.getState().snapshot?.local?.position, at, () => performTeleport(fn, what, at, layer))
}

/** Goes ahead with `travel`, from `here` to `at`, once the player has confirmed a place the map warns about. */
export function onceWarned(here: Vec3 | undefined, at: Vec3 | undefined, travel: () => Promise<void> | void) {
  const before = useStore.getState()
  const prompt = travelWarning(before.map, here, at)
  if (!prompt) return travel()
  const proceed = () => {
    const now = useStore.getState()
    if (now.map !== before.map || now.world.id !== before.world.id || now.status?.pid !== before.status?.pid) {
      now.notify(t('the map changed to another world'), 'error')
      return
    }
    void travel()
  }
  useStore.setState({ travelPrompt: { ...prompt, proceed } })
}

async function performTeleport(fn: () => Promise<TeleportNote | null>, what: string, at?: Vec3, layer?: WorldLayer) {
  const { notify } = useStore.getState()
  try {
    if (!useSettings.getState().ui.teleport) throw new Error(t('Teleport is turned off in Settings'))
    if (!selectCanTeleport(useStore.getState())) throw new Error(t('Load your character in this world to teleport'))
    // A game without an exact teleport says where it went instead.
    const note = await fn()
    const shroud = (await aimsIntoShroud(at, layer)) ? ` ${t(SHROUD_WARNING)}` : ''
    notify(`${note ? travelNotice(note, useSettings.getState().ui.units) : t('Teleported to {{target}}', { target: what })}${shroud}`)
    if (useSettings.getState().ui.closeOnTeleport && !IS_MAP_WINDOW) void backend.closeOverlay()
  } catch (e) {
    notify(t('Teleport failed: {{error}}', { error: errorText(e) }), 'error')
  }
  void refreshBackSteps()
}

/** Updates how many teleports can be undone (shown on the Return button). */
export async function refreshBackSteps() {
  try {
    useStore.getState().setBackSteps(await backend.teleportBackSteps())
  } catch {
    // Backend unavailable (e.g. the app is shutting down): keep the last count.
  }
}

/** Returns to where the player was before their last teleport. */
export function teleportBack() {
  return runTeleport(() => backend.teleportBack(), t('where you were'))
}

/**
 * What `work` gives, unless the map moved on to another game or world while it was worked
 * out: a spot picked in the one before isn't a place in this one.
 */
async function inSameWorld<T>(work: Promise<T>): Promise<T> {
  const before = useStore.getState()
  const result = await work
  const now = useStore.getState()
  if (!useSettings.getState().ui.teleport) throw new Error(t('Teleport is turned off in Settings'))
  if (!selectCanTeleport(now) || now.game?.id !== before.game?.id || now.world.id !== before.world.id || now.status?.pid !== before.status?.pid) throw new Error(t('the map changed to another world'))
  return result
}

/** Height added above an item's exact position so the player lands on its floor, not in it. */
const PIN_CLEARANCE_METERS = 0.5
/**
 * How far under the ground a teleport aims. Enshrouded lifts a player put up to 10 m under
 * the ground onto it, and a fall of 14 m kills: aiming low leaves room for ground the
 * pack's 8 m grid makes too high (a narrow gorge, a cliff's foot).
 */
const UNDER_GROUND_METERS = 5

/**
 * A surface spot on the map pack's ground (`ground.bin`), for games whose agent can't find
 * the ground itself: aimed under the lowest ground around it, or under `below` (the height
 * a map marker gives, which at a cliff's foot is lower than the grid) when that's lower,
 * when the pack has a height for it; left to the agent otherwise (in Enshrouded, fast
 * travel to the nearest destination). Undefined when the pack has no ground at all.
 */
async function onPackGround(position: Vec3, below?: number): Promise<TeleportTarget | undefined> {
  const { game } = useStore.getState()
  if (!game?.layerFromGround || game.pendingPack) return undefined
  const p = projection()
  const units = game.unitsPerMeter ?? 1
  const grid = await loadGround(game.id, p, units)
  if (!grid) return undefined
  const ground = groundHeight(grid, position[p.east], position[p.north])
  if (ground === null) return { kind: 'position', position, snap_to_ground: true, layer: 'surface' }
  const aim = Math.min(ground, below ?? ground) - UNDER_GROUND_METERS * units
  return { kind: 'position', position: { ...position, [p.up]: aim }, snap_to_ground: false, layer: 'surface' }
}

/** Somewhere to teleport to. Where exactly is worked out on leaving: that can take the pack's ground. */
export interface Destination {
  name: string
  position?: Vec3
  layer?: WorldLayer
  target: () => Promise<TeleportTarget>
}

/** `warned`: the player has already confirmed a place the map warns about, for everyone who goes. */
export function travelTo({ name, position, layer, target }: Destination, { warned = false } = {}) {
  const go = async () => backend.teleport(await inSameWorld(target()))
  return warned ? performTeleport(go, name, position, layer) : runTeleport(go, name, position, layer)
}

/** How one player's move went: there, on the way in their own game, or not at all. */
export type MoveResult = { arrived: boolean } | { error: string }

/**
 * Has the game move other players, who needn't have the app: to `to`, or to where this
 * one is. One after another: the game takes one move at a time. `report` hears about each;
 * without it a message says how it went.
 */
export async function movePlayers(players: Pick<Mover, 'id' | 'name'>[], to?: Destination, report?: (id: string, result: MoveResult) => void) {
  const moved: string[] = []
  const failed: string[] = []
  // Their own game can still be taking them there.
  let underway = false
  for (const { id, name } of players) {
    try {
      const target = await inSameWorld(to ? to.target() : Promise.resolve(null))
      const arrived = await backend.movePlayer(id, target)
      underway = !arrived || underway
      moved.push(name)
      report?.(id, { arrived })
    } catch (e) {
      failed.push(t('Could not teleport {{name}}: {{error}}', { name, error: errorText(e) }))
      report?.(id, { error: errorText(e) })
    }
  }
  if (report) return
  const name = moved.join(', ')
  const { notify } = useStore.getState()
  // One message shows at a time, and what went wrong matters more.
  if (failed.length) notify(failed.join('\n'), 'error')
  else if (to) notify(underway ? t('Teleporting {{name}} to {{target}}…', { name, target: to.name }) : t('Teleported {{name}} to {{target}}', { name, target: to.name }))
  else notify(underway ? t('Teleporting {{name}} to you…', { name }) : t('Teleported {{name}} to you', { name }))
}

/** Has the game bring everyone else to the player at once (see `selectGathersPlayers`). `report`: as for `movePlayers`. */
export async function gatherPlayers(report?: (result: MoveResult) => void) {
  const { notify } = useStore.getState()
  try {
    await inSameWorld(Promise.resolve())
    await backend.gatherPlayers()
    if (report) report({ arrived: true })
    else notify(t('Teleported everyone to you'))
  } catch (e) {
    if (report) report({ error: errorText(e) })
    else notify(t('Could not teleport everyone: {{error}}', { error: errorText(e) }), 'error')
  }
}

export function pinDestination(pin: Pin): Destination {
  const snap = pin.snapToGround === true
  const { game } = useStore.getState()
  const up = projection().up
  const position = snap ? pin.position : { ...pin.position, [up]: pin.position[up] + PIN_CLEARANCE_METERS * (game?.unitsPerMeter ?? 1) }
  // The part of the world it's in, for a game whose parts overlap on the map.
  const scene = pin.custom ? undefined : (sceneOf(pin.id) ?? undefined)
  const own: TeleportTarget = { kind: 'position', position, snap_to_ground: snap, layer: pin.layer, scene }
  // A pin with a height (an item, or a pin made where the player stood) goes there; one
  // without (a map marker, a spot picked on the map) goes on the pack's ground if it has one.
  const onGround = async () => {
    const found = await onPackGround(pin.position, pin.custom ? undefined : pin.position[up])
    return found?.kind === 'position' ? { ...found, scene } : own
  }
  const target = async () => (snap && pin.layer !== 'caves' ? onGround() : own)
  return { name: pinName(pin), position: pin.position, layer: pin.layer, target }
}

export const teleportToPin = (pin: Pin) => travelTo(pinDestination(pin))

export function mapPointDestination(ll: LngLat): Destination {
  const position = toWorld(projection(), ll, 0)
  const own: TeleportTarget = { kind: 'position', position, snap_to_ground: true }
  return { name: t('map location'), position, layer: 'surface', target: async () => (await onPackGround(position)) ?? own }
}

/** An exact spot, height included (picked in the 3D view). */
export function worldDestination(position: Vec3, layer: WorldLayer): Destination {
  const { game } = useStore.getState()
  const up = projection().up
  const lifted = { ...position, [up]: position[up] + PIN_CLEARANCE_METERS * (game?.unitsPerMeter ?? 1) }
  return { name: t('that spot'), position, layer, target: async () => ({ kind: 'position', position: lifted, snap_to_ground: false, layer }) }
}

/**
 * Tracks a spot picked on the map, so the route and compass lead there. `world` is the
 * exact spot when the view knows it (3D); a point on the 2D map goes on the ground,
 * or at the player's height underground.
 */
export async function navigateTo(ll: LngLat, world: Vec3 | undefined, layer: WorldLayer) {
  const s = useStore.getState()
  const p = projection()
  let position = world
  if (!position) {
    position = toWorld(p, ll, 0)
    const local = s.snapshot?.local
    const terrain = s.game && s.map ? (await load3d(s.game.id, s.map.id, s.game.worldMaps ? s.world.id : null))?.terrain : undefined
    const ground = layer === 'surface' && terrain ? await terrainHeight(terrain, p, position) : null
    position[p.up] = ground ?? (local ? local.position[p.up] : 0)
  }
  // A slow height lookup must not replace a newer choice or enter a different save.
  const current = useStore.getState()
  if (current.map !== s.map || current.world.id !== s.world.id || current.tracked !== s.tracked) return
  current.setTracked({ kind: 'point', name: 'Marked spot', position, layer })
}

/** Next to a live entity (player, companion, golf cart, ...), wherever it is by then. */
export function moverDestination(id: string, name: string): Destination {
  const target = async () => {
    const { snapshot, game, map } = useStore.getState()
    if (!game || !map) throw new Error('no map loaded')
    return liveDestination(snapshot, id, game.id, map.projection.up, game.unitsPerMeter)
  }
  return { name, position: findMover(useStore.getState().snapshot, id)?.position, target }
}

export const teleportToLive = (id: string, name: string) => travelTo(moverDestination(id, name))

export function openGameMarker(id: string) {
  const { snapshot, selectLive, setQuery, notify } = useStore.getState()
  const current = snapshot?.markers?.find((m) => m.id === id)
  if (!current) return notify(t('This marker is no longer available'), 'error')
  setQuery('')
  selectLive(id)
  flyToPin(current)
}

/** At least this zoom, or the one a building's floor plan is shown whole at when `at` is in one. */
function zoomFor(at: Vec3, least: number): number {
  const map = useStore.getState().map
  const area = map ? areaAt(map.areas, map.projection, at) : undefined
  const whole = area?.parent ? areaZoomHandle.current?.(area) : undefined
  return Math.max(least, whole ?? least)
}

/**
 * The map's zoom, to keep going to `at`. Not a floor plan's on the way out of it: that's far
 * closer than the land is drawn, so it's as close as walking out of the building goes.
 */
function keptZoom(map: MlMap, at: Vec3): number {
  const zoom = map.getZoom()
  const game = useStore.getState().map
  if (!game) return zoom
  const p = game.projection
  const shown = areaAt(game.areas, p, toWorld(p, map.getCenter()))
  const there = areaAt(game.areas, p, at)
  if (!shown?.parent || shown === there || there?.parent) return zoom
  const region = there && areaZoomHandle.current?.(there)
  return region === undefined ? zoom : Math.min(zoom, region + OUTSIDE_STEPS)
}

export function flyToPin(pin: Pick<Pin, 'position'>) {
  if (view3dHandle.current?.show(pin.position)) return
  const map = mapHandle.current
  if (!map) return
  // The land in 3D has no floor plans: a pin inside a building is at its door there.
  const at = (map.getTerrain() && doorOnLand(pin.position)) || pin.position
  const ll = toLngLat(projection(), at)
  map.flyTo({ center: [ll.lng, ll.lat], zoom: zoomFor(at, Math.max(keptZoom(map, at), mapZoom(projection(), LABEL_ZOOM))), speed: 2 })
}

export function centerOnPlayer() {
  const local = useStore.getState().snapshot?.local
  if (local && view3dHandle.current?.show(local.position)) return
  const map = mapHandle.current
  if (!map || !local) return
  const ll = toLngLat(projection(), local.position)
  map.flyTo({ center: [ll.lng, ll.lat], zoom: zoomFor(local.position, Math.max(keptZoom(map, local.position), 4)), speed: 2 })
}

export function findPin(id: string): Pin | undefined {
  return pinById(selectAllPins(useStore.getState()), id)
}

/**
 * A point of the flat map in the world. The map has no heights: it's the pack's ground where
 * it has one, else the player's, so distances aren't measured from far under the ground.
 * Teleports still treat it as unknown (`snapToGround`).
 */
export function worldAt(ll: LngLat): Vec3 {
  const { game, snapshot } = useStore.getState()
  const p = projection()
  const pos = toWorld(p, ll, 0)
  const local = snapshot?.local?.position
  pos[p.up] = (game ? packGroundAt(game.id, pos[p.east], pos[p.north]) : null) ?? (local ? local[p.up] : 0)
  return pos
}

/** A new custom pin at a map point, or at an exact spot when the view knows its height. */
export function newCustomPinAt(ll: LngLat, world?: Vec3): Pin {
  const pos = world ?? worldAt(ll)
  return {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    category: 'custom',
    name: t('New pin'),
    position: pos,
    layer: useStore.getState().viewLayerOverride ?? (useStore.getState().snapshot?.local?.layer === 'caves' ? 'caves' : 'surface'),
    custom: true,
    snapToGround: !world,
  }
}

/** Drops a pin where the player stands (the quick-mark key). */
export function quickMark(): Pin | null {
  const pin = customPinAtPlayer()
  if (!pin) return null
  const { user, upsertCustomPin } = useStore.getState()
  const marked = { ...pin, name: t('Mark {{number}}', { number: user.customPins.length + 1 }) }
  upsertCustomPin(marked)
  return marked
}

/** The pin dropped where the player died, replacing the last one. */
export function markDeath(at: LocalPlayer) {
  const { upsertCustomPin } = useStore.getState()
  upsertCustomPin({
    id: DEATH_PIN,
    category: 'custom',
    name: t('Where you died'),
    position: { ...at.position },
    layer: at.layer === 'caves' ? 'caves' : 'surface',
    color: '#eb5757',
    icon: 'builtin:skull',
    custom: true,
  })
}

/** How far the bag has to move to count: it settles a little after landing. */
const BAG_MOVE_UNITS = 1

/** Whether the bag is somewhere new. */
export function bagMoved(before: Vec3 | undefined, now: Vec3): boolean {
  return !before || Math.hypot(now.x - before.x, now.y - before.y, now.z - before.z) > BAG_MOVE_UNITS
}

/** Moves the death pin to the player's bag, which the game drops somewhere of its own. */
export function markBag(at: Vec3, layer: WorldLayer = 'surface') {
  useStore.getState().upsertCustomPin({
    id: DEATH_PIN,
    category: 'custom',
    name: t(useStore.getState().game?.bagName ?? 'Your bag'),
    position: { ...at },
    layer: layer === 'caves' ? 'caves' : 'surface',
    color: '#eb5757',
    icon: 'builtin:backpack',
    custom: true,
  })
}

/** Removes the death pin, once there's nothing to go back for. */
export function clearDeathPin() {
  useStore.getState().deleteCustomPin(DEATH_PIN)
}

/** Tracks the nearest thing not found yet among the categories on the map. */
export function trackNearestUnfound(hidden?: (pin: Pin) => boolean): Pin | null {
  const s = useStore.getState()
  const local = s.snapshot?.local
  if (!local || !s.game || !s.map) return null
  const shown = s.game.categories.filter((c) => isCategoryVisible(c, s.user))
  const collectible = shown.filter((c) => c.autoFound)
  const categories = new Map(s.game.categories.map((c) => [c.id, c]))
  const pins = s.gamePins.filter(pinFilter(categories, s.user))
  const pin = nearestUnfound(pins, collectible.length ? collectible : shown, s.user.found, local, s.map.projection, hidden)
  if (pin) s.setTracked({ kind: 'pin', id: pin.id })
  return pin
}

export function customPinAtPlayer(): Pin | null {
  const local = useStore.getState().snapshot?.local
  if (!local) return null
  return {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    category: 'custom',
    name: t('New pin'),
    position: { ...local.position },
    layer: local.layer === 'caves' ? 'caves' : 'surface',
    custom: true,
  }
}
