/**
 * Checking a link the reader pastes into the popup (#169).
 *
 * A phone has no right-click, so on Firefox for Android and Safari on iPhone the
 * toolbar popup is the only way to ask about one file. This module is the whole
 * decision, free of the DOM so it can be tested without a browser; popup.ts only
 * wires it to the field and draws the answer.
 *
 * Three rules, each held by test/pasteCheck.test.ts:
 *
 *  1. Pasted text is reduced to one http(s) address. Share sheets and chat apps
 *     hand over a link wrapped in words and whitespace, so the first web link in
 *     the text is the one meant.
 *  2. Nothing the fetch guard refuses is sent. The popup is an extension page,
 *     not a page on the reader's network, so the background would refuse a
 *     private or loopback address anyway (fetchGuard.ts); refusing here first
 *     says why in words that fit the popup, and wakes nothing.
 *  3. The check is the background's existing MSG_VALIDATE_URL verdict, the same
 *     one a page scan asks for: no new network path and no new permission. Its
 *     answer becomes the entry the popup already lists (validationEntry.ts), so
 *     the words and colours are the page badge's own.
 *
 * Privacy: the only request this causes is the background's fetch of the address
 * the reader gave. The popup never loads that address itself, so an answer's
 * thumbnail is kept only when it is inline image data (see inlineOnly below).
 */
import type { C2paError, C2paResult } from './c2pa'
import { isC2paErrorWire, fromC2paErrorWire } from './c2paWire'
import { isPrivateHost, mediaFetchAllowed } from './fetchGuard'
import { t } from './i18n'
import { MSG_VALIDATE_URL } from './constants'
import { entryFromResult, type MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD } from './validationEntry'

export type PickedLink = { ok: true, url: string } | { ok: false, reason: 'empty' | 'not-a-link' }

export type PasteOutcome =
  /** Nothing was sent: the text held no usable address, or the guard refuses it. */
  | { state: 'refused', message: string }
  /** The background answered; `entry` is what the popup lists. */
  | { state: 'checked', entry: MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD }
  /** The question could not be asked, or no answer came in time. */
  | { state: 'failed', message: string }

/** chrome.runtime.sendMessage, narrowed to the one message this module sends. */
export type PasteSend = (message: { action: string, data: string }) => Promise<unknown>

export interface PasteCheckOptions {
  send: PasteSend
  /** How long to wait for the verdict before saying so. */
  timeoutMs?: number
  /** Pause between attempts while the background is still starting. */
  retryDelayMs?: number
}

/**
 * How long the popup waits for a verdict. The background gives a silent server
 * 30 s for its headers and 30 s after every silence, and lets a slow but steady
 * download run on (fetchGuard.ts), so a large file on a phone connection can
 * take more than a minute. Past this the popup stops waiting and says so.
 */
export const PASTE_CHECK_TIMEOUT_MS = 120_000

/** A service worker or event page that was asleep answers on the second or third try. */
const SEND_ATTEMPTS = 3
const RETRY_DELAY_MS = 500

