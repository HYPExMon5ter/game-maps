// Actions on a live entity (player, companion, live marker), the same everywhere they
// appear: Track, Follow, Teleport — the order pins use too (Track, Teleport, ...) — and, for
// other players who can be brought here, doing that (see `lib/moving`).

import { t } from '../i18n'
import { Crosshair, Navigation, UserRoundPlus, Zap } from 'lucide-react'
import { teleportToLive } from '../lib/actions'
import type { Mover } from '../lib/movers'
import { bringPlayer, useWayToMove } from '../lib/moving'
import { useCanTeleport, useTeleportOffered } from '../lib/teleport'
import { useStore } from '../state/store'
import { Button } from './controls'

/** `compact`: icon-only buttons (lists); otherwise with labels (details cards). */
export function LiveActions({ entity, compact = false }: { entity: Pick<Mover, 'id' | 'name' | 'kind'>; compact?: boolean }) {
  const isTracked = useStore((s) => s.tracked?.kind === 'live' && s.tracked.id === entity.id)
  const isFollowed = useStore((s) => s.followId === entity.id)
  const teleportOffered = useTeleportOffered()
  const canTeleport = useCanTeleport()
  const way = useWayToMove(entity.kind === 'player' ? entity.name : null)
  const { setTracked, setFollow } = useStore.getState()
  const size = compact ? 'size-3.5' : 'size-4'
  const button = compact ? '!px-2' : ''
  const label = (text: string) => (compact ? null : ` ${t(text)}`)

  return (
    <>
      <Button
        tone={isTracked ? 'primary' : 'default'}
        className={button}
        title={isTracked ? t('Stop tracking') : t('Track: point the compass and waypoint at them while you play')}
        aria-label={isTracked ? t('Stop tracking') : t('Track')}
        onClick={() => setTracked(isTracked ? null : { kind: 'live', id: entity.id })}
      >
        <Navigation className={size} />
        {label(isTracked ? 'Tracking' : 'Track')}
      </Button>
      <Button
        tone={isFollowed ? 'primary' : 'default'}
        className={button}
        title={isFollowed ? t('Stop following') : t('Follow: keep the map centered on them')}
        aria-label={isFollowed ? t('Stop following') : t('Follow')}
        onClick={() => setFollow(isFollowed ? null : entity.id)}
      >
        <Crosshair className={size} />
        {label(isFollowed ? 'Following' : 'Follow')}
      </Button>
      {teleportOffered && (
        <Button
          className={button}
          disabled={!canTeleport}
          title={canTeleport ? t('Teleport to {{name}}', { name: entity.name }) : t('Load your character in this world to teleport')}
          aria-label={t('Teleport to {{name}}', { name: entity.name })}
          onClick={() => teleportToLive(entity.id, entity.name)}
        >
          <Zap className={size} />
          {label('Teleport')}
        </Button>
      )}
      {teleportOffered && way && (
        <Button
          className={button}
          disabled={!canTeleport}
          title={way === 'ask' ? t('Bring to me: teleports {{name}} to where you are, once they accept', { name: entity.name }) : t('Bring to me: teleports {{name}} to where you are, right away', { name: entity.name })}
          aria-label={t('Bring {{name}} to me', { name: entity.name })}
          onClick={() => bringPlayer(entity.id)}
        >
          <UserRoundPlus className={size} />
          {label('Bring to me')}
        </Button>
      )}
    </>
  )
}
