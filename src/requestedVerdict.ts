/*
 *  A right-click Verify is a request, and an auto-scan must never undo it
 *  (verifieddit-www#642). See test/requestedVerdict.test.ts for the failure it fixes.
 */

/**
 * Mark a record the user just asked about as evaluated, so the viewport observer's
 * first sight of it does not start a second, automatic validation that would
 * replace the requested verdict.
 */
export function claimForRequest (state: { evaluated: boolean }): void {
  state.evaluated = true
}

/**
 * Whether an automatic validation of `url` may write its verdict over the one already
 * recorded. A verdict the user asked for stands, unless the element now shows another file.
 */
export function autoMayReplace (verdict: { requested?: boolean, url?: string } | null | undefined, url: string): boolean {
  return verdict?.requested !== true || verdict.url !== url
}
