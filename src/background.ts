/*
 *  Copyright (c) Microsoft Corporation.
 *  Licensed under the MIT license.
 */

import 'c2pa'
import { validateUrl as c2paValidateUrl } from './c2paProxy'
import { init as initTrustlist, checkTrustListInclusion, refreshTrustLists, checkTSATrustListInclusion, trustAnchorsPem, isTrustAnchorDer, trustAnchorIssuerOf } from './trustlist'
import { type C2paError, type C2paResult } from './c2pa'
// Value import, so it must come from the side-effect-free wire module: pulling
// it from './c2pa' would run the WASM engine's init() inside this service
// worker, where `Worker` is undefined.
import { toC2paErrorWire } from './c2paWire'
import { detectDurablePillars } from './durableCredentials'
import { computeVerdict } from './verdict'
import {
  extension_installed,
  extension_updated,
  verify_started,
  verify_completed,
  badge_scan,
  mapMediaType,
  mapVerificationResult,
  shouldEmitScanEvent,
  type MediaType
} from './analytics.js'
import {
  MSG_GET_ID, MSG_L3_INSPECT_URL, MSG_REMOTE_INSPECT_URL, MSG_FORWARD_TO_CONTENT, REMOTE_VALIDATION_LINK,
  MSG_VALIDATE_URL, AWAIT_ASYNC_RESPONSE, MSG_C2PA_RESULT_FROM_CONTEXT, AUTO_SCAN_DEFAULT, MSG_AUTO_SCAN_UPDATED,
  MSG_SET_MANIFEST_STORE_PROBE, MANIFEST_STORE_PROBE_KEY, MSG_OPEN_OVERLAY, PORT_OVERLAY_FRAME, MSG_RELAY_READY, MSG_CLAIM_OVERLAY_FRAME, MSG_RELAY_CLAIMED,
  TRUSTLIST_UPDATE_INTERVAL, MSG_REQUEST_C2PA_ENTRIES,
  REVOCATION_LIST_URL, REVOCATION_LIST_KEY, REVOCATION_LIST_ALARM, REVOCATION_LIST_INTERVAL, REVOCATION_LIST_URL_OVERRIDE_KEY,
  LIVE_OCSP_KEY, LIVE_OCSP_DEFAULT, LIVE_OCSP_URL
} from './constants'
import { devRevocationKeys, isDevFixtureBuild } from './revocationDevKeys'
import {
  appendCodes, loadRevocationList, refreshRevocationList, revocationCodesFor, revocationKeys,
  type ListStore, type StoredRevocationList
} from './revocationClient'
import { sendMessageToAllTabs } from './utils'

// Engine differences all live in one module now (#149). ENGINE_IN_BACKGROUND folds
// to a literal here — rollup propagates it across the module boundary and terser
// drops the dead branch, which package-firefox.mjs asserts on the built bundle.
import { ENGINE_IN_BACKGROUND, contextMenusApi } from './platform'
import { installVerifyMenu, retitleVerifyMenu, type VerifyClickInfo } from './contextMenu'
import { t, onLocaleChange } from './i18n'
// rc11.6 / #83 — Intentionally NOT importing verifiedditApi. rc12 shipped
// an anonymous cross-origin fallback that fired on every unsigned image;
// that is a security / privacy surface and must not run in production
// without per-install auth + user consent + server-side rate limits.
// Reintroducing any call here requires #83's acceptance criteria.
// import { validateImageUrl as apiValidate, isApiFailure, type RecoveredCredential } from './verifiedditApi'

// Catch initTrustlist rejection so an unhandled rejection in the SW
// (e.g. corrupt bundled JSON, storage quota) doesn't leave the service
// worker silent. The popup reads trustListsInitError from chrome.storage
// .session and renders a banner so the user sees what's wrong.
initTrustlist().catch((err) => {
  const message = err instanceof Error ? err.message : String(err)
  void chrome.storage.session?.set({ trustListsInitError: message })
})

