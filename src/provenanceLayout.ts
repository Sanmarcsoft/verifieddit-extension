/**
 * Pure layout maths for the provenance diagram.
 *
 * Kept out of provenanceDiagram.ts so it can be unit-tested without a DOM: that
 * module registers a custom element at import time, which needs `customElements`.
 *
 * The rule (#192, M 2026-11-13): the diagram never overlaps or crosses. Sources
 * sit in one column and the file that used them in the next; connectors run at
 * right angles, and the lines into one file share one trunk; labels sit inside
 * the boxes, never on a line. The checker for that rule lives here too
 * (layoutViolations): the router uses it to choose where each trunk goes, and
 * the tests use it to prove the result.
 *
 * Columns. The verified file sits right of every source. A source's column is
 * set by its longest chain of uses down to the file, so a source sits one
 * column left of the file that used it. An assertion sits one column right of
 * the manifest that carries it, a sensor one right of its assertion.
 *
 * Long lines. A source used by two files at different depths (a shared
 * ancestor) has a line that spans several columns. It is given a reserved,
 * empty slot in each column it passes (a waypoint), so it never runs through a
 * box. Lines that would run backwards (only a cyclic, malformed credential has
 * them) are not drawn.
 *
 * Rows. Each column is ordered to keep lines from crossing: a few sweeps that
 * place each node at the mean row of its neighbours, keeping the order with
 * the fewest crossings. On a credential whose sources form a tree, or share an
 * ancestor, that reaches none. A graph that cannot be drawn flat (rare, and only
 * from a contrived credential) keeps its fewest.
 */

import type { ProvenanceGraph, ProvenanceNode } from './provenanceTypes.js'

/**
 * Layout constants (px). Column = generation, row = sibling stacking.
 *
 * NODE_W and NODE_H are a collapsed box's outer size, border and padding
 * included: the card is `box-sizing: border-box`, so what the layout reserves
 * is what the browser paints. (It used to be content-box, which painted every
 * card 20px wider than the layout knew, so each line began inside its box, at
 * the expand arrow.) A box can be bigger than this: expanded, given a long
 * title, or resized by hand. The renderer measures it and passes the size in,
 * and the column re-flows around it (see planDiagram).
 */
export const NODE_W = 234
export const NODE_H = 74
/** Empty space between one column's widest box and the next column: room for each group of lines to have its own trunk. */
export const COLUMN_SPACE = 86
/** Empty space between two boxes stacked in one column. */
export const ROW_SPACE = 44
/** Column pitch and row pitch at the default box size. */
export const COLUMN_GAP = NODE_W + COLUMN_SPACE
export const ROW_GAP = NODE_H + ROW_SPACE
export const PADDING = 28
/**
 * Where a line meets a box: this far below the box's top edge, on its left or
 * right side. Half a collapsed box, so it stays at the title row when the box
 * grows, and inside the box at any size (no box is shorter than NODE_H).
 */
export const ANCHOR_Y = NODE_H / 2

export interface Point { x: number, y: number }
/** A box's outer width and height. */
export interface Size { w: number, h: number }

const DEFAULT_SIZE: Size = { w: NODE_W, h: NODE_H }

/**
 * A measured size made safe to lay out: never smaller than a collapsed box, and
 * the default when the measurement is missing or not a finite number (a box in
 * a hidden view measures 0x0).
 */
function usableSize (measured: Partial<Size> | undefined): Size {
  const pick = (v: number | undefined, min: number): number => (v != null && Number.isFinite(v) ? Math.max(min, v) : min)
  return { w: pick(measured?.w, NODE_W), h: pick(measured?.h, NODE_H) }
}

/**
 * One straight, axis-aligned piece of a connector. `node` is the box or waypoint
 * it attaches to; `arrow` marks the piece that ends on a box's left side.
 */
export interface Segment { x1: number, y1: number, x2: number, y2: number, node: string | null, arrow?: boolean }

