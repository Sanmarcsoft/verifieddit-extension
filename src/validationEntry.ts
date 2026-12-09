/*
 *  Copyright (c) Microsoft Corporation.
 *  Licensed under the MIT license.
 */

/**
 * One validation result, put the way the popup lists it (#169).
 *
 * Moved verbatim out of inject.ts so the popup can build the same entry for a
 * link the reader pasted. inject.ts is a content script with side effects at
 * load (listeners, the media monitor), so the popup cannot import it; this
 * module has none, and both now share one definition of the badge status and
 * of what a row shows. A copy in the popup would drift, as the copy of
 * hasFatalValidation in inject.ts once did (#209).
 */
import type { C2paError, C2paResult } from './c2pa'
import { CONTENTS_NOT_CHECKED, CERTIFICATE_EXPIRED, uncheckedContentsTitle, expiredCertificateTitle } from './recovered'
import { t } from './i18n'
import { recoveredStatus } from './badgeArt'
import { buildExpiryEvidence, classifyExpiry, expiryDegradesTo } from './signatureValidity'
import type { MediaVerdict } from './mediaRecord'
import { isFatalValidationCode } from './verdict'
import { REVOKED_CODE } from './revocation'
import type { ProvenanceGraph } from './provenanceTypes.js'
import type { VALIDATION_STATUS } from './constants'

export interface IngredientSummary {
  title: string
  format: string
  thumbnail: string | null
  parentManifest: string
}

/**
 * What the extension concluded about one piece of media.
 *
 * `credentials` — a manifest was read; the signature detail is populated.
 * `no-credentials` — the file was fetched and parsed and carries no manifest.
 * `unavailable` — the check itself did not complete, so nothing is known.
 *
 * The last two used to have no representation at all: the popup was sent only
 * entries whose validation had succeeded, so every other outcome vanished.
 */
export type ValidationEntryKind = 'credentials' | 'no-credentials' | 'unavailable'

/** rc9 (#59) — detail fields rendered inside the expandable Validation row. */
export interface C2paEntryDetails {
  signer: string
  trustListName: string | null
  trustListEntity: string | null
  isAIDetected: boolean
  manifestCount: number
  activeManifest: string
  certIssuer: string | null
  certSubject: string | null
  hasTSA: boolean
  validationErrors: string[]
  ingredients: IngredientSummary[]
  /**
   * The full provenance graph, so the popup can draw the same diagram the
   * overlay draws. Previously the popup received only the flattened
   * `ingredients` list, which is why the Validation tab could never show a
   * diagram: the data simply never crossed the message boundary.
   *
   * Null when the graph could not be built — the popup falls back to the
   * ingredient tree, exactly as the overlay falls back to its grid.
   */
  provenanceGraph: ProvenanceGraph | null
}

export interface MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD {
  kind: ValidationEntryKind
  name: string
  status: VALIDATION_STATUS
  thumbnail: string | null
  // Original image URL, used to populate each popup row's data-url and the
  // "Inspect on Verifieddit" deep link.
  url: string
  /** Why the check produced no credentials. Null for a successful read. */
  detail: string | null
  /** Populated iff `kind === 'credentials'`. */
  credentials: C2paEntryDetails | null
}

/**
 * A short display name for a media URL. Signed assets carry a filename in the
 * manifest; unsigned ones do not, so derive one rather than showing the user a
 * 300-character CDN URL in the list.
 */
function filenameFromUrl (url: string): string {
  try {
    const path = new URL(url, document.baseURI).pathname
    const last = path.split('/').filter((s) => s !== '').pop()
    return last != null && last !== '' ? last : url
  } catch {
    return url
  }
}

// A validation_status code is a real INTEGRITY failure (→ red 'error' badge)
// unless it is merely a trust/expiry signal. signingCredential.untrusted means
// the signer is not in the trust list (surfaced as the amber 'warning' state);
// .expired is a cert-validity signal. Neither means the content was altered, so
// neither should turn the badge red. One definition, in verdict.ts (#209: the
// copy that lived here had drifted and missed outsideValidity and OCSP).
function hasFatalValidation (codes: string[] | undefined | null): boolean {
  return (codes ?? []).some(isFatalValidationCode)
}

