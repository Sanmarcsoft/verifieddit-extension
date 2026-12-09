/*
 *  Copyright (c) Microsoft Corporation.
 *  Licensed under the MIT license.
 */

import { createC2pa, type C2paSdk, type Manifest, type ManifestStore as C2paRsStore } from '@contentauth/c2pa-web'
import { type CertificateInfoExtended } from './certs/certs.js'
import { decode as coseDecode, type TSTInfo, type COSE_Sign1 } from './certs/cose.js'
import { timestampTokensOf } from './certs/coseTimestamp.js'
import { isContentBox, decode as jumbfDecode } from './certs/jumbf.js'
import { getManifestFromMetadata } from './certs/metadata.js'
import { AWAIT_ASYNC_RESPONSE, MSG_C2PA_VALIDATE_URL, type MSG_PAYLOAD } from './constants.js'
import { compileEngineWasm } from './wasmModule'
import { limiter, mediaCeiling, mediaFetchAllowed, readCapped, redirectPolicy, MEDIA_IDLE_MS, MEDIA_GRACE_MS, MEDIA_MIN_BYTES_PER_SECOND } from './fetchGuard.js'
import { credentialsUnreadAtThisSize, ENGINE_DOUBT_BYTES } from './bmffScan.js'
import { applyExclusionPolicy, judgeFile } from './dataHashPolicy.js'
import { applyContentsCheck, credentialStub, probeLarge, rangeSource, type ContentsCheck } from './bigMedia.js'
import { blobSource, checkContents, hashAssertionOf, readCredentialBox, topLevelBoxes } from './bmffVerify.js'
import { type TrustListMatch } from './trustlistProxy.js'
import { type DurablePillars, hasSoftBinding } from './durableCredentials.js'
import { sniffMediaType } from './recovered.js'
import { isRevokedReadError, markRevoked, trustSettings } from './revocation.js'
import { probeManifestStore, probeRegistries, softBindingsOf, recoverStripped, recoverVideoByFingerprint, checkRegistryRecord, type RecoveredCredential, type RegistryRecord } from './manifestStore.js'
import { buildProvenanceGraph } from './provenanceGraph.js'
import { readIdentities, type IdentityFacts } from './identityCards.js'
import { readIngredientThumbnails, type ReadResource } from './ingredientThumbnails.js'
import { timestampPrecedesCapture } from './verdict.js'
import { type ProvenanceGraph } from './provenanceTypes.js'
import { declaredSourceTypes, detectAiGeneration, type AiGeneration } from './aiDetection.js'
import { declaredActionNames } from './editKinds.js'
import { blobToDataURL } from './utils.js'
import { t, formatNumber } from './i18n'

// TranslatedDictionaryCategory came from the old `c2pa` SDK's
// selectEditsAndActivity helper, which has no equivalent in
// @contentauth/c2pa-web. editsAndActivity is now always null (see below), but
// the element shape is preserved so the existing UI (webComponents.ts reads
// `.icon` and `.description` off each entry) still type-checks against the
// public C2paResult contract.
export interface TranslatedDictionaryCategory {
  icon: string | null
  label: string
  description: string
}

let c2pa: C2paSdk | null = null
// The extension's CA anchors as PEM, sent by the background with each request
// (this document cannot read chrome.storage). With them the engine judges trust,
// and so a stapled OCSP answer (#209).
let trustAnchorsPem: string | undefined