/** A group of lines that share one trunk: several sources into one file, or one source out to several. */
export interface Connector {
  id: string
  /** Every node the group's lines start or end at. */
  members: string[]
  segments: Segment[]
}

/** One step of an edge between neighbouring columns. A long edge is several, through waypoints. */
interface Hop { edge: string, from: string, to: string }

export interface DiagramPlan {
  /** Top-left corner of every node and waypoint. */
  positions: Map<string, Point>
  /** Outer size of every node and waypoint, as laid out. A waypoint is as wide as its column. */
  sizes: Map<string, Size>
  columns: Map<string, number>
  /** Left edge and width (the widest box) of each column. */
  columnX: number[]
  columnW: number[]
  /** Waypoint ids: reserved slots a long line passes through. */
  waypoints: Set<string>
  hops: Hop[]
}

const CHAIN_KINDS = new Set<ProvenanceNode['kind']>(['current', 'origin', 'manifest', 'ingredient'])
const SWEEPS = 6

/** Which column each node sits in (see the header). */
function assignColumns (graph: ProvenanceGraph, edges: ProvenanceGraph['edges']): Map<string, number> {
  const kind = new Map(graph.nodes.map((n) => [n.id, n.kind]))
  const chain = (id: string): boolean => CHAIN_KINDS.has(kind.get(id) ?? 'assertion')
  const root = graph.nodes.find((n) => n.isActive) ?? graph.nodes.find((n) => chain(n.id))

  // Generations back from the file: longest chain of uses. Capped at the node
  // count, which also ends the relaxation on a cyclic graph.
  const back = new Map<string, number>()
  for (const n of graph.nodes) if (chain(n.id)) back.set(n.id, 0)
  const chainEdges = edges.filter((e) => chain(e.source) && chain(e.target))
  for (let pass = 0; pass < graph.nodes.length; pass++) {
    let changed = false
    for (const e of chainEdges) {
      if (e.source === root?.id) continue
      const candidate = Math.min((back.get(e.target) ?? 0) + 1, graph.nodes.length)
      if (candidate > (back.get(e.source) ?? 0)) { back.set(e.source, candidate); changed = true }
    }
    if (!changed) break
  }
  let deepest = 0
  for (const g of back.values()) deepest = Math.max(deepest, g)

  const column = new Map<string, number>()
  for (const [id, g] of back) column.set(id, deepest - g)
  // Assertions one column right of their manifest, sensors one right of their assertion.
  for (let pass = 0; pass < graph.nodes.length; pass++) {
    let changed = false
    for (const e of edges) {
      if (chain(e.target) || column.has(e.target) || !column.has(e.source)) continue
      column.set(e.target, (column.get(e.source) ?? 0) + 1)
      changed = true
    }
    if (!changed) break
  }
  for (const n of graph.nodes) if (!column.has(n.id)) column.set(n.id, 0)
  return column
}

/** Interleaved pairs of hops in one gap: the crossings any drawing of this order must have. */
function crossings (hops: readonly Hop[], index: Map<string, number>, column: Map<string, number>): number {
  let n = 0
  for (let i = 0; i < hops.length; i++) {
    for (let j = i + 1; j < hops.length; j++) {
      const a = hops[i]
      const b = hops[j]
      if (column.get(a.from) !== column.get(b.from) || a.from === b.from || a.to === b.to) continue
      const du = (index.get(a.from) ?? 0) - (index.get(b.from) ?? 0)
      const dv = (index.get(a.to) ?? 0) - (index.get(b.to) ?? 0)
      if (du * dv < 0) n++
    }
  }
  return n
}

/**
 * Columns, rows and waypoints for the graph.
 *
 * `measured` is the outer size of each box as drawn (expanded, resized by
 * hand, or a title that wraps). A box missing from it is NODE_W by NODE_H. The
 * order of boxes never depends on size; only where they sit does. Each column
 * is as wide as its widest box and the next column starts COLUMN_SPACE after
 * it; each box in a column starts ROW_SPACE below the one above. So a box that
 * grows pushes the boxes below it down and the columns to its right across,
 * and never covers a neighbour. The lines keep their order, because every line
 * meets its box ANCHOR_Y below the box's top and boxes keep their order.
 */
