/*
 * The compact panel's three zones (#192), as Lit templates.
 *
 *   Zone 1  the badge pin, one status mark and word, one line, the origin chip
 *   Zone 2  the summary card: who signed, what made it, which kinds of edit
 *   Zone 3  a tab list of four views, and the one chosen view
 *
 * Decisions live elsewhere and arrive here made: panelStatus.ts (status),
 * originChip.ts (origin), editKinds.ts (edits), viewTabs.ts (tabs). These
 * functions only draw them, so the tests can read what would be drawn without
 * a browser.
 *
 * Every state is a shape plus a word. The shapes come from badgeArt.ts
 * (markSvg) and nowhere else. Colour only repeats what the shape and word say:
 * a mark takes its pin's own fill (badgeFill) in colour mode, and the plain
 * text colour in icon-only mode.
 *
 * Styling uses only the panel's existing tokens (sharedStyles in
 * webComponents.ts), its font stack, and the badge colours (criterion 13).
 */
import { css, html, nothing, type TemplateResult } from 'lit'
import { unsafeSVG } from 'lit/directives/unsafe-svg.js'
import { badgeDataUrl, badgeFill, COLOURS, explainBadge, markSvg, type MarkShape } from './badgeArt'
import type { EditKind } from './editKinds'
import { t, type MessageKey } from './i18n'
import { IDENTITY_CHECK, REFERENCE_WORD, ROLE_WORD, referenceKind, type IdentityFacts } from './identityCards'
import type { OriginChip } from './originChip'
import type { PanelStatus } from './panelStatus'
import { allSourceRows, SOURCE_RELATION, SOURCE_VERDICT, type SourceRow, type SourceTree } from './sourcesTree'
import { TAB_LABEL, type SourcesMode, type TabId, type TabState } from './viewTabs'

/** One shape from badgeArt.ts, coloured or not. Hidden from screen readers: a word always stands beside it. */
function mark (shape: MarkShape, colour: string | null): TemplateResult {
  return html`<span class="mark" data-shape="${shape}" style="${colour != null ? `color: ${colour}` : nothing}">${unsafeSVG(markSvg(shape))}</span>`
}

/* ── Zone 1 ─────────────────────────────────────────────────────────────── */

export interface StatusZoneModel {
  status: PanelStatus
  origin: OriginChip | null
  /** A registry holds a copy: the lock chip. */
  durable: boolean
  /** The reader's icon-only preference (#184): no colour anywhere. */
  iconOnly: boolean
  explainOpen: boolean
  onToggleExplain: () => void
}

export function renderStatusZone (m: StatusZoneModel): TemplateResult {
  const { status, origin, iconOnly } = m
  // The badge legend only where it is true of the state; otherwise the state's own words (panelStatus.ts explain).
  const explained = status.explain === 'badge' ? explainBadge(status.badge) : { title: t(status.wordKey), text: t(status.helpKey ?? status.lineKey) }
  const originColour = !iconOnly && origin?.shape === 'spark' ? COLOURS.purple : null
  return html`
    <section class="zone zone-status" data-state="${status.state}">
      <div class="pin-box"><img class="pin" src="${badgeDataUrl(status.badge, { iconOnly })}" alt="${explained.title}" width="40" height="40"></div>
      <div class="status-text">
        <div class="status-word">${mark(status.shape, iconOnly ? null : badgeFill(status.badge))}<span>${t(status.wordKey)}</span></div>
        <div class="status-line">${t(status.lineKey)}</div>
        ${status.notes.length > 0
          ? html`<ul class="status-notes">${status.notes.map((n) => n.kind === 'revocation'
              ? html`<li class="status-note" role="note" data-note="revocation" data-revocation="${n.revocation}">${t(n.key)}</li>`
              : html`<li class="status-note" role="note" data-note="timestamp">${t(n.key)}</li>`)}</ul>`
          : nothing}
        ${origin != null || m.durable
          ? html`<div class="chips">
              ${origin != null ? html`<span class="chip" data-origin="${origin.kind}" title="${t('panel.origin.title')}">${mark(origin.shape, originColour)}<span>${t('panel.origin.declared', { kind: t(origin.wordKey) })}</span></span>` : nothing}
              ${m.durable ? html`<span class="chip" data-registry title="${t('panel.registryCopy.title')}">${mark('lock', null)}<span>${t('panel.registryCopy')}</span></span>` : nothing}
            </div>`
          : nothing}
      </div>
      <button class="explain" type="button" aria-expanded="${m.explainOpen ? 'true' : 'false'}" aria-controls="status-explain" aria-label="${t('panel.explain')}" title="${t('panel.explain')}" @click=${m.onToggleExplain}>${mark('question', null)}</button>
    </section>
    ${m.explainOpen ? html`<p class="status-explain" id="status-explain">${explained.text}</p>` : nothing}
  `
}

