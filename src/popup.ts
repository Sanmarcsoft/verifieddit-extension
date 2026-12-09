/*
 *  Copyright (c) Microsoft Corporation.
 *  Licensed under the MIT license.
 */

import { CONTENTS_NOT_CHECKED, contentsNotCheckedLabel, CERTIFICATE_EXPIRED, certificateExpiredLabel } from './recovered'
import { t, tPlural, localizeDocument, onLocaleChange, getLocale, type MessageKey } from './i18n'
import { wireLanguageSwitcher } from './languageSwitcher'
import { isWebLink } from './fetchGuard'
import { checkPastedLink, pickPastedLink, refusalOf, restorePasteMemory, PASTE_MEMORY_KEY, type PasteOutcome, type PasteView } from './pasteCheck'
import { type TrustListInfo, getTrustListInfos, removeTrustList, addTSATrustFile, addTrustFile } from './trustlistProxy.js'
import packageManifest from '../package.json'
import { BUILD_INFO } from './build-info'
import { familyTag } from './releaseTag.js'
import { AUTO_SCAN_DEFAULT, MSG_AUTO_SCAN_UPDATED, MSG_REQUEST_C2PA_ENTRIES, TRUSTEDDIT_LINK, taggedLink, MSG_RESPONSE_C2PA_ENTRIES, MSG_RESPONSE_C2PA_SUMMARY, MANIFEST_STORE_PROBE_DEFAULT, MANIFEST_STORE_PROBE_KEY, ICON_ONLY_DEFAULT, ICON_ONLY_KEY, LIVE_OCSP_DEFAULT, LIVE_OCSP_KEY } from './constants.js'
import { getAnalyticsConsent, setAnalyticsConsent, options_opened } from './analytics.js'
import { type C2paEntryDetails, type MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD, type MSG_RESPONSE_C2PA_SUMMARY_PAYLOAD } from './inject.js'
import { crIconDataUrl, iconOnlyReady, isIconOnly } from './icon.js'
import { BADGE_LEGEND, badgeDataUrl, explainBadge } from './badgeArt'
// Side-effect import: registers <c2pa-provenance-graph>. rollup's
// moduleSideEffects predicate keeps src/ modules, so this survives the build
// (see rollup.config.js — a bare import here was silently dropped before).
import { OPEN_IN_TAB_EVENT } from './provenanceDiagram.js'
import { DIAGRAM_HANDOFF_KEY } from './constants'
import { writeHandoff } from './diagramHandoff'
import type { ProvenanceGraph } from './provenanceTypes'
import { type ToggleSwitch } from './components/toggle.js'
import { RELEASE_NOTES, TRANSLATED_RELEASES, DEMO_URL, type ReleaseEntry, type ReleaseFix } from './releaseNotes.js'

function setText (id: string, value: string): void {
  const el = document.getElementById(id)
  if (el !== null) el.textContent = value
}

function setHref (id: string, url: string): void {
  const el = document.getElementById(id) as HTMLAnchorElement | null
  if (el !== null) el.href = url
}

/**
 * Return the release family tag for the current build, even when the build
 * isn't at an exact tag commit. Examples:
 *   BUILD_INFO.tag         = "v1.0.0-rc11"             → "v1.0.0-rc11"
 *   BUILD_INFO.tagDescribe = "v1.0.0-rc11-2-g544aaa6"  → "v1.0.0-rc11"
 *   BUILD_INFO.tagDescribe = "v1.0.0-rc9-1-gdd46fd1-dirty" → "v1.0.0-rc9"
 *   BUILD_INFO.tagDescribe = "v1.0.0" (exact-match rare) → "v1.0.0"
 * Falls back to the version string from package.json if no tag is available.
 */
function releaseFamilyTag (): string {
  return familyTag(BUILD_INFO)
}

function populateReleaseHeader (): void {
  const tag = releaseFamilyTag()
  setText('release-tag', tag)
  const isPrerelease = /-rc\d+/i.test(tag) || /-alpha|-beta/i.test(tag)
  // A staged test build carries a fourth version number (scripts/stage-test-build.sh).
  // It must never call itself stable: nobody has released it.
  const testBuild = chrome.runtime.getManifest().version.split('.')[3]
  setText('release-stage', testBuild != null
    ? t('popup.about.testBuild', { n: testBuild })
    : isPrerelease ? t('popup.about.preRelease') : t('popup.about.stable'))
  setHref('release-tag-link',
    BUILD_INFO.tag !== ''
      ? `${BUILD_INFO.repoUrl}/releases/tag/${BUILD_INFO.tag}`
      : `${BUILD_INFO.repoUrl}/releases`
  )
  // Find the matching release-notes entry by family tag. The buildDate is
  // the compile-time stamp; the release date is the one in releaseNotes.ts
  // so we prefer the latter when we have it.
  const matching = RELEASE_NOTES.find(r => r.tag === tag)
  const displayDate = matching?.date ?? (BUILD_INFO.buildDate !== '' ? BUILD_INFO.buildDate.slice(0, 10) : '')
  setText('release-date', displayDate !== '' ? t('popup.about.released', { date: displayDate }) : '')
}

function populateBuildInfo (): void {
  populateReleaseHeader()
  setText('version', BUILD_INFO.version)
  // version-name shows tag if at an exact release, else 'dev'
  setText('version-name', BUILD_INFO.tag !== '' ? `(${BUILD_INFO.tag})` : t('popup.about.dev'))

  setText('tag-describe', BUILD_INFO.tagDescribe)
  if (BUILD_INFO.tag !== '') {
    setHref('tag-link', `${BUILD_INFO.repoUrl}/releases/tag/${BUILD_INFO.tag}`)
  } else {
    // No exact tag — link to the commit's tree on that branch
    setHref('tag-link', `${BUILD_INFO.repoUrl}/tree/${BUILD_INFO.commitBranch}`)
  }

  setText('commit-short', BUILD_INFO.commitShort)
  setHref('commit-link', `${BUILD_INFO.repoUrl}/commit/${BUILD_INFO.commit}`)
  setText('commit-branch', BUILD_INFO.commitBranch !== 'unknown' ? `· ${BUILD_INFO.commitBranch}` : '')

  setText('build-date', BUILD_INFO.buildDate)
  setText('build-host', BUILD_INFO.buildHost !== 'unknown' ? `· ${BUILD_INFO.buildHost}` : '')
}

