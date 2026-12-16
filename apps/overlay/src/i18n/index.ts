import { createInstance } from 'i18next'
import { useSyncExternalStore } from 'react'
import { isBuiltin, type BuiltinLanguage, type Language } from './languages'
import terms from './terms.json'

type Messages = Record<string, string>

export interface LanguagePack {
  name: string
  base: BuiltinLanguage
  messages: Messages
}

/** Only the chosen language is loaded: together they're larger than the rest of the launcher. */
const catalogs: Record<BuiltinLanguage, () => Promise<Messages>> = {
  en: async () => ({}),
  ru: () => import('./ru.json').then((m) => m.default),
  'zh-CN': () => import('./zh-CN.json').then((m) => m.default),
  es: () => import('./es.json').then((m) => m.default),
  'pt-BR': () => import('./pt-BR.json').then((m) => m.default),
}
/** Every catalog has the same message ids. English has no file, so it borrows another's. */
const messageIds = (base: BuiltinLanguage) => catalogs[base === 'en' ? 'ru' : base]()
/** Names one game translates its own way, or that mean something else there. */
const gameTerms: Record<string, Partial<Record<BuiltinLanguage, Messages>>> = terms

// Fills in the values of a message. The catalogs stay here, where plain lookups are quicker.
const engine = createInstance()
void engine.init({ initAsync: false, interpolation: { escapeValue: false, skipOnVariables: true } })

export const LANGUAGE_PACK_KEY = 'language-pack'
export const MAX_LANGUAGE_BYTES = 1024 * 1024
let custom: LanguagePack | null = null
let selected: Language = 'en'
let current: Messages = {}
let termsGame: string | null = null
/** The shown game's own words in this language. */
let own: Messages | undefined
/** The latest choice, shown once its catalog is here. */
let wanted: { language: Language; pack: LanguagePack | null } = { language: 'en', pack: null }
let revision = 0
let nameOrder = new Intl.Collator('en', { numeric: true }).compare
const listeners = new Set<() => void>()
const subscribe = (listen: () => void) => {
  listeners.add(listen)
  return () => { listeners.delete(listen) }
}

export const languageRevision = () => revision
export const useLanguage = () => useSyncExternalStore(subscribe, languageRevision)
/** Updates sorted lists for a replacement translation even if its base language is unchanged. */
export const useNameOrder = () => useSyncExternalStore(subscribe, () => nameOrder)
export const languagePack = () => custom
export const activeLocale = (): BuiltinLanguage => selected === 'custom' ? custom?.base ?? 'en' : selected

/** Settings arrive in each window independently. A missing or deleted pack falls back to English.
 * The text changes all at once when the catalog is here, unless something else was chosen since. */
export async function selectLanguage(language: Language | null, pack: LanguagePack | null = wanted.pack) {
  const choice = { language: language ?? 'en', pack }
  wanted = choice
  const messages = await catalogs[choice.language === 'custom' ? pack?.base ?? 'en' : choice.language]()
  if (choice !== wanted || (selected === choice.language && custom === pack && revision > 0)) return
  selected = choice.language
  custom = pack
  current = messages
  const locale = activeLocale()
  nameOrder = new Intl.Collator(locale, { numeric: true }).compare
  if (typeof document !== 'undefined') document.documentElement.lang = locale
  changed()
}

function changed() {
  own = ownTerms()
  revision++
  for (const listen of listeners) listen()
}

const ownTerms = () => termsGame === null ? undefined : gameTerms[termsGame]?.[activeLocale()]

/** The game whose own words come first from now on. */
export function selectGameTerms(gameId: string | null) {
  termsGame = gameId
  if (ownTerms() !== own) changed()
}

type Values = Record<string, string | number>

/** English is the stable message id and fallback. Player-provided values are data,
 * never i18next options or HTML. Plain lookups also serve high-volume map labels. */
export function t(key: string, values?: Values): string {
  const messages = selected === 'custom' && custom && Object.hasOwn(custom.messages, key) ? custom.messages
    : own && Object.hasOwn(own, key) ? own : current
  const text = Object.hasOwn(messages, key) ? messages[key] : key
  if (!values) return text
  return engine.services.interpolator.interpolate(text, values, activeLocale(), {})
}

/** Native commands reject with strings, while the UI throws Error objects. */
export function errorText(error: unknown) {
  return t(error instanceof Error ? error.message : String(error))
}

export async function languageTemplate(base: BuiltinLanguage): Promise<LanguagePack> {
  const [ids, translated] = await Promise.all([messageIds(base), catalogs[base]()])
  const messages = Object.fromEntries(Object.keys(ids).map((key) => [key, translated[key] ?? key]))
  return { name: 'My language', base, messages }
}

function placeholders(text: string) {
  return (text.match(/\{\{[a-zA-Z0-9_]+\}\}/g) ?? []).sort().join('|')
}

/** Only literal, known messages. Reject broken substitutions before replacing a working pack. */
export async function readLanguagePack(value: unknown): Promise<LanguagePack> {
  const invalid = () => new Error(t('Choose a Game Maps language file'))
  if (!value || typeof value !== 'object') throw invalid()
  const { name, base, messages } = value as Partial<LanguagePack>
  if (typeof name !== 'string' || !name.trim() || name.length > 64 || !isBuiltin(base) || !messages || typeof messages !== 'object' || Array.isArray(messages)) throw invalid()
  const ids = await messageIds(base)
  const checked: Messages = {}
  for (const [key, text] of Object.entries(messages)) {
    if (!Object.hasOwn(ids, key)) continue
    if (typeof text !== 'string' || !text.trim() || text.length > 4096 || placeholders(text) !== placeholders(key) ||
        /\{\{|\}\}|\$t\(/.test(text.replace(/\{\{[a-zA-Z0-9_]+\}\}/g, ''))) {
      throw new Error(t('Check the translation for “{{key}}”', { key }))
    }
    checked[key] = text
  }
  if (!Object.keys(checked).length) throw invalid()
  return { name: name.trim(), base, messages: checked }
}

export async function parseLanguageFile(text: string): Promise<LanguagePack> {
  if (new TextEncoder().encode(text).length > MAX_LANGUAGE_BYTES) throw new Error(t('Language files must be 1 MB or smaller'))
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    throw new Error(t('The language file is not valid JSON'))
  }
  return readLanguagePack(data)
}