chrome.runtime.onInstalled.addListener(function (details) {
  if (details.reason === 'install') {
    void extension_installed()
    void chrome.storage.local.set({ autoScan: AUTO_SCAN_DEFAULT })
  } else if (details.reason === 'update') {
    void extension_updated(details.previousVersion ?? 'unknown')
    // rc11.7 / #86 — one-shot migration to force auto-scan OFF for any
    // user who was silently stuck on the old rc<=11.6 build where
    // AUTO_SCAN=true was baked into the bundle as the install default.
    // Users who genuinely want auto-scan back on can re-enable via the
    // Options tab; doing so on every update would be rude, so we gate
    // on a one-shot marker.
    void chrome.storage.local.get('rc117AutoScanMigrationDone').then((stored) => {
      if (stored?.rc117AutoScanMigrationDone !== true) {
        void chrome.storage.local.set({ autoScan: false, rc117AutoScanMigrationDone: true })
      }
    })
  } else if (details.reason === 'chrome_update') {
  }
  // Context-menu creation now happens unconditionally at background startup
  // (see installVerifyMenu at the bottom of this file), which also covers install.
  // Calling it here too would race that and throw "duplicate id".
})

// The right-click menu, where the platform has one. Firefox for Android (#167)
// and Safari for iOS (#168) have no context menus API at all; there this is
// undefined, the item is simply absent, and the popup and auto-scan are the ways
// in. Never reach for chrome.contextMenus directly: at module scope a TypeError
// here would stop every listener below it from registering, the engine's included.
const verifyMenu = contextMenusApi()

// The menu keeps the words it was created with, so a language change (or the
// saved choice arriving after start-up) renames it.
onLocaleChange(() => { retitleVerifyMenu(verifyMenu, t('menu.verify')) })

function emitVerifyCompleted (c2paResult: C2paResult | C2paError, mediaType: MediaType): void {
  const isError = c2paResult instanceof Error
  let verdict: string | null = null
  let hasDurableBinding = false
  if (!isError) {
    const res = c2paResult as C2paResult
    const codes = res.manifestStore?.validationStatus ?? []
    const signed = (res.certChain?.length ?? 0) > 0 ||
      (res.manifestStore?.manifests?.length ?? 0) > 0
    const trusted = res.trustList != null
    verdict = computeVerdict({ codes, signed, trusted })
    hasDurableBinding = res.durablePillars?.durable ?? false
  }

  void verify_completed({
    result: mapVerificationResult(c2paResult, verdict),
    has_durable_binding: hasDurableBinding,
    media_type: mediaType
  })
}

function onVerifyMenuClicked (info: VerifyClickInfo, tab?: chrome.tabs.Tab): void {
  const url = info.srcUrl
  if (url == null) {
    return
  }

  void verify_started('context_menu')

  // The user asked: this is the one path that may look a stripped image up (#184).
  void validateUrl(url, true, info.frameUrl ?? info.pageUrl ?? tab?.url).then(c2paResult => {
    emitVerifyCompleted(c2paResult, mapMediaType(info.mediaType))

    // A thrown Error used to be dropped here with a bare `return`, so when the
    // engine failed to come up the user's explicit right-click produced no
    // badge, no toast and no error — indistinguishable from the extension not
    // being installed. Relay it instead; the content script has UI for it.
    //
    // toWire() is not cosmetic. Extension messaging is JSON-only, so an Error
    // instance arrives at the content script as `{}` — name, message and url all
    // gone. The no-manifest verdict survived only because c2pa.ts happens to
    // return a plain object rather than an Error.
    const payload = c2paResult instanceof Error ? toC2paErrorWire(c2paResult, url) : c2paResult
    const message = { action: MSG_C2PA_RESULT_FROM_CONTEXT, data: { url, c2paResult: payload, frame: info.frameId } }
    if (tab?.id != null) {
      chrome.tabs.sendMessage(tab.id, message).catch(() => { /* tab may not have a content-script listener */ })
    }
  })
}

/**
 * Overlay-frame relay ports, keyed by tab (#149).
 *
 * Each tab's overlay iframe opens a named port on load. This is the only way
 * the background can push a payload INTO that frame: `chrome.tabs.sendMessage`
 * reaches content scripts and nothing else, and a content script's
 * `chrome.runtime.sendMessage` does not reach a sibling extension frame under
 * Gecko. See src/platform.ts.
 *
 * Held in a plain Map rather than storage on purpose. The MV3 background is
 * torn down when idle, which disconnects every port anyway, so persisting the
 * map would only preserve stale handles; the frames reconnect on their side.
 */
