// An add-on's switch, in the settings and the launcher: its name and what it does, the size of
// its data while that isn't here, the download's progress once it's on, and its warning to
// agree to before it turns on.
// oxlint-disable react/only-export-components

import { useState, type ComponentType } from 'react'
import { t } from '../i18n'
import { formatSize } from '../launcher/view'
import type { ControlProps } from '../settings/registry'
import { SwitchRow } from '../settings/rows'
import { Button } from '../ui/controls'
import { PartDownload } from './PartDownload'
import { setAddonOn, useAddonIds, usePartOf } from './state'
import type { AddonDef } from './types'

export function AddonToggle({ gameId, addon, label = t(addon.name), hint = t(addon.description), perGame }: { gameId: string; addon: AddonDef; label?: string; hint?: string; perGame?: boolean }) {
  const on = useAddonIds(gameId).includes(addon.id)
  const part = usePartOf(gameId, addon)
  const [asking, setAsking] = useState(false)
  const size = !on && part.state === 'available' ? t('Downloads {{size}} of guide data', { size: formatSize(part.size) }) : null
  const turn = (v: boolean) => {
    if (v && addon.warning) setAsking(true)
    else setAddonOn(gameId, addon, v, part)
  }
  return (
    <div>
      <SwitchRow label={label} hint={size ? `${hint}. ${size}` : hint} perGame={perGame} checked={on || asking} onChange={turn} />
      {asking && addon.warning && (
        <div className="mb-2 grid gap-2 rounded-field bg-danger-wash p-3 text-small" role="alertdialog" aria-label={label}>
          <p>{t(addon.warning)}</p>
          <div className="flex gap-2">
            <Button onClick={() => setAsking(false)}>{t('Cancel')}</Button>
            <Button
              tone="primary"
              onClick={() => {
                setAsking(false)
                setAddonOn(gameId, addon, true, part)
              }}
            >
              {t('Turn on')}
            </Button>
          </div>
        </div>
      )}
      {on && addon.dataPart && (part.state === 'downloading' || part.state === 'available') && (
        <div className="mb-2">
          <PartDownload gameId={gameId} part={addon.dataPart} state={part} compact />
        </div>
      )}
    </div>
  )
}

/** The settings' control for an add-on, for the panel's game. */
export function addonControl(addon: AddonDef): ComponentType<ControlProps> {
  return function AddonControl({ ctx, label, hint, perGame }) {
    const id = ctx.game?.id
    if (!id) return null
    return <AddonToggle gameId={id} addon={addon} label={label} hint={hint} perGame={perGame} />
  }
}
