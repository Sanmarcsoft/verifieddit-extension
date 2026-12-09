/**
 * <c2pa-provenance-graph> — interactive C2PA provenance diagram for the overlay.
 *
 * Renders the portable node/edge model produced by provenanceGraph.ts: the
 * manifest chain, each manifest's assertions, and the per-sensor breakdown of
 * telemetry assertions. This is the extension's counterpart to the
 * `ProvenanceGraph` React Flow component that verifieddit.com and
 * trusteddit.com ship — same graph contract, same colour semantics, same
 * interaction model (pan, zoom, expand a node for its detail, reveal a
 * telemetry node's sensors, full screen).
 *
 * React Flow is not an option inside a Lit shadow root in an extension overlay,
 * so the canvas is built the same way React Flow builds its own: an SVG edge
 * layer under a set of absolutely-positioned HTML node cards, both inside one
 * transformed viewport. Zero runtime dependencies beyond Lit, which the overlay
 * already loads.
 *
 * Layout is a deterministic longest-path layering over the DAG (ported from the
 * sites' computeLayout) so no layout library is needed and the columns read
 * left-to-right by generation: earliest ingredients on the left, the verified
 * asset's own manifest on the right.
 */

import { LitElement, css, html, nothing, svg, type PropertyValues, type TemplateResult } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { repeat } from 'lit/directives/repeat.js'
import { styleMap } from 'lit/directives/style-map.js'
import { graphToCsv, nodeToCsv, nodeToText, exportFilename } from './provenanceCsv'
import { copyText, downloadText } from './exportActions'
import { isResizeHandlePress } from './nodeResizeHandle'
import { resolveFullscreenStrategy, type FullscreenStrategy } from './fullscreenStrategy'
import { t, tPlural, LocaleController, type MessageKey } from './i18n'

import type {
  ProvenanceGraph,
  ProvenanceNode,
  ProvenanceValidationState
} from './provenanceTypes.js'
import {
  NODE_H,
  NODE_W,
  PADDING,
  planDiagram,
  routeConnectors,
  visibleSubgraph,
  type Connector,
  type Point,
  type Size
} from './provenanceLayout.js'

/** Toolbar copy is graph-wide; per-node keys are namespaced by node id. */
const GRAPH_COPY_KEY = 'graph'

/**
 * Fired instead of entering full screen when the host cannot usefully do so.
 *
 * Carries the graph so the listener does not have to reach back into the
 * component for it. Composed, because the popup listens outside this shadow
 * root.
 */
export const OPEN_IN_TAB_EVENT = 'provenance-open-in-tab'

const MIN_ZOOM = 0.25
const MAX_ZOOM = 1.8

/**
 * Per-state palette, taken from verifieddit.com's own tokens: sky-600 for the
 * active manifest, emerald-600 for valid, rose-700 for invalid, slate for
 * unsigned and assertions, amber-700 for telemetry. Tints are kept low-alpha
 * so the card reads as tinted paper on the warm off-white canvas, the way the
 * site's status chips do, rather than as a saturated block of colour.
 */
/** label is a message key, looked up at render so a language change shows at once. */
interface StateStyle { accent: string, bg: string, badgeBg: string, label: MessageKey }

const STATE_STYLES: Record<ProvenanceValidationState, StateStyle> = {
  current: { accent: '#0284c7', bg: 'rgba(2, 132, 199, 0.07)', badgeBg: 'rgba(2, 132, 199, 0.12)', label: 'diagram.state.active' },
  valid: { accent: '#059669', bg: 'rgba(5, 150, 105, 0.07)', badgeBg: 'rgba(5, 150, 105, 0.12)', label: 'diagram.state.valid' },
  invalid: { accent: '#be123c', bg: 'rgba(190, 18, 60, 0.07)', badgeBg: 'rgba(190, 18, 60, 0.12)', label: 'diagram.state.invalid' },
  unsigned: { accent: '#64748b', bg: 'rgba(100, 116, 139, 0.06)', badgeBg: 'rgba(100, 116, 139, 0.12)', label: 'diagram.state.unsigned' },
  assertion: { accent: '#475569', bg: 'rgba(71, 85, 105, 0.05)', badgeBg: 'rgba(71, 85, 105, 0.10)', label: 'diagram.state.assertion' }
}

/**
 * Telemetry gets the amber the site uses for its audit chip, not the violet
 * that reads as generic "AI accent" and appears nowhere on verifieddit.com.
 */
const TELEMETRY_STYLE: StateStyle = {
  accent: '#b45309',
  bg: 'rgba(180, 83, 9, 0.07)',
  badgeBg: 'rgba(180, 83, 9, 0.13)',
  label: 'diagram.state.telemetry'
}

function styleFor (node: ProvenanceNode): StateStyle {
  const isAssertion = node.kind === 'assertion' || node.kind === 'sensor'
  if (isAssertion && node.isTelemetry === true) return TELEMETRY_STYLE
  return STATE_STYLES[node.validationState] ?? STATE_STYLES.unsigned
}

@customElement('c2pa-provenance-graph')
export class C2paProvenanceGraph extends LitElement {
  @property({ attribute: false }) graph: ProvenanceGraph | null = null

  /**
   * What the host wants "Full screen" to do: `element` or `tab`.
   *
   * Set by the toolbar popup to `tab`. Left unset by the in-page overlay,
   * which is in an iframe carrying allow="fullscreen" and where the API works.
   */
  @property({ attribute: 'fullscreen-mode' }) fullscreenMode?: string

  private readonly _locale = new LocaleController(this)

