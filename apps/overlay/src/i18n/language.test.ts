import { afterEach, describe, expect, it } from 'vitest'
import { activeLocale, errorText, languageRevision, languageTemplate, MAX_LANGUAGE_BYTES, parseLanguageFile, readLanguagePack, selectGameTerms, selectLanguage, t } from '.'
import { CHOOSE_LANGUAGE, detectLanguage, LANGUAGE_IDS } from './languages'
import { pinDescription, pinLines, pinName } from './pins'
import { readSettings } from '../settings/model'
import { searchPins } from '../lib/search'
import type { Category, Pin } from '../lib/game'
import ru from './ru.json'
import zh from './zh-CN.json'
import es from './es.json'
import pt from './pt-BR.json'
import terms from './terms.json'

afterEach(async () => {
  selectGameTerms(null)
  await selectLanguage('en', null)
})

it('localizes both native and JavaScript errors while retaining unknown diagnostics', async () => {
  await selectLanguage('ru')
  const key = 'the map changed to another world'
  expect(errorText(key)).not.toBe(key)
  expect(errorText(new Error(key))).toBe(t(key))
  expect(errorText(new Error('Unknown ID 42'))).toBe('Unknown ID 42')
})

describe('interface language', () => {
  it.each([
    ['ru-RU', 'ru'], ['ru_KZ', 'ru'], ['en-GB', 'en'], ['pt-PT', 'pt-BR'], ['es-MX', 'es'],
    ['zh', 'zh-CN'], ['zh-SG', 'zh-CN'], ['zh-Hans-HK', 'zh-CN'], ['zh-TW', null],
    ['zh-Hant', null], ['de-DE', null], ['not a locale', null], ['', null],
  ])('matches %s and asks when no suitable translation is available', (locale, expected) => {
    expect(detectLanguage(locale)).toBe(expected)
    expect(readSettings(null, [], locale).settings.language).toBe(expected)
  })

  it('leaves existing preferences alone and remembers a manual choice', () => {
    const saved = { opacity: 0.63, pinSize: 1.25, fogOfWar: false, games: { game: { gameMap: false } } }
    expect(readSettings(saved, ['game'], 'ru').settings).toMatchObject({ ...saved, language: 'en' })
    expect(readSettings({ ...saved, language: 'es' }, [], 'en').settings.language).toBe('es')
  })

  it('ships matching message keys and placeholders and round-trips every template', async () => {
    for (const [base, messages] of Object.entries({ ru, 'zh-CN': zh, es, 'pt-BR': pt })) {
      expect(Object.keys(messages).sort()).toEqual(Object.keys(ru).sort())
      expect((await readLanguagePack({ name: base, base, messages })).messages).toEqual(messages)
    }
    for (const locale of LANGUAGE_IDS) {
      const template = await languageTemplate(locale)
      expect(await parseLanguageFile(JSON.stringify(template))).toEqual(template)
      await selectLanguage(locale)
      expect(t('Settings')).toBe(template.messages.Settings)
      expect(t(CHOOSE_LANGUAGE.en)).toBe(CHOOSE_LANGUAGE[locale])
      expect(t('Missing string {{key}}', { key: '{{name}}' })).toBe('Missing string {{name}}')
    }
  })

  it('keeps the old text whole until the new one is loaded, and only the last choice counts', async () => {
    await selectLanguage('es')
    const before = languageRevision()
    const slower = selectLanguage('ru')
    expect([activeLocale(), t('Settings')]).toEqual(['es', es.Settings])
    await Promise.all([slower, selectLanguage('pt-BR')])
    expect([activeLocale(), t('Settings')]).toEqual(['pt-BR', pt.Settings])
    expect(languageRevision()).toBe(before + 1)
  })

  it('imports partial dictionaries, uses the base for untranslated strings and treats player text as literal', async () => {
    const pack = await parseLanguageFile('﻿' + JSON.stringify({ name: 'Test', base: 'ru', messages: { 'Found: {{names}}': '✓ {{names}}', Obsolete: 'Old' } }))
    await selectLanguage('custom', pack)
    expect(activeLocale()).toBe('ru')
    expect(t('Settings')).toBe('Настройки')
    expect(t('Found: {{names}}', { names: '$t(Settings) {{name}} <img>' })).toBe('✓ $t(Settings) {{name}} <img>')
    expect(t('Obsolete')).toBe('Obsolete')
    await selectLanguage('custom', null)
    expect(t('Settings')).toBe('Settings')
  })

  it('rejects malformed, oversized and unsafe imports before changing the current language', async () => {
    await selectLanguage('es')
    await expect(parseLanguageFile('{')).rejects.toThrow()
    await expect(parseLanguageFile('字'.repeat(MAX_LANGUAGE_BYTES / 2))).rejects.toThrow()
    for (const messages of [{}, [], { Settings: {} }, { Settings: '$t(Quit)' }, { Settings: '{{extra}}' }, { 'Found: {{names}}': 'Missing' }]) {
      await expect(readLanguagePack({ name: 'Example', base: 'en', messages })).rejects.toThrow()
    }
    expect(activeLocale()).toBe('es')
  })
})

