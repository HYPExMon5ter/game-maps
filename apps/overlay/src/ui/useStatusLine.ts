import { depthText } from '../lib/depth'
import { formatEnvironment } from '../lib/environment'
import { useSettings } from '../settings/store'
import { useStore } from '../state/store'

/**
 * The game's clock and, under the sea, how deep the player is, as one line: null with
 * neither. The text, not its parts: each snapshot's are new, and that would redraw whatever
 * shows it.
 */
export function useStatusLine(): string | null {
  const units = useSettings((s) => s.ui.units)
  return useStore((s) => {
    const clock = s.snapshot?.environment ? formatEnvironment(s.snapshot.environment) : ''
    const depth = depthText(s.game, s.map?.projection, s.snapshot?.local?.position, units) ?? ''
    return [clock, depth].filter(Boolean).join(' · ') || null
  })
}
