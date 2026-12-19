// A game's add-ons in the launcher: a button beside the game, with their switches.

import { Puzzle } from 'lucide-react'
import { useCallback, useState } from 'react'
import { t } from '../i18n'
import { IconButton } from '../ui/controls'
import { Popover } from '../ui/surfaces'
import { AddonToggle } from './AddonToggle'
import { addonsOf } from './registry'
import { useAddonIds } from './state'

export function AddonsMenu({ gameId, gameName, className = '' }: { gameId: string; gameName: string; className?: string }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const addons = addonsOf(gameId)
  const on = useAddonIds(gameId).filter((id) => addons.some((a) => a.id === id)).length
  if (!addons.length) return null
  const label = t('Add-ons for {{game}}', { game: gameName })
  return (
    <Popover
      open={open}
      onClose={close}
      label={label}
      className="top-full right-0 mt-2 w-[min(400px,90vw)] p-4!"
      trigger={
        <IconButton label={label} active={open} aria-expanded={open} className={`relative ${className}`} onClick={() => setOpen(!open)}>
          <Puzzle className="size-4" />
          {on > 0 && !open && <span className="absolute -top-0.5 -right-0.5 grid size-4 place-items-center rounded-full bg-accent text-[10px] font-bold text-accent-ink tabular-nums">{on}</span>}
        </IconButton>
      }
    >
      <p className="font-display text-[15px] font-semibold">{t('Add-ons')}</p>
      <p className="mb-1 text-small text-ink-dim">{t('Extras for this game, off until you turn them on. Open them on the map with J.')}</p>
      <div className="divide-y divide-line">
        {addons.map((addon) => (
          <AddonToggle key={addon.id} gameId={gameId} addon={addon} />
        ))}
      </div>
    </Popover>
  )
}
