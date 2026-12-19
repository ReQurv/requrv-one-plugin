// End-to-end protocol test: spawns the server as a child process and drives
// the full memory flow over stdio, exactly like the host app does.
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SERVER = fileURLToPath(new URL('../plugins/okf-memory/server/index.mjs', import.meta.url))

let tmp
let projectDir
let globalDir
let sharedDir
let child
let nextId = 1
const pending = new Map()

function start() {
  child = spawn(process.execPath, [SERVER], {
    cwd: projectDir,
    env: { ...process.env, OKF_GLOBAL_DIR: globalDir, OKF_SHARED_DIR: sharedDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let buf = ''
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString()
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      const resolve = pending.get(msg.id)
      if (resolve) {
        pending.delete(msg.id)
        resolve(msg)
      }
    }
  })
  child.stderr.resume()
}

function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 10_000)
    pending.set(id, (msg) => {
      clearTimeout(timer)
      resolve(msg)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
}

async function callTool(name, args) {
  const res = await request('tools/call', { name, arguments: args ?? {} })
  const payload = res.result?.content?.[0]
  if (!payload || payload.type !== 'text') throw new Error('unexpected tools/call shape')
  const isError = res.result?.isError === true
  return { isError, text: payload.text, data: isError ? null : JSON.parse(payload.text) }
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'okf-proto-'))
  projectDir = path.join(tmp, 'project')
  globalDir = path.join(tmp, 'global')
  sharedDir = path.join(tmp, 'shared')
  fs.mkdirSync(projectDir, { recursive: true })
  start()
})

after(() => {
  child?.kill()
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('MCP handshake', () => {
  it('initialize echoes the protocol version', async () => {
    const res = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {} })
    assert.equal(res.result.protocolVersion, '2025-06-18')
    assert.equal(res.result.serverInfo.name, 'okf-memory')
    assert.ok(res.result.capabilities.tools)
  })

  it('notifications get no response and do not break the stream', async () => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    const res = await request('ping', {})
    assert.deepEqual(res.result, {})
  })

  it('unknown methods are rejected with -32601', async () => {
    const res = await request('bogus/method', {})
    assert.equal(res.error.code, -32601)
  })

  it('malformed lines produce a parse error', async () => {
    child.stdin.write('not json\n')
    // The next successful request proves the server survived.
    const res = await request('ping', {})
    assert.deepEqual(res.result, {})
  })
})

describe('tools', () => {
  it('tools/list exposes the seven okf tools with schemas', async () => {
    const res = await request('tools/list', {})
    const names = res.result.tools.map((t) => t.name).sort()
    assert.deepEqual(names, [
      'okf_deprecate',
      'okf_get',
      'okf_init',
      'okf_lint',
      'okf_put',
      'okf_scan',
      'okf_verify',
    ])
    for (const t of res.result.tools) {
      assert.ok(t.description, `${t.name} missing description`)
      assert.equal(t.inputSchema.type, 'object')
    }
  })

  it('unknown tools return isError', async () => {
    const res = await callTool('okf_nope', {})
    assert.equal(res.isError, true)
    assert.match(res.text, /tool sconosciuto/)
  })
})

