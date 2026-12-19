import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initBundle, putConcept, verifyConcept, deprecateConcept, ensureIndexEntry, appendLog } from '../plugins/okf-memory/server/okf/write.mjs'
import { scanBundle, trustOf } from '../plugins/okf-memory/server/okf/core.mjs'

let root
let tmp

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'okf-write-'))
  root = path.join(tmp, 'bundle')
})

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('initBundle', () => {
  it('creates index.md + log.md with root frontmatter', () => {
    const res = initBundle(root, { title: 'Agent memory', description: 'Durable memory.', license: 'CC-BY-4.0' })
    assert.deepEqual(res.created.sort(), ['index.md', 'log.md'])
    const index = read('index.md')
    assert.ok(index.startsWith('---\nokf_version: "0.3"\ntitle: "Agent memory"\n'))
    assert.ok(index.includes('description: "Durable memory."'))
    assert.ok(index.includes('license: "CC-BY-4.0"'))
    assert.ok(read('log.md').includes('## '))
  })

  it('never overwrites an existing index.md', () => {
    fs.rmSync(path.join(root, 'log.md'), { force: true }) // isolate from the previous test
    fs.writeFileSync(path.join(root, 'index.md'), '---\nokf_version: "0.3"\ntitle: Mine\n---\n')
    const res = initBundle(root, { title: 'Other' })
    assert.deepEqual(res.created, ['log.md']) // index.md already there
    assert.ok(read('index.md').includes('title: Mine'))
    assert.deepEqual(res.warnings, [])
  })

  it('warns (without touching) an index.md without frontmatter', () => {
    fs.writeFileSync(path.join(root, 'index.md'), '# Plain\n')
    const res = initBundle(root, { title: 'Other' })
    assert.ok(res.warnings.some((w) => w.includes('frontmatter')))
    assert.equal(read('index.md'), '# Plain\n')
  })
})

describe('putConcept — creation', () => {
  before(() => {
    fs.rmSync(root, { recursive: true, force: true })
    initBundle(root, { title: 'Agent memory' })
  })

  it('writes a conformant concept and updates index/log', () => {
    const res = putConcept(root, {
      id: 'decisions/use-bun',
      type: 'Decision',
      title: 'Use bun',
      description: 'The workspace uses bun as package manager.',
      body: '# Decision\n\nWe use bun.\n',
      tags: ['tooling'],
      generated_by: 'requrv-one/test-model',
    })
    assert.equal(res.created, true)
    const text = read('decisions/use-bun.md')
    assert.ok(text.startsWith('---\ntype: "Decision"\n'))
    assert.ok(text.includes('generated: { by: "requrv-one/test-model", at: "'))
    assert.ok(text.includes('# Decision'))
    // directory index.md created with the entry
    assert.ok(read('decisions/index.md').includes('* [Use bun](use-bun.md) - The workspace uses bun as package manager.'))
    // root log.md got the Creation entry
    assert.ok(read('log.md').includes('**Creation**:'))
  })

  it('rejects reserved ids and escapes', () => {
    assert.throws(() => putConcept(root, { id: 'index', type: 'T' }), /riservato/)
    assert.throws(() => putConcept(root, { id: '../escape', type: 'T' }), /non valido/)
    assert.throws(() => putConcept(root, { id: 'x', type: '' }), /type/)
  })
})

describe('putConcept — updates preserve what they do not own', () => {
  let beforeText

  before(() => {
    fs.writeFileSync(
      path.join(root, 'custom.md'),
      [
        '---',
        'type: Fact',
        'title: Custom',
        'x-acme-owner: "team:platform"',
        'generated: { by: "requrv-one/old", at: "2026-01-01T00:00:00Z" }',
        'verified:',
        '  - { by: "human:jsmith", at: "2026-02-01T00:00:00Z" }',
        '---',
        '',
        'Human written body.',
        '',
      ].join('\n'),
    )
    beforeText = read('custom.md')
  })

  it('keeps unknown keys and verified history byte-identical', () => {
    const res = putConcept(root, {
      id: 'custom',
      type: 'Fact',
      description: 'Updated description.',
      generated_by: 'requrv-one/new-model',
    })
    assert.equal(res.created, false)
    const text = read('custom.md')
    assert.ok(text.includes('x-acme-owner: "team:platform"'))
    assert.ok(text.includes('- { by: "human:jsmith", at: "2026-02-01T00:00:00Z" }'))
    assert.ok(text.includes('Human written body.'))
    assert.ok(text.includes('description: "Updated description."'))
    assert.ok(!text.includes('2026-01-01T00:00:00Z'), 'old generated.at must be gone')
    assert.ok(res.notes.some((n) => n.includes('ha bisogno di una nuova verifica')))
    // The body is untouched; only frontmatter changed.
    assert.ok(text.split('---')[2].includes('Human written body.'))
  })

  it('the tier drops after a meaning change (SPEC §5.3)', () => {
    const c = scanBundle(root).concepts.find((x) => x.id === 'custom')
    assert.equal(trustOf(c).tier, 'unverified')
    verifyConcept(root, 'custom', 'human:jsmith')
    const c2 = scanBundle(root).concepts.find((x) => x.id === 'custom')
    assert.equal(trustOf(c2).tier, 'human-reviewed')
  })
})