  /** Ids whose detail panel and child nodes are revealed. */
  @state() private readonly expanded = new Set<string>()
  @state() private zoom = 1
  @state() private pan: Point = { x: 0, y: 0 }
  @state() private fullscreen = false
  /** Bumped to force a re-render when the expanded Set mutates in place. */
  @state() private revision = 0
  /**
   * Which export control last succeeded, for the transient tick. Keyed so a
   * per-node copy confirms on that node rather than on the toolbar.
   */
  @state() private copiedKey: string | null = null
  private copiedTimer: ReturnType<typeof setTimeout> | null = null

  private dragOrigin: (Point & { panX: number, panY: number }) | null = null
  /**
   * Per-node displacement from the computed layout, in layout pixels: where
   * the user dragged a box. The layout itself never overlaps (it re-flows
   * around expanded and resized boxes, see `nodeSizes`), so this is purely the
   * user's own arrangement. Mutated in place and paired with `revision++`, the
   * same way `expanded` is.
   */
  private readonly nodeOffsets = new Map<string, Point>()
  /**
   * Outer size of each box as the browser drew it, fed to the layout so a
   * column re-flows when a box is expanded, resized by hand, or has a title
   * that wraps (#192 criterion 9). Measured by `nodeObserver`; layout pixels,
   * unaffected by the zoom transform.
   */
  private readonly nodeSizes = new Map<string, Size>()
  private nodeObserver: ResizeObserver | null = null
  private readonly observedNodes = new Set<HTMLElement>()
  /**
   * True while the view is where fit() put it. A box changing size then refits
   * (the first measurement after a graph is drawn, a language change); once
   * the user zooms, pans, drags or expands, the view is theirs and stays put.
   */
  private autoFitted = false
  private nodeDrag: { id: string, pointerX: number, pointerY: number, originX: number, originY: number } | null = null
  /** Un-displaced layout of the current view, kept so a drag can clamp against it. */
  private layoutPositions = new Map<string, Point>()
  /** Laid-out size of the current graph, measured during render for fit(). */
  private contentSize: { width: number, height: number } | null = null
  /** The graph identity the view was last auto-fitted to. */
  private fittedGraph: ProvenanceGraph | null = null

