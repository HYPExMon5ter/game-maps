// The full map's underground 3D view (see `cave3d.ts`): fed from the same store as the 2D
// map, and opening the same menus. Shown over the 2D map while 3D is on underground.

import { useEffect, useMemo, useRef, useState } from 'react'
import { pinRanks, shownPins } from '../lib/filters'
import { useLanguage } from '../i18n'
import { pinName } from '../i18n/pins'
import { useSettings } from '../settings/store'
import { EMPTY_USER_DATA, selectAllPins, useStore } from '../state/store'
import { usePinFog } from '../state/fog'
import { areaAt, areaContains, loadFloors, loadMesh, undergroundAreas, type Floors, type FloorsInfo, type Map3D, type MeshInfo } from '../lib/map3d'
import { wholeMapTile } from '../lib/terrain'
import { bearingOf, toLngLat, toWorld } from '../lib/projection'
import { movers, findMover } from '../lib/movers'
import { resolveTracked } from '../lib/tracking'
import { trackPath } from '../lib/route'
import { logUiError } from '../lib/errors'
import { IS_MAP_WINDOW } from '../lib/view'
import type { GameDefinition, Pin } from '../lib/game'
import { clipAbove, clipHeight, followsFloor, isUnderground, playerPlace, useView3D } from '../state/view3d'
import { TOUCH_SLOP } from '../lib/longPress'
import { isTouch, tapPoints } from '../lib/touch'
import { useUiScale } from '../lib/uiScale'
import { badgeKey, getBadgeImage } from './badges'
import { flyHandle, mapHandle, view3dHandle, type View3DHandle } from './handle'
import { FlyControls, lookWithMouse } from './fly'
import type { Insets } from '../lib/layout'
import { chooseTarget } from './hit'
import { ModelsRenderer } from './models3d'
import { useModelsRest } from './modelsRest'
import { waterOf } from './water3d'
import type { Cave3D, PinMarker } from './cave3d'
import type { Vec3 } from '../lib/protocol'

/** Camera distance when looking at the player (meters). */
const PLAYER_VIEW_DISTANCE = 90
/** Camera tilt when looking at the player (radians from straight down). */
const PLAYER_VIEW_TILT = 0.8
/** Furthest the camera stays when bringing a spot into view (meters). */
const SHOW_DISTANCE = 120
/** Models loaded at once, after the first. */
const PARALLEL_LOADS = 4
/** Copies of models smaller than this on screen (pixels) are left out. There's no picture of
 * the ground here to stand in for them: the floors and walls of a tunnel would come apart. */
const SMALLEST_MODEL = 3
/** How far outside of an area its pins may be (world units). */
const PIN_MARGIN = 10
/** In a building, how far under the floor in view pins still show (metres): what's on it,
 * standing on a stair, but not the floor below, whose pins would show through this one. */
const PINS_UNDER_FLOOR = 1
/** Pointer travel that turns a click into a drag (CSS pixels). */
const CLICK_SLOP = 4

/** Looks at the player from as far as the place they're in was framed from, if that's nearer. */
function lookAtPlayer(cave: Cave3D, position: Vec3) {
  cave.lookAt(cave.toScene(position), Math.min(PLAYER_VIEW_DISTANCE, cave.distance), PLAYER_VIEW_TILT)
}

/** The underground pins, of which the 3D view shows those the filters let through: those inside
 * a cave or bunker. Thousands of pins in hundreds of rooms, so only worked out when they change. */
function cavePins(game: GameDefinition, data: Map3D, pins: Pin[]): Pin[] {
  const entrances = new Set(game.categories.filter((c) => c.entrance).map((c) => c.id))
  const areas = undergroundAreas(data)
  // On a map without a layer of caves, where a pin is says it all.
  const below = (pin: Pin) => !!data.underground || pin.layer === 'caves' || entrances.has(pin.category)
  return pins.filter((pin) => below(pin) && areas.some((a) => areaContains(a, pin.position, PIN_MARGIN)))
}

