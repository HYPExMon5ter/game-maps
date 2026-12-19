// Generated worlds (`GameDefinition.worldMaps`): their maps are made from the running game
// (`src-tauri/src/worldmaps.rs`), and the game's map can carry the player's pins.

import { errorText } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { resourceSurvey } from '../lib/resourceSurvey'
import { pinById } from '../lib/lookup'
import { DEATH_PIN } from '../lib/actions'
import { backend, events, type WorldMapReady } from '../lib/backend'
import { forgetWorld3d } from '../lib/map3d'
import { logUiError } from '../lib/errors'
import { gamePinsOf } from '../lib/gamePins'
import { resolveTracked } from '../lib/tracking'
import { unlisten } from '../lib/unlisten'
import { mirrorWaypoint, type MirrorInput, type MirrorState } from '../lib/gameWaypoint'
import { useInstalledPack } from './backendState'
import { loadCreatureIcons, loadItemIcons, loadWorldIcons, loadWorldPins, worldMapBase, type Pin } from '../lib/game'
import { gameSettings } from '../settings/model'
import { useGameHud, useGameSetting, useSettings } from '../settings/store'
import { mergeGameExplored, useFogStore } from './fog'
import { selectInShownWorld, useStore } from './store'
import { keys } from './worlds'
import { discoveredPins, enteredDungeon, regrowthTimers } from '../lib/worldExtras'
import type { Vec3 } from '../lib/protocol'

/** One native survey slot follows the tracked harvest. Only the overlay sends
 * commands, even with a second map window. Skip menus and other saves. */
function useResourceSurvey() {
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'gameMap')
  const survey = useGameSetting(gameId, 'surveyTracked')
  const world = useStore((s) => (s.status?.state === 'connected' && s.status.capabilities?.resource_survey && s.snapshot?.local && !s.snapshot.dying && selectInShownWorld(s) && s.snapshot.world?.id === s.world.id ? s.world.id : null))
  const row = useStore((s) => (s.tracked?.kind === 'pin' && s.status?.capabilities?.resource_survey ? pinById(s.gamePins, s.tracked.id)?.resourceRow : undefined))
  const [select] = useState(() => resourceSurvey(backend.surveyResource, (e) => useStore.getState().notify(errorText(e), 'error')))
  useEffect(() => () => { void select(null, null) }, [select])
  useEffect(() => {
    void select(world, enabled && survey ? row ?? null : null)
  }, [select, world, row, enabled, survey])
}

/** The id prefix of the agent's live markers for the game's waypoints (Enshrouded). */
const GAME_WAYPOINT_MARKER = 'waypoint:'

/** A new world's map can arrive while the map is still switching to that world. */
const SWITCH_WAIT_MS = 500
const SWITCH_TRIES = 20

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(ready: () => boolean): Promise<boolean> {
  for (let i = 0; i < SWITCH_TRIES && !ready(); i++) await sleep(SWITCH_WAIT_MS)
  return ready()
}

/**
 * The pins are read from disk, and a read that took longer mustn't put its older pins over
 * newer ones: reads are numbered, and one shows its pins unless a later one has already.
 */
let pinsRead = 0
let pinsShown = 0
/** There are new tiles, whichever read gets to show it. */
let newTiles = false

function showPins(read: number, pins: Pin[]) {
  if (read < pinsShown) return
  pinsShown = read
  useStore.getState().setWorldMap(pins, newTiles)
  newTiles = false
}

async function showWorldMap({ game_id: gameId, world_id: worldId, tiles, explored }: WorldMapReady, record: boolean) {
  if (tiles) forgetWorld3d(gameId, worldId)
  const shown = () => {
    const s = useStore.getState()
    return s.game?.id === gameId && s.world.id === worldId
  }
  if (!(await waitFor(shown))) return
  const read = ++pinsRead
  newTiles ||= tiles
  const pins = await loadWorldPins(gameId, worldId, gameSettings(useSettings.getState().ui, gameId).showSilver)
  if (pins && shown()) showPins(read, pins)
  if (!record || !explored) return
  // What the player explored before Game Maps, or without it running.
  const key = keys.fog(gameId, worldId)
  if (!(await waitFor(() => useFogStore.getState().key === key && !!useFogStore.getState().fog))) return
  const res = await fetch(`${worldMapBase(gameId, worldId)}/explored.bin`)
  if (!res.ok) return
  const bits = new Uint8Array(await res.arrayBuffer())
  // The map may have moved on to another world while this was read.
  if (useFogStore.getState().key === key) mergeGameExplored(bits)
}

/** Shows a world's map when it's ready. Only the overlay (`record`) saves what's explored. */
export function useWorldMaps(record: boolean) {
  usePackArt()
  useHiddenPins()
  useEffect(() => {
    const ready = events.worldMapReady((map) => {
      showWorldMap(map, record).catch((e: unknown) => logUiError(`could not show the world's map: ${String(e)}`))
    })
    return () => unlisten(ready)
  }, [record])
}

