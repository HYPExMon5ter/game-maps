// Which add-ons are on, turning them on and off (with their data's download), loading their
// code and data, and the guide panel's state. Part of the app's main code: nothing here loads
// an add-on until one is on and something asks for it.

import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { activeLocale, useLanguage } from '../i18n'
import type { BuiltinLanguage } from '../i18n/languages'
import { backend } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { gameSettings } from '../settings/model'
import { useSettings } from '../settings/store'
import { currentPack, installedPack, partState, useMapPacksValue, type PartState } from '../state/backendState'
import { addonsSummary, dataParts, partsToRemove, withInstalled, withOn, withRemoved, type AddonsSummary } from './manage'
import { addonsOn } from './registry'
import type { AddonDef, AddonModule } from './types'

const NONE: readonly string[] = []

/** The ids of the add-ons turned on for a game. */
export function useAddonIds(gameId: string | null | undefined): readonly string[] {
  return useSettings((s) => (gameId ? (s.ui.games[gameId]?.addons ?? NONE) : NONE))
}

/** The add-ons turned on for a game. */
export function useAddonsOn(gameId: string | null | undefined): AddonDef[] {
  const ids = useAddonIds(gameId)
  return useMemo(() => addonsOn(gameId, ids), [gameId, ids])
}

/** A game's add-ons: all it has, those installed, on, and not installed yet. */
export function useAddonsSummary(gameId: string | null | undefined): AddonsSummary {
  // The same object while the game's settings don't change (see `gameSettings`).
  const own = useSettings((s) => gameSettings(s.ui, gameId))
  return useMemo(() => addonsSummary(gameId, own), [gameId, own])
}

/** Whether any add-on is on for a game, outside React. */
export function anyAddonOn(gameId: string | null | undefined): boolean {
  return !!gameId && addonsOn(gameId, gameSettings(useSettings.getState().ui, gameId).addons).length > 0
}

/** Where an add-on's data is: none needed is as good as here. */
export function usePartOf(gameId: string | null | undefined, addon: AddonDef): PartState {
  const part = addon.dataPart
  return useMapPacksValue((packs) => (part ? partState(packs.find((p) => p.game_id === gameId), part) : { state: 'installed' }))
}

/** Parts asked for and not answered yet: one click shouldn't start a download twice. */
const asked = new Set<string>()

/** Downloads a game's data part, unless it's here or on its way. */
export function fetchPart(gameId: string, part: string, state: PartState = partState(currentPack(gameId), part)) {
  const key = `${gameId}/${part}`
  if (state.state !== 'available' || asked.has(key)) return
  asked.add(key)
  void backend
    .installMapExtra(gameId, part)
    .catch((e: unknown) => logUiError(`could not download the ${part} data: ${String(e)}`))
    .finally(() => asked.delete(key))
}

/** Installs add-ons for a game and turns them on, downloading the data they need once. Their
 * warnings must have been agreed to. */
export function installAddons(gameId: string, addons: readonly AddonDef[]) {
  const { ui, setGameSettings } = useSettings.getState()
  setGameSettings(gameId, withInstalled(gameSettings(ui, gameId), addons.map((a) => a.id)))
  for (const part of dataParts(addons)) fetchPart(gameId, part)
}

/** Removes add-ons from a game, and the data none of its other installed add-ons needs.
 * Their favourites and recent entries stay, for when they're installed again. */
export function removeAddons(gameId: string, addons: readonly AddonDef[]) {
  const { ui, setGameSettings } = useSettings.getState()
  const after = withRemoved(gameSettings(ui, gameId), addons.map((a) => a.id))
  setGameSettings(gameId, after)
  for (const part of partsToRemove(gameId, addons, after)) {
    if (partState(currentPack(gameId), part).state !== 'installed') continue
    void backend.removeMapExtra(gameId, part).catch((e: unknown) => logUiError(`could not remove the ${part} data: ${String(e)}`))
  }
}

/** Turns installed add-ons of a game on or off. */
export function setAddonsOn(gameId: string, addons: readonly AddonDef[], on: boolean) {
  const { ui, setGameSettings } = useSettings.getState()
  const own = gameSettings(ui, gameId)
  setGameSettings(gameId, withOn(own, addons.map((a) => a.id), on))
  // Data that went missing while it was off (a failed update) comes back.
  if (on) for (const part of dataParts(addons)) fetchPart(gameId, part)
}

// The add-ons manager ------------------------------------------------------------------

/** The game whose add-ons manager is open, in this window. */
export const useAddonsManager = create<{ gameId: string | null }>(() => ({ gameId: null }))

export const openAddonsManager = (gameId: string) => useAddonsManager.setState({ gameId })
export const closeAddonsManager = () => useAddonsManager.setState({ gameId: null })

// Code and data ----------------------------------------------------------------------

const modules = new Map<string, Promise<AddonModule>>()

/** An add-on's code, loaded once. */
export function loadAddon(addon: AddonDef): Promise<AddonModule> {
  let module = modules.get(addon.id)
  if (!module) {
    module = addon.load()
    // A failed load (a lost chunk) is tried again next time.
    module.catch(() => modules.delete(addon.id))
    modules.set(addon.id, module)
  }
  return module
}