/** A web address inside running text: scheme, then everything up to whitespace or a character no URL carries bare. */
const WEB_LINK = /https?:\/\/[^\s<>"'`{}|\\^]+/i
/** Punctuation that closes the sentence around a link rather than belonging to it. */
const TRAILING_PUNCTUATION = /[.,;:!?'"»”’]$/
const CLOSERS: Record<string, string> = { ')': '(', ']': '[' }

const count = (s: string, c: string): number => s.split(c).length - 1

/** Drop what ends the sentence: a full stop, a quote, a bracket that opened before the link. */
function trimTrailing (candidate: string): string {
  let s = candidate
  for (;;) {
    const last = s.slice(-1)
    const opener = CLOSERS[last]
    if (TRAILING_PUNCTUATION.test(last)) {
      s = s.slice(0, -1)
    } else if (opener != null && count(s, last) > count(s, opener)) {
      s = s.slice(0, -1)
    } else {
      return s
    }
  }
}

function parsed (text: string): URL | null {
  try {
    return new URL(text)
  } catch {
    return null
  }
}

/**
 * The address the reader meant, from whatever they pasted or typed.
 *
 * The first http(s) link wins. Failing that, text that is one absolute address
 * in some other scheme (ftp:, file:, data:) is handed on as written, so the
 * refusal can name the scheme instead of claiming there was no link at all.
 */
export function pickPastedLink (text: string): PickedLink {
  const trimmed = text.trim()
  if (trimmed === '') return { ok: false, reason: 'empty' }

  const match = WEB_LINK.exec(trimmed)
  if (match != null) {
    const url = parsed(trimTrailing(match[0]))
    if (url != null && (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '') {
      return { ok: true, url: url.href }
    }
  }

  if (!/\s/.test(trimmed) && /^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) {
    const url = parsed(trimmed)
    if (url != null) return { ok: true, url: url.href }
  }
  return { ok: false, reason: 'not-a-link' }
}

/** Why this address will not be fetched, or null when it may be. */
function refusalFor (address: string): string | null {
  const url = parsed(address)
  if (url == null) return t('error.notFetched', { reason: t('reason.invalidAddress') })
  // Only web addresses. The guard lets data: through because it touches no
  // network; a pasted data: address is not a link to anything, so it is refused
  // here in the guard's own words.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return t('error.notFetched', { reason: t('reason.protocol', { protocol: url.protocol }) })
  }
  // The guard's own sentence for this case speaks of "a public page", which is
  // not what the reader is looking at here; the decision is the guard's.
  if (isPrivateHost(url.hostname)) return t('popup.paste.private', { host: url.hostname })
  // Anything else the guard refuses, in its words. Unreachable for an http(s)
  // public address today, kept so a stricter guard is obeyed here too.
  const allowed = mediaFetchAllowed(url.href, undefined)
  return allowed.ok ? null : t('error.notFetched', { reason: allowed.reason })
}

/** True for a thumbnail the popup can draw without a request: inline image data. */
function inlineOnly (src: string | null | undefined): string | null {
  return typeof src === 'string' && /^data:image\//i.test(src) ? src : null
}

/** An object shaped like a C2paResult as far as the entry builder reads one. */
function looksLikeResult (value: unknown): value is C2paResult {
  if (typeof value !== 'object' || value === null) return false
  const store = (value as { manifestStore?: unknown }).manifestStore
  return typeof store === 'object' && store !== null &&
    typeof (store as { manifests?: unknown }).manifests === 'object' && (store as { manifests?: unknown }).manifests !== null
}

/**
 * The popup's entry for the background's answer about `url`.
 *
 * A malformed or missing answer is "Unchecked" with the generic reason: we could
 * not look, which must never read as a verdict on the file.
 */
export function entryForPastedLink (url: string, response: unknown): MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD {
  let result: C2paResult | C2paError
  if (isC2paErrorWire(response)) {
    result = fromC2paErrorWire(response) as C2paError
  } else if (looksLikeResult(response)) {
    result = response
  } else {
    result = Object.assign(new Error(t('error.unknown')), { url, name: 'Error' }) as C2paError
  }
  const entry = entryFromResult(url, result)
  // A page scan may show the page's own image as a thumbnail; the popup must
  // not load a pasted address, which would be a second request, with cookies,
  // that the guard never saw.
  entry.thumbnail = inlineOnly(entry.thumbnail)
  if (entry.credentials != null) {
    for (const ingredient of entry.credentials.ingredients) ingredient.thumbnail = inlineOnly(ingredient.thumbnail)
  }
  return entry
}

function messageOf (error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The background was not listening yet: a sleeping service worker or event page. */
function notYetListening (error: unknown): boolean {
  const text = messageOf(error)
  return text.includes('Receiving end does not exist') || text.includes('Could not establish connection')
}

async function sendWithRetry (message: { action: string, data: string }, send: PasteSend, retryDelayMs: number): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send(message)
    } catch (error: unknown) {
      if (attempt >= SEND_ATTEMPTS || !notYetListening(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
    }
  }
}

const TIMED_OUT = Symbol('timed out')

/** The address to send, or the sentence that says why nothing will be. */
function decide (text: string): { ok: true, url: string } | { ok: false, message: string } {
  const picked = pickPastedLink(text)
  if (!picked.ok) return { ok: false, message: picked.reason === 'empty' ? t('popup.paste.empty') : t('popup.paste.notALink') }
  const refusal = refusalFor(picked.url)
  return refusal != null ? { ok: false, message: refusal } : { ok: true, url: picked.url }
}

/**
 * Why this pasted text will not be sent, in the current language, or null when
 * it will be. Pure, so the popup can say a refusal again after a language change.
 */
export function refusalOf (text: string): string | null {
  const decision = decide(text)
  return decision.ok ? null : decision.message
}

/** Read the pasted text, refuse what must not be fetched, and ask the background for its verdict. */
export async function checkPastedLink (text: string, options: PasteCheckOptions): Promise<PasteOutcome> {
  const decision = decide(text)
  if (!decision.ok) return { state: 'refused', message: decision.message }

  const timeoutMs = options.timeoutMs ?? PASTE_CHECK_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(() => { resolve(TIMED_OUT) }, timeoutMs) })
  try {
    const answer = await Promise.race([
      sendWithRetry({ action: MSG_VALIDATE_URL, data: decision.url }, options.send, options.retryDelayMs ?? RETRY_DELAY_MS),
      deadline
    ])
    // The background keeps working after the popup stops waiting; its answer is
    // then simply not shown. Nothing else is sent.
    if (answer === TIMED_OUT) return { state: 'failed', message: t('popup.paste.timeout') }
    return { state: 'checked', entry: entryForPastedLink(decision.url, answer) }
  } catch (error: unknown) {
    return { state: 'failed', message: t('popup.paste.failed', { error: messageOf(error) }) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * What the paste area shows. Kept by the popup so a language change can draw it
 * again, and stored so it survives the popup closing.
 */
export type PasteView =
  | { kind: 'idle' }
  | { kind: 'busy', url: string }
  | { kind: 'refused', text: string }
  | { kind: 'failed', message: string }
  | { kind: 'checked', entry: MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD }

/** What was typed and what was last shown. */
export interface PasteMemory {
  text: string
  view: PasteView
}

/**
 * Where the popup keeps PasteMemory: chrome.storage.session, which lives in
 * memory and is gone when the browser closes. On a phone the popup closes the
 * moment the reader switches apps to copy a link (Safari on iPhone, Firefox for
 * Android); without this the field and the answer would be lost every time.
 */
export const PASTE_MEMORY_KEY = 'pasteCheckMemory'

function isEntry (value: unknown): value is MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD {
  if (typeof value !== 'object' || value === null) return false
  const e = value as Record<string, unknown>
  return typeof e.url === 'string' && typeof e.name === 'string' && typeof e.status === 'string' &&
    (e.kind === 'credentials' || e.kind === 'no-credentials' || e.kind === 'unavailable') &&
    (e.credentials === null || (typeof e.credentials === 'object' && Array.isArray((e.credentials as { validationErrors?: unknown }).validationErrors) && Array.isArray((e.credentials as { ingredients?: unknown }).ingredients)))
}

function restoreView (value: unknown): PasteView {
  if (typeof value !== 'object' || value === null) return { kind: 'idle' }
  const v = value as Record<string, unknown>
  switch (v.kind) {
    case 'refused':
      return typeof v.text === 'string' ? { kind: 'refused', text: v.text } : { kind: 'idle' }
    case 'failed':
      return typeof v.message === 'string' ? { kind: 'failed', message: v.message } : { kind: 'idle' }
    case 'checked':
      return isEntry(v.entry) ? { kind: 'checked', entry: v.entry } : { kind: 'idle' }
    default:
      // 'busy' included: that answer went to the popup that closed. The link is
      // kept in the field; nothing is fetched again until the reader asks.
      return { kind: 'idle' }
  }
}

/** PasteMemory read back from storage, or null when there is none worth using. */
export function restorePasteMemory (value: unknown): PasteMemory | null {
  if (typeof value !== 'object' || value === null) return null
  const text = (value as { text?: unknown }).text
  if (typeof text !== 'string') return null
  return { text, view: restoreView((value as { view?: unknown }).view) }
}
