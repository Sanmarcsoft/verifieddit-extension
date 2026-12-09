/*
 * The view switcher in Zone 3 of the panel (#192): which tabs exist, which can
 * be chosen, which one opens, where the keyboard goes, and what is remembered.
 *
 * Pure decisions, kept out of the Lit element so they are testable without a
 * browser. Storage is passed in (KeyValueStore), so the tests use a map and the
 * panel uses chrome.storage.local, where the other settings live.
 */
import type { MessageKey } from './i18n'

export type TabId = 'sources' | 'identity' | 'diagram' | 'details'
export type SourcesMode = 'tree' | 'thumbnails'

/** The four tabs, in the order they are shown. The bar has the same layout on every image. */
export const TAB_ORDER: readonly TabId[] = ['sources', 'identity', 'diagram', 'details']

/** chrome.storage.local keys for the two remembered choices. */
export const VIEW_KEY = 'panelView'
export const SOURCES_MODE_KEY = 'panelSourcesMode'

export const TAB_LABEL: Readonly<Record<TabId, MessageKey>> = {
  sources: 'panel.tab.sources',
  identity: 'panel.tab.identity',
  diagram: 'panel.tab.diagram',
  details: 'panel.tab.details'
}

/** What the credential holds for each view. */
export interface TabFacts {
  ingredientCount: number
  identityCount: number
  /** Nodes in the provenance graph. A file with no sources is still one node with its signer and assertions, so any node is a diagram worth showing. */
  diagramNodeCount: number
}

export interface TabState {
  id: TabId
  enabled: boolean
  /** Why a disabled tab has nothing to show; null when enabled. */
  reasonKey: MessageKey | null
}

export function isTabId (v: unknown): v is TabId {
  return typeof v === 'string' && (TAB_ORDER as readonly string[]).includes(v)
}

export function isSourcesMode (v: unknown): v is SourcesMode {
  return v === 'tree' || v === 'thumbnails'
}

/** CAWG identity assertions among the active manifest's assertion labels (cawg.identity, cawg.identity__1, ...). */
export function countIdentityAssertions (labels: readonly string[]): number {
  return labels.filter((l) => /^cawg\.identity(__\d+)?$/.test(l)).length
}

export function tabStates (f: TabFacts): TabState[] {
  const rule: Record<TabId, { has: boolean, reason: MessageKey | null }> = {
    sources: { has: f.ingredientCount > 0, reason: 'panel.tab.sources.none' },
    identity: { has: f.identityCount > 0, reason: 'panel.tab.identity.none' },
    diagram: { has: f.diagramNodeCount > 0, reason: 'panel.tab.diagram.none' },
    // The signature and certificate sections always have something to say.
    details: { has: true, reason: null }
  }
  return TAB_ORDER.map((id) => ({ id, enabled: rule[id].has, reasonKey: rule[id].has ? null : rule[id].reason }))
}

function enabled (states: readonly TabState[], id: TabId): boolean {
  return states.find((s) => s.id === id)?.enabled === true
}

/** The remembered tab when it has data here; otherwise Sources when there are ingredients; otherwise Details. */
export function defaultTab (states: readonly TabState[], remembered: unknown): TabId {
  if (isTabId(remembered) && enabled(states, remembered)) return remembered
  if (enabled(states, 'sources')) return 'sources'
  return 'details'
}

/**
 * Where a key press on the tab list moves focus: arrows to the next or previous
 * enabled tab (wrapping), Home and End to the first and last enabled tab.
 * Disabled tabs are skipped. Null for any other key.
 */
export function moveFocus (states: readonly TabState[], from: TabId, key: string): TabId | null {
  const live = states.filter((s) => s.enabled).map((s) => s.id)
  if (live.length === 0) return null
  if (key === 'Home') return live[0]
  if (key === 'End') return live[live.length - 1]
  const step = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0
  if (step === 0) return null
  // Walk the full order from where focus is, so a start on a disabled tab still moves sensibly.
  const n = TAB_ORDER.length
  let i = TAB_ORDER.indexOf(from)
  for (let k = 0; k < n; k++) {
    i = (i + step + n) % n
    if (live.includes(TAB_ORDER[i])) return TAB_ORDER[i]
  }
  return null
}

/** The slice of chrome.storage.local the panel uses. */
export interface KeyValueStore {
  get: (key: string) => Promise<Record<string, unknown>>
  set: (items: Record<string, unknown>) => Promise<void>
}

export interface ViewPrefs {
  tab: TabId | null
  sourcesMode: SourcesMode
}

async function read (store: KeyValueStore, key: string): Promise<unknown> {
  try { return (await store.get(key))?.[key] } catch { return undefined }
}

/** The remembered choices. Anything missing, unreadable or unknown falls back: no tab, Tree. */
export async function loadViewPrefs (store: KeyValueStore): Promise<ViewPrefs> {
  const [tab, mode] = await Promise.all([read(store, VIEW_KEY), read(store, SOURCES_MODE_KEY)])
  return { tab: isTabId(tab) ? tab : null, sourcesMode: isSourcesMode(mode) ? mode : 'tree' }
}

/** Remember the chosen tab. A failed write keeps the choice for this panel only. */
export async function saveViewTab (store: KeyValueStore, tab: TabId): Promise<void> {
  try { await store.set({ [VIEW_KEY]: tab }) } catch { /* the choice still holds on screen */ }
}

/** Remember Tree or Thumbnails. A failed write keeps the choice for this panel only. */
export async function saveSourcesMode (store: KeyValueStore, mode: SourcesMode): Promise<void> {
  try { await store.set({ [SOURCES_MODE_KEY]: mode }) } catch { /* the choice still holds on screen */ }
}
