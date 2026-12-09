/**
 * The extension's words, in the reader's language.
 *
 * t() is synchronous so every surface can keep building its text where it does
 * today. The language is guessed at once from the browser, then corrected from
 * the saved choice in chrome.storage.local, and followed through
 * chrome.storage.onChanged, so the popup, options page, overlay, content script
 * and background all move together when the choice changes.
 *
 * Kept light on purpose: recovered.ts and badgeArt.ts are used by the content
 * script, so this module does no network and nothing beyond one storage read
 * and one change listener. It must also load where chrome, chrome.storage or
 * navigator is missing (unit tests under bun, a script without storage).
 */
import { detectLocale, isLocale, LOCALES, LOCALE_NAMES, matchLocale, STORAGE_KEY, type Locale } from './locales'
import { en, type MessageKey, type Messages } from './messages/en'
import { de } from './messages/de'
import { es } from './messages/es'
import { fr } from './messages/fr'
import { it } from './messages/it'
import { ja } from './messages/ja'
import { pt } from './messages/pt'

export { LOCALES, LOCALE_NAMES, STORAGE_KEY, isLocale, matchLocale, detectLocale }
export type { Locale, MessageKey, Messages }

export type Vars = Record<string, string | number>

/** A key family with .one and .other variants, named without the suffix. */
export type PluralBase = MessageKey extends infer K ? K extends `${infer B}.other` ? B : never : never

export const DICTIONARIES: Record<Locale, Partial<Messages>> = { en, de, es, fr, it, ja, pt }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const g: any = globalThis

function browserLanguages (): string[] {
  // Outside a browser (unit tests, build tools) there is no reader to follow, and
  // the existing tests assert exact English, so the answer is English.
  if (typeof g.chrome === 'undefined' && typeof g.window === 'undefined') return []
  // The reader's preferred languages first, as the website reads them, then the
  // language the browser itself is shown in. A reader who browses in English
  // but asks sites for German gets German here as on verifieddit.com.
  const out: string[] = []
  const nav = g.navigator
  if (nav?.languages?.length > 0) out.push(...nav.languages)
  else if (typeof nav?.language === 'string') out.push(nav.language)
  try {
    const ui = g.chrome?.i18n?.getUILanguage?.()
    if (typeof ui === 'string' && ui !== '') out.push(ui)
  } catch { /* no i18n API in this context */ }
  return out
}

let current: Locale = detectLocale({ languages: browserLanguages() })
const listeners = new Set<(l: Locale) => void>()

function apply (next: Locale): void {
  if (next === current) return
  current = next
  for (const cb of [...listeners]) {
    try { cb(next) } catch { /* one surface failing must not stop the others */ }
  }
}

function fromStored (stored: unknown): Locale {
  return detectLocale({ stored: typeof stored === 'string' ? stored : null, languages: browserLanguages() })
}

function storageArea (): chrome.storage.LocalStorageArea | undefined {
  try { return g.chrome?.storage?.local } catch { return undefined }
}

// The one storage read, and the one listener. Both are skipped where there is no storage.
try {
  const area = storageArea()
  const p = area?.get(STORAGE_KEY)
  if (p != null && typeof p.then === 'function') {
    p.then((r: Record<string, unknown>) => apply(fromStored(r?.[STORAGE_KEY]))).catch(() => {})
  }
  g.chrome?.storage?.onChanged?.addListener?.((changes: Record<string, { newValue?: unknown }>, areaName: string) => {
    if (areaName === 'local' && STORAGE_KEY in changes) apply(fromStored(changes[STORAGE_KEY].newValue))
  })
} catch { /* storage unavailable in this context: stay on the browser's language */ }

/** The language in use now. */
export function getLocale (): Locale {
  return current
}

/** The saved choice, or null when the extension follows the browser. */
export async function getStoredLocale (): Promise<Locale | null> {
  try {
    const r = await storageArea()?.get(STORAGE_KEY)
    const v = r?.[STORAGE_KEY]
    return isLocale(v) ? v : null
  } catch { return null }
}

/**
 * Save a choice, or clear it with null to follow the browser again. The choice
 * is saved before it is applied here, so a listener that reads the saved value
 * back (the picker does) sees the new one and not the one being replaced. Every
 * other surface hears of it through storage.
 */
export async function setLocale (l: Locale | null): Promise<void> {
  const area = storageArea()
  if (area != null) {
    try {
      if (l == null) await area.remove(STORAGE_KEY)
      else await area.set({ [STORAGE_KEY]: l })
    } catch { /* the choice still holds for this surface */ }
  }
  apply(l ?? detectLocale({ languages: browserLanguages() }))
}

