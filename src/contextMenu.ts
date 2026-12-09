/*
 *  Copyright (c) Microsoft Corporation.
 *  Licensed under the MIT license.
 */

/**
 * The right-click "Verify with Verifieddit" item.
 *
 * Every function here takes the API as a parameter and treats `undefined` as
 * "this platform has no context menus" (Firefox for Android #167, Safari for
 * iOS #168). The caller
 * gets the API from `contextMenusApi()` in src/platform.ts and never touches
 * `chrome.contextMenus` itself, so the absence is a missing menu item and not a
 * TypeError that takes the background script down with it.
 */

type ContextMenus = typeof chrome.contextMenus
/** What a click on the item reports. Named here so callers need not spell the API. */
export type VerifyClickInfo = chrome.contextMenus.OnClickData
type VerifyClickHandler = (info: VerifyClickInfo, tab?: chrome.tabs.Tab) => void

/** The item's id. Published builds used this one, so it must not change. */
export const VERIFY_MENU_ID = 'validateMediaElement'

function createVerifyItem (api: ContextMenus, title: string): void {
  api.create({
    id: VERIFY_MENU_ID,
    title,
    contexts: ['audio', 'image', 'video'],
    documentUrlPatterns: ['<all_urls>']
  })
}

/**
 * Install the Verify item and its click handler. Returns whether it did.
 *
 * MV3 context menus do NOT survive a background restart, and the background is
 * torn down and respawned constantly, so this runs on every start rather than
 * only in onInstalled. removeAll first avoids the duplicate-id error; if
 * removeAll itself is unavailable the item is created directly.
 *
 * Never throws. This runs at the top level of the background script, where one
 * throw would stop every listener registered after it, so an API that exists
 * but refuses (Safari #168) costs the menu item and nothing else.
 *
 * @param title read when the item is created, so a language chosen in the
 *              meantime is the one shown.
 */
export function installVerifyMenu (api: ContextMenus | undefined, title: () => string, onVerify: VerifyClickHandler): boolean {
  if (api === undefined) return false
  try {
    api.onClicked.addListener(onVerify)
  } catch (error: unknown) {
    console.debug('contextMenu: no click listener, menu not installed:', error)
    return false
  }
  const create = (): boolean => {
    try {
      createVerifyItem(api, title())
      return true
    } catch (error: unknown) {
      console.debug('contextMenu: create failed:', error)
      return false
    }
  }
  try {
    api.removeAll(() => { create() })
    return true
  } catch {
    // removeAll itself is missing or threw; nothing stale can exist to clash with.
    return create()
  }
}

/**
 * Rename the Verify item after a language change. update() rather than
 * remove-and-create: a second create with the same id would throw.
 */
export function retitleVerifyMenu (api: ContextMenus | undefined, title: string): void {
  if (api === undefined) return
  try {
    // Reading lastError keeps an update before the item exists from being reported as unchecked.
    api.update(VERIFY_MENU_ID, { title }, () => { void (globalThis as { chrome?: typeof chrome }).chrome?.runtime?.lastError })
  } catch { /* the item is not created yet; installVerifyMenu will use the new words */ }
}
