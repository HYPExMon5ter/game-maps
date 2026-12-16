import { t } from '../i18n'
import type { Peer } from '../lib/sync/sync'
import { isTrusted, setTrusted } from '../lib/sync/trust'
import { useSettings } from '../settings/store'
import { Toggle } from './controls'

/** Whether track requests and teleports from a connected player go ahead without asking. */
export function TrustSwitch({ peer, hint = false }: { peer: Peer; hint?: boolean }) {
  const { playerId, name } = peer
  const trusted = useSettings((s) => isTrusted(s.ui.trustedPlayers, playerId))
  // Their app is too old to say who it is.
  if (!playerId) return null
  return (
    <Toggle
      label={<span className="text-[12px]">{t('Always accept requests')}</span>}
      hint={hint && t("What they ask you to track is tracked right away, and you get 5 seconds to cancel when they teleport you")}
      checked={trusted}
      onChange={(on) => setTrusted({ id: playerId, name: name ?? t('A player') }, on)}
    />
  )
}
