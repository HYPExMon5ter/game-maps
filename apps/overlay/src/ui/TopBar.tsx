import { t } from '../i18n'
import { Crosshair, Layers, LocateFixed, Move, PanelLeftClose, PanelLeftOpen, PictureInPicture2, Settings, Undo2, Users, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { centerOnPlayer, teleportBack } from '../lib/actions'
import { backend } from '../lib/backend'
import { formatDistance } from '../lib/compass'
import { useControllerFocus } from '../lib/focusNav'
import { LAYER_LABELS } from '../lib/game'
import { hotkeyLabel } from '../lib/keys'
import { findMover, movers, moversCount } from '../lib/movers'
import { groundDistance } from '../lib/projection'
import { bringEveryone, wayToBringAll } from '../lib/moving'
import { teleportPeers, useSyncStore } from '../lib/sync/sync'
import { CONNECTION_LABELS, connectionOf, peerOf } from '../lib/together'
import { useCanTeleport, useTeleportOffered } from '../lib/teleport'
import { selectViewLayer, useStore } from '../state/store'
import { use3DDownload, useMap3D, useView3D } from '../state/view3d'
import { Button, IconButton } from './controls'
import { useDismiss } from './useDismiss'
import { TrustSwitch } from './TrustSwitch'
import { useStatusLine } from './useStatusLine'
import { WorldMenu } from './WorldMenu'
import { LiveActions } from './LiveActions'
import { MoverIcon } from './MoverIcon'
import { IS_MAP_WINDOW } from '../lib/view'
import { mapHotkey, useSettings } from '../settings/store'

/** A connection problem in full, under the top bar: too long and too useful to cut off. */
export function LinkProblem() {
  const status = useStore((s) => s.status)
  const failed = status?.state === 'error'
  const message = failed ? (status.message ?? t('Connection error')) : status?.state === 'connected' ? status.message : null
  if (!message) return null
  return (
    <p className="glass mt-2 select-text rounded-xl px-3 py-1.5 text-[12.5px] leading-snug break-words">
      {t(message)}
      {failed && <span className="text-ink-dim"> {t('The map still works, and live data comes back by itself.')}</span>}
    </p>
  )
}

function StatusChip() {
  const status = useStore((s) => s.status)
  const hasLocation = useStore((s) => !!s.snapshot?.local)
  const game = useStore((s) => s.game)
  const environment = useStatusLine()
  let tone = 'bg-white/30'
  let text = t('Start the game to see your location')
  if (status?.state === 'ready') {
    text = t('Not connected. Click Connect in the Game Maps window')
  } else if (status?.state === 'connecting') {
    tone = 'bg-amber-300 animate-pulse'
    text = t('Connecting to game…')
  } else if (status?.state === 'error') {
    tone = 'bg-danger'
    text = t('Live data lost')
  } else if (status?.state === 'connected') {
    tone = hasLocation ? 'bg-live' : 'bg-amber-300'
    text = status.message ? t('Connected, with a problem') : hasLocation ? t('Live') : t('Load into a world to see your location')
  }
  return (
    <div className="flex min-w-0 items-center gap-2 px-1" title={text}>
      <span className={`size-2 shrink-0 rounded-full ${tone}`} />
      {/* Where the buttons are larger, they leave less room for what there is to read. */}
      <span className="font-display min-w-0 truncate text-[14px] font-semibold touch:@max-[940px]:hidden">{game?.name ?? 'Game Maps'}</span>
      <WorldMenu />
      <span className="hidden min-w-0 truncate text-[12px] text-ink-faint @[760px]:inline large:hidden large:@[1240px]:inline">{text}</span>
      {environment && <span className="hidden shrink-0 text-[12px] tabular-nums text-ink-dim @[620px]:inline large:hidden large:@[1100px]:inline">{environment}</span>}
    </div>
  )
}

function PlayersMenu() {
  // The count, not the list: every snapshot has a new one, and only the open menu shows it.
  const count = useStore((s) => moversCount(s.snapshot))
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(open, root, close)
  if (count === 0) return null
  return (
    <div ref={root} className="relative">
      <IconButton label={t('Players & companions')} active={open} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="relative">
          <Users className="size-[18px]" />
          <span className="absolute -right-2 -top-1.5 rounded-full bg-live px-1 text-[9px] touch:text-[10.5px] font-bold text-black">{count}</span>
        </span>
      </IconButton>
      {open && <PlayersList onClose={close} />}
    </div>
  )
}

/** The open players menu. The list only changes with who's there; each row follows its own. */
function PlayersList({ onClose }: { onClose: () => void }) {
  const ids = useStore(useShallow((s) => movers(s.snapshot).map((m) => m.id)))
  const teleportOffered = useTeleportOffered()
  const canTeleport = useCanTeleport()
  const peers = useSyncStore((s) => s.peers)
  const way = useStore((s) => wayToBringAll(s, peers))
  const asks = teleportPeers({ peers }).length > 0
  const menu = useRef<HTMLDivElement>(null)
  useControllerFocus(menu)
  return (
    <div ref={menu} data-menu className="glass surface-in scroll-thin absolute right-0 top-11 z-20 max-h-[360px] w-[310px] cursor-default overflow-y-auto rounded-xl p-1.5 large:bg-panel-solid!">
      {ids.map((id) => (
        <PlayerRow key={id} id={id} onClose={onClose} />
      ))}
      {teleportOffered && way && (
        <Button
          className="mt-1 w-full"
          disabled={!canTeleport}
          onClick={bringEveryone}
          title={
            way === 'each' && asks
              ? t('Teleports everyone to where you are. Players with Game Maps are asked first.')
              : t('Teleports everyone to where you are, right away')
          }
        >
          <Users className="size-4 shrink-0" /> {t('Bring everyone to me')}
        </Button>
      )}
    </div>
  )
}

function PlayerRow({ id, onClose }: { id: string; onClose: () => void }) {
  const units = useSettings((s) => s.ui.units)
  const row = useStore(
    useShallow((s) => {
      const m = findMover(s.snapshot, id)
      if (!m) return null
      const local = s.snapshot?.local
      const distance = local && s.map && s.game ? formatDistance(groundDistance(s.map.projection, local.position, m.position) / s.game.unitsPerMeter, units) : null
      return { name: m.name, kind: m.kind, color: m.color, character: m.character, distance }
    }),
  )
  const selectLive = useStore((s) => s.selectLive)
  const peers = useSyncStore((s) => s.peers)
  const inRoom = useSyncStore((s) => s.session !== null)
  if (!row) return null
  const peer = row.kind === 'player' ? peerOf(row, Object.values(peers)) : undefined
  const connection = row.kind === 'player' && inRoom ? connectionOf(peer) : null
  return (
    <div className="rounded-lg px-2 py-1.5 hover:bg-panel-raised">
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          title={t('Show details')}
          onClick={() => {
            selectLive(id)
            onClose()
          }}
        >
          <MoverIcon color={row.color} character={row.character} size={22} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px]">{row.name}</span>
            {row.distance && <span className="block text-[11px] text-ink-faint">{row.distance}</span>}
            {connection && (
              <span className={`block text-[11px] ${connection === 'connected' ? 'text-live' : connection === 'outdated' ? 'text-danger' : 'text-ink-faint'}`}>{t(CONNECTION_LABELS[connection])}</span>
            )}
          </span>
        </button>
        <LiveActions entity={{ id, name: row.name, kind: row.kind }} compact />
      </div>
      {peer?.ready && (
        <div className="pl-[30px]">
          <TrustSwitch peer={peer} />
        </div>
      )}
    </div>
  )
}

