/**
 * Hold the panel frame's relay port open for as long as it is connected (#176).
 *
 * WebKit, and so Safari, disconnects a runtime.Port once the JavaScript object
 * for it is garbage collected. Chrome and Firefox do not: there a port lives
 * while either end is connected, whatever the script still references. A port
 * kept only in a local variable is reachable from nothing but its own
 * listeners, so on Safari it was collected shortly after it was claimed. The
 * background then saw onDisconnect and dropped the route, the frame (whose
 * port object no longer existed) never heard about it, and every cr badge click
 * was dropped with "no overlay-frame port for tab".
 *
 * Holding the port on the frame's global object keeps it reachable until it
 * really disconnects. One frame has one relay, so one slot is enough; a reconnect
 * replaces it.
 */

/**
 * Where the port is held: a property of the frame's own global object.
 *
 * Not a module-level variable. Nothing in the bundle reads such a variable back,
 * so terser removes it as a dead store and the port is collectable again; that
 * is exactly what the first build of this fix shipped. An assignment to a
 * global property is a side effect the minifier must keep. The global belongs
 * to our own extension frame, which the host page cannot reach into.
 * test/relayPort.test.ts checks the built bundle still carries this key.
 */
export const HELD_PORT_KEY = '__verifiedditRelayPort'

type PortHolder = Record<typeof HELD_PORT_KEY, chrome.runtime.Port | null | undefined>
const holder = globalThis as unknown as PortHolder

/**
 * Open a port with `connect` and keep it referenced until it disconnects.
 * A throwing `connect` (dead extension context) propagates to the caller.
 */
export function connectHeldPort (connect: () => chrome.runtime.Port): chrome.runtime.Port {
  const port = connect()
  holder[HELD_PORT_KEY] = port
  port.onDisconnect.addListener(() => {
    // A late disconnect of an older port must not drop its replacement.
    if (holder[HELD_PORT_KEY] === port) holder[HELD_PORT_KEY] = null
  })
  return port
}

/** The port currently held open, or null when none is connected. */
export function heldPort (): chrome.runtime.Port | null {
  return holder[HELD_PORT_KEY] ?? null
}

/** Forget the held port without disconnecting it. For tests. */
export function releaseHeldPort (): void {
  holder[HELD_PORT_KEY] = null
}
