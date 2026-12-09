/**
 * The languages Verifieddit speaks, and how the first one is chosen.
 *
 * The same seven as verifieddit-www, chosen the same way: the person's own
 * saved choice, then the browser's preferred languages, then English. Pure on
 * purpose (no imports, no side effects), so the rules can be tested without a
 * browser and every surface can share them.
 */
export const LOCALES = ['en', 'de', 'es', 'fr', 'it', 'ja', 'pt'] as const
export type Locale = (typeof LOCALES)[number]

/** Each language named in itself, so a reader can find their own. */
export const LOCALE_NAMES: Record<Locale, string> = {
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  fr: 'Français',
  it: 'Italiano',
  ja: '日本語',
  pt: 'Português'
}

/** The chrome.storage.local key holding the saved choice. Absent means follow the browser. */
export const STORAGE_KEY = 'verifiedditLocale'

export function isLocale (x: unknown): x is Locale {
  return typeof x === 'string' && (LOCALES as readonly string[]).includes(x)
}

/** "de-AT" gives "de"; anything we do not speak gives null. */
export function matchLocale (tag: string | null | undefined): Locale | null {
  if (typeof tag !== 'string' || tag === '') return null
  const base = tag.toLowerCase().split(/[-_]/)[0]
  return isLocale(base) ? base : null
}

export interface DetectInput {
  /** The saved choice, if any. */
  stored?: string | null
  /** The browser's languages, most preferred first. */
  languages?: readonly string[]
}

/** A saved choice beats the browser; the first browser language we speak wins; otherwise English. */
export function detectLocale ({ stored = null, languages = [] }: DetectInput): Locale {
  const fromStore = matchLocale(stored)
  if (fromStore != null) return fromStore
  for (const l of languages) {
    const m = matchLocale(l)
    if (m != null) return m
  }
  return 'en'
}