function renderWhatsNew (): void {
  const host = document.getElementById('whats-new')
  if (host == null) return
  const currentTag = releaseFamilyTag()
  // The newest entries are translated (releaseNotes.ts); a reader in another
  // language is told, once, why the rest are in English. English readers see no note.
  const olderNote = getLocale() !== 'en' && RELEASE_NOTES.length > TRANSLATED_RELEASES
    ? `<p class="release-older-note detail-dim">${esc(t('release.olderInEnglish'))}</p>`
    : ''
  const html = RELEASE_NOTES.map((entry, idx) => (idx === TRANSLATED_RELEASES ? olderNote : '') + renderReleaseEntry(entry, idx === 0 || entry.tag === currentTag)).join('')
  host.innerHTML = html
}

function renderReleaseEntry (entry: ReleaseEntry, openByDefault: boolean): string {
  const fixesHtml = entry.fixes.map(renderFix).join('')
  const openAttr = openByDefault ? ' open' : ''
  return `
    <details class="release-entry"${openAttr} data-tag="${esc(entry.tag)}">
      <summary>
        <span class="release-entry-tag">${esc(entry.tag)}</span>
        <span class="release-entry-date">${esc(entry.date)}</span>
        <span class="release-entry-summary">${esc(entry.summary)}</span>
      </summary>
      <ul class="release-fix-list">${fixesHtml}</ul>
    </details>
  `
}

function renderFix (fix: ReleaseFix): string {
  const verifyHref = fix.verifyFragment != null && fix.verifyFragment !== ''
    ? `${taggedLink(DEMO_URL, 'extension-release-notes')}#${esc(encodeURIComponent(fix.verifyFragment))}`
    : taggedLink(DEMO_URL, 'extension-release-notes')
  return `
    <li class="release-fix">
      <div class="release-fix-title">${esc(fix.title)}</div>
      <div class="release-fix-verify"><span class="release-fix-verify-label">${esc(t('popup.release.howToVerify'))}</span> ${esc(fix.howToVerify)}</div>
      <a class="release-fix-verify-link" href="${esc(verifyHref)}" target="_blank" rel="noopener">${esc(t('popup.release.openDemo'))}</a>
    </li>
  `
}

async function renderTrustListsTab (): Promise<void> {
  const host = document.getElementById('trustlists-content')
  if (host == null) return
  try {
    const tlis = await getTrustListInfos()
    if (tlis == null || tlis.length === 0) {
      host.innerHTML = `<p class="detail-dim">${esc(t('popup.trustlists.none'))}</p>`
      return
    }
    const totalEntities = tlis.reduce((sum, tli) => sum + (tli.entities_count ?? 0), 0)
    const summary = `<p class="trustlists-summary">${tPlural('popup.trustlists.summary.lists', tlis.length)} · ${tPlural('popup.trustlists.summary.entities', totalEntities)}</p>`
    const rows = tlis.map((tli) => {
      const displayName = esc(tli.name ?? t('popup.trustlists.unnamed'))
      // A trust list names its own website; only a plain web address becomes a link.
      const website = isWebLink(tli.website)
        ? `<a href="${esc(tli.website)}" target="_blank" rel="noopener">${esc(tli.website)}</a>`
        : tli.website?.length > 0 ? esc(tli.website) : `<span class="detail-dim">${esc(t('popup.trustlists.noWebsite'))}</span>`
      const lastUpdated = tli.last_updated != null && tli.last_updated !== ''
        ? esc(tli.last_updated.slice(0, 10))
        : `<span class="detail-dim">${esc(t('popup.trustlists.unknownDate'))}</span>`
      return `
        <li class="trustlist-row">
          <div class="trustlist-name">${displayName}</div>
          <div class="trustlist-meta">${tPlural('popup.trustlists.entities', tli.entities_count)} · ${t('popup.trustlists.updated', { date: lastUpdated })}</div>
          <div class="trustlist-desc">${esc(tli.description ?? '')}</div>
          <div class="trustlist-source">${t('popup.trustlists.source', { website })}</div>
        </li>
      `
    }).join('')
    host.innerHTML = `${summary}<ul class="trustlist-readonly">${rows}</ul>`
  } catch (err) {
    host.innerHTML = `<p class="validation-errors">${esc(t('popup.trustlists.loadFailed', { error: String((err as Error).message ?? err) }))}</p>`
  }
}

async function renderInitErrorBanner (): Promise<void> {
  const banner = document.getElementById('initErrorBanner')
  if (banner == null) return
  // chrome.storage.session is Chrome 102+. Use optional chain to no-op
  // on older Chromes; the banner stays hidden, which is correct since
  // the writer side also no-ops there.
  const stored = await chrome.storage.session?.get(['c2paInitError', 'trustListsInitError']) ?? {}
  const c2paErr = stored.c2paInitError as string | undefined
  const tlErr = stored.trustListsInitError as string | undefined
  if ((c2paErr == null || c2paErr === '') && (tlErr == null || tlErr === '')) return

  // Rebuilt from scratch each time, so a language change or a second writer never stacks copies.
  banner.replaceChildren()
  const parts: string[] = []
  if (c2paErr != null && c2paErr !== '') {
    const title = document.createElement('div')
    title.className = 'init-error-title'
    title.textContent = t('popup.initError.c2pa')
    banner.appendChild(title)
    const detail = document.createElement('div')
    detail.textContent = c2paErr
    banner.appendChild(detail)
    parts.push('c2pa')
  }
  if (tlErr != null && tlErr !== '') {
    const title = document.createElement('div')
    title.className = 'init-error-title'
    title.style.marginTop = parts.length > 0 ? '6px' : '0'
    title.textContent = t('popup.initError.trustLists')
    banner.appendChild(title)
    const detail = document.createElement('div')
    detail.textContent = tlErr
    banner.appendChild(detail)
  }
  banner.removeAttribute('hidden')
}

