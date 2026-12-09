/*
 * The Sources view's data (#192): every source the credential names, as a tree
 * hanging off the file, read from the provenance graph the diagram already
 * draws (provenanceGraph.ts). Nothing here judges a source again: each row's
 * verdict is the validation state the graph builder computed for it
 * (ingredientValidationState), only named.
 *
 * The graph is a graph, not a tree: one source can feed two files. The tree is
 * a presentation of it, so such a source is shown under each file that used
 * it, once per use. A source that leads back to a file already on the path (a
 * malformed, cyclic credential) is not shown again, and the whole tree stops at
 * MAX_SOURCE_ROWS so a credential built to fan out cannot freeze the panel.
 *
 * Pure: no DOM, no i18n calls. The words are message keys, chosen at render.
 */
import type { MarkShape } from './badgeArt'
import type { MessageKey } from './i18n'
import type { ProvenanceGraph, ProvenanceNode } from './provenanceTypes'

/** How a source came into the file, as C2PA names it; anything else is 'other'. */
export type SourceRelation = 'parentOf' | 'componentOf' | 'inputTo' | 'other'

/** A source's own state, as the graph builder computed it. */
export type SourceVerdict = 'valid' | 'invalid' | 'unsigned' | 'notIncluded'

export interface SourceRow {
  /** Unique per place in the tree: the node ids from the file down to this row. */
  key: string
  nodeId: string
  name: string
  relation: SourceRelation
  /** The relationship as the credential wrote it, for 'other'. */
  relationToken: string
  verdict: SourceVerdict
  /** Where this source's thumbnail is filed (thumbnailKey), or null when it has no handle. */
  thumbnailKey: string | null
  children: SourceRow[]
}

export interface SourceTree {
  rows: SourceRow[]
  /** True when MAX_SOURCE_ROWS stopped the walk: some uses are not shown. */
  truncated: boolean
}

/** The most rows the tree will hold, across all levels. */
export const MAX_SOURCE_ROWS = 200

/** Graph node kinds that are sources of a file, as opposed to its assertions. */
const SOURCE_KINDS = new Set<ProvenanceNode['kind']>(['origin', 'manifest', 'ingredient'])

const EDGE_LABEL_RELATION: Readonly<Record<string, SourceRelation>> = {
  parent: 'parentOf',
  added: 'componentOf',
  input: 'inputTo'
}

/** The C2PA relationship token as one of the three the specification defines, or 'other'. */
export function relationOf (token: string | null | undefined): SourceRelation {
  return token === 'parentOf' || token === 'componentOf' || token === 'inputTo' ? token : 'other'
}

/**
 * The relationship of one use of a source. A source node keeps the relationship
 * of the first file that used it; its edge to each file is labelled by that
 * use's own relationship (provenanceGraph.ts relLabel). The node's own token is
 * used when it agrees with the edge, so 'other' tokens survive; otherwise the
 * edge decides.
 */
function relationForEdge (node: ProvenanceNode, edgeLabel: string): { relation: SourceRelation, token: string } {
  const own = node.relationship ?? ''
  const ownLabel = own === 'parentOf' ? 'parent' : own === 'inputTo' ? 'input' : 'added'
  if (own !== '' && ownLabel === edgeLabel) return { relation: relationOf(own), token: own }
  const relation = EDGE_LABEL_RELATION[edgeLabel] ?? 'other'
  return { relation, token: relation === 'other' ? edgeLabel : relation }
}

function verdictOf (node: ProvenanceNode): SourceVerdict {
  if (node.validationState === 'invalid') return 'invalid'
  if (node.validationState === 'valid') return 'valid'
  // Its parent names a credential for it that this file does not carry (2.5).
  if (node.credentialNotIncluded === true) return 'notIncluded'
  return 'unsigned'
}

/** The key a source's thumbnail is filed under (ingredientThumbnails.ts uses the same). */
export function thumbnailKey (manifestKey: string | null | undefined, instanceId: string | null | undefined): string | null {
  if (manifestKey != null && manifestKey !== '') return `manifest:${manifestKey}`
  if (instanceId != null && instanceId !== '') return `instance:${instanceId}`
  return null
}