const overlayFramePorts = new Map<number, chrome.runtime.Port>()
/** Ports that have connected but that no content script has claimed, by nonce. */
const unclaimedOverlayPorts = new Map<string, { tabId: number, port: chrome.runtime.Port }>()

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== PORT_OVERLAY_FRAME) return
  const tabId = port.sender?.tab?.id
  // Tell the frame what we resolved, including when we resolved nothing. A port
  // that connects but cannot be routed looks identical to a healthy one from the
  // frame's side, and that ambiguity is what made #149 so hard to see.
  const nonce = crypto.randomUUID()
  try {
    port.postMessage({ action: MSG_RELAY_READY, data: { tabId: tabId ?? null, nonce } })
  } catch { /* frame torn down between connect and now */ }
  if (tabId == null) {
    // Without a tab we cannot route a payload back, and guessing would risk
    // showing one tab's verdict over another's media.
    console.debug('background: overlay-frame port with no tab id, ignoring')
    return
  }
  // Not routed yet. iframe.html is web-accessible, so this port may belong to a
  // copy a page framed for itself. It is routed only once the content script
  // claims its nonce (MSG_CLAIM_OVERLAY_FRAME below).
  unclaimedOverlayPorts.set(nonce, { tabId, port })
  port.onDisconnect.addListener(() => {
    unclaimedOverlayPorts.delete(nonce)
    // Only clear our own entry — a reconnect may already have replaced it.
    if (overlayFramePorts.get(tabId) === port) overlayFramePorts.delete(tabId)
  })
})

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender?.tab?.id
  const action = message.action
  const data = message.data

  // The content script vouches for the panel frame it created. Only then is
  // that frame's port routed. The nonce must belong to a port in the same tab.
  if (action === MSG_CLAIM_OVERLAY_FRAME) {
    const claimed = typeof data === 'string' ? unclaimedOverlayPorts.get(data) : undefined
    // Only the top page's content script may claim: the extension runs in every
    // frame, and a frame inside the page must not take the page's channel.
    if (claimed != null && tabId != null && claimed.tabId === tabId && sender.frameId === 0) {
      unclaimedOverlayPorts.delete(data as string)
      overlayFramePorts.set(tabId, claimed.port)
      // Tell the frame, so it stops asking and so the state can be observed.
      try { claimed.port.postMessage({ action: MSG_RELAY_CLAIMED, data: { tabId } }) } catch { /* frame gone */ }
    } else if (tabId != null && typeof data === 'string' && overlayFramePorts.get(tabId) != null && sender.frameId === 0) {
      // A repeat of a claim already honoured (the frame asks until it hears
      // back, and the first answer may have crossed with the next question).
      try { overlayFramePorts.get(tabId)?.postMessage({ action: MSG_RELAY_CLAIMED, data: { tabId } }) } catch { /* frame gone */ }
    }
    return
  }

  // Some requests are honoured only from the extension's own pages (popup,
  // options, the panel frame), never on the say-so of a script in a web page.
  const fromOwnPage = typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''))

  if (action === MSG_GET_ID) {
    sendResponse({ tab: tabId, frame: sender.frameId })
  }

  // Opening a tab is asked for only by the panel's own Inspect button.
  if (action === MSG_L3_INSPECT_URL && fromOwnPage) {
    // Open verifieddit.com with the image URL pre-populated via ?url=.
    // (#74) Replaces the upstream "paste into Microsoft Content Integrity's
    // HTMLInputElement via MutationObserver" dance, which was tied to
    // Microsoft's page DOM and is no longer the target validator page.
    void openOrSwitchToTab(data as string)
  }

  if (action === MSG_FORWARD_TO_CONTENT && tabId != null) {
    chrome.tabs.sendMessage(tabId, data).catch(() => { /* content script may be absent on this tab */ })
  }

  if (action === MSG_REQUEST_C2PA_ENTRIES) {
    void verify_started('popup')
  }

  // #149 — relay a badge click's payload to this tab's overlay iframe. The
  // content script cannot reach that frame itself on Gecko, so the hop through
  // here is what makes the overlay open on both engines.
  if (action === MSG_OPEN_OVERLAY && tabId != null) {
    const port = overlayFramePorts.get(tabId)
    if (port == null) {
      // The frame has not connected yet, or the background restarted before it
      // reconnected. Dropping is correct: a click is a live user gesture and a
      // late overlay over changed page content is worse than none.
      console.debug('background: no overlay-frame port for tab', tabId)
      return
    }
    try {
      port.postMessage({ action: MSG_OPEN_OVERLAY, data })
    } catch (error: unknown) {
      // postMessage throws synchronously on a port disconnected since lookup.
      overlayFramePorts.delete(tabId)
      console.debug('background: overlay-frame port dead, dropped payload:', error)
    }
  }

  if (action === MSG_VALIDATE_URL) {
    const shouldEmit = shouldEmitScanEvent(sender?.tab?.id, Date.now())
    if (shouldEmit) {
      void verify_started('auto_scan')
      void badge_scan()
    }
    // Flatten Errors before they cross the port — see C2paErrorWire in c2pa.ts.
    // The page asking decides what may be fetched for it (fetchGuard.ts).
    // From the extension's own page this is the popup's Check a link (#169):
    // the reader asked for this one file, exactly as with right-click Verify, so
    // it is checked as asked (large files in full, redirects followed). A web
    // page's content script never passes fromOwnPage.
    void validateUrl(data as string, fromOwnPage, sender.url ?? sender.tab?.url)
      .then((result) => {
        if (shouldEmit) {
          // media_type is not known on this path (the content script sends only a URL)
          emitVerifyCompleted(result, mapMediaType(null))
        }
        sendResponse(result instanceof Error ? toC2paErrorWire(result, data as string) : result)
      })
    return AWAIT_ASYNC_RESPONSE
  }

  if (action === MSG_AUTO_SCAN_UPDATED && fromOwnPage) {
    void chrome.storage.local.set({ autoScan: data })
    void sendMessageToAllTabs({ action: MSG_AUTO_SCAN_UPDATED, data })
  }

  // Consent for the manifest-store probe, given from the overlay or the popup.
  // Stored only; nothing is probed retroactively, so turning it on never
  // reaches the network for media the user already looked at.
  if (action === MSG_SET_MANIFEST_STORE_PROBE && fromOwnPage) {
    void chrome.storage.local.set({ [MANIFEST_STORE_PROBE_KEY]: data === true })
  }
})

