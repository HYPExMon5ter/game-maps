// Everyone in the world beside the player, as the interface lists them: who they are, how
// they can be moved, and in which order. Where they are isn't in here: that changes with
// every snapshot (see `usePositionText`), and a list only when someone comes or goes.

import { selectGathersPlayers, selectMovesPlayers, useStore, type AppState } from '../../state/store'
import { eachMover } from '../movers'
import { wayToMove, type Way } from '../moving'
import { companionNeedsHelp, companionStatus } from '../companions'
import { t } from '../../i18n'
import { myName, teleportPeers, useSyncStore, type Peer } from '../sync/sync'

export interface Person {
  id: string
  name: string
  /** Tells people with the same name apart, from 1; `null` while there's only one. */
  nth: number | null
  kind: 'player' | 'companion'
  /** CSS colour, as on the map. */
  color: string
  /** What their picture goes by (see `selectPortrait`). */
  character?: string
  /** How they can be brought or sent; `null` when nobody can. Companions take orders instead. */
  way: Way['kind'] | null
  /** Their copy of the app, when they have one. */
  peerId?: string
  /** A companion who's hurt or running out of something. */
  needsHelp: boolean
}

/** The player themselves, where an id stands for someone on the map. */
export const YOU = 'you'

/** A friend with the app whom the game doesn't list: there, but nobody knows where. */
export const isPeerOnly = (id: string) => id.startsWith('peer:')

/** The name with the number that tells it from others like it. */
export const personLabel = (p: Pick<Person, 'name' | 'nth'>) => (p.nth === null ? p.name : `${p.name} ${p.nth}`)

/** For a face without a picture: the first letters of a name's first two words, or of a single one. `one`: only one letter. */
export function lettersOf(name: string, one = false): string {
  const words = name.split(/[\s_.-]+/).filter(Boolean)
  const first = [...(words[0] ?? name)]
  if (one || /\p{Script=Han}/u.test(first[0] ?? '')) return (first[0] ?? '').toLocaleUpperCase()
  return (words.length < 2 ? first.slice(0, 2).join('') : first[0] + [...words[1]][0]).toLocaleUpperCase()
}

// The list ---------------------------------------------------------------------------

type Source = Pick<AppState, 'status' | 'snapshot'>

/** The number each person got when they were first seen, so it never changes while they play. */
const numbers = new Map<string, { name: string; nth: number }>()

function numberFor(id: string, name: string): number {
  const known = numbers.get(id)
  if (known?.name === name) return known.nth
  const taken = new Set([...numbers.values()].filter((n) => n.name === name).map((n) => n.nth))
  let nth = 1
  while (taken.has(nth)) nth++
  numbers.set(id, { name, nth })
  return nth
}

function needsHelp(snapshot: Source['snapshot'], name: string, kind: Person['kind']): boolean {
  const status = kind === 'companion' ? companionStatus(snapshot, name) : undefined
  return !!status && companionNeedsHelp(status)
}

function build(s: Source, peers: Record<string, Peer>): Person[] {
  const people: Person[] = []
  const listed = new Set<string>()
  eachMover(s.snapshot, (id, name, kind, color, _position, character) => {
    const way = kind === 'player' ? wayToMove(s, peers, { name }) : null
    const peer = kind === 'player' ? Object.values(peers).find((p) => p.name === name) : undefined
    if (peer) listed.add(peer.id)
    people.push({ id, name, nth: null, kind, color, ...(character && { character }), way: way?.kind ?? null, ...(peer && { peerId: peer.id }), needsHelp: needsHelp(s.snapshot, name, kind) })
  })
  // Friends with the app can be asked before the game lists them, or where it lists nobody.
  for (const peer of teleportPeers({ peers })) {
    if (!listed.has(peer.id) && peer.name) people.push({ id: `peer:${peer.id}`, name: peer.name, nth: null, kind: 'player', color: 'var(--color-ink-dim)', way: 'ask', peerId: peer.id, needsHelp: false })
  }
  const here = new Set(people.map((p) => p.id))
  for (const id of numbers.keys()) if (!here.has(id)) numbers.delete(id)
  const count = new Map<string, number>()
  for (const p of people) count.set(p.name, (count.get(p.name) ?? 0) + 1)
  for (const p of people) {
    const nth = numberFor(p.id, p.name)
    if (nth > 1 || count.get(p.name)! > 1) p.nth = nth
  }
  return people
}

/** What the last list was made from. */
let made: { people: Person[]; snapshot: Source['snapshot']; status: Source['status']; moves: boolean; gathers: boolean; peers: Record<string, Peer> } | null = null

/** Whether the snapshot still has the same people, in the same order. */
function samePeople(snapshot: Source['snapshot'], people: Person[]): boolean {
  let i = 0
  let same = true
  eachMover(snapshot, (id, name, kind, color, _position, character) => {
    const p = people[i++]
    if (same && (!p || p.id !== id || p.name !== name || p.color !== color || p.character !== character || p.needsHelp !== needsHelp(snapshot, name, kind))) same = false
  })
  return same && (i === people.length || isPeerOnly(people[i].id))
}

/** Everyone, in the game's order. The same list until someone in it changes: asked with every snapshot. */
export function selectPeople(s: Source): Person[] {
  const { peers } = useSyncStore.getState()
  const { snapshot, status } = s
  if (made && made.snapshot === snapshot && made.status === status && made.peers === peers) return made.people
  const moves = selectMovesPlayers(s)
  const gathers = selectGathersPlayers(s)
  const unchanged = made && made.peers === peers && made.moves === moves && made.gathers === gathers && samePeople(snapshot, made.people)
  made = { people: unchanged ? made!.people : build(s, peers), snapshot, status, moves, gathers, peers }
  return made.people
}

