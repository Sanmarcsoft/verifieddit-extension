/*
 *  Copyright (c) Microsoft Corporation.
 *  Licensed under the MIT license.
 */

/**
 * Single owner of "what differs between Chrome, Firefox and Safari".
 *
 * Before this module the engine differences were scattered across four places
 * with no common owner: the Firefox manifest, the `c2paProxy -> c2pa` rollup
 * alias, the `BROWSER_TARGET` build flag read inline in background.ts, and
 * (#149) the messaging path that reaches the overlay iframe. Answering "what
 * differs between the two builds?" meant grepping four unrelated files and
 * hoping the list was complete. It was not: #149 shipped a packaged, linter-
 * clean Gecko build whose overlay never opened.
 *
 * Everything engine-specific that lives in `src/` belongs here, behind a name
 * that says what the capability IS rather than which browser has it.
 *
 * Known engine differences, and where each is handled:
 *
 * | Difference                          | Owner                                |
 * |-------------------------------------|--------------------------------------|
 * | Manifest shape (MV3 dialects)       | `src/manifest.{chrome,firefox,safari}.v3.json` |
 * | c2pa entry point (proxy vs direct)  | rollup alias, `rollup.config.js`     |
 * | `chrome.offscreen` availability     | `ENGINE_IN_BACKGROUND` below, used by background.ts |
 * | runtime.sendMessage frame fan-out   | `RUNTIME_MESSAGE_REACHES_SIBLING_FRAMES` below |
 * | Right-click menu (none on iOS or Android) | `contextMenusApi()` below, used via contextMenu.ts |
 * | Extension URL scheme                | `safari-web-extension:` in mediaRecord.ts and the c2pa-web worker patch |
 * | MIME type of the packaged .wasm     | not application/wasm on Safari: wasmModule.ts compiles the bytes |
 * | Usage statistics                    | inert on Safari: analytics.ts and the relay accept chrome and firefox only |
 * | runtime.Port lifetime (WebKit closes a port whose object is collected) | `src/relayPort.ts`, used by overlayFrame.ts (#176) |
 *
 * Safari (#168) is one bundle for two platforms. macOS Safari and iOS Safari
 * load the same files, so anything that differs between them cannot be a build
 * flag; it is a run-time capability, checked where it is used. Apple says so
 * directly: "iOS doesn't support some APIs. To prevent throwing exceptions,
 * check for the existence of APIs in iOS before using them."
 * (Optimizing your web extension for Safari.)
 *
 * Firefox for Android (#167) runs the same Gecko bundle as desktop, so its gaps
 * cannot be build flags: they are runtime capabilities, read off the extension
 * namespace. What this extension calls, checked against MDN browser-compat-data
 * 8.1.8 (`webextensions`, `firefox_android.version_added`):
 *
 * | API the extension calls                   | Android | Handled by                       |
 * |-------------------------------------------|---------|----------------------------------|
 * | contextMenus / menus                      | no      | `contextMenusApi()`              |
 * | offscreen                                 | no      | `IS_FIREFOX`, not in Gecko bundle |
 * | tabs.query (active, currentWindow, url)   | 85, partial: "may only return a subset" | utils.ts reads `[0]?.id`; popup.ts showResults still indexes `[0].id` unguarded (the popup is #169's to change) |
 * | tabs.create, tabs.sendMessage             | 54      | nothing needed                   |
 * | storage.local, storage.onChanged          | 48      | nothing needed                   |
 * | storage.session                           | 115     | manifest floor (gecko_android)   |
 * | runtime.* (sendMessage, connect, onConnect, onMessage, getURL, getManifest, lastError) | 48 | nothing needed |
 * | runtime.onInstalled, runtime.onStartup    | 52      | nothing needed                   |
 * | alarms                                    | 48      | nothing needed                   |
 *
 * Not called anywhere in src/, so no guard is needed and none is added:
 * windows (Android: no), downloads (Android: removed in 79), notifications,
 * scripting, permissions. The export buttons save through an `<a download>`
 * link, a web API, not `downloads`.
 */

// Build-time browser target, inlined by rollup's replace plugin so the branches
// below are constant-folded rather than evaluated at runtime. 'chrome' is the
// default; the Gecko bundle is built with 'firefox' and the Safari one with 'safari'.
//
// The `: string` annotation is load-bearing. `replace` runs ahead of rpt2, so
// TypeScript sees the already-substituted literal and rejects the comparison as
// non-overlapping (TS2367). Widening to string keeps the check legal for tsc
// while leaving terser a literal it can still fold away.
const BROWSER_TARGET: string = process.env.BROWSER_TARGET ?? 'chrome'

