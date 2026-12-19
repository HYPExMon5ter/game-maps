import { lazy, memo, Suspense, useEffect, useState } from 'react'
import { companionAlerts } from './lib/companions'
import { pinsReached, ReachInputs } from './lib/autoFound'
import { resolveTracked } from './lib/tracking'
import { travelNotice } from './lib/teleport'
import { bagMoved, centerOnPlayer, clearDeathPin, findPin, markBag, markDeath, quickMark, refreshBackSteps, trackNearestUnfound } from './lib/actions'
import { apart } from './lib/areas'
import { caveAt, caveIndex, caveRoute } from './lib/caveNav'
import { foundSet } from './lib/lookup'
import { nearestEntrance, routeDestination } from './lib/route'
import type { LocalPlayer, Vec3 } from './lib/protocol'
import { dueTimers } from './lib/timers'
import { startAgentLogBuffer } from './lib/agentLogs'
import { backend, events } from './lib/backend'
import { logUiError } from './lib/errors'
import { loadGame } from './lib/game'
import { openSearch } from './lib/focusNav'
import { matchesHotkey } from './lib/keys'
import { steppedZoom } from './lib/zoom'
import { fitMapHandle, mapHandle, view3dHandle } from './map/handle'
import { reset3d } from './lib/map3d'
import { applyUpdate } from './lib/snapshot'
import { installedPack, useInstalledPack } from './state/backendState'
import { useView3D } from './state/view3d'
import { acceptLatestRequest, dismissLatestRequest, announce, useSync, useSyncMirror } from './lib/sync/sync'
import { startPersisting } from './state/persist'
import { useTrail } from './state/trail'
import { loadWorldView, useWorldTracking } from './state/useWorlds'
import { useGamePins, useGameWaypoint, useWorldExtras, useWorldMaps } from './state/worldMaps'
import { useFog } from './state/fog'
import { selectAllPins, selectCanTeleport, selectInShownWorld, selectViewLayer, useStore } from './state/store'
import { movePeople } from './lib/party/party'
import { selectPeople } from './lib/party/people'
import type { Hotkey } from './lib/protocol'
import { HUD_MARGIN, hudSize } from './lib/hudLayout'
import { unlisten } from './lib/unlisten'
import { useOverGame } from './lib/overGame'
import { gameSettings } from './settings/model'
import { mapHotkey, useGameHud, useSettings } from './settings/store'
import { pinName } from './i18n/pins'
import { errorText, selectGameTerms, t, useLanguage } from './i18n'
import { startSettings } from './settings/sync'
import { IS_MAP_WINDOW } from './lib/view'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { mapKey } from './ui/mapKeys'
import { anyAddonOn, toggleGuide, useGuide } from './addons/state'
import { useControllerInput } from './ui/useControllerInput'

/** A new map pack arrived while the full map was open. */
let reloadWhenClosed = false

