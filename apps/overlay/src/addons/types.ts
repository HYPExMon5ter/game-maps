// What an add-on is and what it can add to the app. The registry (`registry.ts`) holds every
// add-on as data; an add-on's code is a module of its own (`AddonModule`), brought in by its
// `load` only once it's turned on and something needs it. See docs/architecture.md → Add-ons.

import type { LucideIcon } from 'lucide-react'
import type { ComponentType } from 'react'
import type { BuiltinLanguage } from '../i18n/languages'
import type { GameDefinition, Pin } from '../lib/game'

/** An add-on as the app knows it before any of its code is loaded. */
export interface AddonDef {
  id: string
  /** The games it's for, by id. */
  games: readonly string[]
  /** Its name and what it does: messages, translated where they're shown. */
  name: string
  description: string
  icon: LucideIcon
  /** The optional map pack part its data comes in (see `EXTRAS` in `src-tauri/src/mappacks.rs`),
   * downloaded when the first add-on that needs it is turned on. */
  dataPart?: string
  /** Shown before it's turned on, to agree to (a message). */
  warning?: string
  /** Which pins its card section is for: asked before its code is loaded, so it must be cheap. */
  pins?: (pin: Pin) => boolean
  /** Whether it adds results to the map's search. */
  searches?: boolean
  load: () => Promise<AddonModule>
}

/** What turning an add-on on brings in. Everything is optional. */
// oxlint-disable-next-line typescript/no-explicit-any -- each add-on has data of its own shape
export interface AddonModule<D = any> {
  /** Loads the add-on's data for a game, in a language. Add-ons on the same data part share
   * what's loaded: the module keeps it. */
  data?: (ctx: DataContext) => Promise<D>
  /** Pages of the guide panel. Pages with the same `id` are one page that several add-ons
   * share (shown while any of them is on). */
  pages?: GuidePage<D>[]
  /** A section of a pin's card, for the pins `AddonDef.pins` lets through. Renders nothing
   * when it has nothing to say about the pin. */
  PinSection?: ComponentType<PinSectionProps<D>>
  /** Entries matching a search of the map's search box, best first. Add-ons that share their
   * data and this function are searched once: it finds the entries of all of them that are
   * `on`. */
  search?: (data: D, query: string, on: ReadonlySet<string>) => GuideHit[]
  /** Who made what it shows and its licences, behind the guide panel's About button. Add-ons
   * that share one show it once. */
  About?: ComponentType
}

export interface DataContext {
  gameId: string
  language: BuiltinLanguage
}

/** A page of the guide panel. */
export interface GuidePage<D> {
  /** Unique across a game's add-ons, except for pages they share. */
  id: string
  /** A message. */
  title: string
  icon: LucideIcon
  /** The kinds of entry (`<kind>:<id>`) it opens. */
  kinds?: readonly string[]
  Component: ComponentType<GuidePageProps<D>>
}

export interface GuidePageProps<D> {
  game: GameDefinition
  data: D
  /** The entry open on this page (`<kind>:<id>`), if any. */
  entry: string | null
  /** The add-ons turned on for the game: a shared page leaves out what's of the others. */
  on: ReadonlySet<string>
  nav: GuideNav
  backend: AddonBackend
}

export interface PinSectionProps<D> {
  game: GameDefinition
  pin: Pin
  data: D
  on: ReadonlySet<string>
  nav: GuideNav
}

/** Moving around the guide and the map, from a page or a pin card. */
export interface GuideNav {
  /** Opens an entry (`<kind>:<id>`) on the page that has its kind, and keeps it in Recent. */
  open(entry: string): void
  /** Goes to a page, at its start. */
  page(id: string): void
  /** Back to what was open before. Whether there was something. */
  back(): boolean
  /** Shows only the pins `match` lets through on the map, under `label` in the legend, and
   * closes the guide. How many pins there are. */
  showOnMap(label: string, match: (pin: Pin) => boolean): number
  /** Closes the guide panel. */
  close(): void
}

/** The app's backend, for add-ons that act on the game (through the agent). */
export interface AddonBackend {
  /** Calls a backend command (see `src-tauri`). */
  call<T>(command: string, args?: Record<string, unknown>): Promise<T>
  /** Whether the game is running with the agent in it. */
  connected: boolean
}

/** An entry found by the map's search. */
export interface GuideHit {
  /** `<kind>:<id>` */
  entry: string
  title: string
  /** What it is: "Tools", "Recipe"... */
  kind: string
  /** A picture's address, if it has one. */
  image?: string
}

/** `<kind>:<id>` as its parts. */
export function entryParts(entry: string): { kind: string; id: string } {
  const i = entry.indexOf(':')
  return i < 0 ? { kind: '', id: entry } : { kind: entry.slice(0, i), id: entry.slice(i + 1) }
}