/* ── Zone 2 ─────────────────────────────────────────────────────────────── */

const EDIT_WORD: Readonly<Record<EditKind, MessageKey>> = {
  compositing: 'panel.edit.compositing',
  colour: 'panel.edit.colour',
  geometry: 'panel.edit.geometry',
  drawing: 'panel.edit.drawing',
  removal: 'panel.edit.removal',
  conversion: 'panel.edit.conversion',
  metadata: 'panel.edit.metadata',
  translation: 'panel.edit.translation',
  watermark: 'panel.edit.watermark',
  other: 'panel.edit.misc'
}

/**
 * The generating tool in plain words. A claim generator is often a user-agent
 * string ("Adobe_Photoshop/25.0 adobe_c2patool/0.7.0"): the first product is
 * the tool, and its underscores and slash become spaces. Anything else is
 * shown as written. Null when nothing is stated.
 */
export function toolLabel (claimGenerator: string | null | undefined): string | null {
  const s = (claimGenerator ?? '').trim()
  if (s === '') return null
  const first = s.split(/\s+/)[0]
  if (!first.includes('/')) return s
  const [name, version] = first.split('/')
  const plain = name.replace(/_/g, ' ').trim()
  return version != null && version !== '' ? `${plain} ${version}` : plain
}

/**
 * Whether the signer is on a trust list we check. Only then is its name more
 * than the name its certificate gives itself (decision R8, 2026-11-14). An
 * expired certificate is reached only for a trusted signer.
 */
export function signerOnTrustList (state: PanelStatus['state']): boolean {
  return state === 'verified' || state === 'verified-ai' || state === 'expired'
}

export interface SummaryModel {
  signer: string
  /** False: the name is only what the certificate calls itself (R8). */
  signerTrusted: boolean
  tool: string | null
  /** Already grouped and in the fixed kind order (editKinds.ts). */
  edits: readonly EditKind[]
}

export function renderSummary (m: SummaryModel): TemplateResult {
  return html`
    <dl class="zone zone-summary" aria-label="${t('panel.summary.label')}">
      <div class="row"><dt>${t('panel.summary.signedBy')}</dt><dd>${m.signer}${m.signerTrusted ? nothing : html` <span class="dim">${t('panel.summary.selfNamed')}</span>`}</dd></div>
      <div class="row"><dt>${t('panel.summary.madeWith')}</dt><dd>${m.tool ?? html`<span class="dim">${t('panel.summary.notStated')}</span>`}</dd></div>
      <div class="row"><dt>${t('panel.summary.edits')}</dt><dd>${m.edits.length === 0
        ? html`<span class="dim">${t('panel.summary.noEdits')}</span>`
        : html`<ul class="edit-kinds">${m.edits.map((k) => html`<li>${t(EDIT_WORD[k])}</li>`)}</ul>`}</dd></div>
    </dl>
  `
}

/* ── Zone 3 ─────────────────────────────────────────────────────────────── */