async function renderAnalyticsConsentBanner (): Promise<void> {
  const banner = document.getElementById('analyticsConsentBanner')
  if (banner == null) return

  const consent = await getAnalyticsConsent()
  if (consent !== 'unset') {
    banner.setAttribute('hidden', '')
    return
  }

  banner.removeAttribute('hidden')

  const btnYes = document.getElementById('consentBtnYes')
  const btnNo = document.getElementById('consentBtnNo')
  const linkOptions = document.getElementById('consentBannerOptionsLink')

  btnYes?.addEventListener('click', () => {
    void setAnalyticsConsent('granted')
    banner.setAttribute('hidden', '')
  })

  btnNo?.addEventListener('click', () => {
    void setAnalyticsConsent('denied')
    banner.setAttribute('hidden', '')
  })

  linkOptions?.addEventListener('click', (e) => {
    e.preventDefault()
    const optionsTabBtn = document.querySelector('.tab[data-tab="options"]') as HTMLButtonElement | null
    optionsTabBtn?.click()
  })
}

/**
 * Redraw everything the popup has already written, in the language now chosen.
 * Static markup comes from data-i18n attributes; generated parts are rebuilt.
 */
function relocalize (): void {
  localizeDocument(document)
  populateBuildInfo()
  renderWhatsNew()
  renderBadgeLegend()
  void renderInitErrorBanner()
  if (_emptyText != null) setEmptyText(_emptyText)
  for (const r of _payloads.values()) addValidationResult(r)
  drawPasteView()
  if (document.getElementById('trust-list-info')?.innerHTML !== '') void displayTrustListInfos()
  void renderTrustListsTab()
}

document.addEventListener('DOMContentLoaded', function (): void {
  localizeDocument(document)
  onLocaleChange(relocalize)
  wireLanguageSwitcher()
  void iconOnlyReady.then(renderBadgeLegend)
  populateBuildInfo()
  renderWhatsNew()
  void renderInitErrorBanner()
  void renderAnalyticsConsentBanner()
  // The Options-tab call to action ships as href="#" in the static markup and
  // is resolved here, so the surface tag lives in one place (constants.ts)
  // rather than being hand-written into HTML where it would drift.
  const trustedditLink = document.getElementById('trusteddit-link')
  if (trustedditLink instanceof HTMLAnchorElement) {
    trustedditLink.href = taggedLink(TRUSTEDDIT_LINK, 'extension-options')
  }
  // The popup can open in the millisecond window before c2pa.init or
  // initTrustlist resolves. Re-render the banner whenever the writers
  // touch the session storage keys we care about, so a delayed init
  // failure still becomes visible to the user.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && ('c2paInitError' in changes || 'trustListsInitError' in changes)) {
      void renderInitErrorBanner()
    }
    if (area === 'local' && 'analyticsConsent' in changes) {
      const consentToggle = document.getElementById('toggleAnalyticsConsent') as ToggleSwitch | null
      if (consentToggle != null) {
        consentToggle.checked = changes.analyticsConsent.newValue === 'granted'
      }
      if (changes.analyticsConsent.newValue !== 'unset') {
        const banner = document.getElementById('analyticsConsentBanner')
        banner?.setAttribute('hidden', '')
      }
    }
  })

  const autoScanToggle = document.getElementById('toggleAutoScan') as ToggleSwitch

  chrome.storage.local.get('autoScan', (result) => {
    autoScanToggle.checked = result.autoScan ?? AUTO_SCAN_DEFAULT
  })

  autoScanToggle.addEventListener('change', (event) => {
    const checked = (event as CustomEvent).detail.checked
    void chrome.storage.local.set({ autoScan: checked })
    void chrome.runtime.sendMessage({ action: MSG_AUTO_SCAN_UPDATED, data: checked })
  })

  // The extension's only automatic outbound request, so it is the user's to
  // switch on. No message to the background is needed: manifestStore.ts reads
  // the setting at the moment it would otherwise reach the network.
  const probeToggle = document.getElementById('toggleManifestStoreProbe') as ToggleSwitch

  chrome.storage.local.get(MANIFEST_STORE_PROBE_KEY, (result) => {
    probeToggle.checked = result[MANIFEST_STORE_PROBE_KEY] ?? MANIFEST_STORE_PROBE_DEFAULT
  })

  probeToggle.addEventListener('change', (event) => {
    const checked = (event as CustomEvent).detail.checked
    void chrome.storage.local.set({ [MANIFEST_STORE_PROBE_KEY]: checked })
  })

  // Opt-in live OCSP (#209): off until switched on. background.ts reads it per check.
  const liveOcspToggle = document.getElementById('toggleLiveOcsp') as ToggleSwitch | null
  if (liveOcspToggle != null) {
    chrome.storage.local.get(LIVE_OCSP_KEY, (result) => {
      liveOcspToggle.checked = result[LIVE_OCSP_KEY] ?? LIVE_OCSP_DEFAULT
    })
    liveOcspToggle.addEventListener('change', (event) => {
      void chrome.storage.local.set({ [LIVE_OCSP_KEY]: (event as CustomEvent).detail.checked === true })
    })
  }

  // Icon-only badges: a display preference, nothing leaves the browser. The
  // legend and the rows already listed are redrawn so the change is seen at once.
  const iconOnlyToggle = document.getElementById('toggleIconOnly') as ToggleSwitch | null
  if (iconOnlyToggle != null) {
    chrome.storage.local.get(ICON_ONLY_KEY, (result) => {
      iconOnlyToggle.checked = result[ICON_ONLY_KEY] ?? ICON_ONLY_DEFAULT
    })
    iconOnlyToggle.addEventListener('change', (event) => {
      const checked = (event as CustomEvent).detail.checked
      void chrome.storage.local.set({ [ICON_ONLY_KEY]: checked })
    })
  }
  // Registered after icon.ts's own listener, so isIconOnly() is already current.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(ICON_ONLY_KEY in changes)) return
    renderBadgeLegend()
    document.querySelectorAll<HTMLElement>('.v-row[data-status]').forEach((row) => {
      const img = row.querySelector<HTMLImageElement>('.v-status-icon')
      if (img != null) img.src = crIconDataUrl(row.dataset.status as Parameters<typeof crIconDataUrl>[0])
    })
  })

  const analyticsConsentToggle = document.getElementById('toggleAnalyticsConsent') as ToggleSwitch | null
  if (analyticsConsentToggle != null) {
    void getAnalyticsConsent().then((consent) => {
      analyticsConsentToggle.checked = consent === 'granted'
    })

    analyticsConsentToggle.addEventListener('change', (event) => {
      const checked = (event as CustomEvent).detail.checked
      void setAnalyticsConsent(checked ? 'granted' : 'denied')
    })
  }

  // Add event listeners to switch tabs
  const tabs = document.querySelectorAll('.tab')
  const tabContents = document.querySelectorAll('.tab-content')
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      // Remove active class from all tabs and tab contents
      tabs.forEach((t) => { t.classList.remove('active') })
      tabContents.forEach((c) => { c.classList.remove('active-content') })

      // Add active class to clicked tab and tab content
      tab.classList.add('active')
      const tabContentId = tab.getAttribute('data-tab') ?? ''
      document.getElementById(tabContentId)?.classList.add('active-content')

      // refresh the trust lists info in the option tab
      if (tabContentId === 'options') {
        void options_opened()
        const info = document.getElementById('trust-list-info')
        if (info !== null && info.innerHTML === '') {
          // Paint an immediate placeholder so the Options tab never
          // looks like it's forgotten to render trust lists (#59/#60 UX).
          info.innerHTML = `<p class="detail-dim">${esc(t('popup.trustlists.loading'))}</p>`
        }
        void displayTrustListInfos()
      }

      // Populate the new Trust Lists read-only tab when it becomes active.
      if (tabContentId === 'trustlists') {
        void renderTrustListsTab()
      }
    })
  })
  void showResults()
  // Pre-warm trust-list data so the Options tab is ready to render
  // as soon as it's selected, not after a perceptible delay (#59/#60).
  void displayTrustListInfos()
  // Pre-warm the new read-only Trust Lists tab too.
  void renderTrustListsTab()

  // rc13.1 / #66 — Wire the in-tab import controls (file + URL). These
  // duplicate the Options-tab inputs but live alongside the list UI so
  // users don't have to hunt for them.
  wireTrustListImportControls()
  wirePasteControl()
})

