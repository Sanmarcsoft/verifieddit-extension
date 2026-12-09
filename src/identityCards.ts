/*
 * The Identity view's data (#192): one card per CAWG identity assertion in the
 * active manifest, read from the raw c2pa-rs manifest store.
 *
 * An identity assertion is a person or organisation signing over a list of
 * other assertions in the credential. It vouches for those, and only those.
 * So a card names who the assertion says it is, who it says checked that, the
 * roles it states, and the assertions it references, and nothing more: never
 * that the identity made the file (acceptance criterion 12).
 *
 * Whether the identity's own signature holds is the engine's call, not ours.
 * A card says 'valid' or 'failed' only when the engine's validation results
 * say so for that very assertion; otherwise it says 'not-checked'. A valid
 * signature is still not a trusted one: this extension keeps no trust list for
 * identity issuers, so 'valid' is drawn as the triangle (signer not on a trust
 * list), never the check.
 *
 * The store's shape for identity assertions differs by engine version and
 * settings: the raw CBOR fields (signer_payload, signature) or the engine's
 * decoded report (sig_type, referenced_assertions, named_actor). Both are read,
 * defensively: the input is a stranger's file. Every string is clipped, every
 * list capped, and the result is plain data, safe to structure-clone.
 *
 * Pure: no DOM, no i18n calls. Words are message keys, chosen at render.
 */
import type { MarkShape } from './badgeArt'
import type { MessageKey } from './i18n'

/* eslint-disable @typescript-eslint/no-explicit-any */

export type IdentityCheck = 'not-checked' | 'valid' | 'failed'

export interface IdentityFacts {
  /** The assertion's label (cawg.identity, cawg.identity__1, ...). */
  label: string
  /** The names the assertion carries. Empty when it states none we can read. */
  names: string[]
  /** Who checked the identity, as the assertion states it (provider or issuer). */
  checkedBy: string[]
  /** The roles the assertion states, verbatim. */
  roles: string[]
  /** Labels of the assertions this identity signs over: the only things it vouches for. */
  references: string[]
  check: IdentityCheck
}

const MAX_TEXT = 80
const MAX_ITEMS = 12

/** CAWG identity assertion labels: cawg.identity, cawg.identity__1, ... */
export function isIdentityLabel (label: unknown): label is string {
  return typeof label === 'string' && /^cawg\.identity(__\d+)?$/.test(label)
}