/** Production key, plus the fixture keys in a dev or E2E build only (the constant folds away in a store build). */
function activeRevocationKeys (): Record<string, JsonWebKey> {
  return revocationKeys(devRevocationKeys())
}

const revocationStore: ListStore = {
  get: async () => (await chrome.storage.local.get(REVOCATION_LIST_KEY))[REVOCATION_LIST_KEY] as StoredRevocationList | undefined,
  set: async (value) => { await chrome.storage.local.set({ [REVOCATION_LIST_KEY]: value }) }
}

/** Download the signed revocation list; a failed or unverifiable download keeps the last good one (#209). */
async function refreshRevocationListNow (): Promise<void> {
  let url = REVOCATION_LIST_URL
  if (isDevFixtureBuild()) {
    // Dev and E2E builds only: folds to false in a store build.
    const override = (await chrome.storage.local.get(REVOCATION_LIST_URL_OVERRIDE_KEY))[REVOCATION_LIST_URL_OVERRIDE_KEY]
    if (typeof override === 'string' && override !== '') url = override
  }
  await refreshRevocationList({ url, keys: activeRevocationKeys(), store: revocationStore })
}

/**
 * Judge the signer chain against the kept revocation list, and, if the person
 * switched it on, ask for a live OCSP answer. Adds validation codes; never
 * removes one and never fails the check (#209).
 */