/**
 * True on the Gecko bundle.
 *
 * Consumers must keep using this as a plain `if (IS_FIREFOX) return` guard and
 * nothing cleverer. Rollup propagates the literal across the module boundary and
 * terser then drops the dead branch entirely, which is required rather than
 * merely tidy: AMO's validator reports every *textual* `chrome.offscreen`
 * reference as UNSUPPORTED_API even when it is unreachable at runtime, so the
 * identifier has to be absent from the shipped bundle. `scripts/package-firefox.mjs`
 * asserts this on the built artifact.
 */
export const IS_FIREFOX = BROWSER_TARGET === 'firefox'

/** True on the Safari bundle, for both macOS and iOS (#168). */
export const IS_SAFARI = BROWSER_TARGET === 'safari'

/**
 * Whether the c2pa engine runs in the background page itself rather than in a
 * `chrome.offscreen` document.
 *
 * Chrome's MV3 background is a service worker, which can neither start a Web
 * Worker nor parse a DOM, so the engine lives in an offscreen document. Firefox
 * and Safari have no `chrome.offscreen` at all, and both give an MV3 extension
 * a non-persistent background *page*, which can host the engine directly.
 * Apple: "Your background page must be nonpersistent or you must declare your
 * background script as a service worker if you're using manifest version 3."
 *
 * Same contract as IS_FIREFOX: use it only as a plain `if (ENGINE_IN_BACKGROUND)
 * return` guard, so terser drops the offscreen code from these bundles.
 * `scripts/check-safari-bundle.mjs` asserts the identifier is absent from every
 * file of dist/safari, and package-firefox.mjs does the same for Gecko.
 */
export const ENGINE_IN_BACKGROUND = IS_FIREFOX || IS_SAFARI

/**
 * Whether `chrome.runtime.sendMessage()` from a content script is delivered to
 * an extension page hosted as an iframe **in the same tab** (#149).
 *
 * Chrome fans a runtime message out to every extension context holding a
 * `runtime.onMessage` listener: service worker, popup, options page, and
 * embedded extension pages. Gecko does not deliver to the embedded frame. The
 * send resolves without throwing, so the failure is completely silent: the
 * click registers, no error surfaces anywhere, and the overlay simply never
 * opens.
 *
 * Nothing in the codebase should branch on this. It exists to name the
 * difference and to point at the fix, because the tempting shape ("just
 * sendMessage, it works in Chrome") is exactly what shipped a dead UI to a
 * packaged build. The overlay payload is relayed through the background over a
 * named port instead (see PORT_OVERLAY_FRAME in constants.ts), which is one
 * code path that is correct on both engines.
 */
export const RUNTIME_MESSAGE_REACHES_SIBLING_FRAMES = !IS_FIREFOX

/**
 * `chrome.contextMenus` where the engine has it, `undefined` where it does not.
 *
 * Firefox for Android has no menus API under either name (BCD
 * `webextensions.api.menus`: `firefox_android: false`), and neither has Safari
 * for iOS (Apple, Assessing your Safari web extension's browser compatibility:
 * "contextMenus, menus: Not supported in iOS"; BCD `safari_ios: false`). Touching
 * `chrome.contextMenus.onClicked` there is a TypeError, and at the top of the
 * background script that one throw stops every listener registered after it,
 * the engine's message handler included: no badge would ever appear. So the
 * right-click path is reached only through this function, and on Android the
 * entry points are the toolbar popup and auto-scan.
 *
 * A runtime check rather than a build flag, because one Gecko bundle serves
 * desktop and Android, and one Safari bundle serves macOS and iOS. The shape is checked, not just the presence, so a stub
 * namespace cannot pass for the real thing.
 *
 * @param ns the extension namespace; defaults to `globalThis.chrome`, and is a
 *           parameter so tests can hand in one without the API.
 */
export function contextMenusApi (ns: unknown = (globalThis as { chrome?: unknown }).chrome): typeof chrome.contextMenus | undefined {
  if (ns == null || typeof ns !== 'object') return undefined
  let api: Partial<typeof chrome.contextMenus> | undefined
  try {
    api = (ns as { contextMenus?: unknown }).contextMenus as Partial<typeof chrome.contextMenus> | undefined
  } catch {
    // A getter that throws is as good as absent.
    return undefined
  }
  if (api == null || typeof api !== 'object') return undefined
  const usable = typeof api.create === 'function' &&
    typeof api.removeAll === 'function' &&
    typeof api.onClicked?.addListener === 'function'
  return usable ? api as typeof chrome.contextMenus : undefined
}
