// The world (save or server) whose pins, found items and explored areas the map shows, how
// the connection to the game is, and a picker to look at another world while none is loaded.

import { Check, ChevronDown } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { activeLocale, t } from '../i18n'
import { useControllerFocus } from '../lib/focusNav'
import type { AppState } from '../state/store'
import { useStore } from '../state/store'
import { pickWorld } from '../state/useWorlds'
import { hasData, pickerWorlds, worldKindLabel, worldLabel, type WorldInfo } from '../state/worlds'
import { Popover } from './surfaces'

function lastPlayed(w: WorldInfo): string | null {
  if (!w.lastPlayed) return null
  return new Date(w.lastPlayed).toLocaleDateString(activeLocale(), { month: 'short', day: 'numeric', year: 'numeric' })
}

/** How the game is connected: `live`, on the way to it, off, or with something wrong. */
function connection({ status, snapshot }: Pick<AppState, 'status' | 'snapshot'>): { tone: 'live' | 'wait' | 'off' | 'bad'; text: string } {
  switch (status?.state) {
    case 'ready':
      return { tone: 'off', text: 'Not connected. Click Connect in the Game Maps window' }
    case 'connecting':
      return { tone: 'wait', text: 'Connecting to game…' }
    case 'error':
      return { tone: 'bad', text: 'Live data lost' }
    case 'connected':
      if (status.message) return { tone: 'bad', text: 'Connected, with a problem' }
      return snapshot?.local ? { tone: 'live', text: 'Live' } : { tone: 'wait', text: 'Load into a world to see your location' }
    default:
      return { tone: 'off', text: 'Start the game to see your location' }
  }
}

const DOTS = {
  live: 'bg-live ring-3 ring-live-wash',
  wait: 'bg-route animate-pulse',
  off: 'inset-ring-2 inset-ring-ink-dim',
  bad: 'bg-danger ring-3 ring-danger-wash',
}

export function WorldMenu() {
  const game = useStore((s) => s.game)
  const world = useStore((s) => s.world)
  const index = useStore((s) => s.worldIndex)
  const user = useStore((s) => s.user)
  const inGame = useStore((s) => s.snapshot?.world?.id ?? null)
  const tone = useStore((s) => connection(s).tone)
  const text = useStore((s) => connection(s).text)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const menu = useRef<HTMLDivElement>(null)
  useControllerFocus(menu, open)
  // Games that don't report worlds only ever have the default world: nothing to pick.
  const named = index.worlds.length > 0 || world.id !== 'default'
  const listed = pickerWorlds(index, world.id === 'default' ? hasData(user) : !index.claimed)
  // A new game not saved yet isn't listed, but it's the one shown.
  const worlds = !named ? [] : listed.some((w) => w.id === world.id) ? listed : [world, ...listed]
  const locked = inGame !== null
  const name = named ? worldLabel(world) : (game?.name ?? 'Game Maps')

  return (
    <Popover
      open={open}
      onClose={close}
      label={t('World')}
      className="top-full left-0 mt-2 w-[310px] cursor-default whitespace-normal"
      trigger={
        <button
          type="button"
          title={`${named ? `${name}, ${game?.name ?? 'Game Maps'}` : name}. ${t(text)}`}
          aria-expanded={open}
          className="flex h-8.5 touch:h-10 max-w-[min(100%,15rem)] min-w-0 cursor-pointer items-center gap-2 rounded-control px-2 hover:bg-hover"
          onClick={() => setOpen(!open)}
        >
          <span className={`size-2.5 shrink-0 rounded-full ${DOTS[tone]}`} />
          <b className="font-display truncate text-[18px] leading-none font-semibold">{name}</b>
          <ChevronDown className="size-4 shrink-0 text-ink-dim" aria-hidden="true" />
        </button>
      }
    >
      <div ref={menu}>
        <p className="flex items-start gap-2.5 px-2 pb-2.5 leading-snug font-semibold">
          <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${DOTS[tone]}`} />
          {t(text)}
        </p>
        {worlds.map((w) => {
          const current = w.id === world.id
          const details = [worldKindLabel(w.kind), w.id === inGame ? t('in the game now') : lastPlayed(w)].filter(Boolean).join(' · ')
          return (
            <button
              key={w.id}
              type="button"
              disabled={locked && !current}
              className={`flex w-full cursor-pointer items-center gap-2 rounded-field px-2.5 py-1.5 text-left touch:py-2.5 disabled:cursor-not-allowed disabled:opacity-45 ${current ? 'bg-well' : 'not-disabled:hover:bg-hover'}`}
              onClick={() => {
                close()
                if (!current) pickWorld(w.id)
              }}
            >
              <span className="min-w-0 flex-1 leading-tight">
                <b className="block truncate font-semibold">{worldLabel(w)}</b>
                {details && <span className="block truncate text-ink-dim">{details}</span>}
              </span>
              {current && <Check className="size-4 shrink-0" aria-hidden="true" />}
            </button>
          )
        })}
        {worlds.length > 0 && (
          <p className="mt-2 border-t border-line px-2.5 pt-2.5 text-small leading-snug text-ink-dim">
            {locked
              ? t('Each world keeps its own pins, found items and explored areas. The map follows the world loaded in the game.')
              : t('Each world keeps its own pins, found items and explored areas. Pick one to look at it.')}
          </p>
        )}
      </div>
    </Popover>
  )
}

/** What's wrong with the link to the game, in full, under the title. */
export function LinkProblem() {
  const status = useStore((s) => s.status)
  const failed = status?.state === 'error'
  const message = failed ? (status.message ?? t('Connection error')) : status?.state === 'connected' ? status.message : null
  if (!message) return null
  return (
    <p data-side="top" className="pointer-events-auto absolute top-14 left-1/2 z-10 w-max max-w-[min(560px,calc(100%-40px))] -translate-x-1/2 rounded-field bg-danger-wash px-3 py-1.5 leading-snug break-words select-text">
      {t(message)}
      {failed && <span className="text-ink-dim"> {t('The map still works, and live data comes back by itself.')}</span>}
    </p>
  )
}
