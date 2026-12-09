/*
 * The record of a credential recovered for a stripped image (#184), and the
 * words shown for it. Free of side effects on purpose: the content script uses
 * this, and must not pull the fingerprint or network code with it. Its one
 * import is the i18n module, which reads one storage key and nothing more.
 *
 * Each sentence is a whole key with placeholders, so a translator is never
 * forced into English word order; the pieces are joined with single spaces.
 */
import { t, tPlural } from './i18n'

export interface RecoveredCredential {
  registry: string
  manifestId: string
  similarityScore: number
  signerCn: string | null
  signedAt: string | null
  filename: string | null
  /**
   * Whether the registered original says it was made with AI. null when the
   * registered manifest could not be read: unknown, which is not the same as no.
   */
  aiGenerated: boolean | null
  /**
   * Other registered records that match the same picture (#191). The same pixels
   * signed twice give two records, and nothing in a stripped file says which one
   * it carried, so the reader is told this credential is one of several.
   */
  otherMatches: OtherMatch[]
  /** Set for a video (#197), whose credential is found from the fingerprint of one frame. Absent means an image. */
  medium?: 'video'
}

export interface OtherMatch {
  manifestId: string
  similarityScore: number
  signedAt: string | null
  filename: string | null
}

export function recoveredNote (r: RecoveredCredential): string {
  const date = r.signedAt != null ? r.signedAt.slice(0, 10) : null
  // A result recovered by an older build, or relayed from one, has no list.
  const others = r.otherMatches?.length ?? 0
  const vars = { signer: r.signerCn ?? '', date: date ?? '', score: r.similarityScore, registry: r.registry }
  const signedBy = r.signerCn != null
    ? (date != null ? t('recovered.note.signedBy.dated', vars) : t('recovered.note.signedBy', vars))
    : (date != null ? t('recovered.note.signedByUnnamed.dated', vars) : t('recovered.note.signedByUnnamed', vars))
  const parts = [
    r.medium === 'video' ? t('recovered.note.removed.video') : t('recovered.note.removed.image'),
    r.medium === 'video' ? t('recovered.note.videoFrame') : null,
    signedBy,
    r.aiGenerated === true ? t('recovered.note.ai') : null,
    others > 0 ? tPlural('recovered.note.others', others) : null,
    t('recovered.leadNotProof')
  ]
  return parts.filter((p): p is string => p != null).join(' ')
}

/**
 * The panel's spoken summary (aria-live). A recovered credential is announced
 * as recovered FIRST, and never as this file being signed or trusted: the reader
 * who cannot see the "recovered" banner must not hear a stripped file described
 * as a signed one. Who signed the original is still said, as a fact about the
 * original.
 */
export function screenReaderSummary (r: {
  mediaType: string
  signer: string | null | undefined
  trusted: boolean
  trustList: string | null | undefined
  expiredReason: string | null | undefined
  hasErrors: boolean
  recovered: RecoveredCredential | null | undefined
  /** What was done with the contents of a file verified in pieces (#197), already worded. */
  contents?: string | null
}): string {
  const signer = r.signer ?? t('recovered.sr.unknownSigner')
  const errors = r.hasErrors ? t('recovered.sr.errors') : null
  const vars = { signer, trustList: r.trustList ?? '', reason: r.expiredReason ?? '', mediaType: r.mediaType }
  if (r.recovered != null) {
    const video = r.recovered.medium === 'video'
    const lead = t(video ? 'recovered.sr.recovered.video' : 'recovered.sr.recovered.image', { registry: r.recovered.registry, score: r.recovered.similarityScore })
    const standing = r.trusted
      ? r.expiredReason != null
        ? t('recovered.sr.original.trustedExpired', vars)
        : t('recovered.sr.original.trusted', vars)
      : t('recovered.sr.original.unknown', vars)
    return [lead, standing, t('recovered.leadNotProof') + (errors != null ? ' ' + errors : '')].join(' ')
  }
  const standing = r.trusted
    ? r.expiredReason != null
      ? t('recovered.sr.trustedExpired', vars)
      : t('recovered.sr.trusted', vars)
    : t('recovered.sr.unknown')
  return [
    t('recovered.sr.signedBy', vars),
    standing,
    errors,
    r.contents != null && r.contents !== '' ? r.contents : null
  ].filter((p): p is string => p != null).join(' ')
}