/** What an add-on brings, once loaded: its code and data, for a game. */
export interface LoadedAddon {
  addon: AddonDef
  module: AddonModule
  data: unknown
}

export type Loading = { state: 'loading' } | { state: 'ready'; loaded: LoadedAddon[] } | { state: 'missing' } | { state: 'error'; message: string }

/**
 * Loads the code and data of `addons` for a game, again when the language changes or their
 * data arrives. `missing`: the data of one of them isn't here (not downloaded yet, or none
 * published). Loads nothing while `enabled` is false.
 */
export function useLoadedAddons(gameId: string | null | undefined, addons: AddonDef[], enabled = true): Loading {
  const revision = useLanguage()
  // The data parts as they are, as one string: a download's progress shouldn't load again, nor
  // draw again what's loaded.
  const parts = useMapPacksValue((packs) => {
    const pack = packs.find((p) => p.game_id === gameId)
    return addons.map((a) => (a.dataPart ? `${a.dataPart}=${pack?.extras[a.dataPart]?.installed ?? ''}` : '')).join()
  })
  const missing = parts.split(',').some((p) => p.endsWith('='))
  const [state, setState] = useState<{ key: string; loading: Loading } | null>(null)
  const key = `${gameId}|${addons.map((a) => a.id).join()}|${parts}|${revision}`
  useEffect(() => {
    if (!enabled || !gameId || missing || !addons.length) return
    let current = true
    const language = activeLocale()
    void Promise.all(addons.map((addon) => loadOne(addon, gameId, language))).then(
      (loaded) => current && setState({ key, loading: { state: 'ready', loaded } }),
      (e: unknown) => {
        logUiError(`could not load an add-on: ${String(e)}`)
        if (current) setState({ key, loading: { state: 'error', message: String(e) } })
      },
    )
    return () => {
      current = false
    }
    // `key` stands for the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled])
  if (missing) return { state: 'missing' }
  return state?.key === key ? state.loading : { state: 'loading' }
}

async function loadOne(addon: AddonDef, gameId: string, language: BuiltinLanguage): Promise<LoadedAddon> {
  const module = await loadAddon(addon)
  const data = module.data ? await module.data({ gameId, language }) : null
  return { addon, module, data }
}

/** Whether a game's map pack is here at all: without it there's nothing to show an add-on on. */
export const packHere = (gameId: string) => installedPack(gameId) !== null

// The guide panel ------------------------------------------------------------------

interface GuideState {
  open: boolean
  /** The page shown, by id; null: the first. */
  page: string | null
  /** The entry open on it (`<kind>:<id>`). */
  entry: string | null
  /** What was shown before, to go back to. */
  history: { page: string | null; entry: string | null }[]
}

export const useGuide = create<GuideState>(() => ({ open: false, page: null, entry: null, history: [] }))

/** At most this many steps back are kept. */
const HISTORY = 50

/** Shows a page, and an entry on it, keeping what was shown to go back to. */
export function showInGuide(page: string | null, entry: string | null) {
  useGuide.setState((s) => {
    const same = s.page === page && s.entry === entry
    const history = s.open && !same ? [...s.history, { page: s.page, entry: s.entry }].slice(-HISTORY) : s.history
    return { open: true, page, entry, history }
  })
}

/** Whether the guide is over the map: it's open and an add-on of the game is on. */
export function useGuideShown(gameId: string | null | undefined): boolean {
  const open = useGuide((s) => s.open)
  return useAddonsOn(gameId).length > 0 && open
}

export function closeGuide() {
  useGuide.setState({ open: false })
}

export function toggleGuide() {
  useGuide.setState((s) => ({ open: !s.open }))
}

/** Back to what was shown before. Whether there was something. */
export function guideBack(): boolean {
  const { history } = useGuide.getState()
  const last = history.at(-1)
  if (!last) return false
  useGuide.setState({ ...last, history: history.slice(0, -1) })
  return true
}

/** Recent entries, the latest first, at most this many. */
export const RECENT = 24

/** `recent` with `entry` first. */
export function withRecent(recent: readonly string[], entry: string): string[] {
  return [entry, ...recent.filter((e) => e !== entry)].slice(0, RECENT)
}

/** Keeps an entry in a game's Recent. */
export function noteRecent(gameId: string, entry: string) {
  const { ui, setGameSettings } = useSettings.getState()
  const recent = gameSettings(ui, gameId).guideRecent
  if (recent[0] !== entry) setGameSettings(gameId, { guideRecent: withRecent(recent, entry) })
}

/** Stars or unstars an entry. */
export function toggleFavorite(gameId: string, entry: string) {
  const { ui, setGameSettings } = useSettings.getState()
  const favorites = gameSettings(ui, gameId).guideFavorites
  setGameSettings(gameId, { guideFavorites: favorites.includes(entry) ? favorites.filter((e) => e !== entry) : [...favorites, entry] })
}