export interface C2paResult extends ExtensionC2paResult {
  url: string
  certChain: CertificateInfoExtended[] | null
  tstTokens: TSTInfo[] | null
  trustList: TrustListMatch | null
  tsaTrustList: TrustListMatch | null
  editsAndActivity: TranslatedDictionaryCategory[] | null
  // Assertion labels harvested from the manifest JUMBF (e.g. 'c2pa.hash.data',
  // 'c2pa.soft_binding'). Used to detect Durable Content Credentials offline.
  assertionLabels: string[]
  // Durable Content Credentials "3 pillars" verdict. Computed in the
  // background service worker once trust + timestamp signals are known.
  durablePillars: DurablePillars | null
  // True when a live manifest-store byBinding probe confirmed this asset's
  // credential is REGISTERED and recoverable (Pillar 3 'verified'). Probed in
  // the offscreen/background validate path where the image bytes are available.
  manifestStoreVerified: boolean
  /** Public registries, other than our own store, that report this credential registered (#184). */
  durableRegistries: string[]
  /** Our registry's record for this file's binding, compared with the file (#184). */
  registryRecord: RegistryRecord | null
  /**
   * Set when these credentials were NOT in the file but recovered from a registry
   * for a picture that matches it. Everything shown is then about the registered
   * original, not a check of the copy in hand.
   */
  recoveredFrom: RecoveredCredential | null
  /**
   * Set when the file was too large to hand to the engine whole (#197). The
   * credential was read from its own box, and the contents were checked here as
   * a stream ('verified' or 'changed') or, when nobody asked for that download,
   * not checked at all. Absent for a file verified the ordinary way.
   */
  contentsCheck?: { state: ContentsCheck, bytes: number, note?: string }
  // Whether the asset DECLARES AI generation, read from the IPTC
  // digitalSourceType in its own c2pa.actions assertion. Never inferred from
  // who signed it — see aiDetection.ts.
  aiGeneration: AiGeneration
  // The declared digitalSourceType URI, verbatim, or null when none is present.
  digitalSourceType: string | null
  /**
   * Every digitalSourceType the active manifest declares, AI or not, each once
   * and sorted (#192 origin chip). Optional so a result from an older build
   * still renders.
   */
  sourceTypes?: string[]
  /**
   * The action names the active manifest declares, each once and sorted (#192
   * summary card). Never their order and never their `when`: C2PA gives the
   * order no meaning and the time is the producer's own claim.
   */
  declaredActions?: string[]
  // Portable provenance graph (manifests, ingredients, assertions, sensors)
  // built from the RAW c2pa-rs store before it is flattened into
  // ExtensionC2paResult. Same node/edge contract that verifieddit.com and
  // trusteddit.com render — see provenanceGraph.ts. Null when the store has no
  // diagrammable content.
  provenanceGraph: ProvenanceGraph | null
  /**
   * The active manifest's CAWG identity assertions, one entry each (#192
   * Identity view): what each names and references, and what the engine said
   * about its signature. Optional so a result from an older build still renders.
   */
  identities?: IdentityFacts[]
  /**
   * Source thumbnails from the credential's own resource store, as data URLs
   * keyed by sourcesTree.ts thumbnailKey (#192 Sources view). Only safe raster
   * images under a size cap; never fetched from the network.
   */
  ingredientThumbnails?: Record<string, string>
}

export interface C2paError extends Error {
  url: string
  /** Set on 'No Manifest' when a registered credential matches the stripped image (#184). */
  recovered?: RecoveredCredential | null
  /** True when the registry was actually asked about a removed label. */
  recoveryChecked?: boolean
  /** Why the recovered credential's details could not be shown, when they could not. */
  recoveryDetail?: string
  /** 'video' when the file with no credentials is a video (#197): its words differ from a picture's. */
  recoveryMedium?: 'video'
}

// The wire helpers that flatten a C2paError for extension messaging live in
// c2paWire.ts. They must not live here: this module initialises the WASM engine
// on import, and importing a runtime value from it drags that init into the
// service worker (no `Worker` there) and the content script.

export async function init (): Promise<void> {
  const wasmUrl = chrome.runtime.getURL('c2pa.wasm')

  // Firefox MV3 forbids blob: workers in the extension page CSP (and strips
  // blob: from the manifest CSP), so c2pa-web's default blob worker is blocked.
  // c2pa-web 0.11+ supports a native `workerSrc` (a URL) — point it at the
  // packaged worker file (a chrome-/moz-extension URL, allowed by 'self'),
  // which works in both browsers and avoids the blocked blob: worker. No patch.
  const workerUrl = new URL(chrome.runtime.getURL('c2pa-web.worker.js'))

  // The module is compiled here, not by c2pa-web from the URL: Safari serves the
  // packaged .wasm without the application/wasm type that compileStreaming
  // demands (#168). See wasmModule.ts.
  compileEngineWasm(wasmUrl)
    .then(async (wasmModule) => await createC2pa({ wasmSrc: wasmModule, workerSrc: workerUrl }))
    .then(
      (newC2pa) => {
        c2pa = newC2pa
        // Clear any prior init error so popups don't render a stale banner.
        // NOTE: this module now runs in the offscreen document, whose restricted
        // API surface may not expose chrome.storage — guard chrome.storage too,
        // not just .session, or the success path throws (#134 follow-up).
        void chrome.storage?.session?.remove('c2paInitError')
      },
      (error: unknown) => {
        // WASM init failure leaves c2pa null forever. Surface to the popup
        // via chrome.storage.session (ephemeral, no persistence) so the user
        // sees a banner instead of silently empty badge state.
        const message = error instanceof Error ? error.message : String(error)
        void chrome.storage?.session?.set({ c2paInitError: message })
      }
    )

  chrome.runtime.onMessage.addListener(
    (request: MSG_PAYLOAD, sender, sendResponse) => {
      if (request.action === MSG_C2PA_VALIDATE_URL) {
        // Only the extension's own background may ask. A content script carries
        // a tab; it must go through the background, which decides whether a
        // lookup is allowed and knows which page is asking.
        if (sender.tab != null) return
        const asked = request as { recover?: boolean, probe?: boolean, pageUrl?: string, inPieces?: boolean, anchors?: string }
        if (typeof asked.anchors === 'string') trustAnchorsPem = asked.anchors
        const media = request.data as string
        void validateUrl(media, asked.recover === true, asked.probe, typeof asked.pageUrl === 'string' ? asked.pageUrl : undefined, asked.inPieces === true)
          // Always answer, so a refusal (a full queue, say) is reported as what
          // it is and not as an engine that never came up.
          .catch((error: unknown) => ({ message: error instanceof Error ? error.message : String(error), url: media, name: 'Fetch Error' } satisfies C2paError))
          .then(sendResponse)
        return AWAIT_ASYNC_RESPONSE
      }
    }
  )
}

