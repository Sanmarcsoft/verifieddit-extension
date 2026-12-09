/**
 * The few DER fields revocation needs, read without an X.509 library.
 *
 * A CRL names the certificates it revokes by issuer and serial. The issuer is
 * matched on the SHA-256 of its encoded Name: a certificate's issuer field, its
 * CA's subject field and that CA's CRL issuer field carry the same bytes
 * (RFC 5280 §5.1.2.3), so no name comparison rules come into it. Uses WebCrypto
 * only; @fidm/x509 depends on Node crypto and fails silently in a browser.
 */

interface Tlv { tag: number, start: number, contentStart: number, end: number }

function readTlv (bytes: Uint8Array, offset: number, limit = bytes.length): Tlv {
  if (offset + 2 > limit) throw new Error('DER: truncated')
  const tag = bytes[offset]
  if ((tag & 0x1f) === 0x1f) throw new Error('DER: high tag numbers are not used here')
  let length = bytes[offset + 1]
  let contentStart = offset + 2
  if (length & 0x80) {
    const count = length & 0x7f
    if (count === 0 || count > 4 || contentStart + count > limit) throw new Error('DER: bad length')
    length = 0
    for (let i = 0; i < count; i++) length = length * 256 + bytes[contentStart + i]
    contentStart += count
  }
  const end = contentStart + length
  if (end > limit) throw new Error('DER: truncated')
  return { tag, start: offset, contentStart, end }
}

function children (bytes: Uint8Array, parent: Tlv): Tlv[] {
  const out: Tlv[] = []
  for (let at = parent.contentStart; at < parent.end;) {
    const tlv = readTlv(bytes, at, parent.end)
    out.push(tlv)
    at = tlv.end
  }
  return out
}

function expectTag (tlv: Tlv | undefined, tag: number, what: string): Tlv {
  if (tlv?.tag !== tag) throw new Error(`DER: expected ${what}`)
  return tlv
}

const SEQUENCE = 0x30
const INTEGER = 0x02

/** Serial as lowercase hex without leading zero bytes, the form revocation lists use. */
export function serialHex (content: Uint8Array): string {
  let i = 0
  while (i < content.length - 1 && content[i] === 0) i++
  return Array.from(content.subarray(i), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function sha256Hex (bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
}

export interface CertificateIdentity {
  serial: string
  issuerNameSha256: string
  subjectNameSha256: string
}

/** Serial and issuer/subject name hashes of a DER certificate. Throws on anything else. */
export async function certificateIdentity (der: Uint8Array): Promise<CertificateIdentity> {
  const cert = expectTag(readTlv(der, 0), SEQUENCE, 'Certificate')
  const tbs = expectTag(children(der, cert)[0], SEQUENCE, 'TBSCertificate')
  const fields = children(der, tbs)
  let i = fields[0]?.tag === 0xa0 ? 1 : 0 // [0] EXPLICIT version
  const serial = expectTag(fields[i++], INTEGER, 'serialNumber')
  expectTag(fields[i++], SEQUENCE, 'signature AlgorithmIdentifier')
  const issuer = expectTag(fields[i++], SEQUENCE, 'issuer Name')
  expectTag(fields[i++], SEQUENCE, 'validity')
  const subject = expectTag(fields[i++], SEQUENCE, 'subject Name')
  return {
    serial: serialHex(der.subarray(serial.contentStart, serial.end)),
    issuerNameSha256: await sha256Hex(der.subarray(issuer.start, issuer.end)),
    subjectNameSha256: await sha256Hex(der.subarray(subject.start, subject.end))
  }
}

// id-ce-cRLReasons (2.5.29.21) and the certificateHold reason, which is not a revocation.
const CRL_REASON_OID = [0x06, 0x03, 0x55, 0x1d, 0x15]
const CERTIFICATE_HOLD = 6

function isOnHold (der: Uint8Array, entry: Tlv): boolean {
  const ext = children(der, entry)[2]
  if (ext?.tag !== SEQUENCE) return false
  for (const extension of children(der, ext)) {
    const [oid, ...rest] = children(der, extension)
    const oidBytes = der.subarray(oid.start, oid.end)
    if (oidBytes.length !== CRL_REASON_OID.length || !CRL_REASON_OID.every((b, k) => oidBytes[k] === b)) continue
    const value = rest[rest.length - 1] // OCTET STRING wrapping ENUMERATED
    const reason = readTlv(der, value.contentStart, value.end)
    return reason.tag === 0x0a && der[reason.contentStart] === CERTIFICATE_HOLD
  }
  return false
}

export interface CrlIdentity { issuerNameSha256: string, revoked: string[] }

/** Issuer name hash and revoked serials (holds excluded) of a DER CRL. Does not check its signature. */
export async function crlIdentity (der: Uint8Array): Promise<CrlIdentity> {
  const crl = expectTag(readTlv(der, 0), SEQUENCE, 'CertificateList')
  const tbs = expectTag(children(der, crl)[0], SEQUENCE, 'TBSCertList')
  const fields = children(der, tbs)
  let i = fields[0]?.tag === INTEGER ? 1 : 0 // optional version
  expectTag(fields[i++], SEQUENCE, 'signature AlgorithmIdentifier')
  const issuer = expectTag(fields[i++], SEQUENCE, 'issuer Name')
  i++ // thisUpdate
  if (fields[i]?.tag === 0x17 || fields[i]?.tag === 0x18) i++ // nextUpdate
  const revoked: string[] = []
  if (fields[i]?.tag === SEQUENCE) {
    for (const entry of children(der, fields[i])) {
      const serial = expectTag(children(der, entry)[0], INTEGER, 'userCertificate')
      if (!isOnHold(der, entry)) revoked.push(serialHex(der.subarray(serial.contentStart, serial.end)))
    }
  }
  return { issuerNameSha256: await sha256Hex(der.subarray(issuer.start, issuer.end)), revoked }
}
