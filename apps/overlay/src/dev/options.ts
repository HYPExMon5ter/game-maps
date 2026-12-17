// What the made-up game is like, from the page's address or `window.fixture({ … })`.

import type { SavedSettings } from '../settings/model'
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
  /** The time in the game, "21:40"; null in a game that doesn't say. */
  clock: string | null
  palette: Palette | null
  mode: OverlayMode
  /** Nobody moves. */
  still: boolean
  /** Saved UI settings (see `settings/model`). */
  settings: SavedSettings
}

const one = <T extends string>(value: string | null, of: readonly T[], otherwise: T): T => of.find((o) => o === value) ?? otherwise

/** "30e0a0,10202a,e8f4f0" (accent, surface, ink), with or without "#". */
function palette(text: string | null): Palette | null {
  const [accent, surface, ink] = (text ?? '').split(',').map((c) => c && `#${c.replace('#', '')}`)
  return accent ? { accent, ...(surface && { surface }), ...(ink && { ink }) } : null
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
    clock: q.get('clock') ?? '12:00',
    palette: palette(q.get('palette')),
    mode,
    still: q.has('still'),
    settings: {
      onboarding: { welcomed: true, fogTip: true, star: true },
      fogOfWar: false,
      teleport: true,
      ...(mode === 'pinned' && { hud: { minimap: true } }),
      ...(q.has('theme') && { theme: q.get('theme') as SavedSettings['theme'] }),
      language: (q.get('lang') ?? 'en') as SavedSettings['language'],
      ...settings,
    },
  }
}
