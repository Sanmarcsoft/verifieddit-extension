/*
 * The badge set (#184), shared by the page badge, the popup and the legend.
 *
 * Two things are said, by two different means:
 *   colour    — the verdict: green verified, purple verified and AI-made,
 *               yellow signer not trusted, red changed after signing.
 *   indicator — upper right, only when it adds something: a lock when the
 *               credential is durable (a registry holds a copy), an arrow when a
 *               stripped credential was found again, a question mark when it was
 *               not, an exclamation mark when the check itself failed.
 * No credentials is a white teardrop with a red outline and slash.
 * At the smallest size the CR letters are dropped: colour and indicator only.
 *
 * Icon-only mode is for people who cannot tell the colours apart. Every badge is
 * black on white and the verdict is a shape in place of the letters: a check for
 * verified, a four-point spark for AI-made, a triangle for an unknown signer, a
 * cross for changed. The indicators stay where they are.
 *
 * Free of side effects: the content script, the popup and the tests all use
 * it. Its one import is the light i18n module, for the legend's words. The art and its plain-language explanation live together so they
 * cannot drift apart. Designs: art/badges.pen, "Badge system v3".
 */
import { t } from './i18n'

export const COLOURS = {
  green: '#3DBE5A',
  purple: '#A78BFA',
  yellow: '#FACC15',
  red: '#F26B6B',
  blue: '#60A5FA',
  slate: '#94A3B8',
  slash: '#D92D20'
} as const

export type BadgeStatus =
  | 'success' | 'success-durable'
  | 'ai-success' | 'ai-success-durable'
  | 'warning' | 'warning-durable'
  | 'error' | 'error-durable' | 'ai-error'
  | 'revoked'
  | 'stripped' | 'stripped-ai' | 'stripped-unknown' | 'stripped-unrecovered'
  | 'no-credentials' | 'unavailable'

type Glyph = 'lock' | 'recover' | 'question' | 'alert'

const PIN = 'M1.56 18c0-9.08 7.361-16.44 16.441-16.44s16.443 7.362 16.443 16.442V34.44H18C8.92 34.44 1.56 27.08 1.56 18Z'
const CR = 'M13.665 26.483c-4.07 0-6.61-3.189-6.61-6.973 0-3.785 2.54-6.973 6.61-6.973 3.292 0 5.522 2.152 6.118 4.951h-3.318c-.441-1.244-1.478-1.996-2.8-1.996-2.048 0-3.396 1.607-3.396 4.018s1.348 4.018 3.396 4.018c1.374 0 2.437-.804 2.852-2.126h3.292c-.545 2.878-2.8 5.08-6.144 5.08M21.12 26.12V12.9h3.11v1.426c.726-.96 1.866-1.582 3.577-1.582h.804v3.06h-.83c-1.166 0-1.892.258-2.436.75-.622.52-.985 1.375-.985 2.67v6.896z'

// Stroke glyphs on a 24-unit grid.
const GLYPHS: Record<Glyph, string> = {
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  recover: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  question: '<path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  alert: '<path d="M12 6v8"/><path d="M12 18h.01"/>'
}

type Verdict = 'check' | 'spark' | 'triangle' | 'cross'

const VERDICTS: Record<Verdict, string> = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  spark: '<path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/>',
  triangle: '<path d="M12 4l9 16H3z"/>',
  cross: '<path d="M6 6l12 12"/><path d="M18 6L6 18"/>'
}

/** The no-credentials slash, on the badge's 41-unit grid. */
const SLASH = 'M6 6L31 31'

/*
 * Origin glyphs (#192): how the credential says the content came to exist.
 * Same 24-unit stroke grammar as the verdicts and indicators above, so the
 * panel speaks the badge's one icon language. None of these is a verdict, and
 * AI is not among them: AI-made is the spark, above.
 */
type OriginGlyph = 'camera' | 'film' | 'screen' | 'pen' | 'layers' | 'palette' | 'code'

const ORIGIN_GLYPHS: Record<OriginGlyph, string> = {
  camera: '<path d="M3 8h4l2-3h6l2 3h4v11H3z"/><circle cx="12" cy="13" r="3.5"/>',
  film: '<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M9 3v18"/><path d="M15 3v18"/>',
  screen: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8"/><path d="M12 16v4"/>',
  pen: '<path d="M4 20l1-4L16 5l3 3L8 19z"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-1 2-2s-1-2 0-3 2-1 3-1h1a3 3 0 0 0 3-3c0-5-4-9-9-9z"/><path d="M7.5 11h.01"/><path d="M10.5 7h.01"/><path d="M15 7.5h.01"/>',
  code: '<path d="M8 7l-5 5 5 5"/><path d="M16 7l5 5-5 5"/>'
}

