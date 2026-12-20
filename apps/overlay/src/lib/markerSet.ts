// A map pack's marker set (`icons/markers.json`): the game's own icon for each category, and its
// markers for the player and for friends, all in the game's style (see
// docs/research/marker-spec.md). Packs from before 0.16 have none: categories keep the icons
// game.json gives them, and people their faces.

/** One of the looks the player's own marker comes in, where a game has several (a character). */
export interface PlayerVariant {
  id: string
  name: string
  icon: string
}

export interface MarkerSet {
  /** By category id. */
  categories: Record<string, string>
  /** The player's own marker; the first of `players` where there are several. */
  player?: string
  /** Other players. */
  friend?: string
  /** The looks the player can pick from for their own marker, first the one it has by default. */
  players: PlayerVariant[]
  /** People's markers drawn pointing up that turn the way their person looks (an arrow), where
   * the rest (a pin, a figure) stay upright. */
  pointing: string[]
}

/** Only the set's own pictures, in the pack: never an address from the file. A white symbol is
 * `marker-<slot>`, darkened on a light frame; art in its own colours is `item-marker-<slot>`,
 * drawn the way item pictures are (see `iconStyle`). */
const REF = /^game:(?:item-)?marker-[A-Za-z0-9_-]+$/
const ID = /^[a-z0-9-]+$/

const ref = (value: unknown): string | undefined => (typeof value === 'string' && REF.test(value) ? value : undefined)

/** One of a marker set's own pictures, which sits inside a face rather than filling it. */
export const isMarkerArt = (icon: string): boolean => REF.test(icon)

/** A marker set from what `icons/markers.json` holds; what doesn't fit is left out. */
export function parseMarkerSet(raw: unknown): MarkerSet | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const file = raw as Record<string, unknown>
  const categories: Record<string, string> = {}
  if (file.categories && typeof file.categories === 'object' && !Array.isArray(file.categories)) {
    for (const [id, value] of Object.entries(file.categories)) {
      const icon = ref(value)
      if (icon && ID.test(id)) categories[id] = icon
    }
  }
  const players: PlayerVariant[] = []
  if (Array.isArray(file.players)) {
    for (const entry of file.players as unknown[]) {
      if (!entry || typeof entry !== 'object') continue
      const { id, name, icon } = entry as Record<string, unknown>
      const art = ref(icon)
      if (typeof id === 'string' && ID.test(id) && typeof name === 'string' && name.trim() && art && !players.some((p) => p.id === id)) {
        players.push({ id, name: name.trim(), icon: art })
      }
    }
  }
  const player = ref(file.player) ?? players[0]?.icon
  const friend = ref(file.friend)
  const people = new Set([player, friend, ...players.map((p) => p.icon)])
  const pointing = Array.isArray(file.pointing) ? [...new Set((file.pointing as unknown[]).map(ref).filter((r): r is string => !!r && people.has(r)))] : []
  return { categories, players, pointing, ...(player && { player }), ...(friend && { friend }) }
}

/** A look to pick in the settings: `id` null for the set's own player marker. */
export interface PlayerLook {
  id: string | null
  /** Null for the set's own marker, which the app names. */
  name: string | null
  icon: string
}

/** What the player can pick their marker from: the set's own first, unless it's one of the looks. */
export function playerLooks(set: MarkerSet | undefined): PlayerLook[] {
  if (!set) return []
  const own = set.player && !set.players.some((p) => p.icon === set.player) ? [{ id: null, name: null, icon: set.player }] : []
  return [...own, ...set.players]
}

/** The player's own marker: the look they picked, while the pack still has it. */
export function playerMarker(set: MarkerSet | undefined, picked: string | null | undefined): string | undefined {
  return (picked && set?.players.find((p) => p.id === picked)?.icon) || set?.player
}