function text (v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.replace(/\p{Cc}/gu, ' ').trim()
  if (s === '') return null
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1)}…` : s
}

function uniq (values: Array<string | null>): string[] {
  const out: string[] = []
  for (const v of values) if (v != null && !out.includes(v) && out.length < MAX_ITEMS) out.push(v)
  return out
}

function list (v: unknown): unknown[] {
  if (Array.isArray(v)) return v
  return v == null ? [] : [v]
}

/** The last path segment of a JUMBF URI ("self#jumbf=c2pa.assertions/c2pa.hash.data" -> "c2pa.hash.data"). */
export function assertionLabelOfUrl (url: unknown): string | null {
  if (typeof url !== 'string' || url === '') return null
  const tail = url.split('/').pop() ?? ''
  return text(tail.includes('=') ? tail.split('=').pop() : tail)
}

/** An issuer stated as a string, or as an object with a name or id. */
function issuerName (v: unknown): string | null {
  if (typeof v === 'string') return text(v)
  if (v != null && typeof v === 'object') return text((v as any).name) ?? text((v as any).id)
  return null
}

/** Read one identity assertion's data, whichever shape the engine gave it. */
function readData (data: any): Omit<IdentityFacts, 'label' | 'check'> {
  const payload = data?.signer_payload ?? data ?? {}
  const actor = data?.named_actor ?? data?.signature_info ?? null
  const vc = actor?.verifiedIdentities != null ? actor : (actor?.credentialSubject != null ? actor : null)
  const identities = list(vc?.verifiedIdentities ?? data?.verifiedIdentities)

  const names = uniq([
    ...identities.map((i: any) => text(i?.name) ?? text(i?.username) ?? text(i?.address) ?? text(i?.uri)),
    // An X.509 identity is named by its certificate's subject.
    text(actor?.common_name) ?? text(actor?.signature_info?.common_name) ?? text(actor?.subject)
  ])
  const checkedBy = uniq([
    ...identities.map((i: any) => issuerName(i?.provider)),
    identities.length > 0 || vc != null ? issuerName(vc?.issuer) : null,
    vc == null ? issuerName(actor?.issuer) ?? issuerName(actor?.signature_info?.issuer) : null
  ])
  const roles = uniq([...list(payload?.role), ...list(payload?.roles)].map(text))
  const references = uniq(list(payload?.referenced_assertions).map((r: any) => typeof r === 'string' ? assertionLabelOfUrl(r) : assertionLabelOfUrl(r?.url)))
  return { names, checkedBy, roles, references }
}

interface StatusEntry { code?: unknown, url?: unknown, explanation?: unknown }

/**
 * What the engine said about this assertion. Failed when any failure is filed
 * against it, other than "its issuer is on no trust list": that one says
 * nothing about the signature, and 'valid' already reads "its issuer is on no
 * trust list we check". Valid only when a success entry for it says the
 * signature or the credential is valid; not checked otherwise.
 */
export function identityCheck (label: string, validationResults: any): IdentityCheck {
  const active = validationResults?.activeManifest ?? {}
  const entry = (e: unknown): StatusEntry => (e != null && typeof e === 'object' ? e : {})
  const mine = (e: unknown): boolean => assertionLabelOfUrl(entry(e).url) === label
  if (list(active.failure).some((e) => mine(e) && entry(e).code !== 'signingCredential.untrusted')) return 'failed'
  const valid = list(active.success).some((e) => {
    if (!mine(e)) return false
    const { code, explanation } = entry(e)
    const c = typeof code === 'string' ? code : ''
    const why = typeof explanation === 'string' ? explanation : ''
    return c === 'cawg.ica.credential_valid' || (c.startsWith('cawg.') && /signature valid\b/i.test(why) && !/invalid/i.test(why))
  })
  return valid ? 'valid' : 'not-checked'
}

/** One entry per identity assertion in the manifest, in the manifest's order. */
export function readIdentities (manifest: any, validationResults: any): IdentityFacts[] {
  const assertions = Array.isArray(manifest?.assertions) ? manifest.assertions : []
  const out: IdentityFacts[] = []
  for (const a of assertions) {
    const label: unknown = a?.label
    if (!isIdentityLabel(label)) continue
    let facts: Omit<IdentityFacts, 'label' | 'check'>
    try { facts = readData(a.data) } catch { facts = { names: [], checkedBy: [], roles: [], references: [] } }
    out.push({ label, ...facts, check: identityCheck(label, validationResults) })
    if (out.length >= MAX_ITEMS) break
  }
  return out
}

/** The engine's answer on an identity's signature, as a shape from badgeArt.ts and words. */
export const IDENTITY_CHECK: Readonly<Record<IdentityCheck, { shape: MarkShape, wordKey: MessageKey }>> = {
  'not-checked': { shape: 'question', wordKey: 'panel.identity.check.notChecked' },
  valid: { shape: 'triangle', wordKey: 'panel.identity.check.valid' },
  failed: { shape: 'cross', wordKey: 'panel.identity.check.failed' }
}

export type ReferenceKind = 'binding' | 'actions' | 'ingredient' | 'thumbnail' | 'metadata' | 'training' | 'softBinding' | 'identity' | 'other'

/** What a referenced assertion is, in a reader's terms. Unknown labels stay as written. */
export function referenceKind (label: string): ReferenceKind {
  if (/^c2pa\.hash\./.test(label)) return 'binding'
  if (/^c2pa\.actions(\.v\d+)?(__\d+)?$/.test(label)) return 'actions'
  if (/^c2pa\.ingredient/.test(label)) return 'ingredient'
  if (/^c2pa\.thumbnail\./.test(label)) return 'thumbnail'
  if (/^(stds\.schema-org\.|stds\.exif|stds\.iptc|c2pa\.metadata|cawg\.metadata)/.test(label)) return 'metadata'
  if (/^(c2pa|cawg)\.training-mining/.test(label)) return 'training'
  // C2PA 2.4 spells it with a hyphen; files signed before trusteddit-pki-services #583 use an underscore.
  if (/^c2pa\.soft[-_]binding/.test(label)) return 'softBinding'
  if (isIdentityLabel(label)) return 'identity'
  return 'other'
}

export const REFERENCE_WORD: Readonly<Record<ReferenceKind, MessageKey>> = {
  binding: 'panel.identity.ref.binding',
  actions: 'panel.identity.ref.actions',
  ingredient: 'panel.identity.ref.ingredient',
  thumbnail: 'panel.identity.ref.thumbnail',
  metadata: 'panel.identity.ref.metadata',
  training: 'panel.identity.ref.training',
  softBinding: 'panel.identity.ref.softBinding',
  identity: 'panel.identity.ref.identity',
  other: 'panel.identity.ref.unlisted'
}

/** CAWG's named roles, in words. Any other role is shown as the credential wrote it. */
export const ROLE_WORD: Readonly<Record<string, MessageKey>> = {
  'cawg.creator': 'panel.identity.role.creator',
  'cawg.contributor': 'panel.identity.role.contributor',
  'cawg.editor': 'panel.identity.role.editor',
  'cawg.producer': 'panel.identity.role.producer',
  'cawg.publisher': 'panel.identity.role.publisher',
  'cawg.sponsor': 'panel.identity.role.sponsor',
  'cawg.translator': 'panel.identity.role.translator'
}