/**
 * Build the provenance graph without letting it affect the verdict.
 *
 * buildProvenanceGraph walks a manifest store that came out of a stranger's
 * media file. It is written defensively, but the diagram is cosmetic and the
 * verdict is not: a malformed store must degrade to "no diagram", never to a
 * failed validation.
 */
/** The active manifest's identity assertions; an unreadable one yields no cards rather than an error. */
function safeIdentities (activeManifest: Manifest, store: C2paRsStore): IdentityFacts[] {
  try {
    return readIdentities(activeManifest, (store as { validation_results?: unknown }).validation_results)
  } catch {
    return []
  }
}

function safeProvenanceGraph (store: C2paRsStore, filename: string): ProvenanceGraph | null {
  try {
    return buildProvenanceGraph(store, filename)
  } catch (error: unknown) {
    console.debug('provenance graph skipped:', error)
    return null
  }
}

const REGISTERED_MANIFEST_URL = 'https://manifests.sanmarcsoft.com/v1/manifests'
const REGISTERED_MANIFEST_MAX_BYTES = 20 * 1024 * 1024

/**
 * The registered manifest for a recovered credential, read with the same engine
 * as an embedded one. null on any failure: the caller then falls back to the
 * summary note, and never shows metadata it could not actually read.
 */
async function registeredStore (manifestId: string): Promise<{ store: C2paRsStore, blob: Blob, readResource: ReadResource } | { error: string }> {
  try {
    if (c2pa == null) return { error: t('reason.registry.engineNotReady') }
    // The timer covers the headers AND the body: a registry answer that stalls
    // half way must not hold a place in the queue. The size is capped as it is read.
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, 20000)
    let bytes: Blob
    try {
      const response = await fetch(`${REGISTERED_MANIFEST_URL}/${encodeURIComponent(manifestId)}`, { credentials: 'omit', signal: controller.signal })
      if (!response.ok) return { error: t('reason.registry.status', { status: response.status }) }
      bytes = await readCapped(response, REGISTERED_MANIFEST_MAX_BYTES, true, { onStall: () => { controller.abort() } })
    } finally {
      clearTimeout(timer)
    }
    if (bytes.size === 0) return { error: t('reason.registry.empty') }
    // The registry says application/c2pa but returns the signed file itself, so
    // the type is read from the bytes. Read as what it is, the file verifies.
    const type = sniffMediaType(new Uint8Array(await bytes.slice(0, 16).arrayBuffer()))
    const blob = new Blob([bytes], { type })
    const reader = await c2pa.reader.fromBlob(type, blob)
    if (reader == null) return { error: t('reason.registry.unreadable') }
    const store: C2paRsStore = await reader.manifestStore()
    if (store.active_manifest == null || store.manifests?.[store.active_manifest] == null) return { error: t('reason.registry.noManifest') }
    return { store, blob, readResource: async (id: string) => await reader.resourceToBytes(id) }
  } catch (error: unknown) {
    return { error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 160) : t('error.unknown') }
  }
}

