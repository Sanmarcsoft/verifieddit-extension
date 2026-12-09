/*
 * The edits a credential declares, grouped into broad kinds (#192, Zone 2).
 *
 * The C2PA specification says the order of the c2pa.actions array carries no
 * meaning, and the optional `when` on an action is the producer's own,
 * unverified clock. So this module reads action NAMES only, keeps each once,
 * and sorts them: whatever order the producer wrote, the output is the same.
 * Kinds come out in one fixed order (EDIT_KIND_ORDER), never the array's.
 *
 * Only the active manifest is read, as in aiDetection.ts: an ingredient's
 * edits were made to the ingredient, not to the file in hand.
 *
 * Pure: no imports, no side effects. The structure is attacker-supplied, so
 * it only reads and never throws.
 */

export type EditKind =
  | 'compositing'
  | 'colour'
  | 'geometry'
  | 'drawing'
  | 'removal'
  | 'conversion'
  | 'metadata'
  | 'translation'
  | 'watermark'
  | 'other'

/** The one order kinds are shown in. Independent of any manifest. */
export const EDIT_KIND_ORDER: readonly EditKind[] = [
  'compositing', 'colour', 'geometry', 'drawing', 'removal',
  'conversion', 'metadata', 'translation', 'watermark', 'other'
]

/** Standard C2PA actions, by name without the `c2pa.` prefix. */
const KIND_OF_ACTION: Readonly<Record<string, EditKind | null>> = {
  // Not edits: they create, open, publish or manage, and change no content.
  created: null,
  opened: null,
  published: null,
  managed: null,
  produced: null,
  versionUpdated: null,
  placed: 'compositing',
  color_adjustments: 'colour',
  filtered: 'colour',
  cropped: 'geometry',
  resized: 'geometry',
  orientation: 'geometry',
  drawing: 'drawing',
  removed: 'removal',
  redacted: 'removal',
  deleted: 'removal',
  converted: 'conversion',
  transcoded: 'conversion',
  repackaged: 'conversion',
  'edited.metadata': 'metadata',
  translated: 'translation',
  dubbed: 'translation',
  watermarked: 'watermark',
  'watermarked.bound': 'watermark',
  'watermarked.unbound': 'watermark',
  edited: 'other',
  unknown: 'other'
}

function kindOf (name: string): EditKind | null {
  if (!name.startsWith('c2pa.')) return 'other' // a vendor's own action is still an edit
  const own = KIND_OF_ACTION[name.slice('c2pa.'.length)]
  return own === undefined ? 'other' : own
}

/**
 * The action names declared on a manifest's c2pa.actions assertions (any
 * version, any instance), each once, sorted. Nothing else is taken from an action.
 */
export function declaredActionNames (activeManifest: unknown): string[] {
  const assertions = (activeManifest as { assertions?: unknown } | null | undefined)?.assertions
  if (!Array.isArray(assertions)) return []
  const names = new Set<string>()
  for (const assertion of assertions) {
    const label = (assertion as { label?: unknown } | null)?.label
    if (typeof label !== 'string' || !label.startsWith('c2pa.actions')) continue
    const actions = (assertion as { data?: { actions?: unknown } }).data?.actions
    if (!Array.isArray(actions)) continue
    for (const a of actions) {
      const name = (a as { action?: unknown } | null)?.action
      if (typeof name === 'string' && name !== '') names.add(name)
    }
  }
  return [...names].sort()
}

/** The broad kinds of edit among these action names, each once, in EDIT_KIND_ORDER. */
export function editKinds (actionNames: readonly string[]): EditKind[] {
  const found = new Set<EditKind>()
  for (const name of actionNames) {
    const kind = kindOf(name)
    if (kind != null) found.add(kind)
  }
  return EDIT_KIND_ORDER.filter((k) => found.has(k))
}
