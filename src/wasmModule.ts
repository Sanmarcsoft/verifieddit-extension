/*
 *  Copyright (c) Microsoft Corporation.
 *  Licensed under the MIT license.
 */

/**
 * Compile the c2pa engine's WebAssembly whatever MIME type it is served with
 * (#168).
 *
 * c2pa-web, given a URL, fetches it and calls WebAssembly.compileStreaming,
 * which by specification rejects any response not typed application/wasm.
 * Chrome and Firefox serve a packaged .wasm that way. Safari does not: on iOS
 * 26.5 the engine failed with "Unexpected response MIME type. Expected
 * 'application/wasm'", and every badge read "check failed". c2pa-web also
 * accepts a compiled WebAssembly.Module, so the module is compiled here and
 * handed over instead.
 *
 * Streams when the type allows it, so Chrome and Firefox compile exactly as
 * before; compiles the bytes otherwise. Either way the response is fetched with
 * the same subresource-integrity value c2pa-web uses, so the engine that runs is
 * still the one c2pa-web was built against (test/wasmModule.test.ts pins the
 * value to the installed package).
 *
 * Free of side effects and of extension APIs, so it can be tested without a
 * browser.
 */

/** c2pa-web 0.11's integrity value for c2pa_bg.wasm, as in its own fetch. */
export const C2PA_WASM_INTEGRITY = 'sha512-2nvIDEdLBQHSJJqGx1M7hxP8Pyg5rhmPX/Ag0CsgzbeTUrh8zdR0YpwhN8S9ifoqN+ia3BkETxLcmUFmF0ptwA=='

export interface WasmDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  compileStreaming: (source: Response) => Promise<WebAssembly.Module>
  compile: (bytes: BufferSource) => Promise<WebAssembly.Module>
}

const browserDeps = (): WasmDeps => ({
  fetch: async (url, init) => await fetch(url, init),
  compileStreaming: async (source) => await WebAssembly.compileStreaming(source),
  compile: async (bytes) => await WebAssembly.compile(bytes)
})

function isWasmType (contentType: string | null): boolean {
  return (contentType ?? '').split(';')[0].trim().toLowerCase() === 'application/wasm'
}

/** The engine module from `url`. Rejects on an HTTP error or a failed integrity check. */
export async function compileEngineWasm (url: string, deps: WasmDeps = browserDeps()): Promise<WebAssembly.Module> {
  const response = await deps.fetch(url, { integrity: C2PA_WASM_INTEGRITY })
  if (!response.ok) throw new Error(`Could not load the C2PA engine (${url}): HTTP ${response.status}`)
  if (isWasmType(response.headers.get('content-type'))) return await deps.compileStreaming(response)
  return await deps.compile(await response.arrayBuffer())
}