/**
 * How many files are fetched and verified at once. Automatic scanning gets six
 * places, the number of connections a browser opens to one site: with fewer, a
 * page of pictures got its badges one after another and the last could take
 * most of a minute (seen in the hosted tests as a click on a badge that was
 * still only a placeholder). Each of those files is capped at 100 MB, so six
 * is still a bound. What the reader asks for by hand has two places of its
 * own and never waits behind a page being scanned.
 */
const scanQueue = limiter(6)
const askedQueue = limiter(2)

export async function validateUrl (url: string, recover = false, probe?: boolean, pageUrl?: string, inPieces = false): Promise<C2paResult | C2paError> {
  if (c2pa == null) {
    return new Error('C2PA not initialized') as C2paError
  }
  return await (recover ? askedQueue : scanQueue)(async () => await validateUrlNow(url, recover, probe, pageUrl, inPieces))
}

async function validateUrlNow (url: string, recover: boolean, probe: boolean | undefined, pageUrl: string | undefined, inPieces: boolean): Promise<C2paResult | C2paError> {
  if (c2pa == null) {
    return new Error('C2PA not initialized') as C2paError
  }
  // `recover` is set only for an explicit right-click Verify: the reader asked.
  const userAsked = recover

  // Fetch the asset bytes ourselves so we can both (a) hand the blob to the new
  // c2pa-web reader and (b) re-parse the raw JUMBF/COSE for the trust +
  // timestamp logic (extractC2paManifest below).
  let blob: Blob
  try {
    // A page chooses this address, and this context is exempt from the browser's
    // cross-origin and private-network rules: check it before asking (fetchGuard.ts).
    const allowed = mediaFetchAllowed(url, pageUrl)
    if (!allowed.ok) {
      return { message: t('error.notFetched', { reason: allowed.reason }), url, name: 'Fetch Error' } satisfies C2paError
    }
    // No cookies, and no redirects for a fetch nobody asked for: a redirect could
    // lead from a public address to a private one.
    // A server that never answers must not hold a place in the queue: the
    // headers get MEDIA_IDLE_MS, and so does every silence after them.
    const abort = new AbortController()
    const headersTimer = setTimeout(() => { abort.abort() }, MEDIA_IDLE_MS)
    let response: Response
    try {
      response = await fetch(url, { credentials: 'omit', redirect: redirectPolicy(userAsked), signal: abort.signal })
    } finally {
      clearTimeout(headersTimer)
    }
    if (response.redirected) {
      const landed = mediaFetchAllowed(response.url, pageUrl)
      if (!landed.ok) {
        return { message: t('error.notUsed', { reason: t('reason.redirected', { reason: landed.reason }) }), url, name: 'Fetch Error' } satisfies C2paError
      }
    }
    if (!response.ok) {
      return { message: t('error.fetchFailed', { status: `${response.status} ${response.statusText}` }), url, name: 'Fetch Error' } satisfies C2paError
    }
    // A large MP4-family file is not downloaded into memory at all (#197): its
    // credential is read from its own box and its contents are checked as a
    // stream. `inPieces` forces that path for a small file, for the tests.
    const declared = Number(response.headers.get('content-length') ?? '')
    if (inPieces || (Number.isFinite(declared) && declared >= ENGINE_DOUBT_BYTES)) {
      const large = await probeLarge(url, { pageUrl, userAsked })
      // The size that counts is the one the range request reported, not a
      // header a server can set to anything: a small file is verified whole.
      if (large != null && (inPieces || large.size >= ENGINE_DOUBT_BYTES)) {
        const result = await verifyInPieces(url, large.size, pageUrl, userAsked, probe)
        if (result != null) {
          abort.abort() // the whole-file download is not needed
          return result
        }
      }
    }
    // The ceiling comes from what this device can hold, and is low for a file
    // nobody asked about.
    blob = await readCapped(response, await mediaCeiling({ userAsked }), userAsked, { onStall: () => { abort.abort() } })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    return { message, url, name: 'Fetch Error' } satisfies C2paError
  }

  // reader is null when the asset carries no C2PA metadata. The engine throws
  // on a container it cannot parse (WebM, for one). Such a file has no
  // credentials we can read, which for a video is the same starting point as a
  // stripped one: it can still be looked up by its frame (#197).
  let reader: Awaited<ReturnType<typeof c2pa.reader.fromBlob>> = null
  // A trusted signer whose stapled OCSP answer says revoked makes the read
  // throw; read again without anchors and mark the result revoked (#209).
  let revokedSigner = false
  try {
    reader = await c2pa.reader.fromBlob(blob.type, blob, trustSettings(trustAnchorsPem))
  } catch (error: unknown) {
    if (trustAnchorsPem != null && isRevokedReadError(error)) {
      reader = await c2pa.reader.fromBlob(blob.type, blob)
      revokedSigner = true
    } else if (!blob.type.startsWith('video/')) throw error
  }
  if (reader == null && await credentialsUnreadAtThisSize(blob)) {
    // The file does carry credentials, and the engine read none. Measured: that
    // is what it does above roughly 1 GB. Say so, rather than report a signed
    // video as unsigned.
    const gb = formatNumber(blob.size / (1024 * 1024 * 1024), { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })
    return { message: t('error.tooLargeForBrowser', { gb }), url, name: 'Too Large' } satisfies C2paError
  }
  if (reader == null) {
    // The credentials may have been stripped rather than never present. On an
    // explicit Verify (never auto-scan) look the picture up in the registry.
    let looked = recover && probe === true && blob.type.startsWith('image/')
    let recovered = looked ? await recoverStripped(blob, true) : null
    let recoveryDetail: string | undefined
    // A video is looked up by the fingerprint of one frame, computed here (#197).
    // The video never leaves the browser. Only on an explicit Verify.
    const recoveryMedium = blob.type.startsWith('video/') ? 'video' as const : undefined
    if (recover && recoveryMedium === 'video') {
      const video = await recoverVideoByFingerprint(blob, probe === true)
      recovered = video.credential
      looked = video.checked
      recoveryDetail = video.detail
    }
    if (recovered != null) {
      const registered = await registeredStore(recovered.manifestId)
      if ('error' in registered) {
        recoveryDetail = registered.error
      } else {
        try {
          const result = await buildResult(registered.store, registered.blob, url, probe, recovered, false, registered.readResource)
          recovered.aiGenerated = result.aiGeneration !== 'none'
          return result
        } catch (error: unknown) {
          recoveryDetail = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 160) : t('error.unknown')
        }
      }
    }
    return { message: 'No manifest found', url, name: 'No Manifest', recovered, recoveryChecked: looked, recoveryDetail, recoveryMedium } satisfies C2paError
  }

  const store: C2paRsStore = await reader.manifestStore()

  if (store.active_manifest == null || store.manifests?.[store.active_manifest] == null) {
    return { message: 'No manifest found', url, name: 'No Manifest' } satisfies C2paError
  }
  const result = await buildResult(store, blob, url, probe, null, false, async (id) => await reader.resourceToBytes(id))
  if (revokedSigner) result.manifestStore.validationStatus = markRevoked(result.manifestStore.validationStatus)
  return result
}

