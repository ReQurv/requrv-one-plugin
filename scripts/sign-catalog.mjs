#!/usr/bin/env node
/**
 * Sign the ReQurv plugin catalog.
 *
 * For every `plugins/<id>/` folder this computes a per-file SHA-256 map and an
 * ed25519 signature over a canonical payload, then writes `files` and
 * `signature` into the matching `index.json` entry. The private key is read from
 * `REQURV_PUBLISHER_KEY` (PEM/PKCS#8); when unset it falls back to the local
 * `.publisher-key` file (see `scripts/gen-publisher-key.mjs`).
 *
 * Canonical signature payload (UTF-8, lines joined with LF, no trailing LF):
 *
 *     REQURV-PLUGIN-SIGN v1
 *     <id>
 *     <version>
 *     <relative/path>\t<sha256-hex>      (one line per file, sorted by path asc)
 *
 * The app verifies this at install time (Phase 2, `src-tauri/src/plugins.rs`):
 * it rebuilds the payload from the index entry's id/version/files, checks the
 * signature against the embedded ReQurv public key, then re-hashes the
 * downloaded files against `files`. A tampered `index.json` cannot make the app
 * run code different from the signed one.
 */
import { createPrivateKey, createHash, sign } from 'node:crypto'
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)) + '/..')
const PLUGINS = join(root, 'plugins')
const INDEX = join(root, 'index.json')
const SEPARATOR = 'REQURV-PLUGIN-SIGN v1'

function loadPrivateKey() {
  const pem = process.env.REQURV_PUBLISHER_KEY
  if (pem) return pem
  try {
    return readFileSync(join(root, '.publisher-key'), 'utf8')
  } catch {
    throw new Error(
      'No publisher key: set REQURV_PUBLISHER_KEY (PEM) or run `node scripts/gen-publisher-key.mjs`.',
    )
  }
}

function walkFiles(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) out.push(...walkFiles(p))
    else if (st.isFile()) out.push(p)
  }
  return out
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function canonicalPayload(id, version, fileMap) {
  const lines = [SEPARATOR, id, version]
  for (const path of [...fileMap.keys()].sort()) lines.push(`${path}\t${fileMap.get(path)}`)
  return lines.join('\n')
}

function main() {
  const privateKey = createPrivateKey(loadPrivateKey())
  const index = JSON.parse(readFileSync(INDEX, 'utf8'))
  const byId = new Map((index.plugins ?? []).map((e) => [e.id, e]))

  const signed = []
  for (const id of readdirSync(PLUGINS).sort()) {
    const dir = join(PLUGINS, id)
    if (!statSync(dir).isDirectory()) continue

    const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'))
    if (manifest.id === id) {
      // ok
    } else {
      throw new Error(`plugins/${id}/plugin.json: id "${manifest.id}" != folder "${id}"`)
    }
    const entry = byId.get(id)
    if (!entry) throw new Error(`index.json: missing entry for plugin "${id}"`)
    if (entry.version !== manifest.version) {
      throw new Error(
        `index.json version "${entry.version}" != plugin.json "${manifest.version}" for "${id}"`,
      )
    }

    // Display metadata is sourced from the manifest (single source of truth); the
    // index entry only authors the catalog fields (version, publishedAt,
    // minAppVersion, recommended, categories). CI fills the rest.
    entry.name = manifest.name
    entry.description = manifest.description ?? null
    entry.publisher = manifest.publisher ?? null
    entry.homepage = manifest.homepage ?? null

    const fileMap = new Map()
    for (const f of walkFiles(dir)) {
      const rel = relative(dir, f).split(sep).join('/')
      fileMap.set(rel, sha256(f))
    }

    const payload = Buffer.from(canonicalPayload(id, manifest.version, fileMap), 'utf8')
    entry.files = Object.fromEntries([...fileMap].sort((a, b) => (a[0] < b[0] ? -1 : 1)))
    entry.signature = sign(null, payload, privateKey).toString('base64url')
    signed.push(entry)
  }

  index.plugins = signed.sort((a, b) => (a.id < b.id ? -1 : 1))
  writeFileSync(INDEX, JSON.stringify(index, null, 2) + '\n')
  process.stdout.write(`Signed ${signed.length} plugin(s) → index.json\n`)
}

main()