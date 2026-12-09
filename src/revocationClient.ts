/**
 * The extension's side of signer revocation (#209): fetch and keep the signed
 * list, judge a signer chain against it, and, only when the person opted in,
 * ask Verifieddit's API for a live OCSP answer.
 *
 * Pure of chrome.* so it can be tested: storage, fetch and the anchor test come
 * in as arguments. Nothing here ever turns a file green, and a failure of any
 * kind (no list, bad signature, offline) changes nothing.
 */

import { certificateIdentity } from './certs/der'
import { REVOKED_CODE } from './revocation'
import {
  LIST_NOT_REVOKED_CODE, LIST_STALE_CODE, revocationCodeFor, verifyRevocationList, type RevocationList
} from './revocationList'

export const OCSP_NOT_REVOKED_CODE = 'signingCredential.ocsp.notRevoked'
const FETCH_TIMEOUT_MS = 15_000
const OCSP_TIMEOUT_MS = 5_000

/** Public keys that may sign the list, by keyId. Production builds hold only the production key. */
const PRODUCTION_KEYS: Record<string, JsonWebKey> = {
  'verifieddit-revocation-production-2026-10': {
    kty: 'EC', crv: 'P-256',
    x: '5Knlhi6O4Mrn6Ay60Md8jXbz5mrU02pvz6wn09LW92w',
    y: 'fqgcHeRFJ-eF9OPLeeW9iwlbj3ssHscnRKD5on3pUVU'
  }
}

/** The keys a build accepts: production, plus `extra` (dev and E2E builds pass the fixture keys from revocationDevKeys.ts). */
export function revocationKeys (extra: Record<string, JsonWebKey> = {}): Record<string, JsonWebKey> {
  return { ...PRODUCTION_KEYS, ...extra }
}

/** What is kept in storage: the signed envelope as downloaded, verified again on every load. */
export interface StoredRevocationList {
  envelope: unknown
  fetchedAt: string
}

export interface ListStore {
  get: () => Promise<StoredRevocationList | undefined>
  set: (value: StoredRevocationList) => Promise<void>
}

export type RefreshOutcome = 'updated' | 'unchanged' | 'kept-last-good'

/**
 * Download the list and keep it if it verifies. The request is a bare GET: no
 * query, no cookies, no body, nothing about any file or page. On any failure the
 * last good list stays. A list older than the one held is ignored, so a replayed
 * old copy cannot undo a newer revocation.
 */
export async function refreshRevocationList (opts: {
  url: string
  keys: Record<string, JsonWebKey>
  store: ListStore
  fetchImpl?: typeof fetch
  now?: Date
}): Promise<RefreshOutcome> {
  const doFetch = opts.fetchImpl ?? fetch
  try {
    const response = await doFetch(opts.url, { method: 'GET', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!response.ok) return 'kept-last-good'
    const envelope: unknown = await response.json()
    const list = await verifyRevocationList(envelope, opts.keys)
    if (list == null) return 'kept-last-good'
    const held = await loadRevocationList(opts.store, opts.keys)
    if (held != null && Date.parse(held.generatedAt) > Date.parse(list.generatedAt)) return 'kept-last-good'
    await opts.store.set({ envelope, fetchedAt: (opts.now ?? new Date()).toISOString() })
    return held != null && held.generatedAt === list.generatedAt ? 'unchanged' : 'updated'
  } catch {
    return 'kept-last-good'
  }
}

/** The kept list, or null when there is none or it no longer verifies. */
export async function loadRevocationList (store: ListStore, keys: Record<string, JsonWebKey>): Promise<RevocationList | null> {
  try {
    const stored = await store.get()
    return stored == null ? null : await verifyRevocationList(stored.envelope, keys)
  } catch {
    return null
  }
}

function derOf (b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * The list's verdict on a signer chain (base64 DER, leaf first). Every cert that
 * is not a trust anchor is checked, so a revoked intermediate counts too. One
 * code comes back: revoked outranks stale, which outranks "not on the list".
 * Empty when there is no list or it covers none of the issuers.
 */
export async function listCodesForChain (list: RevocationList | null, chain: readonly string[], isAnchor: (derB64: string) => boolean, now: Date = new Date()): Promise<string[]> {
  if (list == null) return []
  const found = new Set<string>()
  for (const b64 of chain) {
    if (isAnchor(b64)) continue
    try {
      const code = revocationCodeFor(list, await certificateIdentity(derOf(b64)), now)
      if (code != null) found.add(code)
    } catch { /* a certificate we cannot read says nothing */ }
  }
  if (found.has(REVOKED_CODE)) return [REVOKED_CODE]
  if (found.has(LIST_STALE_CODE)) return [LIST_STALE_CODE]
  if (found.has(LIST_NOT_REVOKED_CODE)) return [LIST_NOT_REVOKED_CODE]
  return []
}

/**
 * Live OCSP through Verifieddit's API (on by default since verifieddit-www#612).
 * Sends the certificates (never the file, a hash or the page address). Call
 * only while the setting is on. Every answer maps to the code a stapled answer,
 * the site and the hub use; a request that was made and failed reads as
 * "inaccessible", never as not tried. Only `revoked` is fatal.
 */
export async function liveOcspCodes (chain: readonly string[], url: string, fetchImpl?: typeof fetch): Promise<string[]> {
  if (chain.length === 0) return []
  try {
    const response = await (fetchImpl ?? fetch)(url, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chain }),
      signal: AbortSignal.timeout(OCSP_TIMEOUT_MS)
    })
    if (!response.ok) return ['signingCredential.ocsp.inaccessible']
    const body = await response.json() as { status?: unknown }
    if (body?.status === 'revoked') return [REVOKED_CODE]
    if (body?.status === 'good') return [OCSP_NOT_REVOKED_CODE]
    if (body?.status === 'unknown') return ['signingCredential.ocsp.unknown']
    if (body?.status === 'unreachable') return ['signingCredential.ocsp.inaccessible']
    return []
  } catch {
    return ['signingCredential.ocsp.inaccessible']
  }
}

/** Add codes to a validation status without repeating one. */
export function appendCodes (existing: readonly string[], added: readonly string[]): string[] {
  const out = [...existing]
  for (const code of added) if (!out.includes(code)) out.push(code)
  return out
}

/**
 * Everything one check adds to the validation status: the list's verdict, plus
 * a live OCSP answer only when `live` is true. With `live` false no request is
 * made at all.
 */
export async function revocationCodesFor (opts: {
  chain: readonly string[]
  list: RevocationList | null
  live: boolean
  ocspUrl: string
  isAnchor: (derB64: string) => boolean
  issuerOf: (derB64: string) => Promise<string | null>
  fetchImpl?: typeof fetch
  now?: Date
}): Promise<string[]> {
  if (opts.chain.length === 0) return []
  let codes = await listCodesForChain(opts.list, opts.chain, opts.isAnchor, opts.now)
  if (opts.live) {
    // Send the issuer too when the chain stops short of it, so the API can build the request.
    const issuer = await opts.issuerOf(opts.chain[opts.chain.length - 1]).catch(() => null)
    codes = appendCodes(codes, await liveOcspCodes(issuer != null ? [...opts.chain, issuer] : opts.chain, opts.ocspUrl, opts.fetchImpl))
  }
  return codes
}