/** Bytes asked for at a time when the contents are checked as a stream. */
const PIECE_BYTES = 8 * 1024 * 1024

/**
 * Verify an MP4-family file without downloading it into memory (#197). The
 * credential box is fetched on its own and the engine reads it from a stub of
 * a few kilobytes. When the reader asked, the contents are then hashed as they
 * stream past and compared with the credential; otherwise the result says the
 * contents were not checked. Null means this path does not apply (no
 * credential, a structure it cannot read) and the caller carries on as before.
 */
async function verifyInPieces (url: string, size: number, pageUrl: string | undefined, userAsked: boolean, probe: boolean | undefined): Promise<C2paResult | C2paError | null> {
  if (c2pa == null) return null
  try {
    const remote = { pageUrl, userAsked }
    // A file nobody asked about gets a small budget for finding its credential.
    const headers = rangeSource(url, size, { ...remote, maxRequests: userAsked ? 512 : 48 })
    const boxes = await topLevelBoxes(headers)
    const stub = await credentialStub(headers, boxes)
    if (stub == null) return null
    const reader = await c2pa.reader.fromBlob(stub.type, stub)
    if (reader == null) return null
    const store: C2paRsStore = await reader.manifestStore()
    if (store.active_manifest == null || store.manifests?.[store.active_manifest] == null) return null

    let state: ContentsCheck = 'not-checked'
    let note: string | undefined
    if (userAsked) {
      const credential = await readCredentialBox(blobSource(stub))
      // The same manifest the engine calls active, by its label.
      const assertion = credential != null ? hashAssertionOf(credential.jumbf, store.active_manifest) : null
      const whole = rangeSource(url, size, { ...remote, maxRequests: Math.ceil(size / PIECE_BYTES) + 512 })
      // The whole check must keep a minimum speed, like any other download: a
      // server answering each request just inside its time limit cannot hold a
      // place in the queue for hours.
      const stop = new AbortController()
      const began = Date.now()
      const checked = assertion == null
        ? { result: 'unsupported' as const, why: t('reason.bmff.noHash') }
        : await checkContents(whole, {
          boxes,
          assertion,
          chunkBytes: PIECE_BYTES,
          signal: stop.signal,
          onProgress: (done) => {
            const seconds = (Date.now() - began) / 1000
            if (seconds * 1000 > MEDIA_GRACE_MS && done / seconds < MEDIA_MIN_BYTES_PER_SECOND) stop.abort()
          }
        })
        .catch((error: unknown) => ({ result: 'unsupported' as const, why: error instanceof Error ? error.message : t('reason.downloadFailed') }))
      if (checked.result === 'match') state = 'verified'
      else if (checked.result === 'mismatch') state = 'changed'
      else note = checked.why
    }

    const result = await buildResult(store, stub, url, probe, null, true, async (id) => await reader.resourceToBytes(id))
    result.manifestStore.validationStatus = applyContentsCheck(result.manifestStore.validationStatus ?? [], state)
    result.contentsCheck = { state, bytes: size, ...(note != null ? { note } : {}) }
    return result
  } catch {
    return null
  }
}