/** Everyone else in the world. Renders again only when someone comes, goes or changes. */
export function usePeople(): Person[] {
  useSyncStore((s) => s.peers)
  return useStore(selectPeople)
}

/** Where the game has no colour for the player: the one of `--color-you`. */
const YOUR_COLOR = '#1f86ff'
let you: Person | null = null

/** The player themselves as a face, also while the game isn't running. The same until it changes. */
export function selectYou(s: Pick<AppState, 'snapshot'>): Person {
  const local = s.snapshot?.local
  const color = local?.color ? `rgb(${local.color.join()})` : YOUR_COLOR
  const name = myName() ?? t('You')
  const character = local?.character ?? undefined
  if (you?.color !== color || you.name !== name || you.character !== character) you = { id: YOU, name, nth: null, kind: 'player', color, ...(character && { character }), way: null, needsHelp: false }
  return you
}

// The order --------------------------------------------------------------------------

const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
const compareNames = (a: Person, b: Person) => byName.compare(a.name, b.name) || (a.nth ?? 0) - (b.nth ?? 0)

export interface Habits {
  /** Ids of those moved lately, the last one first. */
  recent: string[]
  /** Names of those the player keeps in sight. */
  kept: string[]
}

/** Those the player most likely wants first: kept and lately moved, then who can be moved, by name. Companions follow. */
export function byLikelihood(people: Person[], { recent, kept }: Habits): Person[] {
  const rank = (p: Person) => {
    if (p.kind === 'companion') return p.needsHelp ? 2000 : 2001
    if (kept.includes(p.name)) return 0
    const moved = recent.indexOf(p.id)
    if (moved >= 0) return 1 + moved
    return p.way ? 1000 : 1001
  }
  return people.map((p) => ({ p, rank: rank(p) })).sort((a, b) => a.rank - b.rank || compareNames(a.p, b.p)).map(({ p }) => p)
}

/**
 * Who sits where in a row that shows the first `row` people. Nobody changes places while the
 * player looks: those who leave make room, new ones go to the end, and someone kept or just
 * moved takes the seat of whoever is needed least. Returns `seats` itself when nothing changed.
 */
export function takeSeats(seats: string[], people: Person[], row: number, habits: Habits): string[] {
  const order = byLikelihood(people, habits).map((p) => p.id)
  const here = new Set(order)
  const seated = seats.filter((id) => here.has(id))
  const next = [...seated, ...order.filter((id) => !seated.includes(id))]
  const wanted = order.slice(0, Math.min(row, people.filter((p) => habits.recent.includes(p.id) || habits.kept.includes(p.name)).length))
  for (const id of wanted) {
    const from = next.indexOf(id)
    if (from < row) continue
    const free = next.slice(0, row).findLastIndex((other) => !wanted.includes(other))
    if (free < 0) break
    ;[next[free], next[from]] = [next[from], next[free]]
  }
  return next.length === seats.length && next.every((id, i) => id === seats[i]) ? seats : next
}

/** How many of `count` things `each` wide go in `room`, when those left over fold into something `fold` wide. */
export function fitRow(room: number, count: number, each: number, fold: number): number {
  return count * each <= room ? count : Math.max(0, Math.floor((room - fold) / each))
}

export interface Section {
  title: 'recent' | 'rest' | 'companions' | 'unmovable' | null
  people: Person[]
}

/** From this many on, the list puts those moved lately on top and the rest under headings. */
const SECTIONS_FROM = 10
const MAX_RECENT = 6

/** The list of everyone, in parts. */
export function sections(people: Person[], habits: Habits): Section[] {
  const likely = byLikelihood(people, habits)
  const players = likely.filter((p) => p.kind === 'player')
  const movable = players.filter((p) => p.way)
  const unmovable = players.filter((p) => !p.way)
  const companions = likely.filter((p) => p.kind === 'companion')
  if (people.length < SECTIONS_FROM) return [{ title: null, people: [...movable, ...companions, ...unmovable] }]
  const recent = movable.filter((p) => habits.recent.includes(p.id) || habits.kept.includes(p.name)).slice(0, MAX_RECENT)
  const rest = movable.filter((p) => !recent.includes(p)).sort(compareNames)
  const all: Section[] = [
    { title: 'recent', people: recent },
    { title: recent.length ? 'rest' : null, people: rest },
    { title: 'companions', people: companions },
    { title: 'unmovable', people: unmovable },
  ]
  return all.filter((s) => s.people.length > 0)
}

// Search -----------------------------------------------------------------------------

/** Letters as they'd be typed on a keyboard without them: Soren finds Søren, and mila finds Мила. */
const SOUNDS: Record<string, string> = {
  ø: 'o', ł: 'l', đ: 'd', ð: 'd', ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th', ı: 'i',
  а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'i', і: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p',
  р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

const plain = (text: string) =>
  text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{ASCII}]/gu, (c) => SOUNDS[c] ?? c)

/** Those whose name has every word of `query`: the start of a name first, then the start of a word in it. */
export function searchPeople(people: Person[], query: string): Person[] {
  const words = plain(query).split(/\s+/).filter(Boolean)
  if (!words.length) return people
  const score = (p: Person) => {
    const name = plain(personLabel(p))
    let sum = p.way ? 0.5 : 0
    for (const word of words) {
      const at = name.indexOf(word)
      if (at < 0) return 0
      sum += at === 0 ? 3 : /[^\p{L}\p{N}]/u.test(name[at - 1]) ? 2 : 1
    }
    return sum
  }
  return people.map((p) => ({ p, score: score(p) })).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).map(({ p }) => p)
}