/**
 * The badge tooltip for a file whose credential was read but whose contents
 * were not checked (a large file nobody asked to download, #197). The amber
 * badge's usual words say the file has not changed, which is exactly what was
 * not established here.
 */
/** The short label for the same state, used in the popup's list. */
/** What the recovered panel calls the thing that was matched (#204). Absent medium means an image. */
export function mediumWord (r: { medium?: 'video' } | null | undefined): 'video' | 'picture' {
  return r?.medium === 'video' ? 'video' : 'picture'
}

/** Sub-label of the durable watermark tile. TrustMark is the picture watermark; a video carries a different one (#204). */
export function watermarkTileLabel (video: boolean): string {
  return video ? t('recovered.watermark.video') : t('recovered.watermark.trustmark')
}

/**
 * The marker inject.ts passes to the popup for a file whose contents were not
 * checked. A machine token, compared as is and never shown: the popup shows
 * contentsNotCheckedLabel() in the reader's language.
 */
export const CONTENTS_NOT_CHECKED = 'Contents not checked'

export function contentsNotCheckedLabel (): string {
  return t('recovered.contentsNotChecked')
}

export function uncheckedContentsTitle (): string {
  return t('recovered.uncheckedContents')
}

/** Marks a credential that is amber because a trusted signer's certificate expired, not because of who signed it. */
export const CERTIFICATE_EXPIRED = 'Certificate expired'

/** Hover words for that badge: the panel's own help text, already in every language. */
export function expiredCertificateTitle (): string {
  return t('panel.help.expired')
}

/** The popup's label for that credential. */
export function certificateExpiredLabel (): string {
  return t('popup.status.certExpired')
}

const noLabel = (medium: string): string => medium === 'video' ? t('recovered.noLabel.video') : t('recovered.noLabel.image')

/**
 * What to say about a file with no credentials. "We looked for a removed
 * label and found none" and "we did not look because the online check is off"
 * are different facts, and the person can only act on the second. A video is
 * looked up from one frame's fingerprint (#197); its words say the video stays
 * in the browser, and say when the browser could not read it.
 */
export function noLabelNote (r: { recovered: RecoveredCredential | null | undefined, checked: boolean, detail?: string, medium?: 'video' }): string {
  if (r.recovered != null) {
    // Normally the full credential opens in the panel. This note is the fallback
    // when its details could not be loaded, and it says so rather than hiding it.
    return recoveredNote(r.recovered) + (r.detail != null && r.detail !== '' ? ' ' + t('recovered.detailsNotShown', { detail: r.detail }) : '')
  }
  const base = noLabel(r.medium ?? 'image')
  const option = { option: t('options.durable.label') }
  if (r.checked) return `${base} ${t('recovered.noLabel.checked')}`
  if (r.medium === 'video') {
    return r.detail != null && r.detail !== ''
      ? `${base} ${t('recovered.noLabel.couldNotLook', { detail: r.detail })}`
      : `${base} ${t('recovered.noLabel.turnOn.video', option)}`
  }
  return `${base} ${t('recovered.noLabel.turnOn', option)}`
}

/**
 * The media type of a recovered credential, read from its first bytes. The
 * registry labels its answer application/c2pa but returns the whole signed file,
 * so the label cannot be trusted; the bytes can.
 */
export function sniffMediaType (b: Uint8Array): string {
  const at = (i: number, ...v: number[]): boolean => v.every((x, k) => b[i + k] === x)
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  if (at(4, 0x66, 0x74, 0x79, 0x70)) return 'video/mp4'
  return 'application/c2pa'
}
