/**
 * The verifieddit verdict vocabulary and the extension's decision rule.
 *
 * Extracted from webComponents.ts on 2026-09-07. The logic used to live inside a
 * private method of a Lit component, which meant nothing could test it and nothing
 * could compare it against the two websites. It is a pure function of three inputs,
 * so it belongs here; the component now reads from this one definition.
 *
 * The same four states are produced by verifieddit-www (verdictFromHub) and
 * trusteddit-www (mapHubResponse), both of which map a Verify HUB response.
 */

import { t, type MessageKey } from './i18n'

export type Verdict = 'verified' | 'authentic' | 'invalid' | 'unsigned'

// A C2PA validation_status code is a real INTEGRITY failure (→ "invalid"/red)
// unless it is merely a trust/expiry signal. signingCredential.untrusted just
// means the signer is not in the trust list (shown separately as the trust
// state); signingCredential.expired / timeStamp.untrusted are expiry/trust, not
// tampering. Treating those as "invalid" wrongly implies the content was
// altered. Everything else in the list (hash/signature mismatch, missing
// assertions, malformed claims, …) is a genuine failure.
const NON_FATAL_VALIDATION_CODE = /\.(untrusted|expired|outsideValidity)$/i

// Revocation (#209). The engine reports the OCSP answer for the signing
// certificate, stapled into the signature or fetched live. Only "revoked" is a
// failure. A good answer, an "unknown", a responder that could not be reached,
// or a check that was skipped says nothing against the file.
const INCONCLUSIVE_OR_GOOD_OCSP_CODE = /^signingCredential\.ocsp\.(notRevoked|unknown|inaccessible|skipped)$/i

/** The revocation list's own answers: a good one, or a list too old to trust for new revocations. Never a failure. */
const REVOCATION_LIST_INFO_CODE = /^verifieddit\.revocationList\.(notRevoked|stale)$/

/** Exclusions that leave out only header metadata: shown as a note, never a failure (#209). */
const METADATA_EXCLUSION_CODE = 'verifieddit.dataHash.exclusionCoversMetadata'

export function isFatalValidationCode (code: string): boolean {
  return code !== '' && !NON_FATAL_VALIDATION_CODE.test(code) && !INCONCLUSIVE_OR_GOOD_OCSP_CODE.test(code) && !REVOCATION_LIST_INFO_CODE.test(code) && code !== METADATA_EXCLUSION_CODE
}

/**
 * The C2PA hard-binding failures: the file's own bytes were hashed and the hash
 * differs from the one the credential recorded. Only these show the contents
 * changed (#192 review, R3). assertion.hashedURI.mismatch is deliberately not
 * here: it says an assertion inside the credential no longer matches the claim,
 * which is a broken credential, not a changed file. verifieddit.dataHash.* codes
 * are our own policy findings about what the hash covers, not a comparison.
 */
const CONTENTS_HASH_MISMATCH_CODE = /^assertion\.(dataHash|bmffHash|boxesHash|collectionHash)\.mismatch$/i

/** Whether the codes show the file's contents differ from what was signed. */
export function contentsChanged (codes: readonly string[]): boolean {
  return codes.some((c) => CONTENTS_HASH_MISMATCH_CODE.test(c))
}

export type RevocationStatus = 'revoked' | 'good' | 'unknown' | 'unreachable' | 'stale' | 'not-checked'

/** What the codes say about the signing certificate's revocation; "revoked" outranks the rest. */
export function revocationStatusOf (codes: readonly string[]): RevocationStatus {
  const has = (s: string): boolean => codes.some((c) => c.toLowerCase() === `signingcredential.ocsp.${s.toLowerCase()}`)
  const listSays = (s: string): boolean => codes.includes(`verifieddit.revocationList.${s}`)
  if (has('revoked')) return 'revoked'
  if (has('notRevoked') || listSays('notRevoked')) return 'good'
  if (has('unknown')) return 'unknown'
  if (has('inaccessible')) return 'unreachable'
  if (listSays('stale')) return 'stale'
  return 'not-checked'
}

/**
 * The panel line for a revocation status. "revoked" has none (it is already listed as an
 * error). "not-checked" gets one: Hacker Factor (2026-10-15) showed validators that
 * stay silent here reporting revoked forgeries as trusted.
 */