/*
 * Relationship and control glyphs (#192): how a source came into the file, and
 * the one control mark (the tree's disclosure chevron). Same grammar again.
 *   parent     the file this one was made from: a line branching off a trunk
 *   component  a part placed into the file: a square with a plus
 *   input      something read to make the file: an arrow into a bar
 *   relation   any other relationship the credential names: an open ring
 */
type PanelGlyph = 'parent' | 'component' | 'input' | 'relation' | 'chevron'

const PANEL_GLYPHS: Record<PanelGlyph, string> = {
  parent: '<circle cx="6" cy="5" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M6 7.5V12a5 5 0 0 0 5 5h4.5"/><path d="M6 12v9"/>',
  component: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 8.5v7"/><path d="M8.5 12h7"/>',
  input: '<path d="M3 12h12"/><path d="M11 8l4 4-4 4"/><path d="M20 5v14"/>',
  relation: '<circle cx="12" cy="12" r="5.5"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>'
}

/** Every shape the panel may draw beside a word (#192). All of them live in this file. */
export type MarkShape = Verdict | 'lock' | 'recover' | 'question' | 'slash' | OriginGlyph | PanelGlyph

function verdictOf (status: BadgeStatus): Verdict | null {
  if (status === 'success' || status === 'success-durable' || status === 'stripped') return 'check'
  if (status === 'ai-success' || status === 'ai-success-durable' || status === 'stripped-ai') return 'spark'
  if (status === 'warning' || status === 'warning-durable') return 'triangle'
  if (status === 'error' || status === 'error-durable' || status === 'ai-error' || status === 'revoked') return 'cross'
  return null
}

export interface BadgeOptions { small?: boolean, iconOnly?: boolean }

const FILL: Record<BadgeStatus, string> = {
  success: COLOURS.green,
  'success-durable': COLOURS.green,
  'ai-success': COLOURS.purple,
  'ai-success-durable': COLOURS.purple,
  warning: COLOURS.yellow,
  'warning-durable': COLOURS.yellow,
  error: COLOURS.red,
  'error-durable': COLOURS.red,
  'ai-error': COLOURS.red,
  revoked: COLOURS.red,
  stripped: COLOURS.green,
  'stripped-ai': COLOURS.purple,
  'stripped-unknown': COLOURS.blue,
  'stripped-unrecovered': COLOURS.blue,
  'no-credentials': '#FFFFFF',
  unavailable: COLOURS.slate
}

function glyphOf (status: BadgeStatus): Glyph | null {
  if (status.endsWith('-durable')) return 'lock'
  if (status === 'stripped' || status === 'stripped-ai' || status === 'stripped-unknown') return 'recover'
  if (status === 'stripped-unrecovered') return 'question'
  if (status === 'unavailable') return 'alert'
  return null
}

/** The badge for a recovered credential: its colour follows what the original says. */
export function recoveredStatus (aiGenerated: boolean | null | undefined): 'stripped' | 'stripped-ai' | 'stripped-unknown' {
  return aiGenerated === true ? 'stripped-ai' : aiGenerated === false ? 'stripped' : 'stripped-unknown'
}

/** The durable variant of a verdict, when there is one. */
export function withDurable<T extends string> (status: T, durable: boolean): T | `${T}-durable` {
  const has = status === 'success' || status === 'ai-success' || status === 'warning' || status === 'error'
  return durable && has ? `${status}-durable` : status
}

export function isBadgeStatus (status: string): status is BadgeStatus {
  return status in FILL
}

function strokeGlyph (glyph: Glyph, x: number, y: number, scale: number, width: number): string {
  return `<g data-glyph="${glyph}" transform="translate(${x} ${y}) scale(${scale})" fill="none" stroke="#000000" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[glyph]}</g>`
}

const INDICATOR_DISC = '<circle cx="31" cy="10" r="8.6" fill="#FFFFFF" stroke="#000000" stroke-width="1.4"/>'

