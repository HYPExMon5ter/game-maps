// What the made-up game is like, from the page's address or `window.fixture({ … })`.

import type { UpdateState } from '../lib/backend'
import type { SavedSettings } from '../settings/model'
import type { ScreenKind } from '../lib/backend'
import type { OverlayMode, Palette, WorldKind } from '../lib/protocol'

export interface Options {
  game: string
  /** How many are in the world, the player included: 1 to 40. */
  people: number
  /** Which of the others use the app too. */
  app: 'some' | 'all' | 'none'
  /** What their apps say to being asked. `mixed`: some yes, some no, some nothing. */
  answers: 'yes' | 'no' | 'none' | 'mixed'
  /** How many of them ask the player something, one after the other. */
  requests: number
  /** Whose world it is: what the game lets the player do depends on it. */
  world: WorldKind
  /** The world's name, as the game calls it. */
  name: string
  /** The world's id. A generated world's map is the one under it in `GAME_MAPS_WORLDS`. */
  id: string
  /** Which of the map's areas the player starts in, by its name (see `GameMap.areas`). */
  area: string | null
  /** The time in the game, "21:40"; null in a game that doesn't say. */
  clock: string | null
  palette: Palette | null
  /** Milestones the world has reached, by the keys of the game's checklist (`defeated_eikthyr`). */
  progress: string[]
  mode: OverlayMode
  /** How far the app is with the game. `waiting`: it isn't running. */
  link: 'connected' | 'connecting' | 'ready' | 'error' | 'waiting'
  /** The games' maps: all there, or each in another state. */
  packs: 'here' | 'mixed'
  update: UpdateState['state']
  /** What's in the way of the game, with commas between: `needs_admin`, `map_outdated`… */
  checks: string[]
  /** How many creatures are around the player. */
  creatures: number
  /** Companions with a tracker of their own, and other markers on the game's map. */
  markers: boolean
  /** How many pings friends made. */
  pings: number
  /** What's tracked from the start: the nearest place, the place with the longest name, a player or a companion. */
  track: 'place' | 'long' | 'player' | 'companion' | null
  /** The player teleported once already, so there's somewhere to go back to. */
  back: boolean
  /** Which way the game's camera looks, in degrees; null: with the player. */
  look: number | null
  /** How far the game's camera looks down, in degrees (up when less than 0). */
  pitch: number
  /** The address of a picture behind what's drawn over the game. */
  behind: string | null
  /** What it's looked at on, as the system says. The app only asks on Linux (see `lib/screen`). */
  screen: ScreenKind
  /** Nobody moves. */
  still: boolean
  /** The player is dead: the game shows its own death screen. */
  dead: boolean
  /** A controller was used last, so its hints and focus show (until the mouse moves). */
  controller: boolean
  /** How many snapshots come a second: 30 as on the map, up to 120 while something is drawn over the game. */
  hz: number
  /** The games found installed, by id with commas between: all, none, or looking went wrong. */
  installed: 'all' | 'none' | 'failed' | string[]
  /** Saved UI settings (see `settings/model`). */
  settings: SavedSettings
}

const one = <T extends string | null>(value: string | null, of: readonly T[], otherwise: T): T => of.find((o) => o === value) ?? otherwise

/** "30e0a0,10202a,e8f4f0" (accent, surface, ink), with or without "#". */
function palette(text: string | null): Palette | null {
  const [accent, surface, ink] = (text ?? '').split(',').map((c) => c && `#${c.replace('#', '')}`)
  return accent ? { accent, ...(surface && { surface }), ...(ink && { ink }) } : null
}

function installed(text: string | null): Options['installed'] {
  if (text === null || text === 'all') return 'all'
  if (text === 'none' || text === 'failed') return text
  return text.split(',')
}

export function readOptions(search: string): Options {
  const q = new URLSearchParams(search)
  const mode = one(q.get('mode'), ['open', 'pinned', 'hidden'], 'open')
  const settings = JSON.parse(q.get('settings') ?? '{}') as SavedSettings
  return {
    game: q.get('game') ?? 'sons-of-the-forest',
    people: Math.min(40, Math.max(1, Number(q.get('people') ?? 4))),
    app: one(q.get('app'), ['some', 'all', 'none'], 'some'),
    answers: one(q.get('answers'), ['yes', 'no', 'none', 'mixed'], 'mixed'),
    requests: Number(q.get('requests') ?? 0),
    world: one(q.get('world'), ['hosted', 'joined', 'single_player'], 'hosted'),
    name: q.get('name') ?? 'Made-up world',
    id: q.get('id') ?? 'fixture',
    area: q.get('area'),
    clock: q.get('clock') ?? '12:00',
    palette: palette(q.get('palette')),
    progress: q.get('progress')?.split(',') ?? [],
    mode,
    link: one(q.get('link'), ['connected', 'connecting', 'ready', 'error', 'waiting'], 'connected'),
    packs: one(q.get('packs'), ['here', 'mixed'], 'here'),
    update: one(q.get('update'), ['available', 'downloading', 'installing', 'checking', 'error', 'disabled'], 'up_to_date'),
    checks: q.get('checks')?.split(',') ?? [],
    creatures: Number(q.get('creatures') ?? 0),
    markers: q.has('markers'),
    pings: Number(q.get('pings') ?? 0),
    track: one(q.get('track'), ['place', 'long', 'player', 'companion', null], null),
    back: q.has('back'),
    look: q.has('look') ? Number(q.get('look')) : null,
    pitch: Number(q.get('pitch') ?? 0),
    behind: q.get('behind'),
    screen: one(q.get('screen'), ['desktop', 'handheld', 'tv'], 'desktop'),
    still: q.has('still'),
    dead: q.has('dead'),
    controller: q.has('controller'),
    hz: Math.min(120, Math.max(1, Number(q.get('hz') ?? 30))),
    installed: installed(q.get('installed')),
    settings: {
      onboarding: { welcomed: true, fogTip: true, star: true, gamesFound: !q.has('found-note') },
      fogOfWar: false,
      teleport: true,
      ...(mode === 'pinned' && { hud: { minimap: true } }),
      ...(q.has('theme') && { theme: q.get('theme') as SavedSettings['theme'] }),
      language: (q.get('lang') ?? 'en') as SavedSettings['language'],
      ...settings,
    },
  }
}
