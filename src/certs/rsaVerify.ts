/**
 * RSASSA-PKCS1-v1_5 signature verification (RFC 8017 §8.2.2) without
 * crypto.subtle.importKey (#181).
 *
 * On iPhone Safari, importing an RSA key through WebCrypto traps inside WebKit
 * (SIGTRAP in CryptoAlgorithmRSASSA_PKCS1_v1_5::importKey) and kills the
 * extension's background, so a page with one RSA-signed file got no badges at
 * all. Verification needs only the public key, a modular exponentiation and a
 * digest, so the Safari build does it here: BigInt for the arithmetic and
 * crypto.subtle.digest, which is unaffected, for the hash.
 *
 * Fails closed: any parse error, size mismatch or encoding difference is
 * `false`, never a throw.
 */

const RSA_ENCRYPTION_OID = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]

/** DER DigestInfo prefixes from RFC 8017 §9.2, note 1. */
const DIGEST_INFO: Record<string, number[]> = {
  'SHA-256': [0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20],
  'SHA-384': [0x30, 0x41, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x02, 0x05, 0x00, 0x04, 0x30],
  'SHA-512': [0x30, 0x51, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x03, 0x05, 0x00, 0x04, 0x40]
}

interface Tlv { tag: number, start: number, end: number }

/** Reads one DER TLV at `pos`; throws on anything malformed. */
function readTlv (der: Uint8Array, pos: number): Tlv {
  if (pos + 2 > der.length) throw new Error('short')
  const tag = der[pos]
  let len = der[pos + 1]
  let start = pos + 2
  if (len & 0x80) {
    const n = len & 0x7f
    if (n === 0 || n > 4 || start + n > der.length) throw new Error('bad length')
    len = 0
    for (let i = 0; i < n; i++) len = len * 256 + der[start + i]
    start += n
  }
  const end = start + len
  if (end > der.length) throw new Error('overrun')
  return { tag, start, end }
}

function bytesToBigInt (bytes: Uint8Array): bigint {
  let n = 0n
  for (const b of bytes) n = (n << 8n) | BigInt(b)
  return n
}

function modPow (base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  let b = base % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return result
}

/** Modulus and exponent from an RSA SubjectPublicKeyInfo, or null if it is not one. */
export function rsaPublicKeyFromSpki (spki: Uint8Array): { n: bigint, e: bigint, k: number } | null {
  try {
    const outer = readTlv(spki, 0)
    if (outer.tag !== 0x30 || outer.end !== spki.length) return null
    const algId = readTlv(spki, outer.start)
    if (algId.tag !== 0x30) return null
    const oid = readTlv(spki, algId.start)
    if (oid.tag !== 0x06) return null
    const oidBytes = spki.subarray(oid.start, oid.end)
    if (oidBytes.length !== RSA_ENCRYPTION_OID.length || RSA_ENCRYPTION_OID.some((b, i) => oidBytes[i] !== b)) return null
    const bits = readTlv(spki, algId.end)
    if (bits.tag !== 0x03 || spki[bits.start] !== 0) return null
    const seq = readTlv(spki, bits.start + 1)
    if (seq.tag !== 0x30) return null
    const nTlv = readTlv(spki, seq.start)
    const eTlv = readTlv(spki, nTlv.end)
    if (nTlv.tag !== 0x02 || eTlv.tag !== 0x02) return null
    let nBytes = spki.subarray(nTlv.start, nTlv.end)
    while (nBytes.length > 1 && nBytes[0] === 0) nBytes = nBytes.subarray(1)
    const n = bytesToBigInt(nBytes)
    const e = bytesToBigInt(spki.subarray(eTlv.start, eTlv.end))
    if (n <= 0n || e <= 1n) return null
    return { n, e, k: nBytes.length }
  } catch {
    return null
  }
}

/** True iff `signature` is a valid RSASSA-PKCS1-v1_5 signature over `data` by the key in `spki`. */
export async function verifyRsaPkcs1v15 (spki: Uint8Array, hash: string, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
  try {
    const prefix = DIGEST_INFO[hash]
    if (prefix == null) return false
    const key = rsaPublicKeyFromSpki(spki)
    if (key == null) return false
    if (signature.length !== key.k) return false
    const s = bytesToBigInt(signature)
    if (s >= key.n) return false
    let m = modPow(s, key.e, key.n)

    // I2OSP(m, k): the encoded message, big-endian, exactly k bytes.
    const em = new Uint8Array(key.k)
    for (let i = key.k - 1; i >= 0; i--) { em[i] = Number(m & 0xffn); m >>= 8n }
    if (m !== 0n) return false

    const digest = new Uint8Array(await crypto.subtle.digest(hash, data))
    const t = prefix.length + digest.length
    const psLen = key.k - t - 3
    if (psLen < 8) return false

    // EM = 0x00 || 0x01 || PS (0xff * psLen) || 0x00 || DigestInfo prefix || H
    let ok = em[0] === 0x00 && em[1] === 0x01 && em[2 + psLen] === 0x00
    for (let i = 0; i < psLen; i++) ok = ok && em[2 + i] === 0xff
    for (let i = 0; i < prefix.length; i++) ok = ok && em[3 + psLen + i] === prefix[i]
    for (let i = 0; i < digest.length; i++) ok = ok && em[3 + psLen + prefix.length + i] === digest[i]
    return ok
  } catch {
    return false
  }
}