/**
 * Build the full result from a manifest store. `recoveredFrom` is set when the
 * store did not come out of the file in hand but out of a registry, for an image
 * whose own credentials were removed (#184): the same metadata is shown, flagged
 * as recovered, and nothing is probed again.
 */
async function buildResult (store: C2paRsStore, blob: Blob, url: string, probe: boolean | undefined, recoveredFrom: RecoveredCredential | null, credentialOnly = false, readResource: ReadResource | null = null): Promise<C2paResult> {
  const activeLabel = store.active_manifest as string

  const serializedResult = await serializeC2paStore(store, blob, url)

  // Re-parse the raw bytes for the COSE signature (certificate chain + RFC 3161
  // timestamp). This preserves the offline trust + timestamp verification path.
  const sourceBytes = new Uint8Array(await blob.arrayBuffer())
  const cose = await extractC2paManifest(blob.type, sourceBytes).catch(() => null)

  // Source the soft-binding signal from the VALIDATED, claim-bound assertions of
  // the ACTIVE manifest (issue #113) — never raw JUMBF box labels, which an
  // attacker can add outside the signed claim to forge a durable verdict.
  const activeManifest = store.manifests?.[activeLabel] as Manifest
  const assertionLabels: string[] = (activeManifest.assertions ?? [])
    .map((a) => a?.label)
    .filter((label): label is string => typeof label === 'string')

  // selectEditsAndActivity has no equivalent in @contentauth/c2pa-web; the
  // edits/activity UI panel is fed null for this pass.
  const editsAndActivity: TranslatedDictionaryCategory[] | null = null

  // Durable Content Credentials — Pillar 3 (cloud-recoverable). When the asset
  // DECLARES a soft binding (P2) and is an image, probe the manifest store with
  // its perceptual fingerprint to confirm the credential is actually REGISTERED
  // and recoverable. Only computed fingerprints are sent (privacy); failure
  // fails closed to 'declared'. Done here in the offscreen/background validate
  // path because the decoded image bytes are available.
  // A recovered store came from the registry: that is the confirmation.
  let manifestStoreVerified = recoveredFrom != null
  if (recoveredFrom == null && hasSoftBinding(assertionLabels) && blob.type.startsWith('image/')) {
    manifestStoreVerified = await probeManifestStore(blob, probe)
  }
  // Our store is one registry among several (#184). Ask the registry that owns
  // each declared watermark algorithm too. Same opt-in; only the algorithm and
  // binding value from the signed claim are sent, so this works for any media.
  const declaredBindings = hasSoftBinding(assertionLabels) ? softBindingsOf(activeManifest.assertions) : []
  const durableRegistries = recoveredFrom != null ? [recoveredFrom.registry] : await probeRegistries(declaredBindings, probe)
  // And does our registry's record agree with this file? (same opt-in)
  // `credentialOnly`: the blob is a stub holding just the credential, so there
  // is no file here to compare with the registry's record.
  const registryRecord = recoveredFrom != null || credentialOnly ? null : await checkRegistryRecord(blob, declaredBindings, probe)
  // Forge review 2026-10-05: a record found by the binding is a confirmation too.
  // Without this, a cropped or re-saved copy (fingerprint no longer matching)
  // dropped the record it had just found and read as merely "declared".
  if (durableRegistries.length > 0 || registryRecord != null) manifestStoreVerified = true

  // AI generation is a claim the producer signed about the CONTENT, so it is
  // read from the active manifest's own actions assertion, not from the signer.
  const aiDetection = detectAiGeneration(activeManifest)

  // The engine passes a credential whose hash excludes the whole file, or
  // bytes outside the credential's own storage (#209). Judge the exclusions
  // here, on the file in hand; a recovered store or a stub has no file to judge.
  if (recoveredFrom == null && !credentialOnly) {
    serializedResult.manifestStore.validationStatus = applyExclusionPolicy(
      serializedResult.manifestStore.validationStatus, blob.type, sourceBytes,
      (mime, bytes) => judgeFile(mime, bytes, activeLabel))
  }

  const result: C2paResult = {
    ...serializedResult,
    url,
    trustList: null,
    tsaTrustList: null,
    certChain: cose?.unprotected?.x5chain ?? cose?.protected.x5chain ?? null,
    tstTokens: timestampTokensOf<TSTInfo>(cose?.unprotected),
    editsAndActivity,
    assertionLabels,
    manifestStoreVerified,
    durableRegistries,
    registryRecord,
    recoveredFrom,
    // Built from the raw store — the flattened ExtensionC2paResult has already
    // dropped relationships, per-ingredient validation, and assertion payloads.
    // The diagram is a display affordance walking attacker-supplied structure;
    // it must never be able to turn a valid asset into a failed validation, so
    // a throw degrades to "no diagram", not to an error verdict.
    aiGeneration: aiDetection.generation,
    digitalSourceType: aiDetection.digitalSourceType,
    sourceTypes: declaredSourceTypes(activeManifest),
    declaredActions: declaredActionNames(activeManifest),
    provenanceGraph: safeProvenanceGraph(store, serializedResult.source.filename),
    // Both are display affordances over attacker-supplied structure, like the
    // graph: a failure degrades to "nothing to show", never to a verdict.
    identities: safeIdentities(activeManifest, store),
    ingredientThumbnails: readResource != null ? await readIngredientThumbnails(store, readResource).catch(() => ({})) : {},
    // Computed downstream in the background SW (detectDurablePillars) once the
    // timestamp/trust signals are resolved.
    durablePillars: null
  }

  return result
}