export interface TabListModel {
  states: readonly TabState[]
  active: TabId
  onSelect: (id: TabId) => void
  onKeydown: (e: KeyboardEvent) => void
}

export function renderTabList (m: TabListModel): TemplateResult {
  const disabled = m.states.filter((s) => !s.enabled)
  return html`
    <div class="tabs" role="tablist" aria-label="${t('panel.tabs.label')}" @keydown=${m.onKeydown}>
      ${m.states.map((s) => html`<button type="button" role="tab" class="tab" id="tab-${s.id}" data-tab="${s.id}" aria-selected="${s.id === m.active ? 'true' : 'false'}" aria-controls="view-panel" aria-disabled="${s.enabled ? 'false' : 'true'}" aria-describedby="${s.enabled ? nothing : `reason-${s.id}`}" tabindex="${s.id === m.active ? '0' : '-1'}" @click=${() => { if (s.enabled) m.onSelect(s.id) }}>${t(TAB_LABEL[s.id])}</button>`)}
    </div>
    ${disabled.length > 0
      ? html`<div class="tab-reasons">${disabled.map((s) => html`<p class="tab-reason" id="reason-${s.id}">${t('panel.tab.reason', { tab: t(TAB_LABEL[s.id]), reason: s.reasonKey != null ? t(s.reasonKey) : '' })}</p>`)}</div>`
      : nothing}
  `
}

/** Only the chosen view's builder is called, so only that view is ever in the DOM. */
export function renderTabPanel (active: TabId, views: Readonly<Record<TabId, () => TemplateResult | typeof nothing>>): TemplateResult {
  return html`<div class="view-body" role="tabpanel" id="view-panel" aria-labelledby="tab-${active}" tabindex="0" data-view="${active}">${views[active]()}</div>`
}

/* ── Sources ────────────────────────────────────────────────────────────── */

export interface SourcesModel {
  mode: SourcesMode
  onMode: (mode: SourcesMode) => void
  tree: SourceTree
  /** Keys of the rows whose own sources are shown. */
  expanded: ReadonlySet<string>
  onToggle: (key: string) => void
  /** Data URLs by thumbnail key (ingredientThumbnails.ts). */
  thumbnails: Readonly<Record<string, string>>
  iconOnly: boolean
  /** Drawn instead when the credential lists sources but no graph could be built from it. */
  fallback: TemplateResult | null
}

/** How a source came in: its shape and word. */
function relationChip (row: SourceRow): TemplateResult {
  const r = SOURCE_RELATION[row.relation]
  return html`<span class="src-rel" data-relation="${row.relation}">${mark(r.shape, null)}<span>${t(r.wordKey, { token: row.relationToken })}</span></span>`
}

/** The source's own verdict: its shape and word. Red repeats a change; nothing else is coloured. */
function verdictChip (row: SourceRow, iconOnly: boolean): TemplateResult {
  const v = SOURCE_VERDICT[row.verdict]
  const colour = !iconOnly && row.verdict === 'invalid' ? COLOURS.red : null
  return html`<span class="src-verdict" data-verdict="${row.verdict}">${mark(v.shape, colour)}<span>${t(v.wordKey)}</span></span>`
}

function renderSourceRows (rows: readonly SourceRow[], m: SourcesModel, groupId: string): TemplateResult {
  return html`<ul class="src-tree" id="${groupId}">${rows.map((row, i) => {
    const open = m.expanded.has(row.key)
    const childId = `${groupId}-${i}`
    return html`<li class="src-item" data-source="${row.key}">
      <div class="src-row">
        ${row.children.length > 0
          ? html`<button type="button" class="src-toggle" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${childId}" aria-label="${t(open ? 'panel.source.collapse' : 'panel.source.expand', { name: row.name })}" @click=${() => { m.onToggle(row.key) }}>${mark('chevron', null)}</button>`
          : html`<span class="src-toggle-space"></span>`}
        <div class="src-main">
          <span class="src-name" title="${row.name}">${row.name}</span>
          <span class="src-meta">${relationChip(row)}${verdictChip(row, m.iconOnly)}</span>
        </div>
      </div>
      ${row.children.length > 0 && open ? renderSourceRows(row.children, m, childId) : nothing}
    </li>`
  })}</ul>`
}