export function TopBar({
  onSettings,
  settingsOpen,
  sidebarOpen,
  onToggleSidebar,
  onMove,
  onToggleFill,
}: {
  onSettings: () => void
  settingsOpen: boolean
  sidebarOpen: boolean
  onToggleSidebar: () => void
  /** Pressing the bar itself drags the floating map (see `FullMap`). */
  onMove?: (e: ReactPointerEvent) => void
  /** Double-clicking the bar fills the screen with the map, or floats it again. */
  onToggleFill?: (e: ReactMouseEvent) => void
}) {
  const gameMap = useStore((s) => s.map)
  const follow = useStore((s) => s.followPlayer)
  const hud = useSettings((s) => s.ui.hud)
  const game = useStore((s) => s.game)
  const hotkey = useSettings((s) => mapHotkey(s.app, game))
  const setFollowPlayer = useStore((s) => s.setFollowPlayer)
  const setHud = useSettings((s) => s.setHud)
  const hasLocation = useStore((s) => !!s.snapshot?.local)
  const viewLayer = useStore(selectViewLayer)
  const override = useStore((s) => s.viewLayerOverride)
  const setViewLayer = useStore((s) => s.setViewLayer)
  const hasCaves = gameMap?.layers.includes('caves') ?? false
  const backSteps = useStore((s) => s.backSteps)
  const backKey = useSettings((s) => s.app?.back_key ?? null)
  const canTeleport = useCanTeleport()
  const data3d = useMap3D()
  const download3d = use3DDownload()
  // Offered once there's 3D data to show or to download.
  const withCaves = data3d ? data3d.meshes.length > 0 : !!gameMap?.layerTiles?.caves
  const hasLayer = viewLayer === 'caves' ? withCaves : viewLayer === 'surface' && (!data3d || !!data3d.terrain)
  const has3d = hasLayer && (data3d !== null || download3d.state === 'available' || download3d.state === 'downloading')
  const map3d = useSettings((s) => s.ui.map3d) && data3d !== null
  const setUi = useSettings((s) => s.setUi)
  const setOffer = useView3D((s) => s.setOffer)
  // 3D without the data asks before downloading it (see `Download3D`).
  const pick3d = useCallback(
    (on: boolean) => {
      if (on && !data3d && game?.id) {
        if (download3d.state === 'downloading') setUi({ map3d: true })
        return setOffer(game.id)
      }
      setOffer(null)
      setUi({ map3d: on })
    },
    [data3d, download3d.state, game, setOffer, setUi],
  )
  useEffect(() => {
    if (!has3d) return
    const onToggle3d = (e: Event) => {
      e.preventDefault()
      pick3d(!map3d)
    }
    window.addEventListener('gm:toggle-3d', onToggle3d)
    return () => window.removeEventListener('gm:toggle-3d', onToggle3d)
  }, [has3d, map3d, pick3d])

  return (
    <header data-area="bar" className={`glass @container flex h-12 items-center gap-1 rounded-2xl px-2 ${onMove ? 'cursor-move touch-none' : ''}`} onPointerDown={onMove} onDoubleClick={onToggleFill}>
      <IconButton label={sidebarOpen ? t('Hide sidebar ([)') : t('Show sidebar ([)')} active={!sidebarOpen} onClick={onToggleSidebar}>
        {sidebarOpen ? <PanelLeftClose className="size-[18px]" /> : <PanelLeftOpen className="size-[18px]" />}
      </IconButton>
      <StatusChip />
      {/* Where a finger takes hold of the floating map: next to it there are only buttons. */}
      <div className={`flex-1 ${onMove ? 'touch:@min-[800px]:min-w-10' : ''}`} />
      {hasCaves && (
        <div className="mr-1 flex shrink-0 items-center rounded-lg bg-black/30 p-0.5 text-[12px]" role="group" aria-label={t('Map layer')}>
          <Layers className="mx-1.5 size-3.5 text-ink-faint touch:@max-[940px]:hidden" />
          {(['surface', 'caves'] as const).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={viewLayer === l}
              title={override === l ? t('Pinned to this layer — click again to auto-follow (L)') : t('Show the {{layer}} map (L)', { layer: t(LAYER_LABELS[l]) })}
              className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 touch:py-2 touch:@max-[760px]:px-1.5 transition-colors ${viewLayer === l ? 'bg-white/15 text-ink' : 'text-ink-dim hover:text-ink'}`}
              onClick={() => setViewLayer(override === l ? null : l)}
            >
              {t(LAYER_LABELS[l])}
              {override === l && <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
      {has3d && (
        <div className="mr-1 flex shrink-0 items-center rounded-lg bg-black/30 p-0.5 text-[12px]" role="radiogroup" aria-label={t('Map view')}>
          {([false, true] as const).map((on) => (
            <button
              key={String(on)}
              type="button"
              role="radio"
              aria-checked={map3d === on}
              title={!on ? t('The flat map (3)') : withCaves ? t('Tilt the terrain; see caves and bunkers as 3D models (3)') : t('Tilt and rotate the terrain (3)')}
              className={`cursor-pointer rounded-md px-2 py-1 touch:px-2.5 touch:py-2 touch:@max-[760px]:px-2 transition-colors ${map3d === on ? 'bg-white/15 text-ink' : 'text-ink-dim hover:text-ink'}`}
              onClick={() => pick3d(on)}
            >
              {on ? '3D' : '2D'}
            </button>
          ))}
        </div>
      )}
      {canTeleport && (
        <IconButton
          label={backSteps > 0 ? `${t('Teleport back to where you were')}${backKey ? ` (${hotkeyLabel(backKey)})` : ''}` : t('Teleport back (after a teleport)')}
          disabled={backSteps === 0}
          onClick={() => void teleportBack()}
        >
          <Undo2 className="size-[18px]" />
        </IconButton>
      )}
      <PlayersMenu />
      <IconButton label={t('Center on me (C)')} disabled={!hasLocation} onClick={centerOnPlayer}>
        <LocateFixed className="size-[18px]" />
      </IconButton>
      <IconButton label={follow ? t('Stop following (F)') : t('Follow me (F)')} active={follow} disabled={!hasLocation} onClick={() => setFollowPlayer(!follow)}>
        <Crosshair className="size-[18px]" />
      </IconButton>
      <IconButton label={hud.minimap ? t('Hide mini-map while playing') : t('Show mini-map while playing')} active={hud.minimap} onClick={() => setHud({ minimap: !hud.minimap })}>
        <PictureInPicture2 className="size-[18px]" />
      </IconButton>
      {!IS_MAP_WINDOW && (
        <IconButton label={t('Move and resize the mini-map and the map')} onClick={() => useStore.getState().setEditingLayout(true)}>
          <Move className="size-[18px]" />
        </IconButton>
      )}
      <IconButton label={t('Settings')} active={settingsOpen} onClick={onSettings}>
        <Settings className="size-[18px]" />
      </IconButton>
      {!IS_MAP_WINDOW && (
        <>
          <div className="mx-1 h-6 w-px bg-line" />
          <IconButton label={`${t('Close')}${hotkey ? ` (${hotkeyLabel(hotkey)})` : ''}`} onClick={() => void backend.closeOverlay()}>
            <X className="size-[18px]" />
          </IconButton>
        </>
      )}
    </header>
  )
}
