// The games: the one that's running or was played last across the top, the others on a shelf
// below it. Every game has a button for its map, with or without the game running. Only the
// games installed are there, unless the player chose to see all (see `launcherGames`). Games the
// player doesn't play can be hidden, and shown again from the end of the shelf. A search shows
// only the games it finds, hidden ones too, all on the shelf.

import { Download, Eye, EyeOff, Map as MapIcon, Play, Plug, Unplug } from 'lucide-react'
import { useState, type CSSProperties } from 'react'
import { AddonsMenu } from '../addons/AddonsMenu'
import { t } from '../i18n'
import { backend, type GameEntry, type PackStatus } from '../lib/backend'
import { formatEnvironment } from '../lib/environment'
import { hotkeyLabel } from '../lib/keys'
import { usePeople } from '../lib/party/people'
import type { LinkStatus } from '../lib/protocol'
import { hookMode, mapHotkey, useSettings } from '../settings/store'
import { useStore } from '../state/store'
import { worldLabel } from '../state/worlds'
import { Button, IconButton, Kbd } from '../ui/controls'
import { Face, ManyFaces } from '../ui/people/Face'
import { artOf } from './covers'
import { ProgressBar, type RunAction } from './Notices'
import { useDetection } from './detection'
import { gameView, launcherGames, matchesGame, orderGames, shelfView, type ShelfView, type Tone } from './view'

/** How many faces there's room for beside the world's name. */
const MAX_FACES = 5

const DOTS: Record<Tone, string | null> = { idle: null, busy: 'bg-ink-dim animate-pulse', ok: 'bg-live', error: 'bg-danger' }

