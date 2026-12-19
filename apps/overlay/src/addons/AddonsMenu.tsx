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
  // A game on the shelf can be anywhere in the window: the menu goes where it fits, under the
  // button, its right edge with the button's if there's room.
  const [place, setPlace] = useState({ left: 0, width: 400 })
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
      rootClassName="shrink-0"
      // Where it sits, the buttons around it may keep their text on one line; this wraps.
      className="top-full mt-2 p-4! whitespace-normal"
      style={place}
      trigger={
        <IconButton
          label={label}
          active={open}
          aria-expanded={open}
          className={`relative ${className}`}
          onClick={(e) => {
            // In the window's pixels, then in the launcher's, which can be zoomed.
            const button = e.currentTarget.getBoundingClientRect()
            const zoom = button.width / e.currentTarget.offsetWidth || 1
            const width = Math.min(400 * zoom, window.innerWidth * 0.9)
            const x = Math.max(8, Math.min(button.right - width, window.innerWidth - width - 8))
            setPlace({ left: (x - button.left) / zoom, width: width / zoom })
            setOpen(!open)
          }}
        >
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