export function renderSourcesView (m: SourcesModel): TemplateResult {
  const option = (mode: SourcesMode, key: MessageKey): TemplateResult =>
    html`<button type="button" class="seg-option" aria-pressed="${m.mode === mode ? 'true' : 'false'}" @click=${() => { m.onMode(mode) }}>${t(key)}</button>`
  if (m.tree.rows.length === 0 && m.fallback != null) return html`<div data-sources="list">${m.fallback}</div>`
  return html`
    <div class="seg" role="group" aria-label="${t('panel.sources.modeLabel')}">
      ${option('tree', 'panel.sources.tree')}${option('thumbnails', 'panel.sources.thumbnails')}
    </div>
    ${m.mode === 'tree'
      ? html`<div data-sources="tree" aria-label="${t('panel.sources.list')}" role="group">${renderSourceRows(m.tree.rows, m, 'src-g')}</div>`
      : html`<ul class="thumbs" data-sources="thumbnails" aria-label="${t('panel.sources.list')}">${allSourceRows(m.tree.rows).map(({ row, parent }) => {
          const src = row.thumbnailKey != null ? m.thumbnails[row.thumbnailKey] : undefined
          return html`<li class="thumb" data-source="${row.key}">
            ${src != null && src !== '' ? html`<img class="thumb-img" src="${src}" alt="">` : html`<span class="thumb-none">${t('panel.sources.noThumbnail')}</span>`}
            <span class="thumb-title" title="${row.name}">${row.name}</span>
            ${parent != null ? html`<span class="thumb-in">${t('panel.source.in', { name: parent.name })}</span>` : nothing}
            ${relationChip(row)}${verdictChip(row, m.iconOnly)}
          </li>`
        })}</ul>`}
    ${m.tree.truncated ? html`<p class="dim src-more">${t('panel.source.truncated')}</p>` : nothing}
  `
}

/* ── Identity ───────────────────────────────────────────────────────────── */

function joined (values: readonly string[], none: MessageKey): TemplateResult | string {
  return values.length > 0 ? values.join(', ') : html`<span class="dim">${t(none)}</span>`
}

/**
 * One card per identity assertion. A card names who the assertion says it is,
 * who it says checked that, and the roles it claims; then the only things it
 * vouches for, and a line that it does not vouch for the rest of the file
 * (criterion 12). Its signature line is the engine's answer, or "not checked".
 */
export function renderIdentityView (identities: readonly IdentityFacts[], iconOnly: boolean): TemplateResult {
  return html`
    <ul class="id-cards" aria-label="${t('panel.identity.list')}">
      ${identities.map((id) => {
        const check = IDENTITY_CHECK[id.check]
        const colour = !iconOnly && id.check === 'failed' ? COLOURS.red : null
        return html`<li class="id-card" data-identity="${id.label}" data-check="${id.check}">
          <p class="id-name">${joined(id.names, 'panel.identity.nameUnknown')}</p>
          <p class="id-check" data-check="${id.check}">${mark(check.shape, colour)}<span>${t(check.wordKey)}</span></p>
          <dl class="id-facts">
            <div class="row"><dt>${t('panel.identity.checkedBy')}</dt><dd>${joined(id.checkedBy, 'panel.identity.notStated')}</dd></div>
            <div class="row"><dt>${t('panel.identity.roles')}</dt><dd>${id.roles.length > 0
              ? html`<ul class="id-roles">${id.roles.map((r) => html`<li class="chip" data-role="${r}">${ROLE_WORD[r] != null ? t(ROLE_WORD[r]) : r}</li>`)}</ul>`
              : html`<span class="dim">${t('panel.identity.noRoles')}</span>`}</dd></div>
          </dl>
          <p class="id-vouch-title">${t('panel.identity.vouchesFor')}</p>
          <ul class="id-vouches">${id.references.length > 0
            ? id.references.map((r) => html`<li data-ref="${r}">${t(REFERENCE_WORD[referenceKind(r)], { label: r })}</li>`)
            : html`<li class="dim">${t('panel.identity.vouchesForNothing')}</li>`}</ul>
          <p class="id-scope">${t('panel.identity.notRest')}</p>
        </li>`
      })}
    </ul>
    <p class="dim id-footer">${t('panel.identity.scope')}</p>
  `
}