function wireTrustListImportControls (): void {
  const fileInput = document.getElementById('tl-file-input-trustlists') as HTMLInputElement | null
  const urlInput = document.getElementById('tl-url-input') as HTMLInputElement | null
  const fetchBtn = document.getElementById('tl-url-fetch') as HTMLButtonElement | null
  const statusEl = document.getElementById('tl-import-status') as HTMLDivElement | null

  const setStatus = (msg: string, tone: 'info' | 'ok' | 'error' = 'info'): void => {
    if (statusEl == null) return
    statusEl.textContent = msg
    statusEl.style.color = tone === 'ok' ? '#1f6a2c' : tone === 'error' ? '#7a1f1f' : '#666'
  }

  if (fileInput != null) {
    fileInput.addEventListener('change', (ev) => {
      const input = ev.target as HTMLInputElement
      const f = input.files?.[0]
      if (f == null) return
      setStatus(t('popup.trustlists.reading', { name: f.name }))
      const reader = new FileReader()
      reader.readAsText(f, 'UTF-8')
      reader.onload = () => {
        const contents = reader.result as string
        addTrustFile(contents)
          .then(async () => {
            await displayTrustListInfos()
            await renderTrustListsTab()
            setStatus(t('popup.trustlists.imported', { name: f.name }), 'ok')
            input.value = ''
          })
          .catch((err) => {
            setStatus(t('popup.trustlists.importFailed', { error: String((err as Error).message ?? err) }), 'error')
          })
      }
      reader.onerror = () => { setStatus(t('popup.trustlists.readFailed'), 'error') }
    })
  }

  if (fetchBtn != null && urlInput != null) {
    fetchBtn.addEventListener('click', () => {
      const url = urlInput.value.trim()
      if (url === '' || !/^https?:\/\//i.test(url)) {
        setStatus(t('popup.trustlists.badUrl'), 'error')
        return
      }
      setStatus(t('popup.trustlists.fetching', { url }))
      fetch(url, { credentials: 'omit' })
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          return await r.text()
        })
        .then(async (contents) => {
          await addTrustFile(contents)
          await displayTrustListInfos()
          await renderTrustListsTab()
          setStatus(t('popup.trustlists.importedFrom', { url }), 'ok')
          urlInput.value = ''
        })
        .catch((err) => { setStatus(t('popup.trustlists.fetchFailed', { error: String((err as Error).message ?? err) }), 'error') })
    })
  }
}

/**
 * Displays the validation results in the popup.
 * @returns {Promise<void>} A promise that resolves when the results are displayed.
 */
async function showResults (): Promise<void> {
  const activeBrowserTab = await chrome.tabs.query({ active: true, currentWindow: true })
  // Firefox for Android answers this query only in part and can return no tab
  // at all (the popup is itself a page there); that is "no tab", not a crash.
  const id = activeBrowserTab[0]?.id
  if (id == null) {
    setEmptyText(() => t('popup.noTab'))
    return
  }
  armScanTimeout()
  chrome.runtime.sendMessage({ action: MSG_REQUEST_C2PA_ENTRIES }).catch(() => {})
  chrome.tabs.sendMessage(id, { action: MSG_REQUEST_C2PA_ENTRIES, data: null })
    .catch(() => {
      // No content script in this tab: a browser page, the Web Store, a PDF
      // viewer, or a page loaded before the extension was installed. Say so,
      // rather than leaving the placeholder implying a scan is under way.
      setEmptyText(noContentScriptText)
    })
}

const noContentScriptText = (): string => t('popup.noContentScript')
/**
 * How long to wait for the first frame to answer before saying so. The content
 * script answers in milliseconds when it is there at all, so anything past this
 * means it is not coming.
 */
const SCAN_TIMEOUT = 6000

let _entriesRendered = 0
let _scanTimer: ReturnType<typeof setTimeout> | undefined
const _summaries = new Map<number, MSG_RESPONSE_C2PA_SUMMARY_PAYLOAD>()

/** The placeholder's words, kept as a function so a language change can say them again. */
let _emptyText: (() => string) | null = null

