#!/usr/bin/env node
/*
 * Refuse a release bundle that lacks something the build was meant to inline.
 *
 * Bug class (#225): a value inlined at build time whose empty default quietly
 * turns a feature off. The build succeeds, every test passes, and the package
 * that ships is missing the feature with no error anywhere. From 1.4.1 to
 * 1.7.1 every release was built without the telemetry relay URL, so even
 * users who opted in to analytics sent nothing. 1.3.0 had the URL only
 * because the machine that built it happened to have it in a local .env.
 *
 * So the check reads the shipped output, the way check-bundle-globals.mjs
 * does, and every path that produces or uploads a release package calls it:
 * CI on every pull request and push, package-release.sh, package-firefox.mjs,
 * package-edge.mjs and submit-firefox.mjs. Each assertion here is keyed by the
 * build variable it protects; test/buildEnv.test.ts fails if a variable whose
 * empty value turns a feature off has no assertion.
 *
 * Usage:
 *   node scripts/check-release-bundle.mjs <dir|.zip|.xpi> [...]
 *       A release: every assertion must hold.
 *   node scripts/check-release-bundle.mjs --test-build <dir|.zip|.xpi> [...]
 *       A test, e2e or development build: it must not point at the
 *       production telemetry relay.
 * Exit code 0 = passed, 1 = at least one bundle failed, 2 = bad invocation.
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { PRODUCTION_TELEMETRY_RELAY_URL } from './build-env.mjs'

const SCRIPT = /\.(js|mjs)$/

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The URL as a whole string literal, as rollup's replace plugin writes it
// ("https://telemetry.verifieddit.com"), so a longer host that merely starts
// with the same characters does not count.
const RELAY_LITERAL = new RegExp(`(["'\`])${escapeRegExp(PRODUCTION_TELEMETRY_RELAY_URL)}/?\\1`)
const RELAY_HOST = new URL(PRODUCTION_TELEMETRY_RELAY_URL).host

/**
 * Release assertions, keyed by the inlined build variable each one protects.
 * `holds` gets every script in the bundle as `{ name, code }`.
 */
export const RELEASE_ASSERTIONS = {
  TELEMETRY_RELAY_URL: {
    requirement: `carries the telemetry relay URL ${PRODUCTION_TELEMETRY_RELAY_URL}`,
    failure: 'Opted-in analytics would send nothing: the bundle has no telemetry relay URL. ' +
      'The production build sets it by default (scripts/build-env.mjs); check that this bundle came from `bun run build` ' +
      'and that TELEMETRY_RELAY_URL was not overridden with another address.',
    holds: (scripts) => scripts.some(({ code }) => RELAY_LITERAL.test(code))
  }
}

/** Scripts a test build must never contain: anything naming the production relay host. */
export function scriptsNamingProductionRelay (scripts) {
  return scripts.filter(({ code }) => code.includes(RELAY_HOST)).map(({ name }) => name)
}

// ── Reading a bundle: an unpacked directory or a zip/xpi package ────────────

function scriptsInDir (dir, root = dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...scriptsInDir(full, root))
    else if (SCRIPT.test(entry.name)) out.push({ name: path.relative(root, full), code: fs.readFileSync(full, 'utf8') })
  }
  return out
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

/**
 * Every script entry in a zip archive (a Chrome package or a Firefox xpi).
 * Only what a browser extension package uses is supported: stored or deflated
 * entries, no zip64, no encryption. Anything else is an error, never a skip,
 * so a package the reader cannot open can never pass the check.
 */
export function scriptsInZip (buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) { eocd = i; break }
  }
  if (eocd === -1) throw new Error('not a zip archive (no end-of-central-directory record)')
  const count = buf.readUInt16LE(eocd + 10)
  let offset = buf.readUInt32LE(eocd + 16)
  if (count === 0xffff || offset === 0xffffffff) throw new Error('zip64 archives are not supported')

  const out = []
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw new Error(`corrupt central directory at entry ${n}`)
    const flags = buf.readUInt16LE(offset + 8)
    const method = buf.readUInt16LE(offset + 10)
    const compressedSize = buf.readUInt32LE(offset + 20)
    const nameLength = buf.readUInt16LE(offset + 28)
    const extraLength = buf.readUInt16LE(offset + 30)
    const commentLength = buf.readUInt16LE(offset + 32)
    const localOffset = buf.readUInt32LE(offset + 42)
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength

    if (!SCRIPT.test(name)) continue
    if ((flags & 0x1) !== 0) throw new Error(`${name} is encrypted`)
    if (buf.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) throw new Error(`corrupt local header for ${name}`)
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28)
    const data = buf.subarray(dataStart, dataStart + compressedSize)
    let code
    if (method === 0) code = data.toString('utf8')
    else if (method === 8) code = zlib.inflateRawSync(data).toString('utf8')
    else throw new Error(`${name} uses zip compression method ${method}, which this check cannot read`)
    out.push({ name, code })
  }
  return out
}

/** Every script in a bundle, whether `target` is a directory or a zip/xpi file. */
export function readBundle (target) {
  const stat = fs.statSync(target)
  if (stat.isDirectory()) return scriptsInDir(target)
  return scriptsInZip(fs.readFileSync(target))
}

/** The requirements a release bundle fails; empty when it passes. */
export function releaseFailures (scripts) {
  if (scripts.length === 0) return [{ variable: '(bundle)', failure: 'The bundle holds no scripts at all.' }]
  return Object.entries(RELEASE_ASSERTIONS)
    .filter(([, assertion]) => !assertion.holds(scripts))
    .map(([variable, assertion]) => ({ variable, failure: assertion.failure }))
}

// ── CLI ─────────────────────────────────────────────────────────────────────

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const testBuild = args[0] === '--test-build'
  const targets = testBuild ? args.slice(1) : args
  if (targets.length === 0) {
    console.error('usage: check-release-bundle.mjs [--test-build] <dir|.zip|.xpi> [...]')
    process.exit(2)
  }
  let failed = false
  for (const target of targets) {
    if (!fs.existsSync(target)) {
      console.error(`✗ ${target} does not exist`)
      process.exit(2)
    }
    let scripts
    try {
      scripts = readBundle(target)
    } catch (err) {
      console.error(`✗ ${target}: cannot read the bundle: ${err.message}`)
      failed = true
      continue
    }
    if (testBuild) {
      const offenders = scriptsNamingProductionRelay(scripts)
      if (offenders.length === 0) {
        console.log(`  OK: test build ${target} does not point at the production telemetry relay.`)
      } else {
        failed = true
        console.error(`✗ ${target}: this test build would send analytics to the production relay ${PRODUCTION_TELEMETRY_RELAY_URL}:`)
        for (const name of offenders) console.error(`    ${name}`)
      }
      continue
    }
    const failures = releaseFailures(scripts)
    if (failures.length === 0) {
      for (const assertion of Object.values(RELEASE_ASSERTIONS)) console.log(`  OK: ${target} ${assertion.requirement}.`)
      continue
    }
    failed = true
    console.error(`✗ ${target} is not fit to release:`)
    for (const { variable, failure } of failures) console.error(`    ${variable}: ${failure}`)
  }
  if (failed) {
    console.error(testBuild
      ? '  Refusing: a test build must never point at the production relay.'
      : '  Refusing to release this bundle.')
    process.exit(1)
  }
}