  static styles = css`
    :host {
      display: block;
      font-family: Inter, system-ui, -apple-system, sans-serif;
    }

    /* Canvas matches verifieddit.com: warm off-white, never pure white, with a
     * hairline rule instead of a shadowed card. The site draws its structure
     * with 1px borders and whitespace, so the diagram does too. */
    .frame {
      position: relative;
      /* The verify pop-up sets a shorter frame so the diagram fits its view
       * without a second scrollbar around its own pan and zoom (#192). */
      height: var(--pg-frame-height, 360px);
      min-height: 220px;
      margin: 8px 0 4px;
      border: 1px solid rgba(15, 23, 42, 0.12);
      border-radius: 8px;
      background: #fafaf7;
      overflow: hidden;
      touch-action: none;
      /* The frame itself is user-resizable: drag the bottom-right corner to
       * give a deep provenance chain more room without entering full screen. */
      resize: vertical;
    }

    /* REAL full screen (Fullscreen API). The UA promotes the element to the top
     * layer and sizes it to the screen itself, so we must NOT restate geometry
     * here: position:fixed / inset:0 / height:100vh resolve against the
     * OVERLAY IFRAME's viewport (372px wide), which fought the UA sizing and
     * left the toolbar positioned outside the visible area — the controls were
     * present but unhittable once full screen (#141). Cosmetics only. */
    .frame:fullscreen {
      margin: 0;
      border: none;
      border-radius: 0;
      background: #fafaf7;
      resize: none;
    }

    /* FALLBACK only — used when requestFullscreen is rejected (no permission
     * delegation, no user activation). Here there is no UA sizing to defer to,
     * so the geometry has to be stated, with the iframe-viewport caveat above
     * accepted as the best available. */
    .frame.fullscreen:not(:fullscreen) {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      height: 100vh;
      margin: 0;
      border-radius: 0;
      background: #fafaf7;
      resize: none;
    }

    .viewport {
      position: absolute;
      top: 0;
      left: 0;
      transform-origin: 0 0;
      will-change: transform;
    }

    .edges { position: absolute; top: 0; left: 0; overflow: visible; pointer-events: none; }

    .node {
      position: absolute;
      /* border-box, so the painted card is exactly the NODE_W by NODE_H the
       * layout reserves and its lines start on its edge. As content-box the
       * padding and border added 20px the layout never knew about, and every
       * line began inside the card, at the expand arrow (#192). */
      box-sizing: border-box;
      width: ${NODE_W}px;
      min-height: ${NODE_H}px;
      border: 1px solid;
      border-radius: 9px;
      padding: 8px 9px;
      color: #1e293b;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
      /* Nodes are hand-placeable, so they advertise it. Text selection is off
       * because a drag across a card would otherwise select its title instead
       * of moving it. */
      cursor: grab;
      user-select: none;
      -webkit-user-select: none;
    }

    .node:active {
      cursor: grabbing;
    }

    /* The chevron is a button, not a handle — it must keep its own affordance. */
    .node .toggle {
      cursor: pointer;
    }

    /* An expanded node is measured and the layout re-flows around it, so it
     * no longer lands on its neighbours. It can still be dragged over one by
     * hand, and for one frame between growing and being measured it may sit
     * over the box below; the frost keeps the two layers of text apart then.
     *
     * ::before carries the frost inside the expanded node's own stacking
     * context: behind the kind tint so the tint still reads, in front of every
     * other node so nothing bleeds through. */
    .node.expanded {
      z-index: 5;
      /* Drag the corner to size a node around a long claim generator or a
       * deep assertion list; the layout measures the new size and moves the
       * rest of the diagram out of its way. min-width keeps it from
       * collapsing below the column width the layout reserved. */
      resize: both;
      overflow: auto;
      min-width: ${NODE_W}px;
      min-height: ${NODE_H}px;
      box-shadow: 0 12px 32px -12px rgba(15, 23, 42, 0.28);
    }

    .node.expanded::before {
      content: '';
      position: absolute;
      inset: 0;
      z-index: -1;
      border-radius: inherit;
      background: rgba(250, 250, 247, 0.82);
      backdrop-filter: blur(12px) saturate(115%);
      -webkit-backdrop-filter: blur(12px) saturate(115%);
    }
    .node.active { box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.35), 0 1px 2px rgba(15, 23, 42, 0.04); }

    .node-head { display: flex; align-items: flex-start; gap: 6px; }
    .node-main { min-width: 0; flex: 1; }

    .node-title {
      margin: 0;
      font-size: 12px;
      font-weight: 700;
      line-height: 1.25;
      color: #0f172a;
      overflow-wrap: anywhere;
      white-space: normal;
    }

    .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 4px; }

    .chip {
      border-radius: 4px;
      padding: 1px 5px;
      font-size: 9px;
      font-weight: 600;
      letter-spacing: 0.02em;
      background: rgba(15, 23, 42, 0.06);
      color: #334155;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      border-radius: 4px;
      padding: 1px 5px;
      font-size: 9px;
      font-weight: 700;
    }

    .dot { width: 5px; height: 5px; border-radius: 50%; }

    .rel { margin: 4px 0 0; font-size: 10px; font-style: italic; color: #64748b; }
    .children-hint { margin: 4px 0 0; font-size: 10px; font-weight: 600; color: #b45309; }

    .toggle {
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      padding: 0;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: #64748b;
      cursor: pointer;
    }
    .toggle:hover { background: rgba(15, 23, 42, 0.06); color: #0f172a; }
    .toggle svg { width: 14px; height: 14px; transition: transform 120ms ease; }
    .toggle[aria-expanded="true"] svg { transform: rotate(180deg); }

    .detail {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid rgba(148, 163, 184, 0.22);
      display: grid;
      gap: 6px;
      max-height: 180px;
      overflow: auto;
    }

    .row { display: flex; flex-direction: column; }
    .row-k { font-size: 9px; letter-spacing: 0.05em; text-transform: uppercase; color: #64748b; }
    .row-v { font-size: 11px; color: #334155; overflow-wrap: anywhere; }

    .assertion-list { margin: 2px 0 0; padding-left: 12px; }
    .assertion-list li { font-size: 11px; color: #334155; overflow-wrap: anywhere; }

    .fields {
      margin: 3px 0 0;
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 5px;
      background: rgba(15, 23, 42, 0.04);
      padding: 4px 5px;
    }
    .field { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 1px 0; }
    .field dt { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9px; color: #64748b; overflow-wrap: anywhere; }
    .field dd { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; color: #0f172a; text-align: right; overflow-wrap: anywhere; }

    .failures {
      border: 1px solid rgba(248, 113, 113, 0.4);
      background: rgba(190, 18, 60, 0.07);
      border-radius: 5px;
      padding: 5px 6px;
    }
    .failures-title { font-size: 9px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: #be123c; }
    .failures ul { margin: 3px 0 0; padding-left: 12px; }
    .failures li { font-size: 10px; color: #9f1239; overflow-wrap: anywhere; }
    .failures code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 700; }

    .empty { font-size: 11px; font-style: italic; color: #64748b; }

    /* ── Controls ──────────────────────────────────────────────────── */
    /* Wraps instead of squeezing: seven buttons with German, French or
     * Portuguese labels are wider than the 372px verify panel, and a
     * non-wrapping row pushed them over one another (#192). max-width keeps the
     * bar inside the frame, so a second row forms from the right. */
    .controls {
      position: absolute;
      top: 8px;
      right: 8px;
      max-width: calc(100% - 16px);
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 4px;
      z-index: 10;
    }

    .controls button {
      /* Never narrower than its label, never broken across two lines. */
      flex: none;
      white-space: nowrap;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      border: 1px solid rgba(148, 163, 184, 0.35);
      border-radius: 6px;
      background: rgba(250, 250, 247, 0.78);
      backdrop-filter: blur(10px) saturate(115%);
      -webkit-backdrop-filter: blur(10px) saturate(115%);
      color: #334155;
      font-size: 10px;
      font-weight: 600;
      padding: 3px 6px;
      cursor: pointer;
    }
    .controls button:hover { background: rgba(255, 255, 255, 0.92); color: #0f172a; }
    .controls svg { width: 12px; height: 12px; }
    .controls button.done { color: #15803d; border-color: rgba(21, 128, 61, 0.45); }

    /* Per-node export sits with the node's own data, not in the canvas
     * toolbar: the toolbar acts on the whole graph and these act on one
     * card, and conflating the two is how someone exports the wrong thing. */
    .detail-actions { display: flex; gap: 4px; justify-content: flex-end; }
    .detail-actions button {
      border: 1px solid rgba(148, 163, 184, 0.35);
      border-radius: 5px;
      background: transparent;
      color: #475569;
      font-size: 9px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      padding: 2px 5px;
      cursor: pointer;
    }
    .detail-actions button:hover { color: #0f172a; background: rgba(148, 163, 184, 0.12); }
    .detail-actions button.done { color: #15803d; border-color: rgba(21, 128, 61, 0.45); }

    /* The legend sits BELOW the canvas, not floating inside it: an expanded
     * node card is tall, and an overlay legend lands squarely on top of the
     * failure panel the user just opened. */
    .footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      margin-top: 5px;
    }

    .legend { display: flex; flex-wrap: wrap; gap: 8px; }
    .legend span { display: inline-flex; align-items: center; gap: 4px; font-size: 9px; color: #64748b; }

    .hint { font-size: 9px; color: #64748b; overflow-wrap: anywhere; }

    @media (prefers-reduced-motion: reduce) {
      .toggle svg { transition: none; }
    }
  `

