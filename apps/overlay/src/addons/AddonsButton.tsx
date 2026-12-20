// The ways into a game's add-ons manager (`AddonsManager`): a button by each game in the
// launcher, one on the map while none is on (the guide's button takes over once one is), and
// a row in the settings. Only games the registry has add-ons for have them (`hasAddons`):
// the others get no button, no empty manager and nothing saying there are none.

import { Puzzle } from 'lucide-react'
import { t } from '../i18n'
import type { ControlProps } from '../settings/registry'
import { Row } from '../settings/rows'
import { useStore } from '../state/store'
import { Button, IconButton } from '../ui/controls'
import { hasAddons } from './registry'
import { openAddonsManager, useAddonsSummary } from './state'

/** How many of a game's add-ons are on, on its button. */
function Count({ on, className = '' }: { on: number; className?: string }) {
  if (!on) return null
  return <span className={`grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] leading-none font-bold text-accent-ink tabular-nums ${className}`}>{on}</span>
}

/** A game's add-ons button in the launcher. `labelled`: with its name, where there's room. */
export function AddonsButton({ gameId, gameName, labelled, className = '' }: { gameId: string; gameName: string; labelled?: boolean; className?: string }) {
  const { on } = useAddonsSummary(gameId)
  if (!hasAddons(gameId)) return null
  const label = on.length ? t('Add-ons for {{game}}, {{count}} on', { game: gameName, count: on.length }) : t('Add-ons for {{game}}', { game: gameName })
  if (labelled) {
    return (
      <Button aria-label={label} title={label} className={className} onClick={() => openAddonsManager(gameId)}>
        <Puzzle className="size-4" aria-hidden="true" /> {t('Add-ons')}
        <Count on={on.length} />
      </Button>
    )
  }
  return (
    <IconButton label={label} className={`relative ${className}`} onClick={() => openAddonsManager(gameId)}>
      <Puzzle className="size-4" />
      <Count on={on.length} className="absolute -top-0.5 -right-0.5" />
    </IconButton>
  )
}

/** On the map of a game with add-ons and none on, where the guide's button goes once one is. */
export function AddonsMapButton() {
  const game = useStore((s) => s.game)
  const { on } = useAddonsSummary(game?.id)
  if (!game || !hasAddons(game.id) || on.length) return null
  return (
    <IconButton label={t('Add-ons')} onClick={() => openAddonsManager(game.id)}>
      <Puzzle className="size-5" />
    </IconButton>
  )
}

/** The settings' row for the add-ons of the panel's game: what's on, and the manager. The
 * registry shows it only for games that have add-ons. */
export function AddonsSetting({ ctx, label, perGame }: ControlProps) {
  const id = ctx.game?.id
  const { all, installed, on } = useAddonsSummary(id)
  if (!id || !all.length) return null
  const names = on.map((a) => t(a.name)).join(', ')
  const hint = !installed.length
    ? t('{{count}} to choose from. None installed yet', { count: all.length })
    : on.length
      ? t('{{on}} of {{count}} on: {{names}}', { on: on.length, count: all.length, names })
      : t('{{count}} installed, all off', { count: installed.length })
  return (
    <Row label={label} hint={hint} perGame={perGame}>
      <Button onClick={() => openAddonsManager(id)}>
        <Puzzle className="size-4" aria-hidden="true" /> {t('Manage add-ons')}
      </Button>
    </Row>
  )
}
