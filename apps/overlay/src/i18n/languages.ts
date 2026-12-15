/** Steam's five most-used interface languages, presented in their own scripts. */
export const LANGUAGES = {
  en: 'English',
  'zh-CN': '简体中文',
  ru: 'Русский',
  es: 'Español',
  'pt-BR': 'Português (Brasil)',
} as const

export type BuiltinLanguage = keyof typeof LANGUAGES

/** Asked in every language at once, before one is chosen and its catalog loaded. */
export const CHOOSE_LANGUAGE: Record<BuiltinLanguage, string> = {
  en: 'Choose your language',
  'zh-CN': '请选择语言',
  ru: 'Выберите язык',
  es: 'Elige tu idioma',
  'pt-BR': 'Escolha seu idioma',
}

export type Language = BuiltinLanguage | 'custom'
export const LANGUAGE_IDS = Object.keys(LANGUAGES) as BuiltinLanguage[]

export function isBuiltin(value: unknown): value is BuiltinLanguage {
  return typeof value === 'string' && Object.hasOwn(LANGUAGES, value)
}

/** Match regional variants, but ask readers of Traditional Chinese to choose. */
export function detectLanguage(locale: string | null | undefined): BuiltinLanguage | null {
  if (!locale) return null
  try {
    const { language, script } = new Intl.Locale(locale.replaceAll('_', '-')).maximize()
    if (language === 'zh') return script === 'Hans' ? 'zh-CN' : null
    if (language === 'pt') return 'pt-BR'
    return isBuiltin(language) ? language : null
  } catch {
    return null
  }
}
