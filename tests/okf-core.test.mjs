import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { scanBundle, trustOf, staleOf, resolveRef, lintBundle, isLegacyVersion, parseTs } from '../plugins/okf-memory/server/okf/core.mjs'

let root
let tmp

const HUMAN_AT = '2026-06-25T09:00:00Z'

function write(rel, text) {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'okf-core-'))
  root = path.join(tmp, 'bundle')
  fs.mkdirSync(root, { recursive: true })

  write(
    'index.md',
    `---
okf_version: "0.3"
title: Test bundle
description: Fixtures for the core tests.
license: CC-BY-4.0
---

# Test bundle
`,
  )
  write('log.md', '# Directory Update Log\n')

  // human-reviewed: verification after generation
  write(
    'metrics/revenue.md',
    `---
type: Metric
title: Revenue
generated: { by: "requrv-one/claude", at: "2026-06-20T14:00:00Z" }
verified: { by: "human:jsmith", at: "${HUMAN_AT}" }
tags: [finance]
---

# Definition

Revenue is [net](/net.md). See the [policy](policies/rev.md).
`,
  )
  // machine-confirmed: process verification, current
  write(
    'facts/endpoint.md',
    `---
type: Fact
title: API endpoint
generated: { by: "requrv-one/claude", at: "2026-07-01T10:00:00Z" }
verified:
  - { by: "process:ci", at: "2026-07-02T00:00:00Z" }
---

Body.
`,
  )
  // unverified + history: verification predates the last change
  write(
    'decisions/old.md',
    `---
type: Decision
title: Old decision
generated: { by: "requrv-one/claude", at: "2026-08-01T10:00:00Z" }
verified:
  - { by: "human:jsmith", at: "2026-07-01T10:00:00Z" }
---

Body.
`,
  )
  // stale + broken source
  write(
    'stale.md',
    `---
type: Fact
stale_after: "2020-01-01T00:00:00Z"
sources:
  - title: No resource
---

[broken](/missing.md) link.
`,
  )
  // deprecated with pointer
  write(
    'deprecated.md',
    `---
type: Fact
status: deprecated
superseded_by: /facts/endpoint.md
---

Old.
`,
  )
  // not a concept: no frontmatter, no type, reserved, asset, dotfile
  write('README.md', '# Readme\n')
  write('notype.md', '---\ntitle: x\n---\n')
  write('asset.png', 'binary-ish')
  write('.hidden.md', '---\ntype: Secret\n---\n')
})

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('scanBundle', () => {
  it('discovers concepts and skips non-concepts', () => {
    const insp = scanBundle(root)
    const ids = insp.concepts.map((c) => c.id).sort()
    assert.deepEqual(ids, ['decisions/old', 'deprecated', 'facts/endpoint', 'metrics/revenue', 'stale'])
    assert.equal(insp.meta.title, 'Test bundle')
    assert.equal(insp.meta.okfVersion, '0.3')
    const skipped = insp.skipped.map((s) => s.path)
    assert.ok(skipped.includes('README.md'))
    assert.ok(skipped.includes('notype.md'))
    assert.ok(skipped.includes('index.md'))
    assert.ok(skipped.includes('log.md'))
    assert.ok(!skipped.some((p) => p.includes('.hidden') || p.includes('asset')))
  })

  it('throws on a missing root', () => {
    assert.throws(() => scanBundle(path.join(tmp, 'nope')), /non trovato/)
  })
})

describe('trustOf (SPEC §5.3)', () => {
  it('human-reviewed when a current human event exists', () => {
    const insp = scanBundle(root)
    const c = insp.concepts.find((x) => x.id === 'metrics/revenue')
    assert.equal(trustOf(c).tier, 'human-reviewed')
  })

  it('machine-confirmed for non-human current events', () => {
    const insp = scanBundle(root)
    const c = insp.concepts.find((x) => x.id === 'facts/endpoint')
    assert.equal(trustOf(c).tier, 'machine-confirmed')
  })

  it('unverified when all verifications predate generated.at, with history kept', () => {
    const insp = scanBundle(root)
    const c = insp.concepts.find((x) => x.id === 'decisions/old')
    const t = trustOf(c)
    assert.equal(t.tier, 'unverified')
    assert.equal(t.history.length, 1)
    assert.equal(t.history[0].by, 'human:jsmith')
  })

  it('events are current when generated is absent', () => {
    const insp = scanBundle(root)
    write('nogener.md', '---\ntype: Fact\nverified: { by: "human:x", at: "2020-01-01T00:00:00Z" }\n---\n')
    const c2 = scanBundle(root).concepts.find((x) => x.id === 'nogener')
    assert.equal(trustOf(c2).tier, 'human-reviewed')
  })

  it('team: actors never earn human-reviewed', () => {
    write('teamver.md', '---\ntype: Fact\nverified: { by: "team:platform", at: "2026-01-01T00:00:00Z" }\n---\n')
    const c = scanBundle(root).concepts.find((x) => x.id === 'teamver')
    assert.equal(trustOf(c).tier, 'machine-confirmed')
  })
})

