// The games: the one that's running or was played last across the top, the others on a shelf
// below it. Every game has a button for its map, with or without the game running, and one
// for its add-ons where it has some. Only the games installed are there, unless the player
// chose to see all (see `launcherGames`). Games the player doesn't play can be hidden: they go
// to a section of their own at the end, folded away, where they're shown again from. A search
// shows only the games it finds, hidden ones too, all on the shelf.

import { ChevronDown, Download, Eye, EyeOff, Map as MapIcon, Play, Plug, SearchX, Unplug } from 'lucide-react'
import { useEffect, useId, useState, type CSSProperties } from 'react'
import { AddonsButton } from '../addons/AddonsButton'
import { t } from '../i18n'
import { backend, type GameEntry, type PackStatus } from '../lib/backend'
import { formatEnvironment } from '../lib/environment'
import { showLook } from '../lib/theme/theme'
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

/** Hides a game from the launcher, or shows it again. */
function setHidden(game: GameEntry, hide: boolean) {
  const { ui, setUi } = useSettings.getState()
  const others = ui.hiddenGames.filter((id) => id !== game.id)
  setUi({ hiddenGames: hide ? [...others, game.id] : others })
}

export function Games({ games, query, status, packs, onAction, onClearSearch }: { games: GameEntry[]; query: string; status: LinkStatus | null; packs: PackStatus[]; onAction: RunAction; onClearSearch: () => void }) {
  const lastPlayed = useSettings((s) => s.ui.lastPlayed)
  const hiddenIds = useSettings((s) => s.ui.hiddenGames)
  const showAll = useSettings((s) => s.ui.showAllGames)
  const detection = useDetection()
  const runningId = status?.game_id ?? null
  const searching = query.trim() !== ''
  const { shown, hidden } = launcherGames(games, { detection, showAll, hidden: hiddenIds, runningId })
  const [first, ...others] = orderGames(shown, lastPlayed, runningId)
  // The launcher looks like the game that's running, or was played last.
  useEffect(() => showLook(first?.id ?? null), [first?.id])
  const packOf = (game: GameEntry) => packs.find((p) => p.game_id === game.id) ?? null
  const shelf = searching
    ? orderGames([...shown, ...hidden].filter((game) => matchesGame(game, query)), lastPlayed, runningId).map((game) => ({ game, hidden: hidden.includes(game) }))
    : others.map((game) => ({ game, hidden: false }))
  // Until the app has said which games there are, there's nothing to say about them.
  if (!games.length) return null
  return (
    <div className="@container flex flex-col gap-5">
      {searching && !shelf.length && (
        <div className="grid justify-items-center gap-3 py-10 text-center">
          <SearchX className="size-7 text-ink-dim" aria-hidden="true" />
          <p className="text-body text-ink-dim">{t('No game matches “{{query}}”', { query: query.trim() })}</p>
          <Button onClick={onClearSearch}>{t('Clear search')}</Button>
        </div>
      )}
      {first && !searching && <Hero key={first.id} game={first} status={status} pack={packOf(first)} onAction={onAction} />}
      {!first && !searching && (
        <div className="grid justify-items-center gap-1 rounded-card bg-well px-4 py-8 text-center">
          <EyeOff className="mb-1 size-6 text-ink-dim" aria-hidden="true" />
          <p className="text-name font-semibold">{t('Every game is hidden')}</p>
          <p className="text-small text-ink-dim">{t('Show the ones you play again from Hidden games, below.')}</p>
        </div>
      )}
      {shelf.length > 0 && (
        <section aria-labelledby="shelf-title" className="grid gap-3">
          {/* Room on the right for what narrows the list down (game detection's "Show all games"). */}
          <div className="flex min-h-8.5 flex-wrap items-center gap-x-4 gap-y-2">
            <h2 id="shelf-title" className="text-body font-medium text-ink-dim">
              {searching ? t('Games found') : t('Other games')}
            </h2>
          </div>
          {/* Covers keep their size when there are few games, rather than growing to fill the row. */}
          <ul className="grid gap-x-4 gap-y-3 @xl:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] @xl:gap-y-5 @6xl:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]">
            {shelf.map(({ game, hidden }) => (
              <Cover key={game.id} game={game} view={shelfView(game, packOf(game), lastPlayed[game.id])} hidden={hidden} onHide={(h) => setHidden(game, h)} onAction={onAction} />
            ))}
          </ul>
        </section>
      )}
      {hidden.length > 0 && !searching && <HiddenGames games={orderGames(hidden, lastPlayed, null)} openAtFirst={!first} onAction={onAction} />}
    </div>
  )
}

