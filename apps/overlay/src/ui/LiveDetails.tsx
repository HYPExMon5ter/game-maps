import { useShallow } from 'zustand/react/shallow'
import { formatDistance } from '../lib/compass'
import { iconUrl } from '../lib/game'
import { findMover, MOVER_KIND_LABELS } from '../lib/movers'
import { groundDistance } from '../lib/projection'
import { useStore } from '../state/store'
import { CompanionPanel } from './CompanionPanel'
import { ButtonGrid, CloseButton } from './controls'
import { LiveActions } from './LiveActions'
import { useSettings } from '../settings/store'

/** Details of the selected live entity (player, companion, golf cart, ...) with its actions. */
export function LiveDetails() {
  const id = useStore((s) => s.selectedLiveId)
  const game = useStore((s) => s.game)
  const map = useStore((s) => s.map)
  const units = useSettings((s) => s.ui.units)
  const { selectLive } = useStore.getState()
  // What's on the card, not where they are: that's new with every snapshot.
  const entity = useStore(
    useShallow((s) => {
      const e = s.selectedLiveId ? findMover(s.snapshot, s.selectedLiveId) : undefined
      return e && { id: e.id, name: e.name, kind: e.kind, color: e.color, icon: e.icon }
    }),
  )
  const distance = useStore((s) => {
    const at = s.selectedLiveId ? findMover(s.snapshot, s.selectedLiveId)?.position : undefined
    const local = s.snapshot?.local
    return at && local && s.map && s.game ? formatDistance(groundDistance(s.map.projection, local.position, at) / s.game.unitsPerMeter, units) : null
  })
  if (!id || !game || !map) return null
  if (!entity) {
    // Gone from the game (left, despawned, or out of range): keep the card until closed.
    return (
      <div className="glass surface-in pointer-events-auto flex w-[340px] max-w-full items-center gap-3 rounded-2xl p-4">
        <p className="flex-1 text-[13px] text-ink-dim">No longer on the map.</p>
        <CloseButton onClick={() => selectLive(null)} />
      </div>
    )
  }
  const icon = entity.icon ? iconUrl(game.id, `game:${entity.icon}`) : null

  return (
    <div className="glass surface-in scroll-thin pointer-events-auto min-h-0 w-[340px] max-w-full overflow-y-auto rounded-2xl p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full ring-2 ring-white/80" style={{ background: entity.color }}>
          {icon && <img src={icon} alt="" className="size-5 object-contain" />}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-[16px] font-semibold leading-tight">{entity.name}</h2>
          <p className="text-[12px] text-ink-faint">
            {MOVER_KIND_LABELS[entity.kind]}
            {distance ? ` · ${distance} away` : ''}
          </p>
        </div>
        <CloseButton className="-mr-1 -mt-1" onClick={() => selectLive(null)} />
      </div>
      <ButtonGrid className="mt-4">
        <LiveActions entity={entity} />
      </ButtonGrid>
      {entity.kind === 'companion' && <CompanionPanel name={entity.name} />}
    </div>
  )
}