/** Call cb whenever the language changes. Returns a function that stops it. */
export function onLocaleChange (cb: (l: Locale) => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

/** Fill {name} placeholders. A placeholder with no value is left as written, so a mistake shows. */
export function fill (text: string, vars?: Vars): string {
  if (vars == null) return text
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m))
}

/** The text for key in the current language, falling back to English, then to the key itself. */
export function t (key: MessageKey, vars?: Vars): string {
  return fill(translate(current, key), vars)
}

/** The unfilled text for key in a given language, with the same fallbacks as t(). */
export function translate (locale: Locale, key: MessageKey): string {
  const own = DICTIONARIES[locale]?.[key]
  if (typeof own === 'string' && own !== '') return own
  return en[key] ?? key
}

/**
 * A counted sentence. Looks up base.one, base.other (and any other plural
 * category the language uses, such as base.few) by the language's own plural
 * rules, with {count} filled in. English has only .one and .other.
 */
export function tPlural (base: PluralBase, count: number, vars?: Vars): string {
  let cat = 'other'
  try { cat = new Intl.PluralRules(current).select(count) } catch { /* no Intl: use .other */ }
  const own = DICTIONARIES[current] as Record<string, string | undefined>
  const english = en as Record<string, string | undefined>
  const nonEmpty = (v: string | undefined): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
  const text = nonEmpty(own[`${base}.${cat}`]) ?? nonEmpty(own[`${base}.other`]) ??
    english[`${base}.${count === 1 ? 'one' : 'other'}`] ?? base
  return fill(text, { count, ...vars })
}

/** Dates for display, in the reader's language. */
export function formatDate (d: Date, opts?: Intl.DateTimeFormatOptions): string {
  try { return d.toLocaleDateString(current, opts) } catch { return d.toLocaleDateString(undefined, opts) }
}

export function formatDateTime (d: Date, opts?: Intl.DateTimeFormatOptions): string {
  try { return d.toLocaleString(current, opts) } catch { return d.toLocaleString(undefined, opts) }
}

export function formatNumber (n: number, opts?: Intl.NumberFormatOptions): string {
  try { return n.toLocaleString(current, opts) } catch { return n.toLocaleString(undefined, opts) }
}

/**
 * Fill static HTML from its data attributes:
 *   data-i18n="key"                 sets the text content
 *   data-i18n-html="key"            sets innerHTML (only for our own dictionary text holding markup)
 *   data-i18n-attr-title="key"      sets the title attribute (any attribute name works)
 * Safe to call again after a language change.
 */
export function localizeDocument (root: ParentNode = document): void {
  if (root == null || typeof (root as Element).querySelectorAll !== 'function') return
  const all = Array.from(root.querySelectorAll<HTMLElement>('*'))
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name === 'data-i18n') {
        el.textContent = t(attr.value as MessageKey)
      } else if (attr.name === 'data-i18n-html') {
        el.innerHTML = t(attr.value as MessageKey)
      } else if (attr.name.startsWith('data-i18n-attr-')) {
        el.setAttribute(attr.name.slice('data-i18n-attr-'.length), t(attr.value as MessageKey))
      }
    }
  }
  const html = (root as Document).documentElement
  if (html != null) html.lang = current
}

/**
 * The text either side of one placeholder, for a sentence that wraps a live
 * element (a link, a button) a template cannot pass through a string.
 * "Inspect on {link}" gives ["Inspect on ", ""].
 */
export function tSplit (key: MessageKey, name: string, vars?: Vars): [string, string] {
  const text = t(key, vars)
  const mark = `{${name}}`
  const at = text.indexOf(mark)
  if (at < 0) return [text, '']
  return [text.slice(0, at), text.slice(at + mark.length)]
}

/** The shape of a Lit element, written out so this module does not import Lit. */
interface ControllerHost {
  addController: (c: { hostConnected?: () => void, hostDisconnected?: () => void }) => void
  requestUpdate: () => void
}

/** A Lit reactive controller that redraws its element when the language changes. */
export class LocaleController {
  private off: (() => void) | null = null
  constructor (private readonly host: ControllerHost) {
    host.addController(this)
  }

  hostConnected (): void {
    this.off = onLocaleChange(() => { this.host.requestUpdate() })
  }

  hostDisconnected (): void {
    this.off?.()
    this.off = null
  }
}

/** A file size the way the panel says it: whole MB, or GB to one place, in the reader's number format. */
export function formatSize (bytes: number): string {
  const gb = 1024 * 1024 * 1024
  if (bytes >= gb) return `${formatNumber(bytes / gb, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })} GB`
  return `${formatNumber(Math.round(bytes / (1024 * 1024)), { useGrouping: false })} MB`
}