function setEmptyText (text: () => string): void {
  _emptyText = text
  const empty = document.getElementById('validationEmpty')
  if (empty == null) return
  empty.textContent = text()
  empty.style.display = _entriesRendered > 0 ? 'none' : ''
}

function armScanTimeout (): void {
  if (_scanTimer != null) clearTimeout(_scanTimer)
  _scanTimer = setTimeout(() => {
    if (_entriesRendered === 0 && _summaries.size === 0) {
      setEmptyText(noContentScriptText)
    }
  }, SCAN_TIMEOUT)
}

/** An entry reached the list, so the placeholder has served its purpose. */
function noteEntryRendered (): void {
  _entriesRendered++
  const empty = document.getElementById('validationEmpty')
  if (empty != null) empty.style.display = 'none'
}

function noteSummary (frameId: number, summary: MSG_RESPONSE_C2PA_SUMMARY_PAYLOAD): void {
  _summaries.set(frameId, summary)
  if (_scanTimer != null) clearTimeout(_scanTimer)

  if (_entriesRendered > 0) return

  const all = Array.from(_summaries.values())
  const pending = all.reduce((n, s) => n + s.pending, 0)
  if (pending > 0) {
    setEmptyText(() => tPlural('popup.checking', pending))
    return
  }
  const total = all.reduce((n, s) => n + s.total, 0)
  setEmptyText(total === 0
    ? () => t('popup.nothingFound')
    : () => t('popup.nothingListed'))
}

/*
 * inject.ts fills gaps in an entry with fixed English markers, so the entry
 * stays machine-stable across frames; they are put into words only here.
 */
const PAYLOAD_PLACEHOLDERS: Record<string, MessageKey> = {
  '(unknown signer)': 'inject.unknownSigner',
  '(untitled)': 'inject.untitled',
  '(unnamed manifest)': 'inject.unnamedManifest',
  '(unnamed)': 'inject.unnamed'
}

function shown (s: string): string {
  const key = PAYLOAD_PLACEHOLDERS[s]
  return key != null ? t(key) : s
}

// Escape untrusted strings before insertion into innerHTML (#59).
function esc (s: string | null | undefined): string {
  if (s == null) return ''
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
}

function statusLabel (r: MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD): { text: string, cls: string } {
  // 'unavailable' shares the red 'error' status code with a genuine integrity
  // failure but is a different claim, so it gets its own label. "Unchecked"
  // says we could not look; "Invalid" would say the file is broken.
  if (r.kind === 'unavailable') return { text: t('popup.status.unchecked'), cls: 'status-unavailable' }
  // Amber because its contents were not checked (a large file), not because of who signed it.
  if (r.kind === 'credentials' && r.detail === CONTENTS_NOT_CHECKED) return { text: contentsNotCheckedLabel(), cls: 'status-warning' }
  // Amber because a trusted signer's certificate expired: "Untrusted" would be false.
  if (r.kind === 'credentials' && r.detail === CERTIFICATE_EXPIRED) return { text: certificateExpiredLabel(), cls: 'status-warning' }
  switch (r.status) {
    case 'success':         return { text: t('popup.status.trusted'),   cls: 'status-success' }
    case 'warning':         return { text: t('popup.status.untrusted'), cls: 'status-warning' }
    case 'error':           return { text: t('popup.status.invalid'),   cls: 'status-error' }
    case 'ai-success':      return { text: t('popup.status.aiSigned'),  cls: 'status-ai-success' }
    case 'ai-error':        return { text: t('popup.status.aiError'),   cls: 'status-ai-error' }
    case 'revoked':         return { text: t('popup.status.revoked'),   cls: 'status-error' }
    case 'no-credentials':  return { text: t('popup.status.noLabel'),   cls: 'status-no-credentials' }
    case 'success-durable':    return { text: t('popup.status.trustedDurable'), cls: 'status-success' }
    case 'warning-durable':    return { text: t('popup.status.untrustedDurable'), cls: 'status-warning' }
    case 'error-durable':      return { text: t('popup.status.invalidDurable'), cls: 'status-error' }
    case 'ai-success-durable': return { text: t('popup.status.aiSignedDurable'), cls: 'status-ai-success' }
    case 'stripped':           return { text: t('popup.status.recovered'), cls: 'status-recovered' }
    case 'stripped-ai':        return { text: t('popup.status.recoveredAi'), cls: 'status-recovered-ai' }
    case 'stripped-unknown':   return { text: t('popup.status.recovered'), cls: 'status-recovered' }
    case 'unavailable':        return { text: t('popup.status.unchecked'), cls: 'status-unavailable' }
    default:                return { text: r.status,      cls: 'status-unknown' }
  }
}

function renderIngredientTree (ingredients: C2paEntryDetails['ingredients']): string {
  if (ingredients.length === 0) {
    return `<div class="ingredient-empty">${esc(t('popup.ingredients.none'))}</div>`
  }
  const rows = ingredients.map((ing) => {
    const thumb = ing.thumbnail != null && ing.thumbnail !== ''
      ? `<img class="ingredient-thumb" src="${esc(ing.thumbnail)}" alt="">`
      : '<div class="ingredient-thumb placeholder">?</div>'
    return `
      <li class="ingredient">
        ${thumb}
        <div class="ingredient-meta">
          <div class="ingredient-title">${esc(shown(ing.title))}</div>
          <div class="ingredient-dim">${esc(t('popup.ingredients.in', { format: ing.format, manifest: shown(ing.parentManifest) }))}</div>
        </div>
      </li>`
  }).join('')
  return `<ul class="ingredient-tree">${rows}</ul>`
}

/**
 * Rows already on screen, keyed by media URL.
 *
 * Entries stream in from every frame and a popup-triggered scan can re-report
 * a URL an earlier auto-scan already covered, so rows are replaced in place
 * rather than appended twice.
 */
const _rows = new Map<string, Element>()