/** The map pack's pictures of creatures and items and, for generated worlds, of discoveries. A
 * download can finish before, during or after a world switch. Replace only the symbols,
 * without restarting the map or disturbing its current selection. */
function usePackArt() {
  const gameId = useStore((s) => s.game?.id)
  const worldMaps = useStore((s) => !!s.game?.worldMaps)
  const installed = useInstalledPack(gameId)
  useEffect(() => {
    if (!gameId || !installed) return
    let current = true
    const show = async () => {
      const [creatures, items, discoveries] = await Promise.all([loadCreatureIcons(gameId), loadItemIcons(gameId), worldMaps ? loadWorldIcons(gameId) : null])
      if (!current) return
      useStore.getState().setCreatureIcons(gameId, creatures)
      useStore.getState().setItemIcons(gameId, items)
      if (discoveries) useStore.getState().setWorldIcons(gameId, discoveries)
    }
    show().catch((e: unknown) => logUiError(`could not read the map's pictures: ${String(e)}`))
    return () => { current = false }
  }, [gameId, worldMaps, installed])
}

/** Shows or hides silver not found with a wishbone as the option changes. */
function useHiddenPins() {
  const worldMaps = useStore((s) => !!s.game?.worldMaps)
  const gameId = useStore((s) => s.game?.id)
  const worldId = useStore((s) => s.world.id)
  const showSilver = useGameSetting(gameId, 'showSilver')
  // A world arrives with its pins already (see `loadWorldView`), so they're only read
  // again for the option. `atWorld` is what the option was when the world before this one
  // arrived: if it has changed since, this world's pins may have been read with the old
  // one, while it was still on its way.
  const last = useRef({ gameId, worldId, showSilver, atWorld: showSilver })
  useEffect(() => {
    const before = last.current
    const sameGame = before.gameId === gameId
    const arrived = !sameGame || before.worldId !== worldId
    last.current = { gameId, worldId, showSilver, atWorld: arrived ? showSilver : before.atWorld }
    const stale = arrived ? sameGame && before.atWorld !== showSilver : before.showSilver !== showSilver
    if (!worldMaps || !gameId || !stale) return
    let current = true
    const read = ++pinsRead
    loadWorldPins(gameId, worldId, showSilver)
      .then((pins) => {
        if (pins && current) showPins(read, pins)
      })
      .catch((e: unknown) => logUiError(`could not load the world's pins: ${String(e)}`))
    return () => {
      current = false
    }
  }, [worldMaps, gameId, worldId, showSilver])
}

/** Starts a pin's timer when what's on it was picked and is growing back. */
function useRegrowthTimers() {
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'resourceTimers')
  const pins = useStore((s) => s.gamePins)
  useEffect(() => {
    if (!enabled) return
    const { user, setPinTimers } = useStore.getState()
    const started = regrowthTimers(pins, user.timers, Date.now())
    if (started) setPinTimers(started)
  }, [enabled, pins])
}

/** Tells the agent the options it acts on. */
function useGameOptions() {
  const gameId = useStore((s) => s.game?.id)
  const connected = useStore((s) => s.status?.state === 'connected')
  const teleportRestricted = useGameSetting(gameId, 'teleportRestricted')
  const hideGameMinimap = useGameHud(gameId).minimap
  useEffect(() => {
    if (!connected) return
    backend.setGameOptions({ teleportRestricted, hideGameMinimap }).catch((e: unknown) => logUiError(`could not set the game's options: ${String(e)}`))
  }, [connected, teleportRestricted, hideGameMinimap])
}

/** Marks a dungeon found when the player goes inside it. */
function useClearedDungeons() {
  useEffect(() => {
    let surface: Vec3 | null = null
    return useStore.subscribe((s, prev) => {
      const snapshot = s.snapshot
      if (snapshot === prev.snapshot || !snapshot?.local || !s.game) return
      if (!snapshot.indoors) {
        surface = snapshot.local.position
        return
      }
      if (prev.snapshot?.indoors) return
      const categories = new Set(s.game.categories.filter((c) => c.visitInside).map((c) => c.id))
      const pin = enteredDungeon(s.gamePins.filter((p) => categories.has(p.category)), surface, snapshot.local.position)
      if (pin) s.markFound([pin.id])
    })
  }, [])
}

/** Whether two lists of places say the same: a whole snapshot brings the list anew, unchanged. */
function samePlaces(a: Vec3[], b: Vec3[]): boolean {
  return a === b || (a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y && p.z === b[i].z))
}

/**
 * Marks places found when the game discovers them: whenever the places, the pins or the
 * world change, so places reported before the game's pins loaded, or before the map had
 * switched to the game's world, aren't missed.
 */
