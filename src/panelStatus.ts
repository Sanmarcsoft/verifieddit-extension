/*
 * Zone 1 of the panel (#192): one status word, one line, one mark, and the
 * badge drawn beside them.
 *
 * Nothing is decided here that verdict.ts and signatureValidity.ts have not
 * already decided. The input is the Verdict computeVerdict returned, the
 * expiry verdict classifyExpiry returned, and facts the result already
 * carries (AI declared, recovered, contents unchecked, durable). This module
 * only names the outcome: which shape from badgeArt.ts, which words, which pin.
 *
 * The order of the checks mirrors the page badge (inject.ts getC2PAStatus):
 * recovered, then revoked, then changed, then contents unchecked, then trust,
 * then expiry. An untrusted or expired signer stays the triangle even when AI
 * is declared; since #193 the page badge does the same (test/badgeStatus.test.ts
 * holds the two in agreement).
 *
 * Two more differences from the page badge (#192 review). An invalid verdict is
 * "changed" only when a contents hash failed (verdict.ts contentsChanged); any
 * other failure is "invalid", since nothing showed the contents changed. And
 * the pin's legend text explains the pin only where it is true of the state;
 * elsewhere the state's own word and line explain it (explain: 'state').
 *
 * The notes carry the caveats the Details tab spells out: a revocation check
 * that was not completed, and a trusted timestamp earlier than the declared
 * capture. They live in the status zone so every tab shows them.
 */
import { recoveredStatus, withDurable, type BadgeStatus, type MarkShape } from './badgeArt'
import type { AiGeneration } from './aiDetection'
import type { MessageKey } from './i18n'
import { expiryDegradesTo, type ExpiryVerdict } from './signatureValidity'
import { contentsChanged, revocationNoteKey, revocationStatusOf, type RevocationStatus, type Verdict } from './verdict'

export type PanelState =
  | 'verified' | 'verified-ai' | 'expired' | 'untrusted' | 'contents-unchecked'
  | 'changed' | 'invalid' | 'revoked' | 'unsigned' | 'recovered'

export interface PanelStatusInput {
  /** From computeVerdict (verdict.ts), as the panel already holds it. */
  verdict: Verdict
  /** From classifyExpiry (signatureValidity.ts), as the panel already holds it. */
  expiry: ExpiryVerdict
  /** The validation codes the verdict was computed from. */
  codes: readonly string[]
  /** What the credential declares about its content (aiDetection.ts). */
  aiGeneration: AiGeneration
  recovered: boolean
  contentsUnchecked: boolean
  /** A registry holds a copy of the credential: the pin carries the lock. */
  durable: boolean
  /** A trusted timestamp is earlier than the declared capture time (verdict.ts timestampPrecedesCapture). */
  timestampBeforeCapture?: boolean
}

/** A caveat shown under the status line, in words the Details tab already uses. */
export type StatusNote =
  | { kind: 'revocation', revocation: RevocationStatus, key: MessageKey }
  | { kind: 'timestamp', key: MessageKey }

export interface PanelStatus {
  state: PanelState
  shape: MarkShape
  /** The pin, exactly as badgeArt.ts draws it for this status. */
  badge: BadgeStatus
  wordKey: MessageKey
  lineKey: MessageKey
  /**
   * What explains the pin: 'badge' when the badge legend (explainBadge) is true
   * of this state; 'state' when the legend would claim more than was checked,
   * so the state's own word and line explain it instead.
   */
  explain: 'badge' | 'state'
  /** With explain 'state': the (?) help, which adds to the status line instead of repeating it. */
  helpKey?: MessageKey
  /** Caveats, revocation first, then the timestamp. Empty when there are none. */
  notes: StatusNote[]
}

type CoreStatus = Omit<PanelStatus, 'notes'>


export function panelStatus (i: PanelStatusInput): PanelStatus {
  const core = coreStatus(i)
  return { ...core, notes: statusNotes(core.state, i) }
}

/** States that still stand on their credential, so an unfinished revocation check is a caveat to them. */
const REVOCATION_MATTERS: ReadonlySet<PanelState> = new Set<PanelState>(['verified', 'verified-ai', 'expired', 'untrusted', 'contents-unchecked', 'recovered'])

function statusNotes (state: PanelState, i: PanelStatusInput): StatusNote[] {
  const notes: StatusNote[] = []
  if (REVOCATION_MATTERS.has(state)) {
    const revocation = revocationStatusOf(i.codes)
    // A good answer is no caveat. "Revoked" is its own state for a credential read from the
    // file, but a recovered label is decided before the verdict is read, so it is said here.
    const key = revocation === 'good' ? null : revocation === 'revoked' ? 'verdict.code.revoked' : revocationNoteKey(revocation)
    if (key != null) notes.push({ kind: 'revocation', revocation, key })
  }
  // Details shows this warning for any credential read from the file itself, never for a recovered one.
  if (i.timestampBeforeCapture === true && state !== 'recovered' && state !== 'unsigned') {
    notes.push({ kind: 'timestamp', key: 'panel.timestamp.beforeCapture' })
  }
  return notes
}