/** Details panel for a file whose credentials we read. */
function credentialsDetails (c: C2paEntryDetails): string {
  const errorsSection = c.validationErrors.length > 0
    ? `<dt>${esc(t('popup.details.errors'))}</dt><dd class="validation-errors">${c.validationErrors.map((e) => `<div>${esc(e)}</div>`).join('')}</dd>`
    : ''

  const trustLine = c.trustListName != null
    ? `${esc(c.trustListName)}${c.trustListEntity != null ? ` · ${esc(c.trustListEntity)}` : ''}`
    : `<span class="detail-dim">${esc(t('popup.details.notInTrustList'))}</span>`

  const tsaLine = c.hasTSA
    ? `<span class="tsa-ok">${esc(t('popup.details.tsaPresent'))}</span>`
    : `<span class="detail-dim">${esc(t('popup.details.tsaAbsent'))}</span>`

  // "no" claimed the file is not AI-generated. What we actually know is
  // narrower: the signer declared nothing. An unsigned file, or one whose
  // manifest omits digitalSourceType, is not evidence of human authorship.
  const aiLine = c.isAIDetected
    ? `<span class="ai-flag">${esc(t('popup.details.aiDeclared'))}</span>`
    : `<span class="detail-dim">${esc(t('popup.details.aiNotDeclared'))}</span>`

  return `
        <dl>
          <dt>${esc(t('popup.details.signer'))}</dt>
          <dd>${esc(shown(c.signer))}</dd>
          <dt>${esc(t('popup.details.trustList'))}</dt>
          <dd>${trustLine}</dd>
          <dt>${esc(t('popup.details.certificate'))}</dt>
          <dd>${c.certIssuer != null ? (c.certSubject != null ? t('popup.details.issuedByTo.html', { issuer: esc(c.certIssuer), subject: esc(c.certSubject) }) : t('popup.details.issuedBy.html', { issuer: esc(c.certIssuer) })) : `<span class="detail-dim">${esc(t('popup.details.noChain'))}</span>`}</dd>
          <dt>${esc(t('popup.details.timestamp'))}</dt>
          <dd>${tsaLine}</dd>
          <dt>${esc(t('popup.details.ai'))}</dt>
          <dd>${aiLine}</dd>
          <dt>${esc(t('popup.details.manifests'))}</dt>
          <dd>${t('popup.details.manifestsValue.html', { count: c.manifestCount, active: esc(shown(c.activeManifest)) })}</dd>
          ${errorsSection}
        </dl>
        <div class="ingredient-header">${esc(t('popup.details.provenance'))}</div>
        <div class="popup-provenance"></div>
        <div class="ingredient-header">${esc(t('popup.details.ingredients', { count: c.ingredients.length }))}</div>
        ${renderIngredientTree(c.ingredients)}`
}

/**
 * Details panel for a file that carries no credentials, or that we could not
 * check. These two are kept textually distinct on purpose: telling a user a
 * signed file is unsigned because a fetch failed is the worst verdict a
 * verifier can get wrong.
 */
function verdictDetails (r: MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD): string {
  const body = r.kind === 'no-credentials'
    ? `<p>${esc(t('popup.details.noCredentials'))}</p>`
    : `<p>${t('popup.details.unavailable.html')}</p>
       <p class="detail-dim">${esc(r.detail ?? t('popup.details.unknownError'))}</p>`

  return `
        <div class="v-note">${body}</div>
        <dl>
          <dt>${esc(t('popup.details.source'))}</dt>
          <dd class="v-source">${esc(r.url)}</dd>
        </dl>`
}

/** The last answer for each URL, so the list can be redrawn in a new language. */
const _payloads = new Map<string, MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD>()

/**
 * A file name for the row. A name taken from a URL can hold a malformed escape
 * ("%zz", a cut-off "%E0%A4"), and decodeURIComponent throws on that; a row
 * must never fail to draw over its own title, so the name is then shown as is.
 */