/** `windowed`: the map window, which always shows the full map (see `lib/view`). */
function useBackendSync(windowed: boolean) {
  useEffect(() => {
    const { setStatus, setMode, setSnapshot, notify } = useStore.getState()
    // What the backend sends by itself counts for more than what was asked for: an answer
    // comes back a moment later, and by then the stream may have shown something newer
    // (or that the game has gone), which the answer would put the old world back over.
    let streamed = 0
    let asking = false
    const catchUp = async () => {
      if (asking) return
      asking = true
      const before = streamed
      try {
        const latest = await backend.lastSnapshot()
        if (streamed === before) setSnapshot(latest)
      } catch (e) {
        logUiError(`could not get the world: ${String(e)}`)
      } finally {
        asking = false
      }
    }
    let saidStatus = false
    let saidMode = false
    // Without the settings the map still works, on the defaults.
    const settings = startSettings()
    settings.catch((e: unknown) => logUiError(`could not load the settings: ${String(e)}`))
    const listeners: Promise<() => void>[] = [
      events.status((status) => {
        saidStatus = true
        setStatus(status)
      }),
      events.teleportBack(({ error, note }) => {
        void refreshBackSteps()
        // Pressed in the game, so the map's toasts wouldn't show. A game without an exact
        // teleport says where it went instead.
        const text = error ? t('Teleport back failed: {{error}}', { error: t(error) }) : note ? travelNotice(note, useSettings.getState().ui.units) : t('Teleported back')
        if (useStore.getState().mode === 'pinned') announce(text, error ? 'failed' : 'done')
        else if (useStore.getState().mode === 'open') notify(text, error ? 'error' : 'info')
      }),
      events.snapshot((s) => {
        streamed++
        setSnapshot(s.local || s.others.length ? s : null)
      }),
      events.snapshotUpdate((u) => {
        const { snapshot } = useStore.getState()
        if (snapshot) {
          streamed++
          setSnapshot(applyUpdate(snapshot, u))
        } else if (u.local) {
          // Nothing to add it to: the whole world, once, however many updates come meanwhile.
          void catchUp()
        }
      }),
      events.overlayMode(async (mode) => {
        if (windowed) return
        saidMode = true
        setMode(mode)
        if (mode !== 'open' && reloadWhenClosed) return window.location.reload()
        // Snapshots are only streamed while visible; catch up immediately.
        if (mode !== 'hidden') await catchUp()
        // It may have been closed again meanwhile.
        if (useStore.getState().mode !== 'open') return
        void refreshBackSteps()
        requestAnimationFrame(() => mapHandle.current?.resize())
      }),
      startAgentLogBuffer(),
      // New map data for the shown game: reload so tiles, icons and pins all switch
      // over, but not while the user is looking at the map.
      events.mapPackInstalled((gameId) => {
        const { game } = useStore.getState()
        // Generated worlds only download pictures, which useWorldArt applies in place.
        if (game?.id !== gameId || game.worldMaps || game.pendingPack) return
        if (useStore.getState().mode === 'open' && !windowed) reloadWhenClosed = true
        else window.location.reload()
      }),
      // The 3D data arrived (asked for, or updated): shown right away, no reload.
      events.mapExtraInstalled(({ game_id }) => {
        if (useStore.getState().game?.id !== game_id) return
        reset3d()
        useView3D.getState().reloadData()
      }),
    ]
    const stopPersist = startPersisting()
    let cancelled = false
    void (async () => {
      try {
        // Listening first: what's asked for below can't then be older than something missed.
        await Promise.all([...listeners, settings.catch(() => {})])
        if (cancelled) return
        const [status, mode] = await Promise.all([backend.status(), windowed ? Promise.resolve('open' as const) : backend.overlayMode()])
        if (cancelled) return
        if (!saidStatus) setStatus(status)
        if (!saidMode) setMode(mode)
        await catchUp()
      } catch (e) {
        if (!cancelled) logUiError(`startup sync failed: ${String(e)}`)
      }
    })()
    return () => {
      cancelled = true
      stopPersist()
      unlisten(settings, ...listeners)
    }
  }, [windowed])
}

/** How often the route to the tracked target is recomputed. */
const ROUTE_INTERVAL_MS = 1500
/** Each route is a blocking query on the game's main thread, so standing still skips it... */
const ROUTE_MOVED_METERS = 5
/** ...for this long at most: the world can change around a player who isn't moving. */
const ROUTE_MAX_AGE_MS = 15_000

/**
 * Keeps the walking route to the tracked target current while it's shown (map open,
 * or waypoint in the game). One navigation query in the game every 1.5 s.
 */