/** Every source of the verified file, as a tree. Empty when there are none or no graph. */
export function sourceTree (graph: ProvenanceGraph | null | undefined): SourceTree {
  if (graph == null) return { rows: [], truncated: false }
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const root = graph.nodes.find((n) => n.isActive)
  if (root == null) return { rows: [], truncated: false }

  let count = 0
  let truncated = false
  const walk = (target: ProvenanceNode, path: readonly string[]): SourceRow[] => {
    const rows: SourceRow[] = []
    for (const edge of graph.edges) {
      if (edge.target !== target.id) continue
      const node = byId.get(edge.source)
      if (node == null || !SOURCE_KINDS.has(node.kind) || path.includes(node.id)) continue
      if (count >= MAX_SOURCE_ROWS) { truncated = true; break }
      count++
      const { relation, token } = relationForEdge(node, edge.label)
      const here = [...path, node.id]
      rows.push({
        key: here.join('/'),
        nodeId: node.id,
        name: node.label !== '' ? node.label : (node.title ?? ''),
        relation,
        relationToken: token,
        verdict: verdictOf(node),
        thumbnailKey: thumbnailKey(node.manifestKey, node.instanceId),
        children: walk(node, here)
      })
    }
    return rows
  }
  const rows = walk(root, [root.id])
  return { rows, truncated }
}

/** How many sources the file names directly or through its sources: the rows of the tree. */
export function countSourceRows (rows: readonly SourceRow[]): number {
  return rows.reduce((n, r) => n + 1 + countSourceRows(r.children), 0)
}

export interface VisibleSourceRow {
  row: SourceRow
  /** 0 for a source of the file itself, 1 for a source of that source, and so on. */
  level: number
  /** The row this one sits under, or null at the top level. */
  parent: SourceRow | null
}

/** The rows drawn in Tree mode: the top level, and the children of every expanded row. */
export function visibleSourceRows (rows: readonly SourceRow[], expanded: ReadonlySet<string>): VisibleSourceRow[] {
  const out: VisibleSourceRow[] = []
  const add = (list: readonly SourceRow[], level: number, parent: SourceRow | null): void => {
    for (const row of list) {
      out.push({ row, level, parent })
      if (row.children.length > 0 && expanded.has(row.key)) add(row.children, level + 1, row)
    }
  }
  add(rows, 0, null)
  return out
}

/** Every row of the tree, expanded or not, in reading order: the Thumbnails strip. */
export function allSourceRows (rows: readonly SourceRow[]): VisibleSourceRow[] {
  const out: VisibleSourceRow[] = []
  const add = (list: readonly SourceRow[], level: number, parent: SourceRow | null): void => {
    for (const row of list) {
      out.push({ row, level, parent })
      add(row.children, level + 1, row)
    }
  }
  add(rows, 0, null)
  return out
}

/** A source's verdict as a shape from badgeArt.ts and a word. */
export const SOURCE_VERDICT: Readonly<Record<SourceVerdict, { shape: MarkShape, wordKey: MessageKey }>> = {
  // The builder's 'valid' is narrow: the source carries its own credential and
  // no hash or signature check on it failed. Whether its signer is on a trust
  // list is not part of it, so the word says signed and intact, not trusted.
  valid: { shape: 'check', wordKey: 'panel.source.verdict.valid' },
  invalid: { shape: 'cross', wordKey: 'panel.source.verdict.invalid' },
  unsigned: { shape: 'slash', wordKey: 'panel.source.verdict.unsigned' },
  notIncluded: { shape: 'slash', wordKey: 'panel.source.verdict.notIncluded' }
}

/** A relationship as a shape from badgeArt.ts and a word. */
export const SOURCE_RELATION: Readonly<Record<SourceRelation, { shape: MarkShape, wordKey: MessageKey }>> = {
  parentOf: { shape: 'parent', wordKey: 'panel.source.relation.parentOf' },
  componentOf: { shape: 'component', wordKey: 'panel.source.relation.componentOf' },
  inputTo: { shape: 'input', wordKey: 'panel.source.relation.inputTo' },
  other: { shape: 'relation', wordKey: 'panel.source.relation.unknown' }
}