describe('staleOf (SPEC §5.5)', () => {
  it('stale when now >= stale_after', () => {
    const insp = scanBundle(root)
    const c = insp.concepts.find((x) => x.id === 'stale')
    assert.deepEqual(staleOf(c), { stale: true, malformed: false })
  })

  it('fresh when no stale_after', () => {
    const insp = scanBundle(root)
    const c = insp.concepts.find((x) => x.id === 'metrics/revenue')
    assert.deepEqual(staleOf(c), { stale: false, malformed: false })
  })

  it('malformed stale_after is stale, never fresh', () => {
    write('badstale.md', '---\ntype: Fact\nstale_after: "yesterday"\n---\n')
    const c = scanBundle(root).concepts.find((x) => x.id === 'badstale')
    assert.deepEqual(staleOf(c), { stale: true, malformed: true })
  })
})

describe('resolveRef (SPEC §6)', () => {
  it('URLs stay URLs', () => {
    assert.deepEqual(resolveRef('https://x.example/a', root, root), { kind: 'url', value: 'https://x.example/a' })
  })

  it('leading slash resolves from the bundle root', () => {
    const r = resolveRef('/facts/endpoint.md', path.join(root, 'metrics'), root)
    assert.equal(r.kind, 'inside')
    assert.equal(r.path, path.join(root, 'facts/endpoint.md'))
  })

  it('relative resolves from the file directory', () => {
    const r = resolveRef('endpoint.md', path.join(root, 'facts'), root)
    assert.equal(r.path, path.join(root, 'facts/endpoint.md'))
  })

  it('legacy bundles fall back to the root', () => {
    const r = resolveRef('facts/endpoint.md', path.join(root, 'metrics'), root, true)
    assert.equal(r.kind, 'inside')
    assert.equal(r.path, path.join(root, 'facts/endpoint.md'))
    // Without the fallback the same value stays file-relative (inside, missing).
    const plain = resolveRef('facts/endpoint.md', path.join(root, 'metrics'), root, false)
    assert.equal(plain.kind, 'inside')
    assert.equal(plain.path, path.join(root, 'metrics/facts/endpoint.md'))
  })

  it('values escaping the root are external', () => {
    assert.equal(resolveRef('../../etc/passwd', root, root).kind, 'external')
  })
})

describe('isLegacyVersion', () => {
  it('classifies versions', () => {
    assert.equal(isLegacyVersion({ okfVersion: '0.3' }), false)
    assert.equal(isLegacyVersion({ okfVersion: '0.2' }), true)
    assert.equal(isLegacyVersion({ okfVersion: '0.1' }), true)
    assert.equal(isLegacyVersion(null), true)
    assert.equal(isLegacyVersion({ okfVersion: '1.0' }), false)
  })
})

describe('parseTs', () => {
  it('parses RFC 3339 and rejects junk', () => {
    assert.ok(parseTs('2026-06-25T09:00:00Z') > 0)
    assert.ok(parseTs('2026-06-25') > 0)
    assert.equal(parseTs('yesterday'), null)
    assert.equal(parseTs(null), null)
  })
})

describe('lintBundle', () => {
  it('reports errors, warnings and infos without rejecting', () => {
    const insp = scanBundle(root)
    const report = lintBundle(insp)
    assert.equal(report.counts.errors, 0)
    assert.ok(report.warnings.some((w) => w.includes('without "resource"')))
    assert.ok(report.infos.some((i) => i.includes('deprecated')))
    assert.ok(report.infos.some((i) => i.includes('stale since')))
    assert.ok(report.infos.some((i) => i.includes('broken in-bundle link')))
    assert.ok(report.infos.some((i) => i.includes('predate the last change')))
  })
})