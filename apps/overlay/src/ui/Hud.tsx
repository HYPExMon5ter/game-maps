import { t } from '../i18n'
import { HUD_MARGIN, hudSize } from '../lib/hudLayout'
import { anchoredRect } from '../lib/layout'
import { useWindowSize } from '../lib/uiScale'
import { MapView } from '../map/MapView'
import { useStoreWhile } from '../state/live'
import { useStore } from '../state/store'
import { Compass } from './Compass'
import { SyncNotices } from './SyncRequests'
import { Waypoint } from './Waypoint'
import { ArrowUp } from 'lucide-react'
import { windRotation } from '../lib/environment'
import { useStatusLine } from './useStatusLine'
import { miniBearing } from '../lib/minimap'
import { DangerAlert, FriendMarkers, PingMarkers } from './OverGame'
import { useObscured, useOverGame } from '../lib/overGame'
import { useGameHud, useSettings } from '../settings/store'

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
  // Kept mounted under the open map; what follows the game can rest meanwhile.
  const pinned = useStore((s) => s.mode === 'pinned')
  // Nothing to show at a menu; what's drawn over the game (a friend's request) still is.
  const minimap = hud.minimap && over.playing
  const tracking = useStore((s) => s.tracked !== null) && over.playing
  const win = useWindowSize()
  const size = hudSize(minimap, tracking, hud)
  const covering = win.width > size.width + 2 * HUD_MARGIN || win.height > size.height + 2 * HUD_MARGIN
  // At a fixed size either way: while the window changes size, the panel never stretches.
  const panel = covering ? anchoredRect(hud.anchor, size, win, HUD_MARGIN) : { left: 0, top: 0, ...size }
  const obscured = useObscured(panel, pinned && covering && hud.autoHide)
  return (
    <div className="hud relative h-full w-full">
      {(minimap || tracking) && (
        <div className={`absolute transition-opacity duration-200 ${obscured ? 'opacity-0' : ''}`} style={panel}>
          <HudPanel tracking={tracking} active={pinned} />
        </div>
      )}
      {/* After the panel: what's drawn over the game stays on top of the mini-map. */}
      {covering && pinned && (
        <>
          {over.waypoint && <Waypoint />}
          {over.friends && <FriendMarkers />}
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
  return (
    <div className="absolute left-1.5 top-1.5 grid size-7 place-items-center rounded-full bg-black/55" title={t('Wind {{strength}}%', { strength })}>
      <ArrowUp className="size-4 text-white" style={{ transform: `rotate(${rotation}deg)`, opacity: 0.45 + strength / 180 }} strokeWidth={2.5} />
    </div>
  )
}

/** `active`: on screen. Under the open map it stays as it was, the mini-map included. */
function HudPanel({ tracking, active }: { tracking: boolean; active: boolean }) {
  const hud = useSettings((s) => s.ui.hud)
  const hasLocation = useStoreWhile(active, (s) => !!s.snapshot?.local)
  const environment = useStatusLine(active && hud.clock)

  return (
    <div className="flex h-full w-full flex-col gap-2" style={{ opacity: hud.opacity }}>
      {hud.minimap && (
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-[22px] shadow-xl ring-2 ring-white/20">
          <MapView variant="mini" />
          {!hasLocation && (
            <div className="absolute inset-0 grid place-items-center bg-black/45 text-[12px] text-ink-dim">{t('Waiting for location…')}</div>
          )}
          <WindArrow active={active} />
          {hud.clock && environment && (
            <div className="absolute inset-x-0 bottom-0 truncate bg-black/55 px-3.5 py-0.5 text-center text-[11px] touch:text-[13px] tv:text-[15px] font-medium tabular-nums text-white">{environment}</div>
          )}
        </div>
      )}
      {tracking && <Compass compact interactive={false} active={active} />}
    </div>
  )
}