  connectedCallback (): void {
    super.connectedCallback()
    window.addEventListener('keydown', this.handleKey)
    document.addEventListener('fullscreenchange', this.syncFullscreen)
    // disconnectedCallback drops the observers; a re-attached element needs a
    // render for updated() to put them back.
    this.requestUpdate()
  }

  /**
   * Refit whenever the canvas actually changes size.
   *
   * Entering real full screen settles asynchronously: `fullscreenchange` fires
   * before the UA has resized the element, so the single rAF in `updated()`
   * measured the OLD 300px box and left the graph at its small-canvas scale:
   * "full screen doesn't fit". Observing the frame is the reliable trigger, and
   * it covers the user dragging the frame's resize handle for free.
   *
   * Attached from updated(), not once in firstUpdated(): the frame only exists
   * once there is a graph to draw, so an element first rendered empty, or
   * detached and re-attached, used to have no observer at all and never refit
   * on entering full screen.
   */
  private frameObserver: ResizeObserver | null = null
  private observedFrame: Element | null = null
  private lastFrameSize = { width: 0, height: 0 }

  private observeFrame (): void {
    const frame = this.renderRoot.querySelector('.frame')
    if (frame == null || frame === this.observedFrame) return
    this.frameObserver ??= new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect
      if (rect == null) return
      const width = Math.round(rect.width)
      const height = Math.round(rect.height)
      // Ignore sub-pixel churn; only refit on a real change of canvas size.
      // Height counts too: a full-screen transition can settle the width
      // before the height, and a fit against the half-grown height is wrong.
      if (Math.abs(width - this.lastFrameSize.width) < 8 && Math.abs(height - this.lastFrameSize.height) < 8) return
      this.lastFrameSize = { width, height }
      requestAnimationFrame(() => { this.fit() })
    })
    if (this.observedFrame != null) this.frameObserver.unobserve(this.observedFrame)
    this.frameObserver.observe(frame)
    this.observedFrame = frame
  }

  /** Measures every drawn box (see `nodeSizes`); boxes that left the DOM are let go. */
  private observeNodes (): void {
    this.nodeObserver ??= new ResizeObserver(this.onNodesResized)
    for (const el of this.observedNodes) {
      if (!el.isConnected) { this.nodeObserver.unobserve(el); this.observedNodes.delete(el) }
    }
    for (const el of Array.from(this.renderRoot.querySelectorAll<HTMLElement>('.node[data-node-id]'))) {
      if (this.observedNodes.has(el)) continue
      this.nodeObserver.observe(el)
      this.observedNodes.add(el)
    }
  }

  private readonly onNodesResized = (entries: ResizeObserverEntry[]): void => {
    let changed = false
    for (const entry of entries) {
      const el = entry.target as HTMLElement
      const id = el.dataset.nodeId
      if (id == null || !el.isConnected) continue
      // Border box, which is what the layout reserves. Layout pixels: the
      // viewport's scale transform does not change it.
      const box = entry.borderBoxSize?.[0]
      const w = box?.inlineSize ?? el.offsetWidth
      const h = box?.blockSize ?? el.offsetHeight
      // A box in a hidden view measures 0x0; keep its last real size.
      if (w === 0 && h === 0) continue
      const prev = this.nodeSizes.get(id)
      if (prev != null && Math.abs(prev.w - w) < 0.5 && Math.abs(prev.h - h) < 0.5) continue
      this.nodeSizes.set(id, { w, h })
      changed = true
    }
    if (!changed) return
    this.revision++
    if (this.autoFitted) requestAnimationFrame(() => { this.fit() })
  }

  disconnectedCallback (): void {
    window.removeEventListener('keydown', this.handleKey)
    document.removeEventListener('fullscreenchange', this.syncFullscreen)
    this.frameObserver?.disconnect()
    this.frameObserver = null
    this.observedFrame = null
    this.nodeObserver?.disconnect()
    this.nodeObserver = null
    this.observedNodes.clear()
    // A pending flash would fire setState on a detached element.
    if (this.copiedTimer != null) {
      clearTimeout(this.copiedTimer)
      this.copiedTimer = null
    }
    super.disconnectedCallback()
  }

  /**
   * Enter/leave real full screen.
   *
   * The CSS-only approach this replaces could not work from here. The overlay
   * renders inside a 372px-wide extension iframe, and `position: fixed` /
   * `100vh` resolve against the IFRAME's viewport, not the page's — so
   * `.frame.fullscreen` faithfully filled a 372px box and the button looked
   * dead. Only the Fullscreen API escapes the iframe, and only if the iframe
   * carries `allow="fullscreen"` (set in overlay.ts).
   *
   * State is not flipped here. It is driven off `fullscreenchange` so the
   * browser stays the source of truth: Esc, the window chrome, and OS-level
   * exits all go through the same path as the button.
   */
  private readonly toggleFullscreen = (): void => {
    const frame = this.shadowRoot?.querySelector('.frame') as HTMLElement | null
    if (frame == null) return

    if (document.fullscreenElement != null) {
      void document.exitFullscreen?.()
      return
    }

    // Where full screen has nowhere to expand into, asking for it is the bug.
    // The toolbar popup is the case that was reported: requestFullscreen is
    // refused, the catch below applies `.frame.fullscreen`, and `inset: 0` plus
    // `height: 100vh` resolve against the popup window the diagram already
    // filled. Every layer succeeds and the button appears dead. Hand the graph
    // to the host instead and let it reopen somewhere with room.
    if (this.strategy() === 'tab') {
      this.requestOpenInTab()
      return
    }

    frame.requestFullscreen?.().catch((error: unknown) => {
      // Blocked (no allow attribute, or no user-activation). Fall back to the
      // in-iframe expansion rather than leaving the button inert.
      console.debug('provenance: fullscreen request rejected, expanding in place:', error)
      this.fullscreen = true
    })
  }

  /** Resolved once per press, so a host can change its mind at runtime. */
  private strategy (): FullscreenStrategy {
    return resolveFullscreenStrategy({
      requested: this.fullscreenMode as FullscreenStrategy | undefined,
      fullscreenEnabled: document.fullscreenEnabled
    })
  }

  /**
   * Ask the host to reopen this graph with room to breathe.
   *
   * Deliberately an event rather than a `chrome.tabs.create` call here: this
   * component also renders inside the in-page overlay iframe, which has no
   * business opening tabs, and inside unit tests with no `chrome` at all.
   */
  private requestOpenInTab (): void {
    this.dispatchEvent(new CustomEvent(OPEN_IN_TAB_EVENT, {
      detail: { graph: this.graph },
      bubbles: true,
      composed: true
    }))
  }

  /** Browser is the source of truth for full-screen state. */
  private readonly syncFullscreen = (): void => {
    this.fullscreen = document.fullscreenElement != null
  }

  /**
   * Auto-fit once per graph, and again whenever the frame changes size
   * (entering or leaving full screen). Expanding a node deliberately does NOT
   * refit — the user is reading detail, and yanking the viewport out from under
   * them mid-read is worse than a card that runs past the edge.
   */
  /**
   * Hand placement belongs to one graph. Carrying offsets into the next asset
   * would displace whichever node happened to reuse an id, so they are dropped
   * before the new graph is laid out rather than after it has been drawn.
   */
  protected willUpdate (changed: PropertyValues): void {
    if (changed.has('graph')) {
      this.nodeOffsets.clear()
      // Sizes belong to one graph's boxes for the same reason. A box element
      // kept across the change (same id) reports its size only when it
      // changes, so every box is observed afresh: observe() always reports once.
      this.nodeSizes.clear()
      for (const el of this.observedNodes) this.nodeObserver?.unobserve(el)
      this.observedNodes.clear()
    }
  }

  protected updated (changed: PropertyValues): void {
    this.observeFrame()
    this.observeNodes()
    const frameResized = changed.has('fullscreen')
    if (this.graph !== this.fittedGraph || frameResized) {
      this.fittedGraph = this.graph
      // Let layout settle before measuring the frame's client box.
      requestAnimationFrame(() => { this.fit() })
    }
  }

  /** Esc leaves full screen — the same escape hatch the sites' canvas offers. */
  private readonly handleKey = (event: KeyboardEvent): void => {
    // Real full screen exits on Esc natively and reports via fullscreenchange.
    // This only covers the in-place fallback, where no browser state exists.
    if (event.key === 'Escape' && this.fullscreen && document.fullscreenElement == null) {
      this.fullscreen = false
    }
  }

  private toggleNode (id: string): void {
    if (this.expanded.has(id)) {
      this.expanded.delete(id)
      // The UA resizer writes the size it was dragged to as inline width and
      // height. A collapsed box has no resizer to undo that, so drop it here
      // and the box returns to its collapsed size (and is measured at it).
      for (const el of Array.from(this.renderRoot.querySelectorAll<HTMLElement>('.node[data-node-id]'))) {
        if (el.dataset.nodeId !== id) continue
        el.style.removeProperty('width')
        el.style.removeProperty('height')
      }
    } else {
      this.expanded.add(id)
    }
    // Reading detail is the user's own view; a re-measure must not refit it.
    this.autoFitted = false
    this.revision++
  }

  /**
   * Return every node to its computed position. The control only exists while
   * something has been moved, so a user who tangles the graph is never left
   * without a way back short of closing the overlay.
   */
  private resetLayout (): void {
    this.nodeOffsets.clear()
    this.revision++
    requestAnimationFrame(() => { this.fit() })
  }

  private zoomBy (factor: number): void {
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor))
    this.autoFitted = false
  }

  /**
   * Scale and centre the graph so the whole chain is on screen.
   *
   * A chain of three generations is ~800 px wide, which is far wider than the
   * overlay card. Resetting to zoom 1 (what a naive "Fit" does) leaves the
   * active manifest off the right edge, so the button has to actually measure:
   * content bounds against the frame's client box.
   *
   * The scale is NOT capped at 1. It used to be, and that made Fit a no-op in
   * full screen: the frame is then the whole display, so the fit ratio is well
   * above 1, the cap pinned it back to 1, and the button only ever re-centred a
   * postage-stamp graph in a wall of empty canvas. MAX_ZOOM is the only ceiling,
   * which is what makes Fit fill a large frame and still behave in a small one,
   * where the ratio is below 1 anyway.
   */
  private fit (): void {
    const frame = this.renderRoot.querySelector('.frame')
    if (frame == null || this.contentSize == null) {
      this.zoom = 1
      this.pan = { x: 0, y: 0 }
      return
    }
    const { width: fw, height: fh } = frame.getBoundingClientRect()
    const { width: cw, height: ch } = this.contentSize
    if (fw === 0 || fh === 0 || cw === 0 || ch === 0) return

    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(fw / cw, fh / ch)))
    this.zoom = zoom
    this.pan = { x: (fw - cw * zoom) / 2, y: (fh - ch * zoom) / 2 }
    this.autoFitted = true
  }

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault()
    this.zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12)
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // Controls must be left alone, because the setPointerCapture calls below
    // redirect the rest of the gesture to the frame: pointerup then lands on the
    // frame rather than on whatever was pressed, and the browser fires no
    // `click` at all on that element.
    //
    // The guard used to name only `.node`, which silently killed every control
    // in the toolbar — zoom out, Fit, zoom in and Full screen were all
    // unclickable, and Full screen merely got reported first (#141). Dragging
    // and wheel-zoom kept working, which is what made it read as "the button is
    // broken" rather than "the toolbar never receives clicks".
    const target = event.target as HTMLElement | null
    if (target?.closest('.controls, button, a, input, select, textarea') != null) return

    // A press on a node body moves that node; a press on the canvas pans the
    // whole view. `.node` used to fall into the same bail-out as the toolbar,
    // so nodes could not be moved at all — which is only a problem once two of
    // them overlap, and an expanded node always overlaps something.
    const nodeEl = target?.closest('.node') as HTMLElement | null
    if (nodeEl != null) {
      // Leave the UA resize gripper alone. `resize: both` on `.node.expanded`
      // paints a corner that is not an element, so the selector guard above
      // cannot match it. Capturing the pointer here is exactly what made that
      // CSS dead: the node moved instead of resizing. Returning without
      // preventDefault and without setPointerCapture hands the drag to the UA.
      if (nodeEl.classList.contains('expanded') && isResizeHandlePress({
        rect: nodeEl.getBoundingClientRect(),
        clientX: event.clientX,
        clientY: event.clientY,
        zoom: this.zoom
      })) {
        // The reader is sizing a box by hand: stop refitting, or each tick of the
        // drag rescales the view under the pointer and the box runs away from it.
        this.autoFitted = false
        return
      }

      const id = nodeEl.dataset.nodeId
      if (id == null) return
      const current = this.nodeOffsets.get(id) ?? { x: 0, y: 0 }
      this.nodeDrag = { id, pointerX: event.clientX, pointerY: event.clientY, originX: current.x, originY: current.y }
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      return
    }

    this.dragOrigin = { x: event.clientX, y: event.clientY, panX: this.pan.x, panY: this.pan.y }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const drag = this.nodeDrag
    if (drag != null) {
      // Pointer travel is in screen pixels; the viewport is scaled, so the
      // layout-space displacement is the travel divided by the zoom. Without
      // that the node lags the cursor at zoom < 1 and outruns it at zoom > 1.
      const base = this.layoutPositions.get(drag.id)
      const dx = drag.originX + (event.clientX - drag.pointerX) / this.zoom
      const dy = drag.originY + (event.clientY - drag.pointerY) / this.zoom
      // Clamped so a node cannot be pushed off the top-left, where it would be
      // clipped by the viewport and unreachable: content bounds are measured
      // from the origin, not from the minimum coordinate.
      this.nodeOffsets.set(drag.id, {
        x: base != null ? Math.max(-base.x, dx) : dx,
        y: base != null ? Math.max(-base.y, dy) : dy
      })
      this.autoFitted = false
      this.revision++
      return
    }

    if (this.dragOrigin == null) return
    this.autoFitted = false
    this.pan = {
      x: this.dragOrigin.panX + (event.clientX - this.dragOrigin.x),
      y: this.dragOrigin.panY + (event.clientY - this.dragOrigin.y)
    }
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    this.dragOrigin = null
    this.nodeDrag = null
    ;(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId)
  }

  render (): TemplateResult {
    const graph = this.graph
    if (graph == null || graph.nodes.length === 0) {
      return html`<p class="empty">${t('diagram.empty')}</p>`
    }

    // `revision` is read so Lit re-renders when the expanded Set mutates.
    void this.revision

    const view = visibleSubgraph(graph, this.expanded)
    // Measured sizes in, so an expanded or hand-resized box pushes its column
    // apart instead of covering the boxes below it (#192 criterion 9).
    const plan = planDiagram(view, this.nodeSizes)
    this.layoutPositions = plan.positions

    // Hand-placed nodes displace the computed layout. Connectors are routed on
    // the same merged map, so a dragged node keeps its connections rather than
    // leaving its arrows behind at the layout position. Waypoints (the empty
    // slots a long line passes through) are not draggable and keep their place.
    const positions = new Map<string, Point>()
    for (const [id, p] of plan.positions) {
      const offset = this.nodeOffsets.get(id)
      positions.set(id, offset == null ? p : { x: p.x + offset.x, y: p.y + offset.y })
    }
    const connectors = routeConnectors(plan, positions)

    // Content bounds from each box's real size. With the default size here, a
    // box wider or taller than NODE_W by NODE_H ran past what fit() centred,
    // leaving the diagram off-centre to the right and its last column clipped.
    let maxX = 0
    let maxY = 0
    for (const [id, p] of positions) {
      const size = plan.sizes.get(id)
      maxX = Math.max(maxX, p.x + (size?.w ?? NODE_W))
      maxY = Math.max(maxY, p.y + (size?.h ?? NODE_H))
    }
    const width = maxX + PADDING
    const height = maxY + PADDING
    this.contentSize = { width, height }

    const childCount = new Map<string, number>()
    for (const n of graph.nodes) {
      if (n.parentId != null) childCount.set(n.parentId, (childCount.get(n.parentId) ?? 0) + 1)
    }

    return html`
      <div
        class="frame ${this.fullscreen ? 'fullscreen' : ''}"
        @wheel=${this.onWheel}
        @pointerdown=${this.onPointerDown}
        @pointermove=${this.onPointerMove}
        @pointerup=${this.onPointerUp}
        @pointercancel=${this.onPointerUp}
      >
        <div
          class="viewport"
          style="transform: translate(${this.pan.x}px, ${this.pan.y}px) scale(${this.zoom}); width:${width}px; height:${height}px"
        >
          <svg class="edges" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <marker id="pg-arrow" viewBox="0 0 10 10" refX="9" refY="5"
                      markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b"></path>
              </marker>
            </defs>
            ${connectors.map((c) => this.renderConnector(c))}
          </svg>
          ${repeat(view.nodes, (node) => node.id, (node) => this.renderNode(node, positions.get(node.id), (childCount.get(node.id) ?? 0) > 0))}
        </div>

        <div class="controls">
          <button type="button" title=${t('diagram.zoomOut')} aria-label=${t('diagram.zoomOut')} @click=${() => { this.zoomBy(1 / 1.2) }}>−</button>
          <button type="button" title=${t('diagram.resetView')} aria-label=${t('diagram.resetView')} @click=${() => { this.fit() }}>${t('diagram.fit')}</button>
          ${this.nodeOffsets.size > 0
            ? html`<button
                type="button"
                title=${t('diagram.resetLayout.title')}
                aria-label=${t('diagram.resetLayout')}
                @click=${() => { this.resetLayout() }}
              >${t('diagram.resetLayout')}</button>`
            : nothing}
          <button type="button" title=${t('diagram.zoomIn')} aria-label=${t('diagram.zoomIn')} @click=${() => { this.zoomBy(1.2) }}>+</button>
          <button
            type="button"
            class=${this.copiedKey === GRAPH_COPY_KEY ? 'done' : ''}
            title=${t('diagram.copyGraph.title')}
            aria-label=${t('diagram.copyGraph.label')}
            @click=${() => { void this.copyGraph(view) }}
          >${this.copiedKey === GRAPH_COPY_KEY ? t('diagram.copied') : t('diagram.copy')}</button>
          <button
            type="button"
            title=${t('diagram.exportGraph.title')}
            aria-label=${t('diagram.exportGraph.label')}
            @click=${() => { this.downloadGraph(view) }}
          >CSV</button>
          <button
            type="button"
            aria-pressed=${this.fullscreen ? 'true' : 'false'}
            title=${this.fullscreen ? t('diagram.exitFullscreen.title') : t('diagram.fullscreen')}
            @click=${this.toggleFullscreen}
          >${this.fullscreen ? t('diagram.exit') : t('diagram.fullscreen')}</button>
        </div>

      </div>

      <div class="footer">
        ${this.renderLegend(view)}
        <span class="hint">${t('diagram.hint')}</span>
      </div>
    `
  }

  /**
   * Flashes a tick on one control. Single key rather than a per-button flag so
   * two controls can never both claim success at once.
   */
  private flagCopied (key: string): void {
    if (this.copiedTimer != null) clearTimeout(this.copiedTimer)
    this.copiedKey = key
    this.copiedTimer = setTimeout(() => {
      this.copiedKey = null
      this.copiedTimer = null
    }, 1600)
  }

  private async copyGraph (view: ProvenanceGraph): Promise<void> {
    if (await copyText(graphToCsv(view))) this.flagCopied(GRAPH_COPY_KEY)
  }

  private async copyNode (node: ProvenanceNode, key: string, as: 'text' | 'csv'): Promise<void> {
    if (await copyText(as === 'csv' ? nodeToCsv(node) : nodeToText(node))) this.flagCopied(key)
  }

  private downloadGraph (view: ProvenanceGraph): void {
    // Named from the asset, not "export.csv": these get saved next to each
    // other during a review and an undated generic name is useless a week later.
    downloadText(
      graphToCsv(view),
      exportFilename(view.nodes[0]?.label ?? 'provenance', 'provenance'),
      'text/csv'
    )
  }

  /**
   * Saves one step as a CSV file.
   *
   * The node's CSV button used to copy to the clipboard while the toolbar's CSV
   * button, one control away, downloaded a file. Same word, two behaviours, and
   * the node one gave no file at all to anybody who pressed it expecting an
   * export. Copying that step as text is still available: it is the Copy button
   * next to this one.
   */
  private downloadNode (node: ProvenanceNode): void {
    downloadText(nodeToCsv(node), exportFilename(node.label, 'step'), 'text/csv')
  }

  private renderLegend (view: ProvenanceGraph): TemplateResult {
    const seen = new Map<string, StateStyle>()
    for (const n of view.nodes) {
      const style = styleFor(n)
      const label = t(style.label)
      if (!seen.has(label)) seen.set(label, style)
    }
    return html`
      <div class="legend">
        ${[...seen.entries()].map(([label, style]) => html`
          <span><i class="dot" style="background:${style.accent}"></i>${label}</span>
        `)}
      </div>
    `
  }

  /**
   * One group of lines, at right angles on its shared trunk (#192). The
   * relationship is written inside the source's own box, never on a line.
   */
  private renderConnector (c: Connector): TemplateResult {
    return svg`${c.segments.map((s) => svg`
      <path d="M ${s.x1} ${s.y1} L ${s.x2} ${s.y2}"
            stroke="#cbd5e1" stroke-width="1.5" fill="none" stroke-linecap="square"
            marker-end=${s.arrow === true ? 'url(#pg-arrow)' : nothing} opacity="0.85"></path>`)}`
  }

  private renderNode (node: ProvenanceNode, pos: Point | undefined, hasChildren: boolean): TemplateResult | typeof nothing {
    if (pos == null) return nothing
    const style = styleFor(node)
    const isExpanded = this.expanded.has(node.id)
    const isAssertion = node.kind === 'assertion' || node.kind === 'sensor'
    const detailId = `pg-detail-${node.id}`

    // styleMap, not a style attribute: it sets only the properties it owns, so
    // the inline width and height the UA resizer writes on an expanded box
    // survive the re-render that moves the box when its column re-flows. A
    // whole-attribute binding rewrote them and snapped the box back mid-drag.
    return html`
      <div
        class="node ${isExpanded ? 'expanded' : ''} ${node.isActive ? 'active' : ''}"
        data-node-id=${node.id}
        style=${styleMap({ left: `${pos.x}px`, top: `${pos.y}px`, 'border-color': style.accent, background: style.bg })}
      >
        <div class="node-head">
          <div class="node-main">
            <h4 class="node-title" title=${node.title ?? nodeLabel(node)}>${nodeLabel(node)}</h4>
            <div class="chips">
              ${node.formatLabel !== '' ? html`<span class="chip">${formatChip(node.formatLabel)}</span>` : nothing}
              <span class="badge" style="background:${style.badgeBg}; color:${style.accent}">
                <i class="dot" style="background:${style.accent}"></i>${node.isActive ? t('diagram.state.active') : t(style.label)}
              </span>
            </div>
            ${node.relationship != null && node.relationship !== ''
              ? html`<p class="rel">${node.relationship}</p>`
              : nothing}
            ${hasChildren
              ? html`<p class="children-hint">
                  ${isExpanded ? '▾ ' : '▸ '}${tPlural(isExpanded ? 'diagram.sensors' : 'diagram.sensorsReveal', node.ingredientCount)}
                </p>`
              : nothing}
          </div>
          <button
            type="button"
            class="toggle"
            aria-expanded=${isExpanded ? 'true' : 'false'}
            aria-controls=${detailId}
            aria-label=${t(isExpanded ? 'diagram.collapseDetails' : 'diagram.expandDetails', { label: nodeLabel(node) })}
            @click=${() => { this.toggleNode(node.id) }}
          >
            <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.06l3.71-3.83a.75.75 0 1 1 1.08 1.04l-4.25 4.39a.75.75 0 0 1-1.08 0L5.21 8.27a.75.75 0 0 1 .02-1.06Z" clip-rule="evenodd"></path>
            </svg>
          </button>
        </div>

        ${isExpanded ? this.renderDetail(node, isAssertion, detailId) : nothing}
      </div>
    `
  }

  private renderDetail (node: ProvenanceNode, isAssertion: boolean, detailId: string): TemplateResult {
    const fields = node.dataFields ?? []
    const copyKey = `node:${node.id}`
    return html`
      <div class="detail" id=${detailId}>
        <div class="detail-actions">
          <button
            type="button"
            class=${this.copiedKey === copyKey ? 'done' : ''}
            title=${t('diagram.copyNode.title')}
            aria-label=${t('diagram.copyNode.label', { label: nodeLabel(node) })}
            @click=${(e: Event) => { e.stopPropagation(); void this.copyNode(node, copyKey, 'text') }}
          >${this.copiedKey === copyKey ? t('diagram.copied') : t('diagram.copy')}</button>
          <button
            type="button"
            title=${t('diagram.exportNode.title')}
            aria-label=${t('diagram.exportNode.label', { label: nodeLabel(node) })}
            @click=${(e: Event) => { e.stopPropagation(); this.downloadNode(node) }}
          >CSV</button>
        </div>
        ${node.signer != null
          ? html`
              ${row(t('diagram.row.issuer'), node.signer.issuer)}
              ${row(t('diagram.row.algorithm'), node.signer.alg)}
              ${row(t('diagram.row.signed'), node.signer.time)}
            `
          : nothing}

        ${row(t('diagram.row.claimGenerator'), node.claimGenerator)}

        ${node.assertions.length > 0
          ? html`
              <div class="row">
                <span class="row-k">${t('diagram.row.assertions', { count: node.assertions.length })}</span>
                <ul class="assertion-list">
                  ${node.assertions.map((a) => html`<li>${a}</li>`)}
                </ul>
              </div>
            `
          : nothing}

        ${isAssertion
          ? html`
              <div class="row">
                <span class="row-k">
                  ${node.isTelemetry === true ? t('diagram.row.telemetryData') : t('diagram.row.assertionData')}${node.dataKind != null ? ` · ${node.dataKind}` : ''}
                </span>
                ${fields.length > 0
                  ? html`<dl class="fields">
                      ${fields.map((f) => html`
                        <div class="field"><dt>${f.key}</dt><dd>${f.value}</dd></div>
                      `)}
                    </dl>`
                  : html`<span class="empty">${t('diagram.row.noData')}</span>`}
              </div>
            `
          : nothing}

        ${node.validationStatus.length > 0
          ? html`
              <div class="failures">
                <span class="failures-title">${t('diagram.failures')}</span>
                <ul>
                  ${node.validationStatus.map((v) => html`
                    <li><code>${v.code}</code>${v.explanation != null && v.explanation !== '' ? ` – ${v.explanation}` : ''}</li>
                  `)}
                </ul>
              </div>
            `
          : nothing}

        ${!isAssertion && node.ingredientCount > 0 ? row(t('diagram.row.ingredients'), String(node.ingredientCount)) : nothing}
        ${!isAssertion ? row(t('diagram.row.instanceId'), node.instanceId) : nothing}
      </div>
    `
  }
}