/**
 * Decode the manifest JUMBF once and return both the COSE signature (for the
 * certificate chain / RFC 3161 timestamp) and the full set of assertion box
 * labels (for Durable Content Credentials detection). The JUMBF decoder
 * flattens every labelled box recursively, so `assertionLabels` includes
 * nested assertions such as `c2pa.hash.data` and `c2pa.soft_binding`.
 */
export async function extractManifestParts (type: string, mediaBuffer: Uint8Array): Promise<{ cose: COSE_Sign1 | null, assertionLabels: string[] }> {
  const rawManifestBuffer = getManifestFromMetadata(type, mediaBuffer)
  if (rawManifestBuffer == null) {
    return { cose: null, assertionLabels: [] }
  }

  /*
    The manifest buffer is decoded into a JUMBF structure.
  */
  const jumbf = jumbfDecode(rawManifestBuffer)

  // Every labelled box (signature, claim, and each assertion) is registered
  // flat in jumbf.labels by the decoder.
  const assertionLabels = Object.keys(jumbf.labels)

  /*
    C2PA manifest files are expected to have a jumbf box with a label 'c2pa.signature' containing a cbor box
  */
  const jumbfBox = jumbf.labels['c2pa.signature']
  if (jumbfBox == null || jumbfBox.boxes.length === 0 || jumbfBox.boxes[0].type !== 'cbor') {
    return { cose: null, assertionLabels }
  }

  const contentBox = jumbfBox.boxes[0]

  /*
    The first, and only box, should have a 'cbor' type
  */
  if (contentBox?.type !== 'cbor' || !isContentBox(contentBox)) {
    return { cose: null, assertionLabels }
  }

  const coseData = contentBox.data

  const cose = await coseDecode(coseData)

  return { cose, assertionLabels }
}

/**
 * Backwards-compatible wrapper returning only the COSE signature.
 */
export async function extractC2paManifest (type: string, mediaBuffer: Uint8Array): Promise<COSE_Sign1 | null> {
  return (await extractManifestParts(type, mediaBuffer)).cose
}

void init()

export type dataUrl = string

export interface ExtensionC2paIngredient {
  title: string
  format: string
  instanceId: string
  thumbnail: {
    type: string
    data: dataUrl
  }
}