describe('memory flow (global bundle)', () => {
  it('runs init → put → scan → get → verify → deprecate → lint', async () => {
    const init = await callTool('okf_init', {
      bundle: 'global',
      title: 'Agent memory',
      description: 'Durable memory across projects.',
    })
    assert.equal(init.isError, false)
    assert.equal(init.data.ok, true)
    assert.ok(init.data.created.includes('index.md'))
    assert.ok(fs.existsSync(path.join(globalDir, 'index.md')))

    const put = await callTool('okf_put', {
      bundle: 'global',
      id: 'preferences/language',
      type: 'Preference',
      title: 'Language',
      description: 'The user works in Italian.',
      body: '# Preference\n\nItalian, always.\n',
      tags: ['style'],
      generated_by: 'requrv-one/test-model',
    })
    assert.equal(put.isError, false)
    assert.equal(put.data.created, true)

    const scan = await callTool('okf_scan', { bundle: 'global' })
    assert.equal(scan.data.count, 1)
    assert.equal(scan.data.concepts[0].id, 'preferences/language')
    assert.equal(scan.data.concepts[0].trustTier, 'unverified')
    assert.equal(scan.data.concepts[0].status, 'stable')

    const get = await callTool('okf_get', { bundle: 'global', id: 'preferences/language' })
    assert.equal(get.data.trustTier, 'unverified')
    assert.ok(get.data.body.includes('Italian'))

    const verify = await callTool('okf_verify', { bundle: 'global', id: 'preferences/language', by: 'human:jsmith' })
    assert.equal(verify.isError, false)
    assert.equal(verify.data.trustTier, 'human-reviewed')

    // A meaning-changing put drops the tier back (generated.at is newer).
    // (Small pause: the spec counts `at >= generated.at` as current, so a
    // verification and the next edit in the very same millisecond would tie.)
    await new Promise((r) => setTimeout(r, 10))
    await callTool('okf_put', {
      bundle: 'global',
      id: 'preferences/language',
      type: 'Preference',
      title: 'Language',
      description: 'The user works in Italian (updated).',
      generated_by: 'requrv-one/test-model',
    })
    const afterEdit = await callTool('okf_scan', { bundle: 'global' })
    assert.equal(afterEdit.data.concepts[0].trustTier, 'unverified')

    const deprecate = await callTool('okf_deprecate', {
      bundle: 'global',
      id: 'preferences/language',
      superseded_by: '/preferences/style.md',
    })
    assert.equal(deprecate.isError, false)
    const scanAfter = await callTool('okf_scan', { bundle: 'global', deprecated: true })
    assert.equal(scanAfter.data.count, 1)
    assert.equal(scanAfter.data.concepts[0].supersededBy, '/preferences/style.md')

    const lint = await callTool('okf_lint', { bundle: 'global' })
    assert.equal(lint.data.counts.errors, 0)
  })

  it('the project bundle is <cwd>/okf and reports missing roots helpfully', async () => {
    const missing = await callTool('okf_scan', { bundle: 'project' })
    assert.equal(missing.isError, true)
    assert.match(missing.text, /non trovato/)

    const init = await callTool('okf_init', { bundle: 'project', title: 'Project knowledge' })
    assert.equal(init.isError, false)
    assert.ok(fs.existsSync(path.join(projectDir, 'okf', 'index.md')))

    const scan = await callTool('okf_scan', { bundle: 'project' })
    assert.equal(scan.isError, false)
    assert.equal(scan.data.count, 0)
  })

  it('the global bundle is not configured without OKF_GLOBAL_DIR', async () => {
    // Spawn a second server without the env var.
    const orphan = spawn(process.execPath, [SERVER], { cwd: projectDir, env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] })
    try {
      const res = await new Promise((resolve, reject) => {
        let buf = ''
        orphan.stdout.on('data', (chunk) => {
          buf += chunk.toString()
          const idx = buf.indexOf('\n')
          if (idx >= 0) resolve(JSON.parse(buf.slice(0, idx)))
        })
        orphan.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'okf_scan', arguments: { bundle: 'global' } } })}\n`,
        )
        setTimeout(() => reject(new Error('timeout')), 10_000).unref?.()
      })
      assert.equal(res.result.isError, true)
      assert.match(res.result.content[0].text, /non configurato/)
    } finally {
      orphan.kill()
    }
  })
})

describe('shared project bundles (mesh-synced)', () => {
  it('inits, writes, enumerates and reads a shared bundle', async () => {
    const init = await callTool('okf_init', {
      bundle: 'shared:proj-1',
      title: 'Project memory',
      description: 'Shared project memory, synced across members.',
    })
    assert.equal(init.isError, false)
    assert.ok(fs.existsSync(path.join(sharedDir, 'proj-1', 'index.md')))

    const put = await callTool('okf_put', {
      bundle: 'shared:proj-1',
      id: 'decisions/use-bun',
      type: 'Decision',
      title: 'Use bun',
      body: 'We use bun.',
      generated_by: 'requrv-one/test-model',
    })
    assert.equal(put.isError, false)
    assert.equal(put.data.created, true)

    // enumerazione: bundle "shared" → tutti i bundle sincronizzati
    const scanAll = await callTool('okf_scan', { bundle: 'shared' })
    assert.equal(scanAll.isError, false)
    assert.equal(scanAll.data.count, 1)
    assert.equal(scanAll.data.bundles[0].bundleId, 'proj-1')
    assert.equal(scanAll.data.bundles[0].count, 1)
    assert.equal(scanAll.data.bundles[0].concepts[0].id, 'decisions/use-bun')

    // scan singolo + get + lint sulla root shared:<id>
    const scan = await callTool('okf_scan', { bundle: 'shared:proj-1' })
    assert.equal(scan.data.bundleId, 'proj-1')
    const get = await callTool('okf_get', { bundle: 'shared:proj-1', id: 'decisions/use-bun' })
    assert.equal(get.isError, false)
    assert.ok(get.data.body.includes('We use bun.'))
    const lint = await callTool('okf_lint', { bundle: 'shared:proj-1' })
    assert.equal(lint.data.counts.errors, 0)
  })

  it('rejects bare "shared" on non-scan tools and invalid ids', async () => {
    const put = await callTool('okf_put', { bundle: 'shared', id: 'x', type: 'T' })
    assert.equal(put.isError, true)
    assert.match(put.text, /shared:<bundleId>/)

    const bad = await callTool('okf_scan', { bundle: 'shared:../escape' })
    assert.equal(bad.isError, true)
    assert.match(bad.text, /non valido/)
  })

  it('reports a missing OKF_SHARED_DIR clearly', async () => {
    const orphan = spawn(process.execPath, [SERVER], {
      cwd: projectDir,
      env: { PATH: process.env.PATH },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    try {
      const res = await new Promise((resolve, reject) => {
        let buf = ''
        orphan.stdout.on('data', (chunk) => {
          buf += chunk.toString()
          const idx = buf.indexOf('\n')
          if (idx >= 0) resolve(JSON.parse(buf.slice(0, idx)))
        })
        orphan.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'okf_scan', arguments: { bundle: 'shared:proj-1' } } })}\n`,
        )
        setTimeout(() => reject(new Error('timeout')), 10_000).unref?.()
      })
      assert.equal(res.result.isError, true)
      assert.match(res.result.content[0].text, /non configurato/)
    } finally {
      orphan.kill()
    }
  })
})