function useDiscoveredPlaces() {
  useEffect(() => {
    let seen: { places: Vec3[]; pins: Pin[]; world: string } | null = null
    return useStore.subscribe((s) => {
      const visited = s.snapshot?.visited
      if (!visited?.length || !s.game) return
      // The game is in a world the map hasn't switched to yet: these aren't this one's places.
      if (!selectInShownWorld(s)) return
      if (seen && seen.pins === s.gamePins && seen.world === s.world.id && samePlaces(seen.places, visited)) {
        // The list as it is now: the next look at it is then by identity alone.
        seen.places = visited
        return
      }
      seen = { places: visited, pins: s.gamePins, world: s.world.id }
      const categories = new Set(s.game.categories.filter((c) => c.visitInside).map((c) => c.id))
      const known = new Set(s.user.found)
      const pins = discoveredPins(s.gamePins.filter((p) => categories.has(p.category)), visited).filter((p) => !known.has(p.id))
      if (pins.length) s.markFound(pins.map((p) => p.id))
    })
  }, [])
}

/** What only the overlay does, for what games report about the world. */
export function useWorldExtras() {
  useRegrowthTimers()
  useGameOptions()
  useClearedDungeons()
  useDiscoveredPlaces()
}

/**
 * Makes what the player tracks the game's own waypoint, in games that have one, while the
 * game's map setting is on: players without Game Maps see where they're headed. Sent when
 * the target moves; cleared when tracking stops or the setting goes off, if this set it, and
 * only in the world it was set in (see `mirrorWaypoint`). Tracking the game's own waypoint
 * leaves it as it is.
 */
export function useGameWaypoint() {
  useResourceSurvey()
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'gameMap')
  // The game's world, while it's the one shown and the player is in it.
  const world = useStore((s) => (s.status?.state === 'connected' && s.status.capabilities?.game_waypoint && s.snapshot?.local && !s.snapshot.dying && selectInShownWorld(s) && s.snapshot.world?.id === s.world.id ? s.snapshot.world.id : null))
  const tracked = useStore((s) => s.tracked)
  // Rounded to the metre, so a moving target doesn't re-render every snapshot.
  const target = useStore((s) => {
    const p = s.tracked ? resolveTracked(s.tracked, s.snapshot).position : undefined
    return p ? `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}` : null
  })
  const state = useRef<MirrorState>({ world: null, set: null })
  // One request at a time: a change while one is on its way is looked at when it's done,
  // with the state it left.
  const busy = useRef(false)
  const unmounted = useRef(false)
  const latest = useRef<Omit<MirrorInput, 'now'> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    const position = target === null ? undefined : (() => {
      const [x, y, z] = target.split(',').map(Number)
      return { x, y, z }
    })()
    const targetIsGameWaypoint = tracked?.kind === 'live' && tracked.id.startsWith(GAME_WAYPOINT_MARKER)
    const key = tracked ? (tracked.kind === 'point' ? `point:${tracked.name}` : `${tracked.kind}:${tracked.id}`) : undefined
    latest.current = { enabled, world, target: position, targetIsGameWaypoint, key }
    const step = () => {
      clearTimeout(timer.current)
      if (unmounted.current || busy.current || !latest.current) return
      const { action, next, wait } = mirrorWaypoint(state.current, { ...latest.current, now: Date.now() })
      if (wait !== undefined) timer.current = setTimeout(step, wait)
      if (action === undefined) {
        state.current = next
        return
      }
      busy.current = true
      backend.setGameWaypoint(action).then(
        () => {
          state.current = next
          busy.current = false
          // What changed meanwhile; a failure waits for the next change instead.
          if (!unmounted.current) step()
        },
        (e: unknown) => {
          busy.current = false
          logUiError(`could not ${action ? 'set' : 'clear'} the game's waypoint: ${String(e)}`)
        },
      )
    }
    step()
  }, [enabled, world, target, tracked])
  useEffect(() => {
    unmounted.current = false
    return () => {
      unmounted.current = true
      clearTimeout(timer.current)
    }
  }, [])
}

/** Keeps the game's own map in line with the player's pins in the world they're in. */
export function useGamePins() {
  const gameId = useStore((s) => s.game?.id)
  const enabled = useGameSetting(gameId, 'gameMap')
  const inWorld = useStore((s) => s.status?.state === 'connected' && !!s.status.capabilities?.game_map && !!s.snapshot?.world && selectInShownWorld(s) && s.snapshot.world.id === s.world.id)
  const pins = useStore((s) => s.user.customPins)
  useEffect(() => {
    if (!enabled || !inWorld) return
    backend.setGamePins(gamePinsOf(pins, DEATH_PIN)).catch((e: unknown) => logUiError(`could not update the game's map: ${String(e)}`))
  }, [enabled, inWorld, pins])
}