export interface ExtensionC2paManifest {
  key: string
  title: string
  format: string
  claimGenerator: string
  signatureInfo: {
    issuer: string
  }
  ingredients: ExtensionC2paIngredient[]
}

export interface ExtensionC2paResult {
  /** A trusted timestamp earlier than the declared capture time (verdict.ts timestampPrecedesCapture). */
  timestampBeforeCapture?: boolean
  manifestStore: {
    manifests: ExtensionC2paManifest[]
    activeManifest: number
    validationStatus: string[]
  }
  source: {
    thumbnail: {
      type: string
      data: dataUrl
    }
    type: string
    data: dataUrl
    filename: string
  }
}

/**
 * Maps the c2pa-rs JSON manifest store (snake_case, from @contentauth/c2pa-web)
 * into the EXISTING ExtensionC2paResult shape the UI contract depends on.
 */
async function serializeC2paStore (store: C2paRsStore, blob: Blob, url: string): Promise<ExtensionC2paResult> {
  const c2paManifests = store.manifests ?? {}
  const manifestEntries = Object.entries(c2paManifests)

  const manifests: ExtensionC2paManifest[] = manifestEntries.map(([label, manifest]) => {
    const ingredients: ExtensionC2paIngredient[] = (manifest.ingredients ?? []).map((ingredient) => ({
      title: ingredient.title ?? '',
      format: ingredient.format ?? '',
      instanceId: ingredient.instance_id ?? '',
      // Ingredient thumbnails are left empty for this pass — the c2pa-web reader
      // exposes them as resource-store URIs (resourceToBytes), not inline blobs.
      thumbnail: {
        type: '',
        data: ''
      }
    }))

    return {
      key: label,
      title: manifest.title ?? '',
      format: manifest.format ?? '',
      claimGenerator: manifest.claim_generator ?? manifest.claim_generator_info?.[0]?.name ?? '',
      signatureInfo: {
        issuer: manifest.signature_info?.issuer ?? ''
      },
      ingredients
    }
  })

  // activeManifest is the INDEX of the active label within the manifests array
  // (the UI keys into manifests[activeManifest]). Defaults to 0 if not found.
  const activeIndex = manifestEntries.findIndex(([label]) => label === store.active_manifest)
  const activeManifestIndex = activeIndex >= 0 ? activeIndex : 0

  // validationStatus is a flat list of status codes (string[]).
  const validationStatus: string[] = (store.validation_status ?? [])
    .map((status) => status.code)
    .filter((code): code is string => typeof code === 'string' && code.length > 0)

  // Source-blob inlining budget. Raw bytes above this threshold would produce
  // a base64 data URL that is then structured-cloned four times across
  // inject → background → content-script → overlay-iframe, silently saturating
  // chrome.runtime/chrome.tabs/postMessage and leaving the CR overlay click
  // inert on large real-world C2PA-signed media (e.g. the 4.7 MB CBC fixture).
  // Below the threshold we inline as before; above it we emit the empty string
  // and rely on the overlay's existing thumbnail path + the caller's URL.
  const SOURCE_INLINE_MAX_BYTES = 512 * 1024
  const isImage = blob.type.startsWith('image/')
  const thumbnailData: dataUrl =
    (isImage && blob.size < SOURCE_INLINE_MAX_BYTES)
      ? await blobToDataURL(blob)
      : ''

  // Derive a filename from the URL basename.
  let filename = ''
  try {
    const pathname = new URL(url).pathname
    filename = pathname.substring(pathname.lastIndexOf('/') + 1)
  } catch {
    const stripped = url.split('?')[0].split('#')[0]
    filename = stripped.substring(stripped.lastIndexOf('/') + 1)
  }

  const activeRaw = (store.active_manifest != null ? c2paManifests[store.active_manifest] : undefined) as { signature_info?: { time?: string | null }, assertions?: Array<{ label?: unknown, data?: unknown }> } | undefined

  return {
    timestampBeforeCapture: timestampPrecedesCapture({ codes: validationStatus, signatureTime: activeRaw?.signature_info?.time, assertions: activeRaw?.assertions }),
    manifestStore: {
      manifests,
      activeManifest: activeManifestIndex,
      validationStatus
    },
    source: {
      thumbnail: {
        type: blob.type,
        data: thumbnailData
      },
      type: blob.type,
      // Raw source data URL was never populated by the old serializer either
      // beyond the thumbnail; leave empty (overlay falls back to URL/thumbnail).
      data: '',
      filename
    }
  }
}
