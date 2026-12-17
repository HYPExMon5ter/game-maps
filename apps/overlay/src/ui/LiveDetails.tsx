import { t } from '../i18n'
import { Radio } from 'lucide-react'
import { useRef } from 'react'
import { useControllerFocus } from '../lib/focusNav'
import { sendPing, useGamePings, useSyncStore } from '../lib/sync/sync'
import { useShallow } from 'zustand/react/shallow'
import { formatDistance } from '../lib/compass'
import { markerLook } from '../lib/markers'
import { CategoryIcon } from './Sidebar'
import { findMover, MOVER_KIND_LABELS } from '../lib/movers'
import { groundDistance } from '../lib/projection'
import { peerOf } from '../lib/together'
import { selectViewLayer, useStore } from '../state/store'
import { CompanionPanel } from './CompanionPanel'
import { Button, ButtonGrid, CloseButton } from './controls'
import { LiveActions } from './LiveActions'
import { MoverIcon } from './MoverIcon'
import { TrustSwitch } from './TrustSwitch'
import { useSettings } from '../settings/store'

/** Details of the selected live entity (player, companion, golf cart, ...) with its actions. */
export function LiveDetails() {
  const gamePings = useGamePings()
  const id = useStore((s) => s.selectedLiveId)
  const game = useStore((s) => s.game)
  const map = useStore((s) => s.map)
  const units = useSettings((s) => s.ui.units)
  const { selectLive } = useStore.getState()
  // What's on the card, not where they are: that's new with every snapshot.
  const entity = useStore(
    useShallow((s) => {
      const e = s.selectedLiveId ? findMover(s.snapshot, s.selectedLiveId) : undefined
      return e && { id: e.id, name: e.name, kind: e.kind, color: e.color, character: e.character, icon: e.icon, appearance: e.appearance }
    }),
  )
  const peers = useSyncStore((s) => s.peers)
  const distance = useStore((s) => {
    const at = s.selectedLiveId ? findMover(s.snapshot, s.selectedLiveId)?.position : undefined
    const local = s.snapshot?.local
    return at && local && s.map && s.game ? formatDistance(groundDistance(s.map.projection, local.position, at) / s.game.unitsPerMeter, units) : null
  })
  const card = useRef<HTMLDivElement>(null)
  useControllerFocus(card, id)
  if (!id || !game || !map) return null
  if (!entity) {
    // Gone from the game (left, despawned, or out of range): keep the card until closed.
    return (
      <div ref={card} data-area="card" className="glass surface-in pointer-events-auto flex w-[340px] max-w-full items-center gap-3 rounded-2xl p-4">
        <p className="flex-1 text-[13px] text-ink-dim">{t('No longer on the map.')}</p>
        <CloseButton onClick={() => selectLive(null)} />
      </div>
    )
  }
  const peer = entity.kind === 'player' ? peerOf(entity, Object.values(peers)) : undefined
  const look = entity.kind === 'marker' ? markerLook({ icon: entity.icon ?? null, appearance: entity.appearance }, game.markerArt) : null

  return (
    <div ref={card} data-area="card" className="glass surface-in scroll-thin pointer-events-auto min-h-0 w-[340px] max-w-full overflow-y-auto rounded-2xl p-4">
      <div className="flex items-start gap-3">
        {look ? <CategoryIcon gameId={game.id} {...look} size={36} /> : <MoverIcon color={entity.color} character={entity.character} size={36} />}
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-[16px] font-semibold leading-tight">{entity.name}</h2>
          <p className="text-[12px] text-ink-faint">
            {t(MOVER_KIND_LABELS[entity.kind])}
            {distance ? ` · ${t('{{distance}} away', { distance })}` : ''}
          </p>
        </div>
        <CloseButton className="-mr-1 -mt-1" onClick={() => selectLive(null)} />
      </div>
      <ButtonGrid data-first className="mt-4">
        <LiveActions entity={entity} />
        {gamePings && (
          <Button
            title={game?.id === 'grounded-2' ? t('Move your shared in-game waypoint here') : t('Ping this location for players in the game')}
            onClick={() => {
              const current = useStore.getState()
              const at = findMover(current.snapshot, entity.id)?.position
              if (at) sendPing(at, selectViewLayer(current))
              else current.notify(t('This marker is no longer available'), 'error')
            }}
          >
            <Radio className="size-4 shrink-0" /> {t('Ping in game')}
          </Button>
        )}
      </ButtonGrid>
      {peer?.ready && (
        <div className="mt-3">
          <TrustSwitch peer={peer} hint />
        </div>
      )}
      {entity.kind === 'companion' && <CompanionPanel name={entity.name} />}
    </div>
  )
}
