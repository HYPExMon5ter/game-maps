// User actions shared across components.

import { errorText, t } from '../i18n'
import { useSettings } from '../settings/store'
import { pinName } from '../i18n/pins'
import { mapHandle, view3dHandle } from '../map/handle'
import { isCategoryVisible, selectAllPins, selectCanTeleport, useStore } from '../state/store'
import { isPinVisible } from './filters'
import { backend } from './backend'
import { groundHeight, loadGround, packGroundAt } from './ground'
import { inShroud, loadShroud } from './shroud'
import { load3d } from './map3d'
import { terrainHeight } from './terrain'
import type { Pin } from './game'
import { LABEL_ZOOM } from '../map/style'
import { pinById } from './lookup'
import { findMover, liveDestination } from './movers'
import { travelNotice, travelWarning } from './teleport'
import { nearestUnfound } from './nearest'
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
  const before = useStore.getState()
  const { map, snapshot } = before
  const prompt = travelWarning(map, snapshot?.local?.position, at)
  if (!prompt) return performTeleport(fn, what, at, layer)
  const proceed = () => {
    const now = useStore.getState()
    if (now.map !== before.map || now.world.id !== before.world.id || now.status?.pid !== before.status?.pid) {
      now.notify(t('the map changed to another world'), 'error')
      return
    }
    void performTeleport(fn, what, at, layer)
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

export function teleportToPin(pin: Pin) {
  const snap = pin.snapToGround === true
  const { game } = useStore.getState()
  const up = projection().up
  const position = snap ? pin.position : { ...pin.position, [up]: pin.position[up] + PIN_CLEARANCE_METERS * (game?.unitsPerMeter ?? 1) }
  const own: TeleportTarget = { kind: 'position', position, snap_to_ground: snap, layer: pin.layer }
  // A pin with a height (an item, or a pin made where the player stood) goes there; one
  // without (a map marker, a spot picked on the map) goes on the pack's ground if it has one.
  const target = async () => (snap && pin.layer !== 'caves' ? ((await onPackGround(pin.position, pin.custom ? undefined : pin.position[up])) ?? own) : own)
  return runTeleport(async () => backend.teleport(await inSameWorld(target())), pinName(pin), pin.position, pin.layer)
}

export function teleportToMapPoint(ll: LngLat) {
  const pos = toWorld(projection(), ll, 0)
  const own: TeleportTarget = { kind: 'position', position: pos, snap_to_ground: true }
  return runTeleport(async () => backend.teleport((await inSameWorld(onPackGround(pos))) ?? own), t('map location'), pos, 'surface')
}

/** Teleports to an exact spot, height included (picked in the 3D view). */
export function teleportToWorld(position: Vec3, layer: WorldLayer) {
  const { game } = useStore.getState()
  const up = projection().up
  const lifted = { ...position, [up]: position[up] + PIN_CLEARANCE_METERS * (game?.unitsPerMeter ?? 1) }
  return runTeleport(() => backend.teleport({ kind: 'position', position: lifted, snap_to_ground: false, layer }), t('that spot'), position, layer)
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
    const terrain = s.game && s.map ? (await load3d(s.game.id, s.map.id))?.terrain : undefined
    const ground = layer === 'surface' && terrain && s.game ? await terrainHeight(s.game.id, terrain, p, position) : null
    position[p.up] = ground ?? (local ? local.position[p.up] : 0)
  }
  // A slow height lookup must not replace a newer choice or enter a different save.
  const current = useStore.getState()
  if (current.map !== s.map || current.world.id !== s.world.id || current.tracked !== s.tracked) return
  current.setTracked({ kind: 'point', name: 'Marked spot', position, layer })
}

/** Teleports next to a live entity (player, companion, golf cart, ...). */
export function teleportToLive(id: string, name: string) {
  return runTeleport(() => {
    const { snapshot, game, map } = useStore.getState()
    if (!game || !map) throw new Error('no map loaded')
    return backend.teleport(liveDestination(snapshot, id, game.id, map.projection.up, game.unitsPerMeter))
  }, name, findMover(useStore.getState().snapshot, id)?.position)
}

export function openGameMarker(id: string) {
  const { snapshot, selectLive, setQuery, notify } = useStore.getState()
  const current = snapshot?.markers?.find((m) => m.id === id)
  if (!current) return notify(t('This marker is no longer available'), 'error')
  setQuery('')
  selectLive(id)
  flyToPin(current)
}

export function flyToPin(pin: Pick<Pin, 'position'>) {
  if (view3dHandle.current) return view3dHandle.current.show(pin.position)
  const map = mapHandle.current
  if (!map) return
  const ll = toLngLat(projection(), pin.position)
  map.flyTo({ center: [ll.lng, ll.lat], zoom: Math.max(map.getZoom(), mapZoom(projection(), LABEL_ZOOM)), speed: 2 })
}

export function centerOnPlayer() {
  const local = useStore.getState().snapshot?.local
  if (view3dHandle.current && local) return view3dHandle.current.show(local.position)
  const map = mapHandle.current
  if (!map || !local) return
  const ll = toLngLat(projection(), local.position)
  map.flyTo({ center: [ll.lng, ll.lat], zoom: Math.max(map.getZoom(), 4), speed: 2 })
}

export function findPin(id: string): Pin | undefined {
  return pinById(selectAllPins(useStore.getState()), id)
}

/** A new custom pin at a map point, or at an exact spot when the view knows its height. */
export function newCustomPinAt(ll: LngLat, world?: Vec3): Pin {
  const s = useStore.getState()
  const p = projection()
  const pos = world ?? toWorld(p, ll, 0)
  if (!world) {
    // No height from the map: the pack's ground where it has one, else the player's, so the
    // compass and arrival don't measure from far under the ground. Teleports still treat
    // it as unknown (`snapToGround`).
    const local = s.snapshot?.local?.position
    pos[p.up] = (s.game ? packGroundAt(s.game.id, pos[p.east], pos[p.north]) : null) ?? (local ? local[p.up] : 0)
  }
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
  const pins = s.gamePins.filter((p) => isPinVisible(categories.get(p.category), p, s.user))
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
