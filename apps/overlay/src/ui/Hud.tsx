import { useMemo, type CSSProperties } from 'react'
import { ArrowUp } from 'lucide-react'
import { t } from '../i18n'
import { formatDistance } from '../lib/compass'
import { windRotation } from '../lib/environment'
import { HUD_GAP, HUD_MARGIN, hudRect, hudSize, plateOnTop } from '../lib/hudLayout'
import { anchoredRect } from '../lib/layout'
import { miniBearing, minimapSize, scaleBar } from '../lib/minimap'
import { useObscured, useOverGame } from '../lib/overGame'
import { screenSize } from '../lib/screen'
import { useHudScale, useWindowSize } from '../lib/uiScale'
import { useGameHud, useSettings } from '../settings/store'
import { useStoreWhile } from '../state/live'
import { useStore } from '../state/store'
import { Compass } from './Compass'
import { MiniMap } from './MiniMap'
import { DangerAlert, FriendMarkers, PingMarkers } from './OverGame'
import { SyncNotices } from './SyncRequests'
import { useStatusLine } from './useStatusLine'
import { Waypoint } from './Waypoint'

/**
 * Click-through HUD shown while playing: mini-map and/or tracking compass. While
 * something is drawn over the game (waypoint, pings, danger alert), the window covers
 * the game's screen and the HUD sits where it was placed.
 *
 * The tree is the same either way, so the mini-map isn't rebuilt (and doesn't flash)
 * when the window grows or shrinks; the layout follows the window's actual size, which
 * changes a moment after the decision to cover the screen.
 */
export function Hud() {
  const hud = useGameHud(useStore((s) => s.game?.id))
  const over = useOverGame()
  const scale = useHudScale()
  // Kept mounted under the open map; what follows the game can rest meanwhile.
  const pinned = useStore((s) => s.mode === 'pinned')
  // Nothing to show at a menu; what's drawn over the game (a friend's request) still is.
  const minimap = hud.minimap && over.playing
  const tracking = useStore((s) => s.tracked !== null) && over.playing
  const tracked = useStore((s) => (s.tracked?.kind === 'live' ? s.tracked.id : null))
  const win = useWindowSize()
  const size = hudSize(minimap, tracking, hud)
  const covering = win.width > size.width + 2 * HUD_MARGIN || win.height > size.height + 2 * HUD_MARGIN
  // At a fixed size either way: while the window changes size, the panel never stretches.
  const panel = covering ? hudRect(minimap, tracking, hud, win) : { left: 0, top: 0, ...size }
  const map = minimap && covering ? anchoredRect(hud.anchor, minimapSize(hud, screenSize()), win, HUD_MARGIN) : null
  const obscured = useObscured(map ?? panel, pinned && covering && hud.autoHide)
  const waypoint = covering && over.waypoint
  return (
    <div className="relative h-full w-full" style={{ '--marker-scale': scale } as CSSProperties}>
      {(minimap || tracking) && (
        <div className={`absolute transition-opacity duration-200 ${obscured ? 'opacity-0' : ''}`} style={panel}>
          <HudPanel minimap={minimap} tracking={tracking} marked={waypoint} active={pinned} />
        </div>
      )}
      {/* After the panel: what's drawn over the game stays on top of the mini-map. */}
      {covering && pinned && (
        <>
          {over.friends && <FriendMarkers avoid={minimap ? panel : null} tracked={waypoint ? tracked : null} />}
          {waypoint && <Waypoint />}
          {over.pings && <PingMarkers />}
          {over.danger && <DangerAlert />}
          <SyncNotices />
        </>
      )}
    </div>
  )
}

/** Which way the wind blows, turned with the map. Sailing is planned around this. */
function WindArrow({ active }: { active: boolean }) {
  const rotate = useSettings((s) => s.ui.hud.rotateWithPlayer)
  const map = useStore((s) => s.map)
  // Rounded: the player turning would otherwise redraw this with every snapshot.
  const rotation = useStoreWhile(active, (s) => {
    const wind = s.snapshot?.environment?.wind
    if (!wind) return null
    const forward = s.snapshot?.local?.forward
    const heading = map ? miniBearing(map, rotate, forward) : 0
    return Math.round(windRotation(wind.degrees, heading) / 3) * 3
  })
  const strength = useStoreWhile(active, (s) => s.snapshot?.environment?.wind?.strength ?? 0)
  if (rotation === null) return null
  return <ArrowUp role="img" aria-label={t('Wind {{strength}}%', { strength })} className="size-4 shrink-0" style={{ transform: `rotate(${rotation}deg)`, opacity: 0.45 + strength / 180 }} strokeWidth={2.5} />
}

/** The mini-map's scale: a bar as long on it as the length beside it. */
function Scale() {
  const hud = useGameHud(useStore((s) => s.game?.id))
  const units = useSettings((s) => s.ui.units)
  const unitsPerMeter = useStore((s) => s.game?.unitsPerMeter ?? 1)
  const { meters, pixels } = scaleBar(hud.zoom, unitsPerMeter, units)
  return (
    <span className="flex shrink-0 items-center gap-1 text-ink-dim">
      <i className="h-[4px] border-x-2 border-ink bg-ink/60" style={{ width: Math.round(pixels) }} aria-hidden="true" />
      {formatDistance(meters, units)}
    </span>
  )
}

/**
 * The mini-map with the plate. `active`: on screen. Under the open map it stays as it was, the
 * mini-map included. `marked`: what's tracked has its marker over the game, which names it.
 */
function HudPanel({ minimap, tracking, marked, active }: { minimap: boolean; tracking: boolean; marked: boolean; active: boolean }) {
  const hud = useGameHud(useStore((s) => s.game?.id))
  const { width, height } = minimapSize(hud, screenSize())
  const size = useMemo(() => ({ width, height }), [width, height])
  const environment = useStatusLine(active && hud.clock)
  const clock = minimap && hud.clock
  const onTop = plateOnTop(hud)
  return (
    <div className={`flex h-full w-full items-center ${onTop ? 'flex-col-reverse' : 'flex-col'}`} style={{ opacity: hud.opacity, gap: HUD_GAP }}>
      {minimap && <MiniMap size={size} shape={hud.shape} active={active} />}
      {(clock || tracking) && (
        <div className="glass grid max-w-full justify-items-center gap-0.5 rounded-popover px-3 py-1.5 text-small leading-tight">
          {clock && (
            <div className="flex min-h-5 max-w-full items-center gap-2.5 font-medium tabular-nums">
              <WindArrow active={active} />
              {environment && <span className="truncate">{environment}</span>}
              <Scale />
            </div>
          )}
          {tracking && <Compass hud named={!marked} active={active} />}
        </div>
      )}
    </div>
  )
}
