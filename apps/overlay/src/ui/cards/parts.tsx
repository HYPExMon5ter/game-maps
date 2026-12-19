// What every card on the map is made of: a head with what it's about, a body that scrolls,
// and big buttons ("tiles") for what's done most.

import { Check, Copy, Radio } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { t } from '../../i18n'
import type { Vec3, WorldLayer } from '../../lib/protocol'
import { sendPing, useGamePings } from '../../lib/sync/sync'
import { useStore } from '../../state/store'
import { CloseButton } from '../controls'

export function CardHead({ icon, title, sub, onClose, children }: { icon?: ReactNode; title: ReactNode; sub?: ReactNode; onClose: () => void; children?: ReactNode }) {
  return (
    <header className="flex shrink-0 items-center gap-3 px-4 pt-3.5 pb-1">
      {icon}
      <div className="min-w-0 flex-1">
        <h2 className="font-display text-title leading-tight font-semibold [overflow-wrap:anywhere]">{title}</h2>
        {sub && <p className="text-ink-dim">{sub}</p>}
      </div>
      {children}
      <CloseButton className="-mr-1 self-start" onClick={onClose} />
    </header>
  )
}

export function CardBody({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`scroll-thin grid min-h-0 shrink gap-3 overflow-y-auto overscroll-contain px-4 pt-2 pb-4 ${className}`}>{children}</div>
}

export function Tiles({ children }: { children: ReactNode }) {
  return (
    <div data-first className="flex gap-1.5">
      {children}
    </div>
  )
}

const TILE_ON = { plain: 'bg-accent text-accent-ink', route: 'bg-route-wash text-route-ink', done: 'bg-live-wash text-live' }

/** A big button with an icon over its name. `on`: switched on, in the colour of `tone`. */
export function Tile({ icon: Icon, label, on, tone = 'plain', main, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: typeof Check; label: string; on?: boolean; tone?: keyof typeof TILE_ON; main?: boolean }) {
  const lit = main || on
  return (
    <button
      type="button"
      aria-pressed={on}
      className={`grid min-h-14.5 min-w-min flex-1 basis-0 cursor-pointer content-center justify-items-center gap-1 rounded-field px-1 py-1.5 text-small leading-tight font-semibold transition-colors touch:min-h-16 disabled:cursor-not-allowed disabled:opacity-50 ${
        lit ? (main ? `${TILE_ON.plain} hover:bg-accent-strong` : TILE_ON[tone]) : 'bg-well hover:bg-well-strong'
      } ${className}`}
      {...rest}
    >
      <Icon className="size-5" aria-hidden="true" />
      <span className="max-w-full px-0.5 text-center">{label}</span>
    </button>
  )
}

export function PingTile({ at, layer }: { at: () => Vec3 | undefined; layer: WorldLayer }) {
  const gamePings = useGamePings()
  const grounded = useStore((s) => s.game?.id === 'grounded-2')
  return (
    <Tile
      icon={Radio}
      label={t('Ping')}
      title={grounded ? t('Move your shared in-game waypoint here') : gamePings ? t('Ping this location for players in the game') : t('Ping here')}
      onClick={() => {
        const position = at()
        if (position) sendPing(position, layer)
        else useStore.getState().notify(t('This marker is no longer available'), 'error')
      }}
    />
  )
}

/** The coordinates, copied with a click. `height`: there's one worth showing. */
export function Coordinates({ position, height = true }: { position: Vec3; height?: boolean }) {
  const text = `${position.x.toFixed(1)}, ${height ? position.y.toFixed(1) : '—'}, ${position.z.toFixed(1)}`
  return (
    <button
      type="button"
      title={t('Copy coordinates')}
      className="flex w-max cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 font-mono text-small text-ink-dim transition-colors hover:bg-hover hover:text-ink touch:py-2"
      onClick={() => {
        void navigator.clipboard.writeText(`${position.x.toFixed(1)}, ${position.z.toFixed(1)}`)
        useStore.getState().notify(t('Coordinates copied'))
      }}
    >
      <Copy className="size-3.5" aria-hidden="true" />
      <span>{text}</span>
    </button>
  )
}