export function revocationNoteKey (status: RevocationStatus): MessageKey | null {
  switch (status) {
    case 'good': return 'panel.revocation.good'
    case 'unknown': return 'panel.revocation.unknown'
    case 'unreachable': return 'panel.revocation.unreachable'
    case 'stale': return 'panel.revocation.stale'
    case 'not-checked': return 'panel.revocation.notChecked'
    default: return null
  }
}

/** Epoch ms of an EXIF-style time that names its zone (or has an offset beside it); null otherwise. */
function zonedTime (value: unknown, offset: unknown): number | null {
  if (typeof value !== 'string') return null
  let v = value.trim().replace(/^(\d{4}):(\d{2}):(\d{2})[ T]/, '$1-$2-$3T')
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(v)) {
    if (typeof offset !== 'string' || !/^[+-]\d{2}:\d{2}$/.test(offset.trim())) return null
    v += offset.trim()
  }
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : t
}

/**
 * Whether a trusted timestamp is earlier than the capture time the active manifest declares
 * (Hacker Factor, "C2PA in a Court of Law", 2025-10-20). A real capture cannot be timestamped
 * before it was taken. Only a trusted timestamp's time counts, and only a capture time with a
 * known zone; anything less says nothing. Same rule as verifieddit.com.
 */
export function timestampPrecedesCapture (
  { codes, signatureTime, assertions }: { codes: readonly string[], signatureTime: string | null | undefined, assertions: ReadonlyArray<{ label?: unknown, data?: unknown }> | null | undefined }
): boolean {
  if (!timestampEvidenceFromC2pa({ codes, signatureTime }).authorityTrusted) return false
  const signed = Date.parse(String(signatureTime))
  if (Number.isNaN(signed)) return false
  for (const a of assertions ?? []) {
    const data = a?.data != null && typeof a.data === 'object' ? a.data as Record<string, unknown> : null
    if (data == null) continue
    const keys = Object.keys(data)
    const dto = keys.find((k) => /(^|:)datetimeoriginal$/i.test(k))
    if (dto == null) continue
    const off = keys.find((k) => /(^|:)offsettimeoriginal$/i.test(k))
    const captured = zonedTime(data[dto], off != null ? data[off] : undefined)
    if (captured != null) return signed < captured
  }
  return false
}

/** The codes a reader most needs explained, and where their words live. The codes themselves are never translated. */
const CODE_DESCRIPTIONS: Record<string, MessageKey> = {
  'verifieddit.dataHash.zeroCoverage': 'verdict.code.zeroCoverage',
  'verifieddit.dataHash.exclusionOutOfPolicy': 'verdict.code.exclusionOutOfPolicy',
  'verifieddit.dataHash.exclusionCoversMetadata': 'verdict.code.exclusionCoversMetadata',
  'signingCredential.ocsp.revoked': 'verdict.code.revoked'
}

/** Plain words for the codes a reader most needs explained; any other code is shown as it is. */
export function describeValidationCode (code: string): string {
  const key = CODE_DESCRIPTIONS[code]
  return key != null ? t(key) : code
}

/** Codes that describe the credential's lifetime or trust, never the content's integrity. */
export const EXPIRY_OR_TRUST_CODE = /\.(expired|untrusted|outsideValidity)$/i

/**
 * Whether a hub verdict of "Invalid" was caused ONLY by expiry/trust signals.
 *
 * This is the hook for M's directive on the hub-backed surfaces: if the sole complaints are
 * expiry and trust, and a timestamp redeems the expiry, the file is not invalid.
 */
export function invalidIsExpiryOnly (codes: readonly string[]): boolean {
  const telling = codes.filter((c) => !INCONCLUSIVE_OR_GOOD_OCSP_CODE.test(c))
  return telling.length > 0 && telling.every((c) => EXPIRY_OR_TRUST_CODE.test(c))
}

/**
 * Evidence that an RFC 3161 timestamp can vouch for a signature made with a
 * certificate that has since expired.
 *
 * Field names match the hub contract exactly (`signer.timestamp` in
 * verifieddit-www-hub/api/lib/c2pa-validator.js), so a hub response can be fed
 * to these predicates without translation. Keep the two in step.
 */
export interface TimestampEvidence {
  /** A timestamp token is present on the signature. */
  present: boolean
  /** The timestamp authority chained to a root in the trust list. */
  authorityTrusted: boolean
  /** The stamped time is at or before the signing certificate's notAfter. */
  insideCertificateValidity: boolean
}