export function getC2PAStatus (c2pa: C2paResult): VALIDATION_STATUS {

  // Recovered from a registry (#184): these credentials describe the registered
  // original, not this copy, so the badge is the recovery badge, coloured by
  // what the original says, never a verdict on the file in hand.
  if (c2pa.recoveredFrom != null) {
    return recoveredStatus(c2pa.aiGeneration !== 'none') as VALIDATION_STATUS
  }

  // The credential was read on its own and the contents were not checked (a
  // large file nobody asked to download, #197). That is not a full pass, so it
  // never earns the green or the AI badge: amber, with the reason in the tooltip.
  if (c2pa.contentsCheck?.state === 'not-checked' && !hasFatalValidation(c2pa.manifestStore.validationStatus)) {
    return 'warning'
  }

  // AI status comes from what the asset DECLARES about its own content (the
  // IPTC digitalSourceType in its c2pa.actions assertion), not from which
  // trust list its signer matched. Matching on the "AI trust list" labelled
  // any file signed under Microsoft's CA as AI-generated, photographs
  // included, and missed genuine AI output from every other vendor.
  // A revoked signing certificate is its own verdict (#209): the file may be
  // exactly as signed, so "changed after signing" would be false.
  if ((c2pa.manifestStore.validationStatus ?? []).includes(REVOKED_CODE)) {
    return 'revoked'
  }

  // An AI declaration changes the colour of a verdict, never the verdict (#193).
  // The purple badge says "a trusted source signed this file", so it is earned
  // the same way the green one is: past the trust-list and expiry checks below.
  // This branch used to return 'ai-success' here, before either check, so an
  // AI file from a signer on no trust list, or a trusted signer whose
  // certificate had expired untimestamped, was badged as trusted.
  const ai = c2pa.aiGeneration !== 'none'
  if (ai && hasFatalValidation(c2pa.manifestStore.validationStatus)) {
    return 'ai-error';
  }

  // make sure we have a manifest store and validation result
  if (!c2pa.manifestStore.validationStatus) {
    return 'error'; // Should not happen if manifestStore exists
  }
  // if there are genuine integrity failures, return the error status. Untrusted/
  // expired signers are NOT failures — they fall through to the trust-list check
  // below and surface as the amber 'warning' state.
  if (hasFatalValidation(c2pa.manifestStore.validationStatus)) {
    return 'error';
  }
  // if there is no trust list, return the warning status
  if (c2pa.trustList == null) {
    return 'warning';
  }
  // An expired signing certificate is a question about time, never about
  // integrity, so it can cost the badge its green but must never earn it red.
  // This branch used to `return 'error'`, which was invisible until #160 added
  // the CAI known-certificate anchors in v1.2.4: the CBC/Radio-Canada press
  // photograph's Truepic signer started matching a trust list, so it passed the
  // `trustList == null` return above, reached here, and a real, intact,
  // correctly-signed news photograph was badged as if its pixels had been
  // altered. `expiryDegradesTo` caps this path at 'warning' by construction.
  // The decision itself lives in src/signatureValidity.ts, under test.
  const expiry = classifyExpiry(buildExpiryEvidence(
    c2pa.certChain,
    c2pa.tstTokens,
    c2pa.tsaTrustList != null
  ))
  const verdict = expiryDegradesTo(expiry);
  return verdict === 'success' && ai ? 'ai-success' : verdict;
}

/**
 * Why an amber badge is amber, when the reason is not the one its words give.
 * The 'warning' badge says "the signer is not on a trusted list". Two other
 * paths reach the same colour and would make those words false: contents that
 * were not checked (#197), and a signer that IS on a trust list whose
 * certificate expired with no trusted timestamp (every DALL-E image of 2024).
 * Returns null when the usual words are true, or the badge is not amber.
 */
export function amberReason (c2pa: C2paResult): 'contents-unchecked' | 'expired' | null {
  const status = getC2PAStatus(c2pa)
  if (status !== 'warning') return null
  if (c2pa.contentsCheck?.state === 'not-checked') return 'contents-unchecked'
  if (c2pa.trustList == null) return null
  const expiry = classifyExpiry(buildExpiryEvidence(c2pa.certChain, c2pa.tstTokens, c2pa.tsaTrustList != null))
  return expiryDegradesTo(expiry) === 'warning' ? 'expired' : null
}