export function planDiagram (graph: ProvenanceGraph, measured: ReadonlyMap<string, Partial<Size>> = new Map()): DiagramPlan {
  const ids = new Set(graph.nodes.map((n) => n.id))
  const edges = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target) && e.source !== e.target)
  const column = assignColumns(graph, edges)

  // Break every forward edge into hops between neighbouring columns.
  const hops: Hop[] = []
  const waypoints = new Set<string>()
  for (const e of edges) {
    const from = column.get(e.source) ?? 0
    const to = column.get(e.target) ?? 0
    if (to <= from) continue
    let prev = e.source
    for (let c = from + 1; c < to; c++) {
      const w = `~${e.id}~${c}`
      waypoints.add(w)
      column.set(w, c)
      hops.push({ edge: e.id, from: prev, to: w })
      prev = w
    }
    hops.push({ edge: e.id, from: prev, to: e.target })
  }

  // Start from the graph's own order (the builder's walk), waypoints after their source.
  const columns: string[][] = []
  const place = (id: string): void => {
    const c = column.get(id) ?? 0
    while (columns.length <= c) columns.push([])
    if (!columns[c].includes(id)) columns[c].push(id)
  }
  for (const n of graph.nodes) place(n.id)
  for (const h of hops) { place(h.from); place(h.to) }

  const index = new Map<string, number>()
  const reindex = (): void => { for (const col of columns) col.forEach((id, i) => index.set(id, i)) }
  reindex()
  const neighbours = (id: string, side: 'left' | 'right'): string[] =>
    hops.filter((h) => (side === 'left' ? h.to === id : h.from === id)).map((h) => (side === 'left' ? h.from : h.to))
  const sortBy = (c: number, side: 'left' | 'right'): void => {
    const weight = (id: string): number => {
      const ns = neighbours(id, side)
      return ns.length === 0 ? (index.get(id) ?? 0) : ns.reduce((s, n) => s + (index.get(n) ?? 0), 0) / ns.length
    }
    columns[c] = columns[c]
      .map((id, i) => ({ id, i, w: weight(id) }))
      .sort((a, b) => (a.w !== b.w ? a.w - b.w : a.i - b.i))
      .map((x) => x.id)
    columns[c].forEach((id, i) => index.set(id, i))
  }

  let best = columns.map((c) => [...c])
  let bestCount = crossings(hops, index, column)
  for (let sweep = 0; sweep < SWEEPS && bestCount > 0; sweep++) {
    if (sweep % 2 === 0) for (let c = 1; c < columns.length; c++) sortBy(c, 'left')
    else for (let c = columns.length - 2; c >= 0; c--) sortBy(c, 'right')
    const count = crossings(hops, index, column)
    if (count < bestCount) { best = columns.map((col) => [...col]); bestCount = count }
  }
  columns.splice(0, columns.length, ...best)
  reindex()

  // Sizes: measured boxes, the default for the rest. A waypoint is as wide as
  // its column (its pass-through line spans it) and as tall as a collapsed box.
  const sizes = new Map<string, Size>()
  for (const col of columns) for (const id of col) if (!waypoints.has(id)) sizes.set(id, usableSize(measured.get(id)))
  const columnW = columns.map((col) => Math.max(NODE_W, ...col.map((id) => sizes.get(id)?.w ?? NODE_W)))
  const columnX: number[] = []
  columnW.forEach((w, c) => columnX.push(c === 0 ? PADDING : columnX[c - 1] + columnW[c - 1] + COLUMN_SPACE))
  columns.forEach((col, c) => { for (const id of col) if (waypoints.has(id)) sizes.set(id, { w: columnW[c], h: NODE_H }) })

  // Every column centred on the same line, set by the tallest.
  const heightOf = (col: string[]): number => col.reduce((sum, id) => sum + (sizes.get(id) ?? DEFAULT_SIZE).h, 0) + Math.max(0, col.length - 1) * ROW_SPACE
  const tallest = Math.max(0, ...columns.map(heightOf))
  const positions = new Map<string, Point>()
  columns.forEach((col, c) => {
    let y = PADDING + (tallest - heightOf(col)) / 2
    for (const id of col) {
      positions.set(id, { x: columnX[c], y })
      y += (sizes.get(id) ?? DEFAULT_SIZE).h + ROW_SPACE
    }
  })
  return { positions, sizes, columns: column, columnX, columnW, waypoints, hops }
}