function displayName (name: string): string {
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

/** One result row, not yet in the document. Shared by the page list and the pasted link. */
function validationRow (r: MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD): Element | null {
  // Status icon — same two-tone CR set as the in-page overlay, resolved from
  // the one definition in icon.ts so the popup and the page badge cannot drift.
  const icon = crIconDataUrl(r.status)

  const thumbSrc = (r.thumbnail != null && r.thumbnail !== '')
    ? r.thumbnail
    : chrome.runtime.getURL('icons/camera.svg')

  const { text: statusText, cls: statusCls } = statusLabel(r)
  const signer = r.credentials?.signer ?? null
  const name = displayName(r.name)
  const title = `Verifieddit · ${name} · ${statusText}${signer != null && signer !== '(unknown signer)' ? ` (${signer})` : ''}`

  // Unique id so each row's details panel can be toggled independently.
  const rowId = `v-${Math.random().toString(36).slice(2, 9)}`
  const rowCls = r.kind === 'credentials' ? 'v-row' : `v-row v-row-${r.kind}`

  const html = `
    <div class="${rowCls}" data-status="${esc(r.status)}" data-kind="${esc(r.kind)}" data-url="${esc(r.url)}" data-title="${esc(title)}">
      <button type="button" class="v-summary" data-target="${rowId}" aria-expanded="false">
        <img class="v-status-icon" src="${esc(icon)}" alt="${esc(statusText)}">
        <img class="v-thumb" src="${esc(thumbSrc)}" alt="">
        <div class="v-name">${esc(name)}</div>
        <span class="v-pill ${statusCls}">${esc(statusText)}</span>
        <span class="v-disclosure">▸</span>
      </button>
      <div class="v-details" id="${rowId}" hidden>
        ${r.credentials != null ? credentialsDetails(r.credentials) : verdictDetails(r)}
      </div>
    </div>
  `
  const wrap = document.createElement('template')
  wrap.innerHTML = html.trim()
  return wrap.content.firstElementChild
}

/** Open or close a row's details panel. */
function setRowOpen (node: Element, open: boolean): void {
  const btn = node.querySelector<HTMLButtonElement>('.v-summary')
  const panel = node.querySelector<HTMLElement>('.v-details')
  if (btn == null || panel == null) return
  if (open) {
    panel.removeAttribute('hidden')
    btn.setAttribute('aria-expanded', 'true')
    btn.classList.add('is-open')
  } else {
    panel.setAttribute('hidden', '')
    btn.setAttribute('aria-expanded', 'false')
    btn.classList.remove('is-open')
  }
}

/** Give a row that is now in the document its diagram and its open/close toggle. */
function wireRow (node: Element, r: MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD): void {
  // The graph is an object, so it cannot travel in the HTML string above; set
  // it as a property once the element is in the document. No graph means the
  // slot stays empty and the ingredient tree below carries the row, matching
  // the overlay's fallback.
  const provSlot = node.querySelector('.popup-provenance')
  if (provSlot != null) {
    const graph = r.credentials?.provenanceGraph
    if (graph != null && graph.nodes.length > 0) {
      const diagram = document.createElement('c2pa-provenance-graph') as HTMLElement & { graph?: unknown }
      diagram.graph = graph
      // The popup is a transient ~380px window, so "Full screen" has nowhere to
      // expand into: the API is refused and the CSS fallback's `inset: 0`
      // resolves against the popup the diagram already fills, which is why the
      // button looked dead. Ask for a real tab instead.
      diagram.setAttribute('fullscreen-mode', 'tab')
      diagram.addEventListener(OPEN_IN_TAB_EVENT, openDiagramInTab as EventListener)
      provSlot.appendChild(diagram)
    } else {
      provSlot.innerHTML = `<div class="ingredient-empty">${esc(t('popup.details.noGraph'))}</div>`
    }
  }
  const btn = node.querySelector<HTMLButtonElement>('.v-summary')
  const panel = node.querySelector<HTMLElement>('.v-details')
  if (btn != null && panel != null) {
    btn.addEventListener('click', () => {
      setRowOpen(node, panel.hasAttribute('hidden'))
    })
  }
}

function addValidationResult (r: MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD): void {
  _payloads.set(r.url, r)
  const validationEntries = document.getElementById('validationEntries')
  if (validationEntries == null) return
  const node = validationRow(r)
  if (node == null) return

  const existing = _rows.get(r.url)
  if (existing != null) {
    // A later, better answer for a URL we already listed (a popup scan
    // upgrading an auto-scan placeholder, say) replaces the row in place.
    existing.replaceWith(node)
  } else {
    validationEntries.appendChild(node)
  }
  if (existing == null) noteEntryRendered()
  _rows.set(r.url, node)
  wireRow(node, r)
}

/*
 * Check a link (#169). A phone has no right-click, so the popup takes a link:
 * pasteCheck.ts decides what is sent and turns the background's answer into the
 * same entry the page list shows; this part only draws it.
 */

let _pasteView: PasteView = { kind: 'idle' }
let _pasteBusy = false
/** Nothing is written until the stored memory has been read, or an early redraw would erase it. */
let _pasteRestored = false

function setPasteStatus (text: string, tone: 'busy' | 'error' | null): void {
  const status = document.getElementById('pasteStatus')
  if (status == null) return
  status.textContent = text
  if (tone == null) status.removeAttribute('data-tone')
  else status.setAttribute('data-tone', tone)
}

/**
 * Keep what was typed and what is shown in storage.session (PASTE_MEMORY_KEY in
 * pasteCheck.ts), so switching apps to copy a link loses neither. Session
 * storage is memory only, gone when the browser closes. Where the browser has
 * none, the popup simply starts empty.
 */
function rememberPaste (): void {
  if (!_pasteRestored) return
  const input = document.getElementById('pasteInput') as HTMLInputElement | null
  const memory = { text: input?.value ?? '', view: _pasteView }
  chrome.storage.session?.set({ [PASTE_MEMORY_KEY]: memory }).catch((error: unknown) => {
    console.debug('popup: could not keep the pasted link:', error)
  })
}

async function restorePaste (input: HTMLInputElement): Promise<void> {
  try {
    const stored = await chrome.storage.session?.get(PASTE_MEMORY_KEY).catch(() => undefined)
    const memory = restorePasteMemory(stored?.[PASTE_MEMORY_KEY])
    // The reader may have started typing, or a check may have begun, while storage answered.
    if (memory == null || input.value !== '' || _pasteView.kind !== 'idle') return
    input.value = memory.text
    _pasteView = memory.view
  } finally {
    _pasteRestored = true
    drawPasteView()
  }
}

function drawPasteView (): void {
  rememberPaste()
  const result = document.getElementById('pasteResult')
  const section = document.getElementById('pasteSection')
  const button = document.getElementById('pasteButton') as HTMLButtonElement | null
  const view = _pasteView
  section?.setAttribute('aria-busy', view.kind === 'busy' ? 'true' : 'false')
  if (button != null) button.disabled = view.kind === 'busy'
  result?.replaceChildren()

  switch (view.kind) {
    case 'idle':
      setPasteStatus('', null)
      return
    case 'busy':
      setPasteStatus(t('popup.paste.checking', { url: view.url }), 'busy')
      return
    case 'refused':
      // Said again from the text, so it follows a change of language.
      setPasteStatus(refusalOf(view.text) ?? '', 'error')
      return
    case 'failed':
      setPasteStatus(view.message, 'error')
      return
    case 'checked': {
      setPasteStatus('', null)
      if (result == null) return
      const node = validationRow(view.entry)
      if (node == null) return
      result.appendChild(node)
      wireRow(node, view.entry)
      // The reader asked about this one file, so its details are shown open.
      setRowOpen(node, true)
    }
  }
}

function showPasteOutcome (text: string, outcome: PasteOutcome): void {
  switch (outcome.state) {
    case 'refused':
      _pasteView = { kind: 'refused', text }
      break
    case 'failed':
      _pasteView = { kind: 'failed', message: outcome.message }
      break
    case 'checked':
      _pasteView = { kind: 'checked', entry: outcome.entry }
      break
  }
  drawPasteView()
}

async function submitPastedLink (text: string): Promise<void> {
  // The button is disabled while a check runs, which also stops Enter from
  // submitting (implicit submission needs an enabled default button); this
  // guard covers a second submit in the same tick.
  if (_pasteBusy) return
  const refusal = refusalOf(text)
  if (refusal != null) {
    showPasteOutcome(text, { state: 'refused', message: refusal })
    return
  }
  _pasteBusy = true
  // Show the address that is actually checked, not the words around it.
  const picked = pickPastedLink(text)
  _pasteView = { kind: 'busy', url: picked.ok ? picked.url : text.trim() }
  drawPasteView()
  try {
    // The background's existing verdict path, the one a page scan uses.
    const outcome = await checkPastedLink(text, { send: async (message) => await chrome.runtime.sendMessage(message) })
    showPasteOutcome(text, outcome)
  } finally {
    _pasteBusy = false
    if (_pasteView.kind === 'busy') {
      _pasteView = { kind: 'idle' }
      drawPasteView()
    }
  }
}

function wirePasteControl (): void {
  const form = document.getElementById('pasteForm') as HTMLFormElement | null
  const input = document.getElementById('pasteInput') as HTMLInputElement | null
  if (form == null || input == null) return
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void submitPastedLink(input.value)
  })
  input.addEventListener('input', rememberPaste)
  void restorePaste(input)
}

