/**
 * Signer revocation from Verifieddit's published revocation list (CRLite
 * pattern, no filter: a few dozen C2PA CAs make a list of kilobytes).
 *
 * A collector fetches each CA's CRL, checks it, and publishes one signed list.
 * The extension downloads the whole list, so nothing it asks reveals which
 * file or signer is being checked, and judges the signer locally. A revoked
 * serial gives the same code as a stapled OCSP "revoked" answer (#209). A list
 * that is missing, stale or does not cover the issuer never turns a file red.
 */

import type { CertificateIdentity } from './certs/der'
import { REVOKED_CODE } from './revocation'

/** The list covers this issuer and does not name the signer. */
export const LIST_NOT_REVOKED_CODE = 'verifieddit.revocationList.notRevoked'
/** The list covers this issuer but is past its refresh time, so a new revocation may be missing. */
export const LIST_STALE_CODE = 'verifieddit.revocationList.stale'

/** How long past an issuer's nextUpdate the list is still treated as current. */
export const STALE_GRACE_MS = 48 * 60 * 60 * 1000

export interface RevocationListIssuer {
  name: string
  crlUrl: string
  thisUpdate: string
  nextUpdate: string
  /** Serials as lowercase hex without leading zero bytes (see `serialHex`). */
  revoked: string[]
}

export interface RevocationList {
  version: 1
  generatedAt: string
  /** Keyed by the SHA-256 (hex) of the issuer's DER-encoded Name. */
  issuers: Record<string, RevocationListIssuer>
}

const HEX = /^[0-9a-f]+$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const isDate = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v))

function isRevocationList (v: unknown): v is RevocationList {
  if (v == null || typeof v !== 'object') return false
  const list = v as Record<string, unknown>
  if (list.version !== 1 || !isDate(list.generatedAt) || list.issuers == null || typeof list.issuers !== 'object') return false
  return Object.entries(list.issuers as Record<string, unknown>).every(([key, raw]) => {
    if (!SHA256_HEX.test(key) || raw == null || typeof raw !== 'object') return false
    const issuer = raw as Record<string, unknown>
    return typeof issuer.name === 'string' && typeof issuer.crlUrl === 'string' &&
      isDate(issuer.thisUpdate) && isDate(issuer.nextUpdate) &&
      Array.isArray(issuer.revoked) && issuer.revoked.every((s) => typeof s === 'string' && HEX.test(s))
  })
}

function base64Bytes (b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * The list inside a signed envelope, or null when the envelope is malformed,
 * signed by a key not in `keys`, or carries a list of the wrong shape.
 * Envelope: `{ format, keyId, payload: base64 JSON, signature: base64 ECDSA P-256/SHA-256 (r||s) }`.
 */
export async function verifyRevocationList (envelope: unknown, keys: Record<string, JsonWebKey>): Promise<RevocationList | null> {
  try {
    if (envelope == null || typeof envelope !== 'object') return null
    const { format, keyId, payload, signature } = envelope as Record<string, unknown>
    if (format !== 'verifieddit-revocation-list' || typeof keyId !== 'string' || typeof payload !== 'string' || typeof signature !== 'string') return null
    const jwk = Object.prototype.hasOwnProperty.call(keys, keyId) ? keys[keyId] : undefined
    if (jwk == null) return null
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    const bytes = base64Bytes(payload)
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, base64Bytes(signature), bytes)
    if (!ok) return null
    const list: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return isRevocationList(list) ? list : null
  } catch {
    return null
  }
}

/**
 * The validation code the list gives a signer, or null when there is no list
 * or it does not cover the signer's issuer. A listed serial is revoked even on
 * a stale list: staleness can only hide a newer revocation, never undo one.
 */
export function revocationCodeFor (list: RevocationList | null, signer: Pick<CertificateIdentity, 'serial' | 'issuerNameSha256'>, now: Date = new Date()): string | null {
  const issuer = list != null && Object.prototype.hasOwnProperty.call(list.issuers, signer.issuerNameSha256) ? list.issuers[signer.issuerNameSha256] : undefined
  if (issuer == null) return null
  if (issuer.revoked.includes(signer.serial)) return REVOKED_CODE
  return now.getTime() > Date.parse(issuer.nextUpdate) + STALE_GRACE_MS ? LIST_STALE_CODE : LIST_NOT_REVOKED_CODE
}