/** Position per node id (waypoints left out). */
export function computeLayout (graph: ProvenanceGraph, measured?: ReadonlyMap<string, Partial<Size>>): Map<string, Point> {
  const plan = planDiagram(graph, measured)
  const out = new Map<string, Point>()
  for (const n of graph.nodes) { const p = plan.positions.get(n.id); if (p != null) out.set(n.id, p) }
  return out
}

interface Group { id: string, sources: string[], targets: string[] }

/**
 * The groups that share a trunk in one gap. A source whose lines go to two or
 * more boxes that nothing else feeds fans out on one trunk; every other line
 * joins the trunk of the box it goes into.
 */
function gapGroups (hops: readonly Hop[]): Group[] {
  const inCount = new Map<string, number>()
  for (const h of hops) inCount.set(h.to, (inCount.get(h.to) ?? 0) + 1)
  const groups: Group[] = []
  const taken = new Set<Hop>()
  for (const from of [...new Set(hops.map((h) => h.from))]) {
    const own = hops.filter((h) => h.from === from && inCount.get(h.to) === 1)
    if (own.length < 2) continue
    own.forEach((h) => taken.add(h))
    groups.push({ id: `out:${from}`, sources: [from], targets: [...new Set(own.map((h) => h.to))] })
  }
  for (const to of [...new Set(hops.filter((h) => !taken.has(h)).map((h) => h.to))]) {
    groups.push({ id: `in:${to}`, sources: [...new Set(hops.filter((h) => !taken.has(h) && h.to === to).map((h) => h.from))], targets: [to] })
  }
  return groups
}

/**
 * One group's lines: each source's line leaves its box's right side, each
 * target's line arrives on its box's left side, both ANCHOR_Y below the box's
 * top, and a vertical trunk at `x` joins them.
 */
function groupConnector (g: Group, x: number, positions: Map<string, Point>, sizes: ReadonlyMap<string, Size>, waypoints: ReadonlySet<string> = new Set()): Connector {
  const cy = (id: string): number => (positions.get(id)?.y ?? 0) + ANCHOR_Y
  const right = (id: string): number => (positions.get(id)?.x ?? 0) + (sizes.get(id) ?? DEFAULT_SIZE).w
  const segments: Segment[] = []
  for (const s of g.sources) segments.push({ x1: right(s), y1: cy(s), x2: x, y2: cy(s), node: s })
  for (const t of g.targets) segments.push({ x1: x, y1: cy(t), x2: positions.get(t)?.x ?? 0, y2: cy(t), node: t, arrow: !waypoints.has(t) })
  const ys = [...g.sources, ...g.targets].map(cy)
  const top = Math.min(...ys)
  const bottom = Math.max(...ys)
  if (bottom > top) segments.push({ x1: x, y1: top, x2: x, y2: bottom, node: null })
  return { id: g.id, members: [...g.sources, ...g.targets], segments }
}

/**
 * The connectors for a plan, at the plan's positions or at moved ones (a
 * dragged box keeps its lines). Each gap's trunks get their own x, ordered so
 * that two groups never cross where an order exists that avoids it.
 */