export function Games({ games, query, status, packs, onAction }: { games: GameEntry[]; query: string; status: LinkStatus | null; packs: PackStatus[]; onAction: RunAction }) {
  const lastPlayed = useSettings((s) => s.ui.lastPlayed)
  const hiddenIds = useSettings((s) => s.ui.hiddenGames)
  const showAll = useSettings((s) => s.ui.showAllGames)
  const detection = useDetection()
  const [showHidden, setShowHidden] = useState(false)
  const runningId = status?.game_id ?? null
  const searching = query.trim() !== ''
  const { shown, hidden } = launcherGames(games, { detection, showAll, hidden: hiddenIds, runningId })
  const [first, ...others] = orderGames(shown, lastPlayed, runningId)
  const packOf = (game: GameEntry) => packs.find((p) => p.game_id === game.id) ?? null
  const hide = (game: GameEntry, hide: boolean) => {
    const { ui, setUi } = useSettings.getState()
    setUi({ hiddenGames: hide ? [...ui.hiddenGames.filter((id) => id !== game.id), game.id] : ui.hiddenGames.filter((id) => id !== game.id) })
  }
  const isHidden = (game: GameEntry) => hidden.includes(game)
  const shelf = searching
    ? orderGames([...shown, ...hidden].filter((game) => matchesGame(game, query)), lastPlayed, runningId).map((game) => ({ game, hidden: isHidden(game) }))
    : [...others.map((game) => ({ game, hidden: false })), ...(showHidden ? orderGames(hidden, lastPlayed, null).map((game) => ({ game, hidden: true })) : [])]
  return (
    <div className="@container flex flex-col gap-4">
      {searching && !shelf.length && <p className="py-10 text-center text-body text-ink-dim">{t('No game matches “{{query}}”', { query: query.trim() })}</p>}
      {first && !searching && <Hero key={first.id} game={first} status={status} pack={packOf(first)} onAction={onAction} />}
      {shelf.length > 0 && (
        <ul aria-label={t('Other games')} className="grid gap-x-4 gap-y-3 @xl:grid-cols-[repeat(auto-fit,minmax(8.125rem,1fr))] @xl:gap-y-5">
          {shelf.map(({ game, hidden }) => (
            <Cover key={game.id} game={game} view={shelfView(game, packOf(game), lastPlayed[game.id])} hidden={hidden} onHide={(h) => hide(game, h)} onAction={onAction} />
          ))}
        </ul>
      )}
      {hidden.length > 0 && !searching && (
        <Button tone="plain" small className="self-center text-ink-dim" aria-expanded={showHidden} onClick={() => setShowHidden((s) => !s)}>
          {showHidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          {showHidden ? t('Leave out hidden games') : t('Show hidden games ({{count}})', { count: hidden.length })}
        </Button>
      )}
    </div>
  )
}

const openMap = (game: GameEntry) => () => backend.openMap(game.id)
const install = (game: GameEntry) => () => backend.installMapPack(game.id)
const launch = (game: GameEntry) => () => backend.launchGame(game.id)

/** What's known about the world that's being played. */
function useWorldLine() {
  const world = useStore((s) => s.snapshot?.world)
  const environment = useStore((s) => s.snapshot?.environment)
  return { name: world ? worldLabel({ ...world, lastPlayed: 0 }) : null, time: environment ? formatEnvironment(environment) : '' }
}

/** The inside of the corner between the banner and what's cut out of it. */
const CUT_OUT: CSSProperties = { background: 'radial-gradient(circle at 0 0, transparent 12.5px, var(--color-panel) 13px)' }

function Hero({ game, status, pack, onAction }: { game: GameEntry; status: LinkStatus | null; pack: PackStatus | null; onAction: RunAction }) {
  const connectMode = useSettings((s) => hookMode(s.app, game.id))
  const mapKey = useSettings((s) => mapHotkey(s.app, game))
  const lastPlayed = useSettings((s) => s.ui.lastPlayed[game.id])
  const world = useWorldLine()
  const view = gameView(game, status, connectMode, mapKey)
  const data = shelfView(game, pack, lastPlayed)
  const connected = view.tone === 'ok'
  const hero = artOf(game.id, 'hero')
  const logo = artOf(game.id, 'logo')
  const canPlay = !view.running && game.steamAppId !== null
  const dot = DOTS[view.tone]
  return (
    <section aria-label={game.name} className="relative">
      <div className="relative h-44 overflow-hidden rounded-card bg-well-strong @xl:aspect-[4/1] @xl:h-auto @xl:min-h-56 @xl:w-full">
        {hero && <img src={hero} alt="" draggable={false} className="absolute inset-0 size-full object-cover object-[50%_40%]" />}
        {logo ? (
          <img src={logo} alt="" draggable={false} className="absolute top-5 left-5 max-h-[38%] max-w-[45%] object-contain object-left-top drop-shadow-[0_2px_6px_rgb(0_0_0/0.5)] @xl:top-7 @xl:left-8 @xl:max-h-[46%] @xl:max-w-[26%]" />
        ) : (
          <b className="absolute top-5 left-5 font-display text-heading font-semibold">{game.name}</b>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 pt-3 @xl:absolute @xl:right-0 @xl:bottom-0 @xl:max-w-[75%] @xl:flex-nowrap @xl:rounded-tl-card @xl:bg-panel @xl:pl-5">
        <i aria-hidden="true" style={CUT_OUT} className="absolute bottom-0 -left-[12px] hidden size-[13px] @xl:block" />
        <i aria-hidden="true" style={CUT_OUT} className="absolute -top-[12px] right-0 hidden size-[13px] @xl:block" />
        <div className="min-w-32 flex-1">
          <h2 className="font-display text-heading leading-tight font-semibold break-words">{(connected && world.name) || game.name}</h2>
          {/* Wraps: this is where connection errors show, and they have to be readable. */}
          {view.running && (
            <p className={`flex items-baseline gap-2 text-body select-text ${view.tone === 'error' ? 'text-danger' : 'text-ink-dim'}`}>
              {dot && <span className={`size-2.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />}
              <span className="min-w-0 break-words">{[view.text, connected && world.time].filter(Boolean).join(' · ')}</span>
            </p>
          )}
          {(!view.running || data.action || data.progress !== null || data.tone === 'error') && <DataLine view={data} onInstall={() => onAction(install(game))} />}
          {view.hint && <p className="text-small text-ink-dim">{view.hint}</p>}
        </div>
        {connected && <Faces />}
        <div className="flex flex-wrap items-center gap-2">
          <AddonsMenu gameId={game.id} gameName={game.name} />
          {view.canDisconnect && (
            <IconButton label={t('Disconnect')} onClick={() => onAction(backend.disconnectGame)}>
              <Unplug className="size-4" />
            </IconButton>
          )}
          {data.missing && data.action ? (
            <Button className={BIG} onClick={() => onAction(install(game))}>
              <Download className="size-4" /> {t('Get map')}
            </Button>
          ) : (
            <Button data-first={connected || undefined} tone={connected ? 'primary' : 'default'} className={BIG} onClick={() => onAction(openMap(game))}>
              {t('Open map')}
              {connected && mapKey && <Kbd solid>{hotkeyLabel(mapKey)}</Kbd>}
            </Button>
          )}
          {canPlay && (
            <Button data-first tone="primary" className={BIG} onClick={() => onAction(launch(game))}>
              <Play className="size-4" /> {t('Play')}
            </Button>
          )}
          {view.canConnect && (
            <Button data-first tone="primary" className={BIG} onClick={() => onAction(backend.connectGame)}>
              <Plug className="size-4" /> {t('Connect')}
            </Button>
          )}
        </div>
      </div>
    </section>
  )
}

const BIG = 'min-h-10.5! px-4! text-name!'

/** Who's playing along, in their colours. */
function Faces() {
  const people = usePeople().filter((p) => p.kind === 'player')
  if (!people.length) return null
  const shown = people.length > MAX_FACES ? people.slice(0, MAX_FACES - 1) : people
  return (
    <span className="flex shrink-0 items-center" role="img" aria-label={people.map((p) => p.name).join(', ')} title={people.map((p) => p.name).join(', ')}>
      {shown.map((p, i) => (
        <span key={p.id} className={i ? '-ml-2' : ''}>
          <Face person={p} size={36} />
        </span>
      ))}
      {shown.length < people.length && (
        <span className="-ml-2">
          <ManyFaces people={people} size={36} />
        </span>
      )}
    </span>
  )
}

/** What a game's map data needs, with what to do about it, or when it was played. */
function DataLine({ view, onInstall }: { view: ShelfView; onInstall: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 text-small leading-snug text-ink-dim">
      {/* Without a map, getting it is the button. After an error it's here too, next to why. */}
      {view.action && !view.missing && (
        <button type="button" className="cursor-pointer rounded-sm font-semibold text-ink underline decoration-line-strong underline-offset-3 hover:decoration-ink touch:min-h-9" onClick={onInstall}>
          {view.action}
        </button>
      )}
      <span className={`min-w-0 break-words ${view.tone === 'error' ? 'text-danger' : ''}`}>{view.text}</span>
      {view.progress !== null && <ProgressBar value={view.progress} />}
    </div>
  )
}

/** A game on the shelf. In a narrow window it's a row, with its cover beside its name. `hidden`:
 * shown only while the player looks at the games they hid. */
function Cover({ game, view, hidden, onHide, onAction }: { game: GameEntry; view: ShelfView; hidden: boolean; onHide: (hide: boolean) => void; onAction: RunAction }) {
  const portrait = artOf(game.id, 'portrait')
  const open = () => onAction(openMap(game))
  return (
    <li className={`flex min-w-0 items-center gap-3 @xl:row-span-3 @xl:grid @xl:grid-rows-subgrid @xl:items-start @xl:gap-0 ${hidden ? 'opacity-60' : ''}`}>
      <button
        type="button"
        // The button below says the same.
        tabIndex={-1}
        aria-hidden="true"
        title={t('Open the map')}
        onClick={open}
        className="relative grid aspect-square w-14 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-control bg-well-strong shadow-[0_0_0_1px_var(--color-line-strong)] transition-transform hover:-translate-y-0.5 @xl:aspect-[2/3] @xl:w-full @xl:rounded-field"
      >
        {portrait ? (
          <img src={portrait} alt="" draggable={false} loading="lazy" className={`size-full object-cover ${view.missing ? 'brightness-75 grayscale' : ''}`} />
        ) : (
          <b className="p-1 text-center font-display text-small leading-tight break-words @xl:text-title">{game.name}</b>
        )}
      </button>
      {/* The add-ons' button goes by the name: the actions below fill a cover's width. */}
      <div className="flex min-w-0 flex-1 items-start gap-1.5 @xl:pt-2.5">
        <div className="min-w-0 flex-1">
          <h3 className="text-name leading-tight font-semibold break-words">{game.name}</h3>
          <DataLine view={view} onInstall={() => onAction(install(game))} />
        </div>
        <AddonsMenu gameId={game.id} gameName={game.name} className="text-ink-dim" />
      </div>
      <div className="flex shrink-0 gap-1.5 whitespace-nowrap @xl:flex-wrap @xl:pt-2.5 @xl:[&>*]:flex-1">
        {view.missing && view.action ? (
          <Button className="px-2.5!" onClick={() => onAction(install(game))}>
            <Download className="size-4 @xl:hidden" aria-hidden="true" /> {t('Get map')}
          </Button>
        ) : (
          <Button className="px-2.5!" aria-label={t('Map of {{game}}', { game: game.name })} onClick={open}>
            <MapIcon className="size-4 @xl:hidden" aria-hidden="true" /> {t('Map')}
          </Button>
        )}
        {game.steamAppId !== null && (
          <Button className="px-2.5!" aria-label={t('Play {{game}}', { game: game.name })} onClick={() => onAction(launch(game))}>
            {t('Play')}
          </Button>
        )}
        <IconButton label={hidden ? t('Show {{game}} again', { game: game.name }) : t('Hide {{game}}', { game: game.name })} className="text-ink-dim @xl:flex-none!" onClick={() => onHide(!hidden)}>
          {hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
        </IconButton>
      </div>
    </li>
  )
}