export function Cave3DView({ data, fitPadding }: { data: Map3D; fitPadding: Insets }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const [cave, setCave] = useState<Cave3D | null>(null)
  const active = useStore((s) => IS_MAP_WINDOW || s.mode === 'open')
  const game = useStore((s) => s.game)
  const gameMap = useStore((s) => s.map)
  const uiScale = useUiScale()
  const revision = useLanguage()
  const pinSize = useSettings((s) => s.ui.pinSize)
  const focusSize = useSettings((s) => s.ui.focusSize)
  const declutter = useSettings((s) => s.ui.declutter)
  /** Ends flying, as the camera is put somewhere. */
  const placed = useRef<(() => void) | null>(null)

  // Nothing is made until the map is looked at: walking into a cave with the map closed
  // would otherwise load every model and hold a graphics context beside the game's.
  const [started, setStarted] = useState(active)
  if (active && !started) setStarted(true)

  // The scene, with three.js loaded only now.
  useEffect(() => {
    const el = containerRef.current
    if (!el || !gameMap || !started) return
    let disposed = false
    let scene: Cave3D | null = null
    let ro: ResizeObserver | null = null
    void import('./cave3d').then(({ Cave3D }) => {
      if (disposed) return
      scene = new Cave3D(el, gameMap.projection)
      ro = new ResizeObserver(() => scene?.resize(el.clientWidth, el.clientHeight))
      ro.observe(el)
      scene.resize(el.clientWidth, el.clientHeight)
      setCave(scene)
    }, (e) => logUiError(`3D view: ${String(e)}`))
    return () => {
      disposed = true
      ro?.disconnect()
      scene?.dispose()
      setCave(null)
    }
  }, [gameMap, started])

  // The cave controls occupy the bottom edge, in addition to the map panels.
  useEffect(() => {
    cave?.setInsets({ ...fitPadding, bottom: fitPadding.bottom + 54 * uiScale })
  }, [cave, fitPadding, uiScale])

  // Models: the one to look at first, then the rest.
  useEffect(() => {
    if (!cave || !game || !gameMap) return
    const abort = new AbortController()
    const { snapshot } = useStore.getState()
    const local = snapshot?.local
    const underground = isUnderground(data, local)
    const areas = undergroundAreas(data)
    const center = mapHandle.current?.getCenter()
    // Where the player is underground, else under the middle of the 2D map.
    const first = underground && local
      ? areaAt(areas, local.position, gameMap.projection)
      : center
        ? areaAt(areas, toWorld(gameMap.projection, center), gameMap.projection, false)
        : areas[0]
    if (first) {
      cave.frame(first)
      if (underground && local) lookAtPlayer(cave, local.position)
      useView3D.getState().setCurrent(first.id)
    }
    // Models all the places share; a place's own are loaded while it's in view (below).
    if (data.underground?.objects) {
      const { objects, water } = data.underground
      cave.setModels(new ModelsRenderer(game.id, objects, waterOf(game.id, water, undefined, gameMap.projection), gameMap.projection, SMALLEST_MODEL))
    }
    const order = [...data.meshes].sort((a, b) => Number(b.id === first?.id) - Number(a.id === first?.id))
    const load = async (queue: Iterator<MeshInfo>) => {
      for (let next = queue.next(); !next.done; next = queue.next()) {
        const info = next.value
        if (cave.hasMesh(info.id)) continue
        try {
          const [mesh, water] = await Promise.all([
            loadMesh(game.id, info.file, abort.signal),
            // A cave is worth showing without its water.
            info.water
              ? loadMesh(game.id, info.water, abort.signal).catch((e: unknown) => {
                  if (!abort.signal.aborted) logUiError(`3D view: ${String(e)}`)
                  return null
                })
              : null,
          ])
          if (abort.signal.aborted) return
          cave.addMesh(info, mesh)
          if (water) cave.addWater(info.id, water)
        } catch (e) {
          if (!abort.signal.aborted) logUiError(`3D view: ${String(e)}`)
        }
        if (abort.signal.aborted) return
      }
    }
    void (async () => {
      await load(order.slice(0, 1).values())
      if (abort.signal.aborted) return
      const queue = order.slice(1).values()
      for (let i = 0; i < PARALLEL_LOADS; i++) void load(queue)
    })()
    // Places apart from the land have no ground over them.
    const terrain = data.underground?.apart ? undefined : (data.ground?.terrain ?? data.terrain)
    if (terrain) {
      void wholeMapTile(terrain, gameMap.projection).then((g) => {
        const p = gameMap.projection
        if (g && !abort.signal.aborted) cave.setGround(g.heights, g.size, p.minEast, p.maxEast, p.minNorth, p.maxNorth)
      }, () => {})
    }
    return () => abort.abort()
  }, [cave, game, gameMap, data])

  // The models of the place in view, where each place has its own: only that one is loaded.
  const current = useView3D((s) => s.current)
  const own = data.underground && !data.underground.objects ? undergroundAreas(data).find((a) => a.id === current)?.objects : undefined
  useEffect(() => {
    if (cave && game && gameMap && own) cave.setModels(new ModelsRenderer(game.id, own, [], gameMap.projection, SMALLEST_MODEL))
  }, [cave, game, gameMap, own])

  // And its floor, where that rises and falls: the cut follows it (see `followsFloor`).
  const floorsInfo = data.underground ? undergroundAreas(data).find((a) => a.id === current)?.floors : undefined
  const [loadedFloors, setLoadedFloors] = useState<{ info: FloorsInfo; floors: Floors } | null>(null)
  useEffect(() => {
    if (!game || !floorsInfo) return
    const abort = new AbortController()
    loadFloors(game.id, floorsInfo, abort.signal).then(
      (floors) => setLoadedFloors({ info: floorsInfo, floors }),
      (e: unknown) => {
        if (!abort.signal.aborted) logUiError(`3D view: ${String(e)}`)
      },
    )
    return () => abort.abort()
  }, [game, floorsInfo])
  const floors = loadedFloors && loadedFloors.info === floorsInfo ? loadedFloors.floors : null

  // Walking into another place brings it into view, as walking into the first one did.
  useEffect(() => {
    if (!cave) return
    let at = playerPlace(data, useStore.getState().snapshot?.local)
    return useStore.subscribe((s) => {
      const local = s.snapshot?.local
      const now = playerPlace(data, local)
      if (now === at) return
      at = now
      const area = now !== null && undergroundAreas(data).find((a) => a.id === now)
      if (!area || !local) return
      cave.frame(area)
      lookAtPlayer(cave, local.position)
      useView3D.getState().setCurrent(area.id)
    })
  }, [cave, data])

  useModelsRest(cave, active)

  // A cave picked from the list, since this view is here.
  const focus = useView3D((s) => s.focus)
  const [before] = useState(focus)
  useEffect(() => {
    const area = focus !== before && undergroundAreas(data).find((a) => a.id === focus?.id)
    if (cave && area) {
      cave.frame(area)
      useView3D.getState().setCurrent(area.id)
    }
  }, [cave, focus, before, data])

  // A camera angle picked in the controls.
  const tilt = useView3D((s) => s.tilt)
  useEffect(() => {
    if (cave && tilt) cave.setTilt(tilt.view)
  }, [cave, tilt])

  // Flying, while the view is looked at.
  useEffect(() => {
    if (!cave || !active) return
    const controls = new FlyControls(cave, cave.canvas)
    const mouse = lookWithMouse(cave.canvas, cave)
    flyHandle.current = controls
    placed.current = () => controls.stop()
    return () => {
      if (flyHandle.current === controls) flyHandle.current = null
      placed.current = null
      controls.dispose()
      mouse.dispose()
    }
  }, [cave, active])

  // Which cave is in view, for the controls. Places apart from each other are far apart on the
  // map, and only the one in view has its models: the camera stays around that one.
  const apart = !!data.underground?.apart
  const around = apart ? current : null
  useEffect(() => {
    if (!cave || !gameMap) return
    const areas = undergroundAreas(data)
    cave.setBounds(apart ? areas.filter((a) => a.id === around) : areas)
    cave.setHandlers({
      placed: () => placed.current?.(),
      moveEnd: () => useView3D.getState().setCurrent(areaAt(undergroundAreas(data), cave.toWorld(cave.target), gameMap.projection)?.id ?? null),
      interact: () => {
        const s = useStore.getState()
        if (s.followPlayer) s.setFollowPlayer(false)
        if (s.followId) s.setFollow(null)
      },
    })
  }, [cave, gameMap, data, apart, around])

  // Players, the route and following, with each snapshot.
  useEffect(() => {
    if (!cave || !gameMap || !active) return
    const p = gameMap.projection
    const apply = () => {
      const { snapshot, followPlayer, followId } = useStore.getState()
      const local = snapshot?.local
      cave.setLocal(local ? { position: local.position, heading: local.forward ? bearingOf(p, local.forward) : null } : null)
      cave.setPlayers(movers(snapshot).map((m) => ({ id: m.id, name: m.name, color: m.color, position: m.position })))
      const { tracked, route, game: g } = useStore.getState()
      const to = tracked ? resolveTracked(tracked, snapshot).position : undefined
      const path = local && to ? trackPath(local.position, to, route, g?.unitsPerMeter) : null
      cave.setRoute(path)
      cave.setTarget(to ?? null)
      const target = followId ? findMover(snapshot, followId)?.position : followPlayer ? local?.position : undefined
      if (target) cave.follow(cave.toScene(target))
    }
    apply()
    return useStore.subscribe((s, prev) => {
      if (s.snapshot !== prev.snapshot || s.tracked !== prev.tracked || s.route !== prev.route || s.followPlayer !== prev.followPlayer || s.followId !== prev.followId) apply()
    })
  }, [cave, gameMap, active])

  // The cut: the player's level, a height picked on the slider, or none.
  const clip = useView3D((s) => s.clip)
  const playerUp = useStore((s) => {
    const local = s.snapshot?.local
    if (!local || !s.map || !isUnderground(data, local)) return null
    // Whole meters: finer would redo this with every step.
    return Math.round(local.position[s.map.projection.up])
  })
  const unitsPerMeter = game?.unitsPerMeter ?? 1
  const above = clipAbove(data)
  const alongFloor = useStore((s) => {
    if (!floors || clip.mode !== 'auto' || !s.map) return false
    const local = s.snapshot?.local
    const inside = local && playerPlace(data, local) === current ? local.position : null
    return followsFloor(floors, inside, s.map.projection, above * unitsPerMeter)
  })
  useEffect(() => {
    if (!cave) return
    cave.setFloorCut(alongFloor && floors ? { floors, above: above * unitsPerMeter } : null)
    // Out of the player's way, or above where the camera looks while they aren't underground.
    if (alongFloor) cave.setClip(null)
    else {
      // Cut level, where places lie apart (buildings): the floor in view is `above` under the
      // cut, and pins on the floors under it go. Not in a cave following its floor: that
      // slopes, and what's further down a passage is still in view.
      const pinsUnder = apart && clip.mode !== 'off' ? (above + PINS_UNDER_FLOOR) * unitsPerMeter : null
      cave.setClip(clipHeight(clip, playerUp, unitsPerMeter, above), clip.mode === 'auto' ? above * unitsPerMeter : null, pinsUnder)
    }
  }, [cave, clip, playerUp, unitsPerMeter, above, alongFloor, floors, apart])

  const ground = useView3D((s) => s.ground)
  useEffect(() => cave?.setGroundVisible(ground), [cave, ground])

  // Pins, through the same filters as the 2D map.
  const gamePins = useStore((s) => s.gamePins)
  const customPins = useStore((s) => s.user.customPins)
  const foundIds = useStore((s) => s.user.found)
  const hiddenCategories = useStore((s) => s.user.hiddenCategories)
  const shownCategories = useStore((s) => s.user.shownCategories)
  const friendPins = useStore((s) => s.friendPins)
  const selected = useStore((s) => s.selectedPinId)
  const tracked = useStore((s) => s.tracked?.kind === 'pin' ? s.tracked.id : null)
  const showFound = useStore((s) => s.showFound)
  const hiddenByFog = usePinFog()
  const allPins = useMemo(() => selectAllPins({ gamePins, user: { ...EMPTY_USER_DATA, customPins }, friendPins }), [gamePins, customPins, friendPins])
  const underground = useMemo(() => game && cavePins(game, data, allPins), [game, data, allPins])
  // Where places sit apart, only the one in view has its models, so only it has its pins: a
  // neighbour's would hang in the dark beside it.
  const inView = useMemo(() => {
    if (!underground || !apart) return underground
    const area = undergroundAreas(data).find((a) => a.id === around)
    return area ? underground.filter((pin) => areaContains(area, pin.position, PIN_MARGIN)) : []
  }, [underground, apart, around, data])
  useEffect(() => {
    if (!cave || !game || !inView || !active) return
    let cancelled = false
    const categories = new Map(game.categories.map((c) => [c.id, c]))
    const found = new Set(foundIds)
    const shown = shownPins(inView, categories, { hiddenCategories, shownCategories }, found, { selected, tracked, showFound, hiddenByFog })
    const rank = pinRanks(game.categories)
    const markers: PinMarker[] = shown.map(({ pin, look }) => ({
      rank: rank(pin),
      scale: look.scale,
      color: look.color,
      id: pin.id,
      name: pinName(pin),
      position: pin.position,
      badge: badgeKey(look.color, look.icon, look.shape),
      found: found.has(pin.id),
      focused: pin.id === selected || pin.id === tracked,
    }))
    const needed = new Map(shown.map(({ look }) => [badgeKey(look.color, look.icon, look.shape), look]))
    void Promise.all(
      [...needed].map(([key, v]) => getBadgeImage(game.id, key, v.color, v.icon, v.shape).then((img) => cave.setBadge(key, img), () => {})),
    ).then(() => {
      if (!cancelled) cave.setPins(markers, pinSize, focusSize, declutter)
    })
    return () => {
      cancelled = true
    }
  }, [cave, game, inView, foundIds, hiddenCategories, shownCategories, selected, tracked, showFound, hiddenByFog, active, revision, pinSize, focusSize, declutter])

  // Clicks, the right-click menu and the hover tip (positioned directly via DOM ref so
  // hovering never triggers React re-renders and stays clamped inside the viewport).
  useEffect(() => {
    if (!cave || !gameMap) return
    const canvas = cave.canvas
    const hideTip = () => {
      const el = tipRef.current
      if (el) el.style.display = 'none'
    }
    const showTip = (x: number, y: number, text: string) => {
      const el = tipRef.current
      if (!el) return
      el.textContent = text
      el.style.display = 'block'
      const w = el.offsetWidth || 120
      const h = el.offsetHeight || 28
      const maxX = canvas.clientWidth - w / 2 - 8
      const minX = w / 2 + 8
      const cx = Math.min(Math.max(x, minX), Math.max(minX, maxX))
      const cy = y + 18 + h > canvas.clientHeight - 8 ? Math.max(8, y - h - 12) : y + 18
      el.style.transform = `translate3d(${Math.round(cx)}px, ${Math.round(cy)}px, 0) translateX(-50%)`
    }
    let down: { x: number; y: number; button: number } | null = null
    let moved = false
    let hover = 0
    /** Linux asks for the menu as the right button goes down, when it may still become a drag. */
    let menu: MouseEvent | null = null
    const onDown = (e: PointerEvent) => {
      menu = null
      // Two fingers move the view, they don't click.
      moved = !e.isPrimary
      if (e.isPrimary) down = { x: e.offsetX, y: e.offsetY, button: e.button }
    }
    const onCancel = () => {
      down = null
    }
    const onMove = (e: PointerEvent) => {
      if (down && Math.hypot(e.offsetX - down.x, e.offsetY - down.y) > (isTouch() ? TOUCH_SLOP : CLICK_SLOP)) moved = true
      if (down || e.pointerType === 'touch') return hideTip()
      hoverAt(e.offsetX, e.offsetY)
    }
    const hoverAt = (x: number, y: number) => {
      cancelAnimationFrame(hover)
      hover = requestAnimationFrame(() => {
        const name = cave.hoverName(x, y)
        canvas.style.cursor = name ? 'pointer' : ''
        if (name) showTip(x, y, name)
        else hideTip()
      })
    }
    /** The pin or player a click was meant for. */
    const markerAt = (x: number, y: number) => {
      for (const spot of tapPoints(x, y)) {
        const hit = cave.pick(...spot, true, false)
        if (hit) return hit
      }
    }
    const onUp = (e: PointerEvent) => {
      const click = down && down.button === 0 && e.button === 0 && !moved
      down = null
      if (menu) openMenu(menu)
      if (click) choose(e.offsetX, e.offsetY)
    }
    const choose = (x: number, y: number) => {
      const hit = markerAt(x, y)
      const s = useStore.getState()
      if (hit?.kind === 'pin' && hit.id) s.selectPin(hit.id)
      else if (hit?.kind === 'player' && hit.id) s.selectLive(hit.id)
      else {
        s.selectPin(null)
        s.selectLive(null)
      }
    }
    const onDouble = (e: MouseEvent) => {
      const hit = cave.pick(e.offsetX, e.offsetY, false)
      if (hit) cave.lookAt(cave.toScene(hit.position))
    }
    const onMenu = (e: MouseEvent) => {
      e.preventDefault()
      if (down?.button === 2) menu = e
      else openMenu(e)
    }
    const openMenu = (e: MouseEvent) => {
      menu = null
      if (!moved) openMenuAt(e.offsetX, e.offsetY)
    }
    /** As a right click on the map: the card of what's there, or where people were being sent. */
    const openMenuAt = (x: number, y: number) => {
      const hit = markerAt(x, y) ?? cave.pick(x, y, false)
      if (!hit) return
      if (hit.kind === 'pin' && hit.id) return chooseTarget({ kind: 'pin', id: hit.id }, true)
      if (hit.kind === 'player' && hit.id) return chooseTarget({ kind: 'live', id: hit.id }, true)
      const spot = { lngLat: toLngLat(gameMap.projection, hit.position), position: hit.position, layer: 'caves' as const, exact: true }
      chooseTarget({ kind: 'spot', spot }, true)
    }
    // Actions elsewhere (center on me, a pin picked in a list, zoom keys, the controller)
    // move this view.
    const handle: View3DHandle = {
      show: (position) => {
        // Places apart from the land each sit on their own, with only the one in view loaded:
        // a spot in another is shown by bringing that one into view, and a spot on the land
        // by the land view.
        if (data.underground?.apart) {
          const view = useView3D.getState()
          const place = undergroundAreas(data).find((a) => areaContains(a, position, PIN_MARGIN))
          if (!place) {
            const s = useStore.getState()
            if (s.followPlayer) s.setFollowPlayer(false)
            view.setPick({ underground: false, at: playerPlace(data, s.snapshot?.local) })
            return false
          }
          if (place.id !== view.current) {
            view.focusArea(place.id)
            return true
          }
        }
        const target = cave.toScene(position)
        // Close enough to see where it is, never further than now.
        const now = cave.distance
        cave.lookAt(target, Math.min(now, SHOW_DISTANCE))
        return true
      },
      zoom: (steps) => cave.zoomBy(steps),
      pan: (right, up) => cave.pan(right, up),
      canvas,
      hover: hoverAt,
      choose,
      openMenu: openMenuAt,
    }
    view3dHandle.current = handle
    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', onCancel)
    canvas.addEventListener('dblclick', onDouble)
    canvas.addEventListener('contextmenu', onMenu)
    canvas.addEventListener('pointerleave', hideTip)
    return () => {
      if (view3dHandle.current === handle) view3dHandle.current = null
      cancelAnimationFrame(hover)
      hideTip()
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onCancel)
      canvas.removeEventListener('dblclick', onDouble)
      canvas.removeEventListener('contextmenu', onMenu)
      canvas.removeEventListener('pointerleave', hideTip)
    }
  }, [cave, gameMap, data])

  // Back in view: draw what changed while hidden.
  useEffect(() => {
    if (active) cave?.requestRender()
  }, [cave, active])

  return (
    <div className="absolute inset-0">
      <div ref={containerRef} className="h-full w-full" />
      <div
        ref={tipRef}
        // Not `zoom`: it would scale where the tip is put as well.
        style={{ display: 'none', left: 0, top: 0, fontSize: 12 * uiScale }}
        className="glass pointer-events-none absolute z-10 rounded-lg px-[0.8em] py-[0.3em] font-medium whitespace-nowrap"
      />
    </div>
  )
}