function coreStatus (i: PanelStatusInput): CoreStatus {
  const ai = i.aiGeneration !== 'none'
  if (i.recovered) {
    return { state: 'recovered', shape: 'recover', badge: recoveredStatus(ai), wordKey: 'panel.state.recovered', lineKey: 'panel.stateLine.recovered', explain: 'badge' }
  }
  if (i.verdict === 'invalid') {
    if (revocationStatusOf(i.codes) === 'revoked') {
      return { state: 'revoked', shape: 'cross', badge: 'revoked', wordKey: 'panel.state.revoked', lineKey: 'panel.stateLine.revoked', explain: 'badge' }
    }
    // Equally fatal, so the same pin; only the words differ.
    const fatal = ai ? 'ai-error' : withDurable('error', i.durable)
    if (contentsChanged(i.codes)) {
      return { state: 'changed', shape: 'cross', badge: fatal, wordKey: 'panel.state.changed', lineKey: 'panel.stateLine.changed', explain: 'badge' }
    }
    return { state: 'invalid', shape: 'cross', badge: fatal, wordKey: 'panel.state.invalid', lineKey: 'panel.stateLine.invalid', explain: 'state', helpKey: 'panel.help.invalid' }
  }
  if (i.verdict === 'unsigned') {
    return { state: 'unsigned', shape: 'slash', badge: 'no-credentials', wordKey: 'panel.state.unsigned', lineKey: 'panel.stateLine.unsigned', explain: 'badge' }
  }
  const caution = withDurable('warning', i.durable)
  if (i.contentsUnchecked) {
    // The warning legend says "has not changed ... signer is not on a trusted list": neither was shown.
    return { state: 'contents-unchecked', shape: 'triangle', badge: caution, wordKey: 'panel.state.contentsUnchecked', lineKey: 'panel.stateLine.contentsUnchecked', explain: 'state', helpKey: 'panel.help.contentsUnchecked' }
  }
  if (i.verdict === 'authentic') {
    return { state: 'untrusted', shape: 'triangle', badge: caution, wordKey: 'panel.state.untrusted', lineKey: 'panel.stateLine.untrusted', explain: 'badge' }
  }
  if (expiryDegradesTo(i.expiry) === 'warning') {
    // Reached only for a trusted signer, so the warning legend's "not on a trusted list" is false.
    return { state: 'expired', shape: 'triangle', badge: caution, wordKey: 'panel.state.expired', lineKey: 'panel.stateLine.expired', explain: 'state', helpKey: 'panel.help.expired' }
  }
  if (ai) {
    return {
      state: 'verified-ai',
      shape: 'spark',
      badge: withDurable('ai-success', i.durable),
      wordKey: i.aiGeneration === 'full' ? 'panel.state.verifiedAi' : 'panel.state.verifiedAiPartial',
      lineKey: 'panel.stateLine.verified',
      // The legend says "made with AI"; a credential declaring only some AI parts is not that.
      explain: i.aiGeneration === 'full' ? 'badge' : 'state',
      ...(i.aiGeneration === 'full' ? {} : { helpKey: 'panel.help.partialAi' as MessageKey })
    }
  }
  return { state: 'verified', shape: 'check', badge: withDurable('success', i.durable), wordKey: 'panel.state.verified', lineKey: 'panel.stateLine.verified', explain: 'badge' }
}

/** One input per state, for the tests and for anyone checking the words. */
export const PANEL_STATES: ReadonlyArray<{ state: PanelState, input: Partial<PanelStatusInput> }> = [
  { state: 'verified', input: {} },
  { state: 'verified-ai', input: { aiGeneration: 'full' } },
  { state: 'verified-ai', input: { aiGeneration: 'partial' } },
  { state: 'expired', input: { expiry: { kind: 'uncovered' } } },
  { state: 'untrusted', input: { verdict: 'authentic' } },
  { state: 'contents-unchecked', input: { verdict: 'authentic', contentsUnchecked: true } },
  { state: 'changed', input: { verdict: 'invalid', codes: ['assertion.dataHash.mismatch'] } },
  { state: 'invalid', input: { verdict: 'invalid', codes: ['signingCredential.invalid'] } },
  { state: 'revoked', input: { verdict: 'invalid', codes: ['signingCredential.ocsp.revoked'] } },
  { state: 'unsigned', input: { verdict: 'unsigned' } },
  { state: 'recovered', input: { recovered: true } }
]