async function applyRevocationChecks (result: C2paResult): Promise<void> {
  const chain = (result.certChain ?? []).map((c) => c.der).filter((d): d is string => typeof d === 'string' && d !== '')
  if (chain.length === 0 || result.manifestStore == null) return
  try {
    const list = await loadRevocationList(revocationStore, activeRevocationKeys())
    const live = (await chrome.storage.local.get(LIVE_OCSP_KEY))[LIVE_OCSP_KEY] ?? LIVE_OCSP_DEFAULT
    const added = await revocationCodesFor({
      chain, list, live: live === true, ocspUrl: LIVE_OCSP_URL, isAnchor: (d) => isTrustAnchorDer(d), issuerOf: trustAnchorIssuerOf
    })
    result.manifestStore.validationStatus = appendCodes(result.manifestStore.validationStatus ?? [], added)
  } catch { /* revocation is extra evidence: its failure changes nothing */ }
}

async function validateUrl (url: string, recover = false, pageUrl?: string): Promise<C2paResult | C2paError> {
  const c2paResult = await c2paValidateWithRetry(url, recover, pageUrl);

  if (c2paResult instanceof Error) {
    // rc11.6 / #83 — removed the anonymous cross-origin verifieddit.com
    // API fallback that rc12 shipped here. See issue #83 for context.
    return c2paResult;
  }

  
  // Check trust list inclusion
  c2paResult.trustList = await checkTrustListInclusion(c2paResult.certChain ?? []);

  // Check TSA trust list inclusion if TST tokens exist
  const hasTimestamp = c2paResult.tstTokens != null && c2paResult.tstTokens.length > 0;
  if (hasTimestamp) {
    const tstToken = c2paResult.tstTokens![0]; // TODO: for each token
    c2paResult.tsaTrustList = await checkTSATrustListInclusion(tstToken.certChain ?? []);
  } else {
  }

  await applyRevocationChecks(c2paResult)

  // Durable Content Credentials — the "3 pillars" verdict (offline detection).
  //   P1 signed & timestamped : a COSE cert chain + an RFC 3161 timestamp token
  //   P2 durable watermark    : a c2pa.soft_binding assertion is present
  //   P3 cloud-recoverable    : registered in the manifest store (soft binding)
  const signed = (c2paResult.certChain?.length ?? 0) > 0;
  c2paResult.durablePillars = detectDurablePillars({
    signed,
    hasTimestamp,
    assertionLabels: c2paResult.assertionLabels,
    // P3 'verified' only when the offscreen byBinding probe found the credential
    // registered in the manifest store.
    manifestStoreVerified: c2paResult.manifestStoreVerified,
    confirmedBy: c2paResult.durableRegistries,
    registryRecord: c2paResult.registryRecord
  });

  // rc11.6 / #83 — removed the anonymous cross-origin verifieddit.com
  // API fallback that rc12 shipped here. Reintroducing the path requires
  // per-install auth + server-side rate limiting + user consent per #83.

  return c2paResult;
}

// rc11.6 / #83 — synthesiseRecoveredC2paResult helper removed along with the
// anonymous cross-origin API calls. When the per-install auth story lands
// (tracked in #83 follow-up), reintroduce this together with the call sites.

async function openOrSwitchToTab (imageUrl: string): Promise<chrome.tabs.Tab> {
  // Build the Verifieddit /check URL with the image URL as a query parameter.
  // (#74) Always open a NEW tab — reusing the existing tab loses the previous
  // inspection, and matching a pre-existing tab by REMOTE_VALIDATION_LINK
  // exactly no longer works once the URL carries per-image query params.
  const target = new URL(REMOTE_VALIDATION_LINK)
  target.searchParams.set('url', imageUrl)
  // Name the surface that sent the user here. Disclosed in verifieddit.com
  // privacy policy 2.8, published before this shipped.
  target.searchParams.set('src', 'extension-panel')
  return await chrome.tabs.create({ url: target.toString() })
}