/**
 * M directive 2026-09-07: an expired certificate is not an integrity failure when the timestamp
 * authority is in the trust list AND the timestamp occurred before the certificate expired.
 *
 * Both conditions are required. An untrusted authority's time is just an assertion, and a stamp
 * taken after expiry proves the opposite of what we need: that a dead credential was used.
 */
export function timestampRedeemsExpiry (ts: TimestampEvidence | null | undefined): boolean {
  if (ts == null) return false
  return ts.present && ts.authorityTrusted && ts.insideCertificateValidity
}

/**
 * Read timestamp evidence out of a C2PA reader result.
 *
 * c2pa-rs has no positive "TSA trusted" flag; it reports the negative as a timeStamp.* code and
 * only populates signature_info.time from an accepted token. So: a time with no timeStamp.*
 * complaint is an accepted timestamp. Verified 2026-09-07 with c2patool 0.26.7 against the
 * sample corpus, where the expired-certificate files carry a time and no timeStamp.* code.
 */
export function timestampEvidenceFromC2pa (
  { codes, signatureTime }: { codes: readonly string[], signatureTime: string | null | undefined }
): TimestampEvidence {
  const present = signatureTime != null && signatureTime !== ''
  if (!present) {
    return { present: false, authorityTrusted: false, insideCertificateValidity: false }
  }
  const has = (suffix: string): boolean =>
    codes.some((c) => c.toLowerCase() === `timestamp.${suffix}`.toLowerCase())
  return {
    present: true,
    authorityTrusted: !has('untrusted') && !has('mismatch') && !has('invalid'),
    insideCertificateValidity: !has('outsideValidity')
  }
}

/**
 * Whether the durability panel says anything meaningful about this file.
 *
 * On an invalid verdict the credential does not describe these bytes, so its durability
 * assertions describe nothing; showing them next to an integrity failure invites the reader to
 * weigh claims that have already been voided. On unsigned there is no credential to discuss.
 */
export function durabilityApplies (verdict: Verdict): boolean {
  return verdict === 'verified' || verdict === 'authentic'
}

export interface VerdictInput {
  /** C2PA validation_status codes from the manifest store. */
  codes: readonly string[]
  /** Whether the asset carries a signature at all (cert chain or manifests). */
  signed: boolean
  /** Whether the signer resolved against a trust list. */
  trusted: boolean
  /** RFC 3161 evidence, used only to decide whether an expired credential is forgiven. */
  timestamp?: TimestampEvidence | null
  /**
   * True when the credential was read but the file's contents were not checked
   * against it (a large file nobody asked to download, #197). Such a file is
   * never 'verified', whoever signed it.
   */
  contentsUnchecked?: boolean
}

/**
 * Decide the verdict. Precedence: integrity failure, then absence of a signature,
 * then trust. An expired credential is deliberately NOT an integrity failure.
 */
export function computeVerdict ({ codes, signed, trusted, contentsUnchecked }: VerdictInput): Verdict {
  if (codes.some(isFatalValidationCode)) return 'invalid'
  if (!signed) return 'unsigned'
  return trusted && contentsUnchecked !== true ? 'verified' : 'authentic'
}

/**
 * Map a Verify HUB response to the shared verdict vocabulary, applying M's expiry directive.
 *
 * The hub evaluates certificate expiry against "now" rather than against the RFC 3161 timestamp,
 * so it returns validationState "Invalid" for files whose signature was demonstrably made while
 * the certificate was valid. Measured 2026-09-07: six of the thirteen corpus samples. c2patool
 * 0.26.7 reading the same bytes raises no expiry complaint at all.
 *
 * Until the hub is corrected, the websites apply the rule here: an "Invalid" whose only
 * complaints are expiry/trust, with a timestamp that redeems the expiry, is not invalid.
 */
export interface HubVerdictInput {
  validationState: 'Valid' | 'Invalid' | 'Unsigned'
  codes: readonly string[]
  trusted: boolean
  timestamp?: TimestampEvidence | null
}

export function verdictFromHubState (
  { validationState, codes, trusted, timestamp }: HubVerdictInput
): Verdict {
  if (validationState === 'Unsigned') return 'unsigned'
  if (validationState === 'Invalid') {
    const redeemed = invalidIsExpiryOnly(codes) && timestampRedeemsExpiry(timestamp)
    if (!redeemed) return 'invalid'
  }
  return computeVerdict({ codes, signed: true, trusted })
}