/** The same badge with no colour: the verdict is a shape where the letters were. */
function iconOnlySvg (status: BadgeStatus): string {
  const verdict = verdictOf(status)
  const glyph = glyphOf(status)
  const parts = [`<path data-part="pin" fill="#FFFFFF" stroke="#000000" stroke-width="2" d="${PIN}"/>`]
  if (verdict != null) {
    // Beside an indicator the shape moves down and left, so the two never touch.
    const place = glyph != null ? 'translate(4.5 11.5) scale(0.78)' : 'translate(7.5 8) scale(0.875)'
    parts.push(`<g data-verdict="${verdict}" transform="${place}" fill="none" stroke="#000000" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${VERDICTS[verdict]}</g>`)
  }
  if (status === 'no-credentials') parts.push(`<path data-part="slash" fill="none" stroke="#000000" stroke-width="3" stroke-linecap="round" d="${SLASH}"/>`)
  if (glyph != null) parts.push(`<g data-part="indicator">${INDICATOR_DISC}${strokeGlyph(glyph, 25, 4, 0.5, 2.8)}</g>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 41 41">${parts.join('')}</svg>`
}

/** The badge as SVG markup. `small` drops the CR letters; `iconOnly` drops the colour. */
export function badgeSvg (status: BadgeStatus, opts: BadgeOptions = {}): string {
  if (opts.iconOnly === true) return iconOnlySvg(status)
  const small = opts.small === true
  const none = status === 'no-credentials'
  const glyph = glyphOf(status)
  const parts = [
    `<path data-part="pin" fill="${FILL[status]}" stroke="${none ? COLOURS.slash : '#000000'}" stroke-width="${none ? 2.2 : 1.6}" d="${PIN}"/>`
  ]
  if (!small) parts.push(`<path data-part="cr" fill="#000000" d="${CR}"/>`)
  if (none) parts.push(`<path data-part="slash" fill="none" stroke="${COLOURS.slash}" stroke-width="3" stroke-linecap="round" d="${SLASH}"/>`)
  if (glyph != null) {
    parts.push(small
      ? `<g data-part="indicator">${strokeGlyph(glyph, 9, 9, 0.75, 2.8)}</g>`
      : `<g data-part="indicator">${INDICATOR_DISC}${strokeGlyph(glyph, 25, 4, 0.5, 2.8)}</g>`)
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 41 41">${parts.join('')}</svg>`
}

export function badgeDataUrl (status: BadgeStatus, opts: BadgeOptions = {}): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(badgeSvg(status, opts))}`
}

/** The colour a badge's pin is filled with. The panel's marks repeat it; they never replace it. */
export function badgeFill (status: BadgeStatus): string {
  return FILL[status]
}

function markBody (shape: MarkShape): string {
  if (shape === 'slash') return `<path transform="translate(2 2) scale(0.5)" stroke-width="4.8" d="${SLASH}"/>`
  if (shape === 'lock' || shape === 'recover' || shape === 'question') return GLYPHS[shape]
  if (shape in VERDICTS) return VERDICTS[shape as Verdict]
  if (shape in PANEL_GLYPHS) return PANEL_GLYPHS[shape as PanelGlyph]
  return ORIGIN_GLYPHS[shape as OriginGlyph]
}

/**
 * One shape from this file as a small inline SVG for the panel (#192), drawn
 * in currentColor so the text around it decides its colour; in icon-only mode
 * that is the plain text colour. Always shown beside a word, so it is hidden
 * from screen readers: the word says it.
 */
export function markSvg (shape: MarkShape): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-shape="${shape}"><g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${markBody(shape)}</g></svg>`
}

/** Plain words for a badge: a short title and one or two sentences, in the reader's language. */
export function explainBadge (status: BadgeStatus): { title: string, text: string } {
  return { title: t(`badge.${status}.title`), text: t(`badge.${status}.text`) }
}

/** The badges shown in the legend, in reading order. */
export const BADGE_LEGEND: ReadonlyArray<{ status: BadgeStatus }> = [
  { status: 'success' },
  { status: 'success-durable' },
  { status: 'ai-success' },
  { status: 'warning' },
  { status: 'error' },
  { status: 'stripped' },
  { status: 'stripped-ai' },
  // 'stripped-unrecovered' is drawn but not listed: without a watermark reader the
  // extension cannot know a label was ever there, so it must not claim it.
  { status: 'no-credentials' },
  { status: 'unavailable' }
]
