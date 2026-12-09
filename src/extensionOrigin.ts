/**
 * The origin of this extension's own pages, taken from the base URL itself.
 *
 * `new URL(chrome.runtime.getURL('')).origin` is not safe: for a non-special
 * scheme the WHATWG URL parser can report the opaque origin as the string
 * "null", while a MessageEvent from our own frame carries the real
 * "safari-web-extension://<uuid>". On Safari that mismatch dropped every hello
 * from the panel frame, so a cr badge click never opened its details (#168).
 */
export function extensionOrigin (baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

/** True when a message origin is this extension's own page origin. */
export function isOwnExtensionOrigin (origin: string, baseUrl: string): boolean {
  return origin.toLowerCase() === extensionOrigin(baseUrl).toLowerCase()
}
