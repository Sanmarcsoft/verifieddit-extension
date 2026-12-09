/*
 * Source thumbnails for the Sources view (#192), read from the credential's
 * own resource store and nowhere else: nothing is fetched from the network.
 *
 * Every ingredient of every manifest may carry a thumbnail, referenced by an
 * identifier the engine resolves to bytes (reader.resourceToBytes). This module
 * asks for those bytes and turns the ones that are safe into data URLs, keyed
 * the way the Sources tree looks them up (sourcesTree.ts thumbnailKey).
 *
 * Safe means: a raster type we can name (JPEG, PNG, WebP), whose bytes start
 * with that type's own signature, under a size cap. The cap matters beyond the
 * page: a result is structured-cloned four times on its way to the pop-up
 * (c2pa.ts SOURCE_INLINE_MAX_BYTES), so the thumbnails together stay small.
 * Anything else, or any read that fails or is slow, is simply left out and the
 * tile says "No thumbnail".
 */
import { thumbnailKey } from './sourcesTree'

/* eslint-disable @typescript-eslint/no-explicit-any */

export type ReadResource = (identifier: string) => Promise<Uint8Array>

export interface ThumbnailLimits {
  /** Most thumbnails read. */
  count: number
  /** Largest single thumbnail, in bytes. */
  bytes: number
  /** All thumbnails together, in bytes. */
  totalBytes: number
  /** How long one read may take, in milliseconds. */
  timeoutMs: number
}

export const THUMBNAIL_LIMITS: ThumbnailLimits = { count: 8, bytes: 48 * 1024, totalBytes: 192 * 1024, timeoutMs: 1500 }

const SIGNATURES: ReadonlyArray<{ mime: string, test: (b: Uint8Array) => boolean }> = [
  { mime: 'image/jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', test: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a },
  { mime: 'image/webp', test: (b) => b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 }
]

/** The raster type the bytes actually are, when it is one we show; null otherwise. */
export function sniffRaster (bytes: Uint8Array): string | null {
  return SIGNATURES.find((s) => s.test(bytes))?.mime ?? null
}

function toBase64 (bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

async function withTimeout<T> (p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => { resolve(null) }, ms) })
  try { return await Promise.race([p.catch(() => null), late]) } finally { clearTimeout(timer) }
}

/** The thumbnail handles in a raw c2pa-rs store, each once, in manifest order. */
export function thumbnailRequests (store: any): Array<{ key: string, identifier: string }> {
  const out: Array<{ key: string, identifier: string }> = []
  const manifests: any[] = store?.manifests != null && typeof store.manifests === 'object' ? Object.values(store.manifests as Record<string, unknown>) : []
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
  for (const m of manifests) {
    for (const ing of Array.isArray(m?.ingredients) ? m.ingredients : []) {
      const identifier = ing?.thumbnail?.identifier
      const key = thumbnailKey(str(ing?.active_manifest), str(ing?.instance_id))
      if (typeof identifier !== 'string' || identifier === '' || key == null || out.some((r) => r.key === key)) continue
      out.push({ key, identifier })
    }
  }
  return out
}

/**
 * Read the store's source thumbnails as data URLs, keyed for the Sources view.
 * Never throws: a thumbnail that cannot be read safely is left out.
 */
export async function readIngredientThumbnails (store: any, read: ReadResource, limits: ThumbnailLimits = THUMBNAIL_LIMITS): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  let total = 0
  // Asked for together, so a slow resource store costs one timeout, not one per thumbnail.
  const requests = thumbnailRequests(store).slice(0, limits.count)
  const results = await Promise.all(requests.map(async ({ identifier }) => await withTimeout(read(identifier), limits.timeoutMs)))
  for (const [i, { key }] of requests.entries()) {
    const bytes = results[i]
    if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > limits.bytes) continue
    if (total + bytes.length > limits.totalBytes) break
    const mime = sniffRaster(bytes)
    if (mime == null) continue
    total += bytes.length
    out[key] = `data:${mime};base64,${toBase64(bytes)}`
  }
  return out
}
