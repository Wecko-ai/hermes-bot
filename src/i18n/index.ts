import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'

// One catalog file per area of the app and per language: locales/<language>/<area>.json.
// Each language barrel is dynamically imported so only the active locale ships in the boot chunk.
export type Catalog = Record<string, unknown>

export function buildResources(entries: Record<string, Catalog>) {
  const result: Record<string, { translation: Catalog }> = {}
  for (const [file, catalog] of Object.entries(entries)) {
    const language = /\/locales\/([a-z]{2})\//.exec(file)?.[1]
    if (!language) continue
    result[language] ??= { translation: {} }
    for (const [key, value] of Object.entries(catalog)) {
      if (key in result[language].translation) throw new Error(`i18n: key ${key} defined twice for ${language}`)
      result[language].translation[key] = value
    }
  }
  return result
}

export const resources: Record<string, { translation: Catalog }> = {}

/** Interface languages. English is the reference catalog: every key exists there first. */
export const LANGUAGES = ['system', 'en', 'fr'] as const
export type LanguageChoice = (typeof LANGUAGES)[number]
export type Language = Exclude<LanguageChoice, 'system'>

/** `system` follows the browser (macOS) language: French if it is French, English otherwise. */
export function resolveLanguage(choice: LanguageChoice, systemLanguages: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]): Language {
  if (choice !== 'system') return choice
  return systemLanguages.some((language) => language?.toLowerCase().startsWith('fr')) ? 'fr' : 'en'
}

export const i18n = i18next.createInstance()

void i18n.use(initReactI18next).init({
  resources,
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  returnNull: false,
  initAsync: false,
})

const localeLoaders: Record<Language, () => Promise<{ default: Catalog }>> = {
  en: () => import('./locales/en/index'),
  fr: () => import('./locales/fr/index'),
}

const loadingLocales = new Map<Language, Promise<void>>()

export function loadLanguage(language: Language): Promise<void> {
  if (resources[language] && i18n.hasResourceBundle(language, 'translation')) {
    return Promise.resolve()
  }
  const existing = loadingLocales.get(language)
  if (existing) return existing
  const pending = localeLoaders[language]().then((mod) => {
    const catalog = mod.default
    resources[language] = { translation: catalog }
    i18n.addResourceBundle(language, 'translation', catalog, true, true)
  }).finally(() => {
    loadingLocales.delete(language)
  })
  loadingLocales.set(language, pending)
  return pending
}

export function applyLanguage(choice: LanguageChoice): Promise<Language> {
  const language = resolveLanguage(choice)
  const syncDoc = () => {
    if (typeof document !== 'undefined') document.documentElement.lang = language
  }
  return loadLanguage(language).then(async () => {
    if (i18n.language !== language) await i18n.changeLanguage(language)
    syncDoc()
    return language
  })
}

/** Locale for dates and numbers, following the interface language. */
export const locale = () => (i18n.language === 'fr' ? 'fr-FR' : 'en-US')