function createFileInputEventListener (callback: (fileContents: string) => void): (event: Event) => void {
  return function (event: Event): void {
    const eventTarget = event.target as HTMLInputElement
    if (eventTarget.files != null && eventTarget.files.length > 0) {
      const file = eventTarget.files[0]
      const reader = new FileReader()
      reader.readAsText(file, 'UTF-8')
      reader.onload = function (evt): void {
        const fileContents = evt?.target?.result as string
        callback(fileContents)
      }
    } else {
    }
  }
}

const trustFileInput = document.getElementById('trust-file-input') as HTMLInputElement
trustFileInput.addEventListener('change', createFileInputEventListener((fileContents: string): void => {
  try {
    // eslint-disable-next-line no-void
    void addTrustFile(fileContents).then(displayTrustListInfos)
  } catch (e) {
  }
}))

const tsaFileInput = document.getElementById('tsa-file-input') as HTMLInputElement
tsaFileInput.addEventListener('change', createFileInputEventListener((fileContents: string): void => {
  try {
    // eslint-disable-next-line no-void
    void addTSATrustFile(fileContents).then(displayTrustListInfos)
  } catch (e) {
  }
}))

/**
 * Displays the trust list info in the popup.
 */
async function displayTrustListInfos (): Promise<void> {
  try {
    const tlis = await getTrustListInfos()
    const trustListInfo = document.getElementById('trust-list-info') as HTMLDivElement | null
    if (trustListInfo == null) return
    trustListInfo.style.display = 'block'

    if (tlis == null || tlis.length === 0) {
      trustListInfo.innerHTML = `<p class="detail-dim">${esc(t('popup.import.noneLoaded'))}</p>`
      return
    }

    let listHtml = `<p><b>${esc(t('popup.import.active'))}</b></p><ul>`
    tlis.forEach((tli, index) => {
      const safeName = esc(tli.name ?? '')
      const safeWebsite = esc(tli.website ?? '')
      const listItem = isWebLink(tli.website)
        ? `<li><a href="${safeWebsite}" target="_blank" rel="noopener">${safeName}</a>`
        : `<li>${safeName}`
      listHtml += `${listItem} (<a href="#" class="delete-link" data-index="${index}">${esc(t('popup.import.delete'))}</a>)</li>`
    })
    listHtml += '</ul>'
    trustListInfo.innerHTML = listHtml
  } catch (err) {
    const trustListInfo = document.getElementById('trust-list-info')
    if (trustListInfo != null) {
      const p = document.createElement('p')
      p.className = 'validation-errors'
      p.textContent = t('popup.import.lookupFailed', { error: String((err as Error).message ?? err) })
      trustListInfo.replaceChildren(p)
    }
  }
}

// event listener for trust lists delete link
const trustListInfoElement = document.getElementById('trust-list-info')
if (trustListInfoElement !== null) {
  trustListInfoElement.addEventListener('click', function (event) {
    const target = event.target as HTMLElement
    if (target.classList.contains('delete-link')) {
      event.preventDefault() // Prevent default link action
      const index = target.getAttribute('data-index')
      if (index !== null) {
        void removeTrustList(parseInt(index))
          .then(async () => { await displayTrustListInfos() })
      }
    }
  })
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === MSG_RESPONSE_C2PA_ENTRIES) {
    addValidationResult(request.data as MSG_RESPONSE_C2PA_ENTRIES_PAYLOAD)
  }
  if (request.action === MSG_RESPONSE_C2PA_SUMMARY) {
    // Keyed by frame: a page with iframes answers once per frame, and each
    // frame's later summary supersedes its own earlier one, not its siblings'.
    noteSummary(sender.frameId ?? 0, request.data as MSG_RESPONSE_C2PA_SUMMARY_PAYLOAD)
  }
})

/**
 * Reopen a provenance chain in a real tab, in response to the diagram's
 * "Full screen" control.
 *
 * The graph travels through storage rather than the URL: it is far too big for
 * a query string, and it would then sit in browsing history. The tab is opened
 * only after the write resolves, otherwise the new page can boot and read the
 * key before it exists, which shows the empty state on a chain that is fine.
 */
function openDiagramInTab (event: Event): void {
  const graph = (event as CustomEvent<{ graph: ProvenanceGraph | null }>).detail?.graph
  if (graph == null) return

  void (async () => {
    try {
      await writeHandoff(DIAGRAM_HANDOFF_KEY, graph)
      await chrome.tabs.create({ url: chrome.runtime.getURL('diagram.html') })
      // The popup is dismissed the moment the tab takes focus. Closing it
      // explicitly keeps that from looking like a crash on slower machines.
      window.close()
    } catch (error: unknown) {
      console.debug('popup: could not open the provenance chain in a tab:', error)
    }
  })()
}

/**
 * The legend under the results: every badge beside its meaning in plain words.
 * Built from badgeArt.ts, the same source the page badge uses, so the picture
 * and the words cannot drift apart.
 */
function renderBadgeLegend (): void {
  const list = document.getElementById('badgeLegendList')
  if (list == null) return
  list.replaceChildren()
  for (const { status } of BADGE_LEGEND) {
    const { title, text } = explainBadge(status)
    const row = document.createElement('div')
    row.className = 'badge-legend-row'
    const img = document.createElement('img')
    img.src = badgeDataUrl(status, { iconOnly: isIconOnly() })
    img.alt = ''
    img.width = 28
    img.height = 28
    const words = document.createElement('div')
    const name = document.createElement('strong')
    name.textContent = title
    const meaning = document.createElement('p')
    meaning.textContent = text
    words.append(name, meaning)
    row.append(img, words)
    list.append(row)
  }
}