/* ── Styles: the panel's own tokens only ────────────────────────────────── */

export const compactViewStyles = css`
  .zone { margin: 0; }

  .zone-status {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--border-color);
  }
  .pin-box { flex: none; width: 40px; height: 40px; }
  .pin { display: block; width: 40px; height: 40px; }
  .status-text { flex: 1; min-width: 0; }
  .status-word {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--text-bright);
    font-weight: var(--font-bold);
    font-size: 13px;
  }
  .status-line { margin-top: 2px; color: var(--text-dim); font-size: 11px; line-height: 1.45; }
  .status-notes { list-style: none; margin: 4px 0 0; padding: 0; }
  .status-note { margin-top: 2px; color: var(--text); font-size: 10.5px; line-height: 1.4; }
  .status-explain {
    margin: 8px 0 0;
    padding: 8px 10px;
    border: 1px solid var(--border-color);
    border-radius: 6px;
    background: var(--glass-bg-soft);
    color: var(--text);
    font-size: 11px;
    line-height: 1.5;
  }

  .mark { display: inline-flex; flex: none; width: 14px; height: 14px; }
  .mark svg { width: 100%; height: 100%; }

  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    color: var(--text-bright);
    font-size: 11px;
  }

  .explain {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    color: var(--text-dim);
    background: transparent;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    cursor: pointer;
  }
  .explain:hover { color: var(--text-bright); background: var(--glass-bg-soft); }

  /* One grid for the whole card: the label column takes the width of the
     longest label ("Bearbeitungen", "Signiert von"), capped at 45%, so a label
     never wraps or runs into its value in any language. */
  .zone-summary {
    display: grid;
    grid-template-columns: fit-content(45%) minmax(0, 1fr);
    gap: 4px 10px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border-color);
    font-size: 11px;
    line-height: 1.5;
  }
  .zone-summary .row { display: contents; }
  .zone-summary dt { color: var(--text-dim); overflow-wrap: anywhere; }
  .zone-summary dd { margin: 0; color: var(--text-bright); word-break: break-word; }
  .edit-kinds { display: flex; flex-wrap: wrap; gap: 4px 6px; margin: 0; padding: 0; list-style: none; }
  .edit-kinds li { padding: 0 6px; border: 1px solid var(--border-color); border-radius: 4px; }
  .dim { color: var(--text-dim); }

  .tabs {
    display: grid;
    /* Each tab as wide as its word needs, the rest shared: in Japanese
       "アイデンティティ" was cut short in an equal quarter. */
    grid-template-columns: repeat(4, auto);
    margin-top: 8px;
    border-bottom: 1px solid var(--border-color);
  }
  .tab {
    min-height: 44px;
    padding: 0 4px;
    color: var(--text);
    background: transparent;
    border: 0;
    border-bottom: 2px solid transparent;
    cursor: pointer;
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tab[aria-selected="true"] { color: var(--text-bright); font-weight: var(--font-bold); border-bottom-color: var(--accent); }
  .tab[aria-disabled="true"] { color: var(--text-dim); cursor: not-allowed; opacity: 0.6; }
  .tab:focus-visible, .explain:focus-visible, .seg-option:focus-visible, .view-body:focus-visible {
    outline: 2px solid var(--accent-bright);
    outline-offset: -2px;
  }
  .tab-reasons { margin-top: 6px; }
  .tab-reason { margin: 2px 0; color: var(--text-dim); font-size: 11px; }

  .view-body {
    max-height: 380px;
    overflow-y: auto;
    overscroll-behavior: contain;
    margin-top: 8px;
  }

  .seg {
    display: inline-flex;
    margin-bottom: 8px;
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    overflow: hidden;
  }
  .seg-option {
    min-height: 32px;
    padding: 0 10px;
    color: var(--text);
    background: transparent;
    border: 0;
    cursor: pointer;
    font-size: 11px;
  }
  .seg-option[aria-pressed="true"] { color: var(--text-bright); background: var(--glass-bg-soft); font-weight: var(--font-bold); }

  .src-tree { margin: 0; padding: 0; list-style: none; }
  .src-tree .src-tree { padding-left: 16px; border-left: 1px solid var(--border-color); margin-left: 21px; }
  .src-row { display: flex; align-items: center; gap: 4px; min-height: 44px; }
  .src-toggle, .src-toggle-space { flex: none; width: 44px; height: 44px; }
  .src-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    color: var(--text-dim);
    background: transparent;
    border: 0;
    border-radius: 6px;
    cursor: pointer;
  }
  .src-toggle:hover { color: var(--text-bright); background: var(--glass-bg-soft); }
  .src-toggle .mark { transition: transform 120ms ease; }
  .src-toggle[aria-expanded="true"] .mark { transform: rotate(90deg); }
  .src-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; padding: 4px 0; }
  .src-name { color: var(--text-bright); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* Relationship above verdict, always: side by side, whether the verdict
     wrapped depended on the length of the two words, so rows differed. */
  .src-meta { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
  .src-rel, .src-verdict { display: inline-flex; align-items: center; gap: 4px; color: var(--text); font-size: 11px; }
  .src-more { margin: 6px 0 0; font-size: 11px; }

  .thumbs { display: flex; gap: 8px; margin: 0; padding: 0 0 6px; list-style: none; overflow-x: auto; overscroll-behavior-x: contain; }
  .thumb { flex: none; width: 112px; display: flex; flex-direction: column; gap: 4px; min-width: 0; font-size: 11px; }
  .thumb-img, .thumb-none {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    aspect-ratio: 1;
    object-fit: cover;
    border: 1px solid var(--border-color);
    border-radius: 8px;
    background: var(--glass-bg-soft);
    color: var(--text-dim);
    text-align: center;
  }
  .thumb-title { color: var(--text-bright); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .thumb-in { color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .id-cards { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
  .id-card {
    padding: 10px;
    border: 1px solid var(--border-color);
    border-radius: 8px;
    background: var(--glass-bg-soft);
    font-size: 11px;
    line-height: 1.5;
  }
  .id-card p { margin: 0; }
  .id-name { color: var(--text-bright); font-weight: var(--font-bold); font-size: 12px; word-break: break-word; }
  .id-check { display: flex; align-items: center; gap: 6px; margin-top: 2px; color: var(--text); }
  .id-facts { display: grid; grid-template-columns: fit-content(45%) minmax(0, 1fr); gap: 2px 8px; margin: 6px 0; }
  .id-facts .row { display: contents; }
  .id-facts dt { color: var(--text-dim); overflow-wrap: anywhere; }
  .id-facts dd { margin: 0; color: var(--text-bright); word-break: break-word; }
  .id-roles { display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; list-style: none; }
  .id-roles .chip { padding: 0 8px; }
  .id-vouch-title { color: var(--text-dim); }
  .id-vouches { margin: 2px 0 4px; padding-left: 16px; color: var(--text-bright); }
  .id-scope { color: var(--text); }
  .id-footer { margin: 8px 0 0; font-size: 11px; line-height: 1.5; }

  /* The diagram pans and zooms inside its own frame: the view body must not
     scroll around it as well. Its frame is sized to fit the body's cap. */
  .view-body[data-view="diagram"] { --pg-frame-height: 300px; }
`