export function routeConnectors (plan: DiagramPlan, positions: Map<string, Point> = plan.positions): Connector[] {
  const out: Connector[] = []
  const sizes = plan.sizes
  for (const w of plan.waypoints) {
    const p = positions.get(w)
    const width = (sizes.get(w) ?? DEFAULT_SIZE).w
    if (p != null) out.push({ id: `pass:${w}`, members: [w], segments: [{ x1: p.x, y1: p.y + ANCHOR_Y, x2: p.x + width, y2: p.y + ANCHOR_Y, node: w }] })
  }
  const byGap = new Map<number, Hop[]>()
  for (const h of plan.hops) {
    const c = plan.columns.get(h.from) ?? 0
    byGap.set(c, [...(byGap.get(c) ?? []), h])
  }
  for (const [c, hops] of byGap) {
    // The empty band between this column's widest box and the next column.
    // Hops only join neighbouring columns, so column c + 1 exists.
    const left = (plan.columnX[c] ?? PADDING + c * COLUMN_GAP) + (plan.columnW[c] ?? NODE_W)
    const right = plan.columnX[c + 1] ?? left + COLUMN_SPACE
    const span = (g: Group): [number, number] => {
      const ys = [...g.sources, ...g.targets].map((id) => positions.get(id)?.y ?? 0)
      return [Math.min(...ys), Math.max(...ys)]
    }
    const groups = gapGroups(hops).sort((a, b) => (span(a)[0] !== span(b)[0] ? span(a)[0] - span(b)[0] : span(a)[1] - span(b)[1]))

    // Which of two overlapping groups must sit left: try both, keep the clean one.
    const before = new Map<number, Set<number>>()
    groups.forEach((_, i) => before.set(i, new Set()))
    const clean = (a: Group, b: Group): boolean =>
      layoutViolations(new Map(), [groupConnector(a, left + 1, positions, sizes), groupConnector(b, left + 2, positions, sizes)]).length === 0
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const [ai, bi] = span(groups[i])
        const [aj, bj] = span(groups[j])
        if (bi < aj || bj < ai) continue
        const iLeft = clean(groups[i], groups[j])
        const jLeft = clean(groups[j], groups[i])
        if (iLeft && !jLeft) before.get(j)?.add(i)
        else if (jLeft && !iLeft) before.get(i)?.add(j)
      }
    }
    // Left to right: each group once every group that must sit left of it is placed.
    const order: number[] = []
    const placed = new Set<number>()
    while (order.length < groups.length) {
      const ready = groups.findIndex((_, i) => !placed.has(i) && [...(before.get(i) ?? [])].every((k) => placed.has(k)))
      const next = ready >= 0 ? ready : groups.findIndex((_, i) => !placed.has(i))
      order.push(next)
      placed.add(next)
    }
    order.forEach((gi, slot) => {
      out.push(groupConnector(groups[gi], left + ((slot + 1) * (right - left)) / (groups.length + 1), positions, sizes, plan.waypoints))
    })
  }
  return out
}

const EPS = 0.01

function horizontal (s: Segment): boolean { return Math.abs(s.y1 - s.y2) < EPS }
function lo (a: number, b: number): number { return Math.min(a, b) }
function hi (a: number, b: number): number { return Math.max(a, b) }

/**
 * Every place the drawing breaks the rule, as short codes: two boxes overlapping
 * (overlap:a:b), a line through a box (through:group:box), or two lines from
 * different groups meeting (meet:group:group@x,y). Lines may
 * meet only where they belong together: the same box's line shared by two
 * groups, or a box's own line reaching a trunk of a group it is in.
 *
 * `sizes` gives each box's outer size; a box missing from it is NODE_W by NODE_H.
 */
