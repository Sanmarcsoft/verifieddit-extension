/*
 * Values the build inlines into the extension, and what a release must carry.
 *
 * rollup.config.js inlines exactly the variables listed in INLINED_ENV, with
 * the values resolveInlinedEnv() returns. Nothing else from the environment
 * reaches the bundle (#121: spreading process.env would bake the build
 * machine's secrets into a public package). Never add a secret-bearing
 * variable here.
 *
 * Release invariant (#225, AGENTS.md "Release invariants"): a variable whose
 * empty value quietly turns a feature off must either have a release
 * assertion in scripts/check-release-bundle.mjs, or say in `offInRelease` why
 * off is the correct state for a store build. test/buildEnv.test.ts walks
 * this list and fails otherwise. From 1.4.1 to 1.7.1 every release was built
 * with TELEMETRY_RELAY_URL empty, which builds an analytics client that never
 * sends anything, and nothing noticed for two months.
 */

/**
 * Where opted-in installs send their signed analytics events. Public: it ships
 * inside every package that can send analytics, so it is a constant here, not
 * a value someone has to remember to put in a local .env.
 */
export const PRODUCTION_TELEMETRY_RELAY_URL = 'https://telemetry.verifieddit.com'

const RELAY_HOST = new URL(PRODUCTION_TELEMETRY_RELAY_URL).host

/**
 * The inlined variables. `emptyTurnsOff` says whether an empty value switches
 * a feature off; if it does, the entry needs a release assertion keyed by the
 * same name in scripts/check-release-bundle.mjs, or an `offInRelease` reason.
 */
export const INLINED_ENV = {
  NODE_ENV: {
    meaning: 'production or development. Every package.json build script sets it.',
    // Empty means a debug build (src/utils.ts DEBUG): it switches debugging on,
    // it does not switch a feature off.
    emptyTurnsOff: false
  },
  AUTO_SCAN: {
    meaning: 'Scan every page for Content Credentials without being asked.',
    emptyTurnsOff: true,
    offInRelease: 'Store builds ship with automatic scanning off by design: verification starts when the user asks for it, and the options page lets them turn scanning on.'
  },
  TRUST_DEV_FIXTURES: {
    meaning: 'Trust the development CA that signs the demo corpus. Only `bun run build:e2e` sets it.',
    emptyTurnsOff: true,
    offInRelease: 'A release must never trust the development CA: its signing key is public in this repository.'
  },
  TELEMETRY_RELAY_URL: {
    meaning: 'Where opted-in analytics events go. Empty builds an analytics client that never sends anything.',
    emptyTurnsOff: true
    // Release assertion: RELEASE_ASSERTIONS.TELEMETRY_RELAY_URL.
  }
}

const isProductionBuild = (env) => (env.NODE_ENV ?? '').toUpperCase() === 'PRODUCTION'
// The same test src/constants.ts applies to the inlined value.
const isFixtureBuild = (env) => (env.TRUST_DEV_FIXTURES ?? '').toLowerCase() === 'true'

/**
 * The relay URL for one build.
 *  - A production build gets the production relay unless the environment
 *    names another one. An empty or blank value does not switch it off.
 *  - A fixture (e2e) or development build never gets the production relay,
 *    whatever the environment or a local .env says; it may name a local relay
 *    for testing.
 */
function telemetryRelayUrl (env) {
  const explicit = (env.TELEMETRY_RELAY_URL ?? '').trim()
  if (!isProductionBuild(env) || isFixtureBuild(env)) {
    return explicit.includes(RELAY_HOST) ? '' : explicit
  }
  return explicit === '' ? PRODUCTION_TELEMETRY_RELAY_URL : explicit
}

/** `{ NAME: value }` for every variable in INLINED_ENV, as rollup inlines them. */
export function resolveInlinedEnv (env) {
  const out = {}
  for (const key of Object.keys(INLINED_ENV)) {
    out[key] = key === 'TELEMETRY_RELAY_URL' ? telemetryRelayUrl(env) : (env[key] ?? '')
  }
  return out
}

/**
 * One line per inlined variable that breaks the release invariant; empty when
 * every variable whose empty value turns a feature off is accounted for.
 */
export function missingReleaseAssertions (registry, assertions) {
  const problems = []
  for (const [key, entry] of Object.entries(registry)) {
    if (typeof entry.emptyTurnsOff !== 'boolean') {
      problems.push(`${key}: emptyTurnsOff must be true or false`)
      continue
    }
    if (!entry.emptyTurnsOff) continue
    const asserted = Object.prototype.hasOwnProperty.call(assertions, key)
    const reasoned = typeof entry.offInRelease === 'string' && entry.offInRelease.trim().length > 0
    if (!asserted && !reasoned) {
      problems.push(`${key}: its empty value turns a feature off, but it has no release assertion in scripts/check-release-bundle.mjs and no offInRelease reason`)
    } else if (asserted && reasoned) {
      problems.push(`${key}: has both a release assertion and an offInRelease reason; a release either needs it on or needs it off`)
    }
  }
  return problems
}