it("uses a game's own words for its names, and an imported translation over both", async () => {
  for (const [game, languages] of Object.entries(terms)) {
    for (const [language, own] of Object.entries(languages)) {
      for (const key of Object.keys(own)) expect(Object.hasOwn(ru, key), `${game} ${language} ${key}`).toBe(true)
    }
  }
  await selectLanguage('ru')
  const general = t('Sunny')
  const before = languageRevision()
  selectGameTerms('grounded-2')
  expect(languageRevision()).toBe(before + 1)
  expect(t('Sunny')).toBe('Солнышко')
  expect(t('Settings')).toBe(ru.Settings)
  await selectLanguage('custom', { name: 'Mine', base: 'ru', messages: { Sunny: 'Санни' } })
  expect([t('Sunny'), t('Waypoint')]).toEqual(['Санни', 'Путевая метка'])
  await selectLanguage('en', null)
  expect(t('Sunny')).toBe('Sunny')
  await selectLanguage('ru')
  selectGameTerms('valheim')
  expect(t('Sunny')).toBe(general)
})

it('searches in both languages across switches without translating player text or changing ids', async () => {
  const pin: Pin = { id: 'a', name: 'Target', category: 'a', position: { x: 1, y: 2, z: 3 }, description: 'Level 5' }
  const pins = [pin]
  const categories: Category[] = [{ id: 'a', name: 'Tracking', color: '#fff', icon: 'builtin:map', visible: true }]
  const find = (query: string) => searchPins(pins, [], categories, query)
  expect(find('目标')).toEqual([])
  await selectLanguage('zh-CN')
  expect(find('目标')).toEqual(['a'])
  expect(find('标')).toEqual(['a'])
  expect(find('target')).toEqual(['a'])
  expect(pinDescription(pin)).toBe('等级 5')
  await selectLanguage('ru')
  expect(find('цель')).toEqual(['a'])
  expect(find('目标')).toEqual([])
  expect(pinName({ ...pin, custom: true })).toBe('Target')
  expect(pinName({ ...pin, category: 'friends' })).toBe('Target')
  expect(pinName({ ...pin, category: 'portal' })).toBe('Target')
  expect(pinDescription({ ...pin, custom: true })).toBe('Level 5')
  expect(pin.name).toBe('Target')
})

it('takes the lines of a description that list items apart, and leaves the rest as text', () => {
  const pin: Pin = { id: 'b', name: 'Chest', category: 'cache', position: { x: 0, y: 0, z: 0 }, description: 'Inside a chest\nContains: Gum Nugget ×2, Sap\nMay hold: Brittle Plating ×3' }
  expect(pinLines(pin)).toEqual([
    'Inside a chest',
    { label: 'Contains', items: [{ name: 'Gum Nugget', count: 2 }, { name: 'Sap', count: 1 }], text: 'Contains: Gum Nugget ×2, Sap', upTo: false },
    { label: 'May hold', items: [{ name: 'Brittle Plating', count: 3 }], text: 'May hold: Brittle Plating ×3', upTo: true },
  ])
  expect(pinLines({ ...pin, custom: true })).toEqual([pin.description])
})
