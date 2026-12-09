/**
 * Keys that only dev and E2E builds (TRUST_DEV_FIXTURES) accept for the
 * revocation list: the testing-lane key, and a throwaway fixture key whose
 * private half is committed (test/fixtures/revocation-list/e2e-signing-key.jwk.json).
 * The gate is a direct comparison on the build-time-replaced env var, which
 * the minifier folds, so a store build contains none of these keys.
 */
/** True in a dev or E2E build. Written as a bare comparison so the build folds it to a literal. */
export const isDevFixtureBuild = (): boolean => (process.env.TRUST_DEV_FIXTURES as string) === 'true'

export function devRevocationKeys (): Record<string, JsonWebKey> {
  if ((process.env.TRUST_DEV_FIXTURES as string) !== 'true') return {}
  return {
  'verifieddit-revocation-testing-2026-10': {
    kty: 'EC', crv: 'P-256',
    x: 'Tl7nuwiNB2jhkNMp9V8DB0oE1_WJuIWn-GRCyqCf-yk',
    y: 'WKMDjxUrH6fPelBqeZTQtaYVLXt4qFXAKJTVCoHp90w'
  },
  'verifieddit-revocation-e2e-fixture': {
    kty: 'EC', crv: 'P-256',
    x: '-elIanIiz4dtGf44CQ4uXt4Pjr7xuCR0tZUWDQrPTg4',
    y: 'G8EE5vaaENeU6Q1I1wyzqwFPChirNR8TBvtO7Dr-tkc'
  }
}
}