/** The words that replace the badge's usual hover text, when those would be false (see amberReason). */
export function badgeTitleInstead (c2pa: C2paResult): (() => string) | undefined {
  const reason = amberReason(c2pa)
  if (reason === 'contents-unchecked') return uncheckedContentsTitle
  if (reason === 'expired') return expiredCertificateTitle
  return undefined
}

/** The popup's word for amber is "Untrusted"; this names the real reason when that word is false. */
function amberDetail (c2pa: C2paResult): string | null {
  if (c2pa.contentsCheck?.state === 'not-checked') return CONTENTS_NOT_CHECKED
  return amberReason(c2pa) === 'expired' ? CERTIFICATE_EXPIRED : null
}

export function credentialsEntry (c2pa: C2paResult): MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD {
  const activeManifest = c2pa.manifestStore.manifests[c2pa.manifestStore.activeManifest as unknown as keyof typeof c2pa.manifestStore.manifests]
  const certChain = c2pa.certChain ?? []
  const signingCert = certChain[0]
  const manifestArr = Object.values(c2pa.manifestStore.manifests ?? {}) as Array<{ title?: string, ingredients: Array<{ title: string, format: string, thumbnail: { data: string, type: string } }> }>
  const ingredients: IngredientSummary[] = []
  for (const m of manifestArr) {
    for (const ing of m.ingredients ?? []) {
      ingredients.push({
        title: ing.title ?? '(untitled)',
        format: ing.format ?? '',
        thumbnail: (ing.thumbnail?.data !== '' ? ing.thumbnail?.data : null) ?? null,
        parentManifest: m.title ?? '(unnamed manifest)'
      })
    }
  }
  return {
    kind: 'credentials',
    name: c2pa.source.filename,
    status: getC2PAStatus(c2pa),
    thumbnail: c2pa.source.thumbnail.data,
    url: c2pa.url,
    // The popup's word for the amber status is "Untrusted", which is wrong for
    // a file that is amber because its contents were not checked.
    detail: amberDetail(c2pa),
    credentials: {
      signer: (activeManifest as unknown as { signatureInfo?: { issuer?: string } })?.signatureInfo?.issuer ?? signingCert?.subject?.CN ?? '(unknown signer)',
      trustListName: c2pa.trustList?.tlInfo.name ?? null,
      trustListEntity: c2pa.trustList?.entity?.name ?? null,
      isAIDetected: c2pa.aiGeneration !== 'none',
      manifestCount: manifestArr.length,
      activeManifest: (activeManifest as unknown as { title?: string })?.title ?? '(unnamed)',
      certIssuer: signingCert?.issuer?.CN ?? null,
      certSubject: signingCert?.subject?.CN ?? null,
      hasTSA: c2pa.tstTokens != null && c2pa.tstTokens.length > 0,
      validationErrors: c2pa.manifestStore.validationStatus ?? [],
      ingredients,
      provenanceGraph: c2pa.provenanceGraph ?? null
    }
  }
}

export function verdictEntry (verdict: MediaVerdict): MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD {
  return {
    kind: verdict.kind,
    name: filenameFromUrl(verdict.url),
    // 'unavailable' is deliberately NOT 'no-credentials'. We could not look, so
    // we must not report the file as unsigned.
    status: verdict.kind === 'no-credentials' ? 'no-credentials' : 'error',
    thumbnail: verdict.url,
    url: verdict.url,
    detail: verdict.detail,
    credentials: null
  }
}

export function entryFromResult (url: string, result: C2paResult | C2paError): MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD {
  if (result instanceof Error || result.manifestStore == null) {
    const failure = result as C2paError
    const failureUrl = failure.url ?? url
    return failure.name === 'No Manifest'
      ? verdictEntry({ kind: 'no-credentials', url: failureUrl, detail: null })
      : verdictEntry({ kind: 'unavailable', url: failureUrl, detail: failure.message ?? t('error.unknown') })
  }
  return credentialsEntry(result)
}
