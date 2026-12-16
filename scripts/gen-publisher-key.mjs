#!/usr/bin/env node
/**
 * Generate the ReQurv plugin-catalog publisher keypair (ed25519), once.
 *
 * - Private key (PKCS#8 PEM) → written to `.publisher-key` (gitignored, mode 0600).
 *   Move it to the GitHub secret `REQURV_PUBLISHER_KEY`, then delete the file:
 *       gh secret set REQURV_PUBLISHER_KEY < .publisher-key && rm .publisher-key
 * - Public key (raw 32 bytes, base64url, no padding) → printed on the
 *   `PUBLISHER_PUBLIC_KEY=` line; paste it into `PUBLISHER_KEYS` in
 *   `requrv-one/src-tauri/src/plugins.rs` (label "requrv").
 */
import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')

const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' })
// JWK `x` is exactly the raw 32-byte ed25519 public key, base64url (no padding)
// — the same format PUBLISHER_KEYS / verify_plugin_signature expect.
const pubB64url = publicKey.export({ format: 'jwk' }).x

writeFileSync(join(root, '.publisher-key'), privPem, { mode: 0o600 })

process.stdout.write(
  `PUBLISHER_PUBLIC_KEY=${pubB64url}\n` +
    '# Private key written to .publisher-key (gitignored). Then:\n' +
    '#   gh secret set REQURV_PUBLISHER_KEY < .publisher-key && rm .publisher-key\n',
)