describe('verifyConcept', () => {
  before(() => {
    putConcept(root, { id: 'november', type: 'Fact', title: 'November' })
  })

  it('adds a verified block to a concept without one', () => {
    const res = verifyConcept(root, 'november', 'human:jsmith')
    assert.equal(res.ok, true)
    const text = read('november.md')
    assert.ok(text.includes('verified:'))
    assert.ok(/- \{ by: "human:jsmith", at: "\d{4}-\d{2}-\d{2}T/.test(text))
  })

  it('normalizes a flow mapping to a list, preserving the event', () => {
    fs.writeFileSync(
      path.join(root, 'flowver.md'),
      '---\ntype: Fact\nverified: { by: "human:jsmith", at: "2026-02-01T00:00:00Z" }\n---\n\nBody.\n',
    )
    verifyConcept(root, 'flowver', 'process:ci')
    const text = read('flowver.md')
    assert.ok(text.includes('- { by: "human:jsmith", at: "2026-02-01T00:00:00Z" }'))
    assert.ok(text.includes('"process:ci"'))
    assert.ok(text.includes('Body.'))
  })

  it('warns about unusual actors without rejecting', () => {
    const res = verifyConcept(root, 'november', 'not-an-actor')
    assert.ok(res.notes.some((n) => n.includes('actor inatteso')))
  })
})

describe('deprecateConcept', () => {
  before(() => {
    putConcept(root, { id: 'legacy', type: 'Fact', title: 'Legacy' })
    putConcept(root, { id: 'successor', type: 'Fact', title: 'Successor' })
  })

  it('sets status + superseded_by and appends the reason', () => {
    const res = deprecateConcept(root, 'legacy', { supersededBy: '/successor.md', reason: 'Replaced.' })
    assert.equal(res.ok, true)
    const text = read('legacy.md')
    assert.ok(text.includes('status: "deprecated"'))
    assert.ok(text.includes('superseded_by: "/successor.md"'))
    assert.ok(text.includes('> Deprecated: Replaced.'))
    assert.equal(res.notes.length, 0)
  })

  it('notes when superseded_by points at a missing file', () => {
    const res = deprecateConcept(root, 'legacy', { supersededBy: '/nowhere.md' })
    assert.ok(res.notes.some((n) => n.includes('inesistente')))
  })
})

describe('index/log upkeep', () => {
  it('replaces an existing entry line instead of duplicating it', () => {
    const r = path.join(tmp, 'idx')
    fs.mkdirSync(r, { recursive: true })
    fs.writeFileSync(path.join(r, 'index.md'), '# Dirs\n\n* [Old](a.md) - old.\n* [Keep](b.md) - keep.\n')
    ensureIndexEntry(r, 'a', 'New', 'new description.')
    const text = fs.readFileSync(path.join(r, 'index.md'), 'utf8')
    assert.ok(text.includes('* [New](a.md) - new description.'))
    assert.ok(!text.includes('* [Old](a.md)'))
    assert.ok(text.includes('* [Keep](b.md) - keep.'))
  })

  it('appends log entries inside the matching date section', () => {
    const r = path.join(tmp, 'logdir')
    fs.mkdirSync(r, { recursive: true })
    const today = new Date().toISOString().slice(0, 10)
    fs.writeFileSync(
      path.join(r, 'log.md'),
      `# Directory Update Log\n\n## ${today}\n* **Creation**: first.\n\n## 2020-01-01\n* **Initialization**: old.\n`,
    )
    appendLog(r, 'Update', 'second.')
    const text = fs.readFileSync(path.join(r, 'log.md'), 'utf8')
    const todaySection = text.split('## ')[1]
    assert.ok(todaySection.includes('* **Creation**: first.'))
    assert.ok(todaySection.includes('* **Update**: second.'))
    assert.ok(!todaySection.includes('Initialization'))
  })
})