/*
 * The origin chip in Zone 1 of the panel (#192): camera, edited, or AI.
 *
 * Read only from the IPTC digitalSourceType values the credential declares
 * about its own content (aiDetection.ts declaredSourceTypes). The function
 * takes nothing else, so no signer, issuer or trust list can reach it: who
 * signed a file says nothing about how its pixels came to exist.
 *
 * AI is decided by aiDetection.ts classifySourceType, the same rule that
 * colours the page badge, so the chip and the badge cannot disagree.
 *
 * Several actions may declare different types. The strongest claim wins, by a
 * fixed precedence, so the order they were declared in never matters.
 */
import { classifySourceType } from './aiDetection'
import type { MarkShape } from './badgeArt'
import type { MessageKey } from './i18n'

export type OriginKind =
  | 'ai' | 'ai-composite' | 'composite' | 'edited' | 'art'
  | 'computed' | 'screen' | 'digitised' | 'capture'

export interface OriginChip {
  kind: OriginKind
  shape: MarkShape
  wordKey: MessageKey
}

/** Each kind with its shape, its word and one IPTC code that yields it, in precedence order. */
export const ORIGIN_KINDS: ReadonlyArray<{ kind: OriginKind, shape: MarkShape, wordKey: MessageKey, example: string }> = [
  { kind: 'ai', shape: 'spark', wordKey: 'panel.origin.ai', example: 'trainedAlgorithmicMedia' },
  { kind: 'ai-composite', shape: 'spark', wordKey: 'panel.origin.aiComposite', example: 'compositeWithTrainedAlgorithmicMedia' },
  { kind: 'composite', shape: 'layers', wordKey: 'panel.origin.composite', example: 'composite' },
  { kind: 'edited', shape: 'pen', wordKey: 'panel.origin.edited', example: 'humanEdits' },
  { kind: 'art', shape: 'palette', wordKey: 'panel.origin.art', example: 'digitalArt' },
  { kind: 'computed', shape: 'code', wordKey: 'panel.origin.computed', example: 'algorithmicMedia' },
  { kind: 'screen', shape: 'screen', wordKey: 'panel.origin.screen', example: 'screenCapture' },
  { kind: 'digitised', shape: 'film', wordKey: 'panel.origin.digitised', example: 'negativeFilm' },
  { kind: 'capture', shape: 'camera', wordKey: 'panel.origin.capture', example: 'digitalCapture' }
]

/** Non-AI IPTC codes, lower-cased, by kind. A code not listed here shows no chip. */
const KIND_OF_CODE: Readonly<Record<string, OriginKind>> = {
  composite: 'composite',
  compositecapture: 'composite',
  compositesynthetic: 'composite',
  humanedits: 'edited',
  minorhumanedits: 'edited',
  digitalart: 'art',
  algorithmicmedia: 'computed',
  datadrivenmedia: 'computed',
  screencapture: 'screen',
  negativefilm: 'digitised',
  positivefilm: 'digitised',
  print: 'digitised',
  digitalcapture: 'capture',
  computationalcapture: 'capture'
}

function kindOf (raw: string): OriginKind | null {
  const ai = classifySourceType(raw)
  if (ai === 'full') return 'ai'
  if (ai === 'partial') return 'ai-composite'
  const code = raw.split('/').pop()?.toLowerCase() ?? ''
  return KIND_OF_CODE[code] ?? null
}

/** The chip for these declared source types, or null when none is known. */
export function originChip (sourceTypes: readonly string[]): OriginChip | null {
  const kinds = new Set(sourceTypes.map(kindOf))
  const best = ORIGIN_KINDS.find((k) => kinds.has(k.kind))
  return best == null ? null : { kind: best.kind, shape: best.shape, wordKey: best.wordKey }
}