/*
 * The graph keeps its English fallbacks and tokens because the CSV export reads
 * the same objects and must stay machine-stable. These turn them into the
 * reader's words at render time only. The C2PA relationship token itself
 * (parentOf, componentOf) is shown as written, like every other C2PA field.
 */
const FORMAT_CHIPS: Record<string, MessageKey> = {
  TELEMETRY: 'diagram.chip.telemetry',
  ASSERTION: 'diagram.chip.assertion',
  SENSOR: 'diagram.chip.sensor'
}

function formatChip (label: string): string {
  const key = FORMAT_CHIPS[label]
  return key != null ? t(key) : label
}

/** The builder's own fallback names (provenanceGraph.ts), never a title from the file. */
function nodeLabel (node: ProvenanceNode): string {
  if (node.title == null || node.title === '') {
    if (node.label === 'This file') return t('diagram.node.thisFile')
    if (node.label === 'Manifest') return t('diagram.node.manifest')
    const m = /^Ingredient (\d+)$/.exec(node.label)
    if (m != null) return t('diagram.node.ingredient', { n: m[1] })
  }
  return node.label
}

/** A labelled key/value row, rendered only when the value is present. */
function row (label: string, value: string | null | undefined): TemplateResult | typeof nothing {
  if (value == null || value === '') return nothing
  return html`
    <div class="row">
      <span class="row-k">${label}</span>
      <span class="row-v">${value}</span>
    </div>
  `
}

declare global {
  interface HTMLElementTagNameMap {
    'c2pa-provenance-graph': C2paProvenanceGraph
  }
}