export function layoutViolations (boxes: Map<string, Point>, connectors: readonly Connector[], sizes: ReadonlyMap<string, Size> = new Map()): string[] {
  const found: string[] = []
  const list = [...boxes.entries()].map(([id, p]) => ({ id, p, z: sizes.get(id) ?? DEFAULT_SIZE }))
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const { id: a, p, z: pz } = list[i]
      const { id: b, p: q, z: qz } = list[j]
      if (p.x < q.x + qz.w && q.x < p.x + pz.w && p.y < q.y + qz.h && q.y < p.y + pz.h) found.push(`overlap:${a}:${b}`)
    }
  }
  for (const c of connectors) {
    for (const s of c.segments) {
      for (const { id, p, z } of list) {
        const through = horizontal(s)
          ? p.y < s.y1 && s.y1 < p.y + z.h && hi(lo(s.x1, s.x2), p.x) < lo(hi(s.x1, s.x2), p.x + z.w)
          : p.x < s.x1 && s.x1 < p.x + z.w && hi(lo(s.y1, s.y2), p.y) < lo(hi(s.y1, s.y2), p.y + z.h)
        if (through) found.push(`through:${c.id}:${id}`)
      }
    }
  }
  for (let i = 0; i < connectors.length; i++) {
    for (let j = i + 1; j < connectors.length; j++) {
      const a = connectors[i]
      const b = connectors[j]
      for (const s of a.segments) {
        for (const t of b.segments) {
          const meet = meeting(s, t)
          if (meet == null) continue
          if (s.node != null && s.node === t.node) continue
          const [h, v, vc] = horizontal(s) && !horizontal(t) ? [s, t, b] : !horizontal(s) && horizontal(t) ? [t, s, a] : [null, null, null]
          if (h?.node != null && v?.node == null && vc?.members.includes(h.node) === true) continue
          found.push(`meet:${a.id}:${b.id}@${Math.round(meet.x)},${Math.round(meet.y)}`)
        }
      }
    }
  }
  return found
}

/** Where two axis-aligned segments touch, overlap or cross; null when they do not. */
function meeting (s: Segment, t: Segment): Point | null {
  const sh = horizontal(s)
  const th = horizontal(t)
  if (sh && th) {
    if (Math.abs(s.y1 - t.y1) >= EPS) return null
    const from = hi(lo(s.x1, s.x2), lo(t.x1, t.x2))
    return from <= lo(hi(s.x1, s.x2), hi(t.x1, t.x2)) + EPS ? { x: from, y: s.y1 } : null
  }
  if (!sh && !th) {
    if (Math.abs(s.x1 - t.x1) >= EPS) return null
    const from = hi(lo(s.y1, s.y2), lo(t.y1, t.y2))
    return from <= lo(hi(s.y1, s.y2), hi(t.y1, t.y2)) + EPS ? { x: s.x1, y: from } : null
  }
  const [h, v] = sh ? [s, t] : [t, s]
  const inX = v.x1 >= lo(h.x1, h.x2) - EPS && v.x1 <= hi(h.x1, h.x2) + EPS
  const inY = h.y1 >= lo(v.y1, v.y2) - EPS && h.y1 <= hi(v.y1, v.y2) + EPS
  return inX && inY ? { x: v.x1, y: h.y1 } : null
}

/**
 * Filter the graph down to the nodes currently visible: a node is visible only
 * when every ancestor in its `parentId` chain is expanded. So a telemetry
 * node's per-sensor children stay hidden until it is expanded.
 */
export function visibleSubgraph (graph: ProvenanceGraph, expanded: Set<string>): ProvenanceGraph {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))

  const isVisible = (n: ProvenanceNode): boolean => {
    let cur: ProvenanceNode | undefined = n
    const guard = new Set<string>()
    while (cur?.parentId != null) {
      if (guard.has(cur.id)) return false // cycle guard
      guard.add(cur.id)
      if (!expanded.has(cur.parentId)) return false
      cur = byId.get(cur.parentId)
    }
    return true
  }

  const nodes = graph.nodes.filter(isVisible)
  const ids = new Set(nodes.map((n) => n.id))
  const edges = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target))
  return { nodes, edges }
}