// Offscreen document that hosts the c2pa engine (issue #134). The MV3 service
// worker cannot create a Web Worker or parse a DOM, both of which the c2pa
// toolkit requires. offscreen.html loads c2pa.js, which runs createC2pa() and
// registers the MSG_C2PA_VALIDATE_URL handler this SW routes validation to.
// (Restored after f0e5a60 deleted offscreen.html/.ts as "dead code", which
// silently disabled all manifest validation.)
async function ensureOffscreen (): Promise<void> {
  // chrome.offscreen is Chrome-only; Firefox and Safari run the engine in their
  // background page.
  //
  // ENGINE_IN_BACKGROUND is inlined by rollup's replace plugin (see makePlugins
  // in rollup.config.js), so on the Gecko and Safari builds terser folds this to
  // `return` and drops the whole body. That matters beyond dead weight: AMO's validator
  // reports every textual `chrome.offscreen` reference as UNSUPPORTED_API even
  // when it is guarded at runtime, so the identifier has to be absent from the
  // shipped bundle, not merely unreachable.
  if (ENGINE_IN_BACKGROUND) return
  if (typeof chrome === 'undefined' || chrome.offscreen === undefined) return
  try {
    if (await chrome.offscreen.hasDocument()) return
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.DOM_PARSER, chrome.offscreen.Reason.WORKERS],
      justification: 'Parse C2PA manifest DOM and run WebAssembly verification in a Web Worker (both forbidden in MV3 service workers).'
    })
  } catch (error) {
    // createDocument races against an existing document; only that is benign.
    const msg = error instanceof Error ? error.message : String(error)
    if (!/already|single offscreen/i.test(msg)) {
      console.error('Failed to create offscreen document', error)
    }
  }
}

// Validate via the offscreen engine, ensuring it exists and is initialized.
// The offscreen document initializes c2pa asynchronously on load, so a request
// that arrives first may get "C2PA not initialized" (or no listener yet); retry
// briefly before giving up.
async function c2paValidateWithRetry (url: string, recover = false, pageUrl?: string): Promise<C2paResult | C2paError> {
  await ensureOffscreen()
  // The offscreen document cannot read chrome.storage, so the opt-in for the
  // online durable check is read here and travels with the request. Read it
  // fresh each time: the person may have just switched it.
  const probe = await chrome.storage.local.get(MANIFEST_STORE_PROBE_KEY)
    .then((r) => r?.[MANIFEST_STORE_PROBE_KEY] === true)
    .catch(() => false)
  // The anchors travel with the request too, so the engine can judge a stapled
  // OCSP answer (#209). Rebuilt each time: the person may have imported a list.
  const anchors = trustAnchorsPem()
  let last: C2paResult | C2paError | undefined
  for (let attempt = 0; attempt < 30; attempt++) {
    const result = await c2paValidateUrl(url, recover, probe, pageUrl, false, anchors).catch(() => undefined)
    last = result
    const notReady = result == null ||
      (result as C2paError)?.message === 'C2PA not initialized'
    if (!notReady) return result as C2paResult | C2paError
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  const message = (last as C2paError)?.message ?? t('error.engineNotReady')
  const err = new Error(message) as C2paError
  err.url = url
  return err
}

// trust list refresh alarm (run once a day) TODO: create an option
function setupTrustListRefreshAlarm (): void {
  void chrome.alarms.create('trustListRefreshAlarm', { delayInMinutes: 1, periodInMinutes: TRUSTLIST_UPDATE_INTERVAL })
}

function setupRevocationListAlarm (): void {
  void chrome.alarms.create(REVOCATION_LIST_ALARM, { delayInMinutes: 1, periodInMinutes: REVOCATION_LIST_INTERVAL })
  void refreshRevocationListNow().catch(() => {})
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === REVOCATION_LIST_ALARM) {
    void refreshRevocationListNow().catch(() => {})
  }
  if (alarm.name === 'trustListRefreshAlarm') {
    refreshTrustLists()
      .then(() => {})
      .catch((error) => {})
  }
})

chrome.runtime.onInstalled.addListener(() => {
  setupTrustListRefreshAlarm()
  setupRevocationListAlarm()
  void ensureOffscreen()
})

chrome.runtime.onStartup.addListener(() => {
  setupTrustListRefreshAlarm()
  setupRevocationListAlarm()
  void ensureOffscreen()
})

// Also create the offscreen engine eagerly whenever the service worker spins
// up (onStartup does not fire on SW wake), so validation is ready on first use.
void ensureOffscreen()

// MV3 context menus do NOT survive a background restart, and the background is
// torn down and respawned constantly, so the item is recreated on every start
// (see installVerifyMenu). A no-op where the platform has no context menus.
installVerifyMenu(verifyMenu, () => t('menu.verify'), onVerifyMenuClicked)