function useRoute() {
  const tracked = useStore((s) => s.tracked)
  const enabled = useSettings((s) => s.ui.showRoute)
  const waypoint = useSettings((s) => s.ui.hud.waypoint)
  const shown = useStore((s) => s.mode === 'open' || (s.mode === 'pinned' && waypoint))
  const canRoute = useStore((s) => s.status?.state === 'connected')
  useEffect(() => {
    const { setRoute } = useStore.getState()
    if (!tracked || !enabled || !shown || !canRoute) {
      setRoute(null)
      return
    }
    let cancelled = false
    // What the game was last asked, and whether it found no way: asking again from the same
    // spot gets the same answer, route or none.
    let asked: { from: Vec3; to: Vec3; at: number; none: boolean } | null = null
    const update = async () => {
      const s = useStore.getState()
      let target = resolveTracked(tracked, s.snapshot).position
      const local = s.snapshot?.local
      const game = s.game
      if (!target || !local || !game) return
      // In another region or building there's no walking route: the game only knows the one
      // the player is in.
      if (s.map && apart(s.map.areas, s.map.projection, local.position, target)) {
        asked = null
        setRoute(null)
        return
      }
      const moved =(a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) >= ROUTE_MOVED_METERS * game.unitsPerMeter
      if (asked && (s.route || asked.none) && Date.now() - asked.at < ROUTE_MAX_AGE_MS && !moved(asked.from, local.position) && !moved(asked.to, target)) return
      const asking = { from: local.position, to: target, at: Date.now(), none: false }
      asked = asking
      // An answer takes a moment. One for another world, or from before walking in or out
      // of a cave, isn't shown, and is asked for again.
      const stale = () => {
        if (cancelled) return true
        const now = useStore.getState()
        if (now.game === game && now.world.id === s.world.id && now.snapshot?.local?.layer === local.layer) return false
        asked = null
        return true
      }
      // Underground: route on the cave's floor grid (the game's pathfinding doesn't
      // cover caves), to the target if it's in this cave, else to the way out.
      if (local.layer === 'caves') {
        const cave = caveAt(await caveIndex(game.id), local.position)
        if (stale()) return
        if (cave) {
          const inCave = (p: Vec3) => caveAt([cave], p, 8) !== undefined
          const dest = inCave(target)
            ? target
            : nearestEntrance(local.position, selectAllPins(useStore.getState()), game.categories, (pin) => inCave(pin.position))?.position
          const route = dest ? await caveRoute(game.id, cave, local.position, dest, backend.checkRoute) : null
          if (stale()) return
          if (route) {
            setRoute(route)
            return
          }
        }
      }
      if (tracked.kind === 'pin') {
        const pin = findPin(tracked.id)
        if (pin) target = routeDestination(pin, local.layer === 'caves', selectAllPins(useStore.getState()), game.categories)
      }
      try {
        const route = await backend.findPath(target)
        if (!stale()) setRoute(route)
      } catch {
        asking.none = true // no navigation mesh here, or no way there
        if (!stale()) setRoute(null)
      }
    }
    // Rerouting around blocks can outlast the interval: skip ticks while one runs.
    let running = false
    const tick = async () => {
      if (running) return
      running = true
      try {
        await update()
      } catch (e) {
        logUiError(`could not find a route: ${String(e)}`)
      } finally {
        running = false
      }
    }
    void tick()
    const id = setInterval(() => void tick(), ROUTE_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [tracked, enabled, shown, canRoute])
}

/** Marks collectibles found as the player passes them (see `lib/autoFound`). */
function useAutoFound() {
  useEffect(() => {
    const inputs = new ReachInputs()
    return useStore.subscribe((s, prev) => {
      const local = s.snapshot?.local
      if (s.snapshot === prev.snapshot || !local || !s.game || !s.map || !gameSettings(useSettings.getState().ui, s.game.id).autoFound) return
      // The game is in a world the map hasn't switched to yet: this isn't a find in this one.
      if (!selectInShownWorld(s)) return
      if (!inputs.changed(s.gamePins, s.game.categories, s.user.found, s.world.id, local, s.map.projection)) return
      const reached = pinsReached(s.gamePins, s.game.categories, foundSet(s.user.found), local, s.map.projection, s.game.unitsPerMeter)
      if (reached.length === 0) return
      s.markFound(reached.map((p) => p.id))
      if (s.mode !== 'hidden') s.notify(t('Found: {{names}}', { names: reached.map(pinName).join(', ') }))
    })
  }, [])
}

/** Says when a companion needs looking after. Nothing is said, or used up, with nothing on screen. */
function useCompanionAlerts() {
  useEffect(() => {
    const warned = new Set<string>()
    return useStore.subscribe((s, prev) => {
      const companions = s.snapshot?.companions
      if (!companions || companions === prev.snapshot?.companions || s.mode === 'hidden') return
      const alerts = companionAlerts(companions, warned)
      if (alerts.length > 0) s.notify(alerts.join(', '))
    })
  }, [])
}

/** Brings everyone who can be brought to the player. Whether there was anybody. */
function bringEveryone(): boolean {
  const s = useStore.getState()
  if (!useSettings.getState().ui.teleport || !selectCanTeleport(s)) return false
  const ids = selectPeople(s).filter((p) => p.kind === 'player' && p.way).map((p) => p.id)
  if (ids.length) movePeople(ids, null)
  return ids.length > 0
}

/** Keys for what the map does itself while the game has focus. */
function useActionKeys() {
  useEffect(() => {
    const keys = events.hotkeyAction((action) => {
      if (action === 'quick_mark') {
        const pin = quickMark()
        announce(pin ? t('Marked: {{name}}', { name: pinName(pin) }) : t('Nowhere to mark yet'), pin ? 'pin' : 'failed')
      } else if (action === 'nearest_unfound') {
        const pin = trackNearestUnfound()
        announce(pin ? t('Tracking the nearest: {{name}}', { name: pinName(pin) }) : t('Nothing left to find nearby'), pin ? 'tracking' : 'failed')
      } else if (action === 'accept_request' && !acceptLatestRequest()) {
        announce(t('No requests to accept'), 'failed')
      } else if (action === 'dismiss_request') dismissLatestRequest()
      else if (action === 'bring_everyone' && !bringEveryone()) announce(t('Nobody to bring'), 'failed')
    })
    return () => unlisten(keys)
  }, [])
}

/** Drops a pin where the player dies. */
function useDeathMarker() {
  useEffect(() => {
    // Where the player last was alive: the position while dying can be a cutscene's.
    let alive: LocalPlayer | null = null
    return useStore.subscribe((s, prev) => {
      const snapshot = s.snapshot
      if (snapshot === prev.snapshot || !snapshot) return
      if (s.game && gameSettings(useSettings.getState().ui, s.game.id).deathMarker) {
        const bag = snapshot.dropped_bag
        // Better than where the player fell: it's where their things actually are.
        if (bag && bagMoved(prev.snapshot?.dropped_bag, bag)) {
          markBag(bag, alive?.layer)
          if (prev.snapshot?.local) announce(t('Marked where your bag is'), 'bag')
        } else if (!bag && prev.snapshot?.dropped_bag && snapshot.local) {
          clearDeathPin()
          announce(t('Bag recovered'), 'bag')
        }
      }
      if (!snapshot.dying) {
        alive = snapshot.local ?? alive
        return
      }
      if (prev.snapshot?.dying || !alive || !s.game || !gameSettings(useSettings.getState().ui, s.game.id).deathMarker) return
      markDeath(alive)
      announce(t('Marked where you died'), 'death')
    })
  }, [])
}

/** How often pin timers are checked. */
const TIMER_CHECK_MS = 1000

/** Says when a pin's countdown is up. */
function usePinTimers() {
  useEffect(() => {
    const id = setInterval(() => {
      const s = useStore.getState()
      if (Object.keys(s.user.timers).length === 0) return
      const { due, running } = dueTimers(s.user.timers, Date.now())
      if (due.length === 0) return
      s.setPinTimers(running)
      for (const pinId of due) {
        const pin = findPin(pinId)
        announce(t("Time's up: {{name}}", { name: pin ? pinName(pin) : t('a pin') }), 'timer')
      }
    }, TIMER_CHECK_MS)
    return () => clearInterval(id)
  }, [])
}

/** How long to wait before trying a failed map load again. */
const MAP_RETRY_MS = 5000

/** Loads the detected game, else the one asked for, else the first so the map can be browsed offline. */
function useGameLoader() {
  const detected = useStore((s) => s.status?.game_id ?? null)
  const current = useStore((s) => s.game?.id ?? null)
  // On the first download the user is looking at a progress panel, so there is
  // no old map to keep until close. Catch installs that raced the initial load.
  const pending = useStore((s) => s.game?.pendingPack ? s.game.id : undefined)
  const arrived = useInstalledPack(pending)
  // Bumped to try again after a failed load.
  const [attempt, setAttempt] = useState(0)
  // undefined until the listener is active and we have caught up with launcher
  // clicks made while this webview was starting or reloading a downloaded pack.
  const [requested, setRequested] = useState<string | null>()
  useEffect(() => {
    let active = true
    const asked = events.showGame((id) => {
      // Even a click on the current game cancels an in-flight switch to another.
      if (active && !useStore.getState().status?.game_id) setRequested(id)
    })
    void asked.then(backend.requestedMap).catch((error: unknown) => {
      logUiError(`could not read the requested map: ${String(error)}`)
      return null
    }).then((id) => {
      if (active) setRequested((latest) => latest === undefined ? id : latest)
    })
    return () => {
      active = false
      unlisten(asked)
    }
  }, [])
  useEffect(() => {
    if (!detected && requested === undefined) return
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | undefined
    void (async () => {
      let id = detected ?? requested ?? current
      try {
        id ??= (await backend.listGames())[0]?.id
        if (!id || (id === current && !arrived) || cancelled) return
        const { game, pins } = await loadGame(id, !!installedPack(id))
        if (cancelled) return
        if (id === current) {
          // Keep the shown world, search, selections and edits made while waiting.
          useStore.setState((s) => s.game?.id === id && s.game.pendingPack
            ? { game, gamePins: pins, map: game.maps[0] ?? null }
            : s)
          return
        }
        const view = await loadWorldView(game)
        if (cancelled) return
        selectGameTerms(game.id)
        useStore.getState().setGame(game, view.pins ?? pins, view.user, view.world, view.index, view.session, !!view.pins)
        setRequested(null)
      } catch (e) {
        // Another map is on its way already.
        if (cancelled) return
        logUiError(`could not load map ${id}: ${String(e)}`)
        useStore.getState().notify(t('Could not load map: {{error}}', { error: errorText(e) }), 'error')
        retry = setTimeout(() => setAttempt((a) => a + 1), MAP_RETRY_MS)
      }
    })()
    return () => {
      cancelled = true
      clearTimeout(retry)
    }
  }, [detected, requested, current, arrived, attempt])

  // Don't let a search or click land in the previous game's session as the
  // launcher opens a different map. A pack arriving for this game keeps its UI.
  const wanted = detected ?? requested
  return current !== null && (!wanted || current === wanted)
}

function OpeningMap() {
  const error = useStore((s) => s.toast?.tone === 'error' ? s.toast.text : null)
  return (
    <div role="status" className="absolute inset-0 grid place-items-center bg-black/30">
      <span className="max-w-md rounded-xl bg-panel px-4 py-3 text-sm text-ink shadow-lg">{error ?? t('Loading map…')}</span>
    </div>
  )
}

/** Keeps the backend's HUD window geometry in line with what the HUD shows. */
function useHudSync() {
  const hud = useGameHud(useStore((s) => s.game?.id))
  const over = useOverGame()
  const minimap = hud.minimap && over.playing
  const tracking = useStore((s) => s.tracked !== null) && over.playing
  const enabled = minimap || tracking || over.waypoint || over.pings || over.danger || over.notice || over.friends
  useEffect(() => {
    const { width, height } = hudSize(minimap, tracking, hud)
    void backend.setPinConfig({
      enabled,
      anchor_x: hud.anchor.x,
      anchor_y: hud.anchor.y,
      width,
      height,
      margin: HUD_MARGIN,
      fullscreen: over.cover,
      over_game: over.following,
    })
  }, [hud, minimap, tracking, enabled, over.cover, over.following])
}

/** Notes that something was tracked. Every window's tracking reaches the overlay. */
function useTrackedCount() {
  const tracking = useStore((s) => s.tracked !== null)
  useEffect(() => {
    if (tracking) void backend.countFeature('tracked').catch(() => {})
  }, [tracking])
}

/** Steps of a zoom key binding (+1 in, -1 out), or 0 if `e` isn't one. */
function zoomKeySteps(e: KeyboardEvent): number {
  const keys = useSettings.getState().app?.zoom_keys
  if (!keys) return 0
  const matches = (slots: (Hotkey | null)[]) => slots.some((h) => h && matchesHotkey(e, h))
  return matches(keys.zoom_in) ? 1 : matches(keys.zoom_out) ? -1 : 0
}

/**
 * While the full map has focus: `/` and Ctrl+F go to the search, Esc dismisses open cards
 * and panels before closing the overlay, the zoom keys zoom it, and single-key shortcuts
 * (`C` center, `F` follow, `[` sidebar, `0` fit, `L` layer, `3` 2D/3D) control the map. The
 * keys about what's on it are in `ui/mapKeys`. With an add-on on, `J` opens the guide, and while
 * it's open only Esc and `J` do anything (its pages are read with the other keys).
 */
function useOverlayKeys(closes: boolean) {
  const mode = useStore((s) => s.mode)
  useEffect(() => {
    if (mode !== 'open') return
    const zoomBy = (steps: number, repeat: boolean) => {
      if (view3dHandle.current) {
        view3dHandle.current.zoom(steps)
        return true
      }
      const map = mapHandle.current
      if (!map) return false
      // Held keys repeat faster than an animation finishes; jump instead.
      map.easeTo({ zoom: steppedZoom(map.getZoom(), steps, map.getMinZoom(), map.getMaxZoom()), duration: repeat ? 0 : 120 })
      return true
    }
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (target.closest('dialog[open]')) return
      const typing = target.closest('input, textarea, select, [contenteditable]')
      // Esc in a field closes what the field sits in, or else leaves the field; it never closes the map.
      if (typing && e.key !== 'Escape') return
      if (e.key === '/' || (e.ctrlKey && e.key.toLowerCase() === 'f')) {
        e.preventDefault()
        openSearch((field) => field.focus())
        return
      }
      if (e.key === 'Escape') {
        const dismiss = new CustomEvent('gm:dismiss', { cancelable: true })
        window.dispatchEvent(dismiss)
        if (dismiss.defaultPrevented) {
          e.preventDefault()
          return
        }
        if (typing) {
          ;(typing as HTMLElement).blur()
          return
        }
        if (closes) {
          e.preventDefault()
          void backend.closeOverlay()
        }
        return
      }
      const hotkey = mapHotkey(useSettings.getState().app, useStore.getState().game)
      if (closes && hotkey && matchesHotkey(e, hotkey)) {
        e.preventDefault()
        void backend.closeOverlay()
        return
      }
      // The game doesn't see keys while the map has the focus.
      const bring = useSettings.getState().app?.action_keys.bring_everyone
      if (bring && matchesHotkey(e, bring)) {
        e.preventDefault()
        if (!bringEveryone()) useStore.getState().notify(t('Nobody to bring'))
        return
      }
      // `J` opens and closes the guide. While it's open, it has the other keys.
      if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'j' && anyAddonOn(useStore.getState().game?.id)) {
        e.preventDefault()
        toggleGuide()
        return
      }
      if (useGuide.getState().open) return
      const steps = zoomKeySteps(e)
      if (steps && zoomBy(steps, e.repeat)) {
        e.preventDefault()
        return
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return
      const key = e.key.toLowerCase()
      if (mapKey(key)) {
        e.preventDefault()
        return
      }
      if (key === '=' || key === '+') {
        if (zoomBy(1, e.repeat)) e.preventDefault()
      } else if (key === '-') {
        if (zoomBy(-1, e.repeat)) e.preventDefault()
      } else if (key === '0' && !view3dHandle.current) {
        e.preventDefault()
        fitMapHandle.current?.()
      } else if (key === '[') {
        e.preventDefault()
        window.dispatchEvent(new Event('gm:toggle-sidebar'))
      } else if (key === 'c') {
        if (useStore.getState().snapshot?.local) {
          e.preventDefault()
          centerOnPlayer()
        }
      } else if (key === 'f') {
        const s = useStore.getState()
        if (s.snapshot?.local) {
          e.preventDefault()
          s.setFollowPlayer(!s.followPlayer)
        }
      } else if (key === 'l') {
        const s = useStore.getState()
        if (s.map?.layers.includes('caves')) {
          e.preventDefault()
          const next = selectViewLayer(s) === 'caves' ? 'surface' : 'caves'
          s.setViewLayer(s.viewLayerOverride === next ? null : next)
        }
      } else if (key === '3') {
        const toggle = new CustomEvent('gm:toggle-3d', { cancelable: true })
        window.dispatchEvent(toggle)
        if (toggle.defaultPrevented) e.preventDefault()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode, closes])
}

export default function App() {
  useLanguage()
  // Around the windows' hooks too: without it, one error there ends the page for good,
  // and its listeners with it.
  return <ErrorBoundary>{IS_MAP_WINDOW ? <MapWindowApp /> : <OverlayApp />}</ErrorBoundary>
}

// Loaded once there's a map to show: the overlay starts with the computer and mostly sits hidden.
const loadFullMap = () => import('./ui/FullMap')
const loadHud = () => import('./ui/Hud')
const FullMap = lazy(() => loadFullMap().then((m) => ({ default: memo(m.FullMap) })))
const Hud = lazy(() => loadHud().then((m) => ({ default: memo(m.Hud) })))

/** The map window: the full map only. The overlay does the rest (recording, multiplayer, HUD). */
function MapWindowApp() {
  const hasGame = useGameLoader()
  return (
    <>
      <MapWindowBackground />
      {!hasGame && <OpeningMap />}
      {hasGame && (
        <ErrorBoundary>
          <Suspense fallback={null}>
            <div className="absolute inset-0">
              <FullMap />
            </div>
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  )
}

/** What the map window keeps up to date. Apart from what's shown, which it would redraw. */
function MapWindowBackground() {
  useBackendSync(true)
  useRoute()
  useWorldTracking(false)
  useFog(false)
  useWorldMaps(false)
  useSyncMirror()
  useTrail()
  useOverlayKeys(false)
  return null
}

/** Isolated so HUD danger/notice flips never re-render FullMap or MapView. */
function HudSync() {
  useHudSync()
  return null
}

/** How long with no game running and nothing on screen before the maps are let go of. */
const REST_MS = 60_000

/** Whether the overlay has sat unused, with no game to need it at once, for `REST_MS`. */
function useResting(): boolean {
  const unused = useStore((s) => s.mode === 'hidden' && s.status?.state === 'waiting_for_game')
  const [rested, setRested] = useState(false)
  useEffect(() => {
    if (!unused) return
    const id = setTimeout(() => setRested(true), REST_MS)
    return () => {
      clearTimeout(id)
      setRested(false)
    }
  }, [unused])
  return unused && rested
}

function OverlayApp() {
  const mode = useStore((s) => s.mode)
  const hasGame = useGameLoader()
  const running = useStore((s) => !!s.status?.game_id)
  // Ready before the map key is first pressed in the game.
  useEffect(() => {
    if (!running) return
    void Promise.all([loadFullMap(), loadHud()]).catch((e: unknown) => logUiError(`could not load the map: ${String(e)}`))
  }, [running])
  // Mount the full map on first open, then keep it (laid out but invisible) so
  // reopening is instant. It must never be display:none: MapLibre needs a real size.
  const [fullMapMounted, setFullMapMounted] = useState(false)
  if (mode === 'open' && !fullMapMounted) setFullMapMounted(true)
  // The same for the HUD: rebuilding the mini-map would land just as play resumes.
  const [hudMounted, setHudMounted] = useState(false)
  if (mode === 'pinned' && !hudMounted) setHudMounted(true)
  // Long after the game was closed, they only hold memory and graphics contexts.
  const resting = useResting()
  if (resting && fullMapMounted) setFullMapMounted(false)
  if (resting && hudMounted) setHudMounted(false)

  return (
    <>
      <OverlayBackground />
      <ErrorBoundary>
        <HudSync />
        {!hasGame && mode === 'open' && <OpeningMap />}
        {hasGame && fullMapMounted && (
          <div className={`absolute inset-0 ${mode === 'open' ? '' : 'invisible'}`} aria-hidden={mode !== 'open'}>
            <Suspense fallback={null}>
              <FullMap />
            </Suspense>
          </div>
        )}
        {hasGame && hudMounted && (
          <div className={`absolute inset-0 ${mode === 'pinned' ? '' : 'invisible'}`} aria-hidden={mode !== 'pinned'}>
            <Suspense fallback={null}>
              <Hud />
            </Suspense>
          </div>
        )}
      </ErrorBoundary>
    </>
  )
}

/** What the overlay does out of sight. Apart from what's shown, which it would redraw. */
function OverlayBackground() {
  useBackendSync(false)
  useAutoFound()
  useCompanionAlerts()
  useRoute()
  useSync()
  useActionKeys()
  useDeathMarker()
  usePinTimers()
  useTrail()
  useWorldTracking(true)
  useFog(true)
  useWorldMaps(true)
  useGamePins()
  useGameWaypoint()
  useWorldExtras()
  useTrackedCount()
  useOverlayKeys(true)
  useControllerInput()
  return null
}