/** The games the player hid, folded away under their names; each can be shown again, or its map opened. */
function HiddenGames({ games, openAtFirst, onAction }: { games: GameEntry[]; openAtFirst: boolean; onAction: RunAction }) {
  const [open, setOpen] = useState(openAtFirst)
  const list = useId()
  return (
    <section aria-labelledby={`${list}-title`} className="rounded-card border border-line">
      <h2 id={`${list}-title`}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={list}
          className="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-card px-3.5 py-2 text-left transition-colors hover:bg-hover touch:min-h-14"
          onClick={() => setOpen(!open)}
        >
          <EyeOff className="size-4 shrink-0 text-ink-dim" aria-hidden="true" />
          <span className="shrink-0 text-name font-semibold">{t('Hidden games')}</span>
          <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-well-strong px-1.5 text-small font-semibold tabular-nums">{games.length}</span>
          {/* What's in it, while it's folded: in one line, cut short where there's no room. */}
          <span className="min-w-0 flex-1 truncate text-small text-ink-dim">{!open && games.map((g) => g.name).join(', ')}</span>
          <ChevronDown className={`size-4 shrink-0 text-ink-dim transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
      </h2>
      {open && (
        <div id={list} className="border-t border-line px-3.5 pt-2 pb-3">
          <p className="pb-2 text-small text-ink-dim">{t("They're left out of the list above. A hidden game still shows while it's running.")}</p>
          <ul className="grid gap-2 @2xl:grid-cols-2 @6xl:grid-cols-3">
            {games.map((game) => (
              <HiddenGame key={game.id} game={game} onAction={onAction} />
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

function HiddenGame({ game, onAction }: { game: GameEntry; onAction: RunAction }) {
  const portrait = artOf(game.id, 'portrait')
  return (
    <li className="flex min-w-0 items-center gap-3 rounded-field bg-well p-2">
      <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-control bg-well-strong" aria-hidden="true">
        {portrait ? <img src={portrait} alt="" draggable={false} loading="lazy" className="size-full object-cover grayscale-[0.6]" /> : <b className="text-small">{game.name.slice(0, 2)}</b>}
      </span>
      <span className="min-w-0 flex-1 text-name leading-tight font-semibold break-words">{game.name}</span>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button small tone="plain" aria-label={t('Map of {{game}}', { game: game.name })} onClick={() => onAction(openMap(game))}>
          {t('Map')}
        </Button>
        <Button small aria-label={t('Show {{game}} again', { game: game.name })} onClick={() => setHidden(game, false)}>
          <Eye className="size-4" aria-hidden="true" /> {t('Show')}
        </Button>
      </div>
    </li>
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
      {/* Wide and low; on a wide screen no higher than leaves room for the shelf below. */}
      <div className="relative h-44 overflow-hidden rounded-card bg-well-strong @xl:aspect-[4/1] @xl:h-auto @xl:max-h-96 @xl:min-h-56 @xl:w-full">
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
          <AddonsButton gameId={game.id} gameName={game.name} labelled className={BIG} />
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
 * one the player hid, found by a search. */
function Cover({ game, view, hidden, onHide, onAction }: { game: GameEntry; view: ShelfView; hidden: boolean; onHide: (hide: boolean) => void; onAction: RunAction }) {
  const portrait = artOf(game.id, 'portrait')
  const open = () => onAction(openMap(game))
  return (
    <li className={`group relative flex min-w-0 items-center gap-3 @xl:row-span-3 @xl:grid @xl:grid-rows-subgrid @xl:items-start @xl:gap-0 ${hidden ? 'opacity-60' : ''}`}>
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
        <AddonsButton gameId={game.id} gameName={game.name} className="text-ink-dim" />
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
        {/* On a cover, in its corner: the actions under it have only the room for two. Out of
            the way until the cover is pointed at or reached, except on a touch screen. */}
        <IconButton
          label={hidden ? t('Show {{game}} again', { game: game.name }) : t('Hide {{game}}', { game: game.name })}
          className={`text-ink-dim @xl:absolute @xl:top-1.5 @xl:right-1.5 @xl:bg-panel/85 @xl:text-ink @xl:shadow-[0_1px_4px_var(--color-shade)] @xl:hover:bg-panel ${
            hidden ? '' : '@xl:opacity-0 @xl:group-hover:opacity-100 @xl:group-focus-within:opacity-100 touch:@xl:opacity-100'
          }`}
          onClick={() => onHide(!hidden)}
        >
          {hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
        </IconButton>
      </div>
    </li>
  )
}
