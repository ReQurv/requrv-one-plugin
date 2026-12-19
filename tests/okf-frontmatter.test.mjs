import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { splitFrontmatter, parseFrontmatter } from '../plugins/okf-memory/server/okf/frontmatter.mjs'

const parse = (text) => {
  const { fm, body } = splitFrontmatter(text)
  if (fm === null) return { data: null, body, warnings: ['no-frontmatter'] }
  const { data, warnings } = parseFrontmatter(fm)
  return { data, body, warnings }
}

describe('splitFrontmatter', () => {
  it('splits a well-formed file', () => {
    const { fm, body } = splitFrontmatter('---\ntype: Metric\n---\n\n# Body\n')
    assert.deepEqual(fm, ['type: Metric'])
    assert.equal(body, '\n# Body\n')
  })

  it('returns null frontmatter when the file does not start with ---', () => {
    assert.equal(splitFrontmatter('# Hello\ntype: x').fm, null)
  })

  it('returns null frontmatter when the block is never closed', () => {
    assert.equal(splitFrontmatter('---\ntype: x\n').fm, null)
  })
})

describe('parseFrontmatter — block mappings and scalars', () => {
  it('parses the SPEC concept example', () => {
    const { data, warnings } = parse(`---
type: BigQuery Table
title: Customer Orders
description: One row per completed customer order across all channels.
resource: https://console.cloud.google.com/bigquery?p=acme&d=sales&t=orders
tags: [sales, orders, revenue]
generated: { by: reference_agent/gemini-2.5-pro, at: "2026-05-28T14:30:00Z" }
---`)
    assert.deepEqual(warnings, [])
    assert.equal(data.type, 'BigQuery Table')
    assert.equal(data.title, 'Customer Orders')
    assert.equal(data.resource, 'https://console.cloud.google.com/bigquery?p=acme&d=sales&t=orders')
    assert.deepEqual(data.tags, ['sales', 'orders', 'revenue'])
    assert.deepEqual(data.generated, { by: 'reference_agent/gemini-2.5-pro', at: '2026-05-28T14:30:00Z' })
  })

  it('quotes, numbers, booleans and null', () => {
    const { data } = parse(`---
type: T
okf_version: "0.3"
count: 5000
ratio: 1.5
flag: true
off: false
empty: null
tilde: ~
---`)
    assert.equal(data.okf_version, '0.3')
    assert.equal(data.count, 5000)
    assert.equal(data.ratio, 1.5)
    assert.equal(data.flag, true)
    assert.equal(data.off, false)
    assert.equal(data.empty, null)
    assert.equal(data.tilde, null)
  })

  it('single-quoted strings and inner colons', () => {
    const { data } = parse(`---
type: T
title: 'Revenue: the metric'
note: 'it''s fine'
---`)
    assert.equal(data.title, 'Revenue: the metric')
    assert.equal(data.note, "it's fine")
  })

  it('values containing colons (URLs) survive', () => {
    const { data } = parse('---\ntype: T\nresource: https://x.example/a:b\n---')
    assert.equal(data.resource, 'https://x.example/a:b')
  })
})

describe('parseFrontmatter — sequences', () => {
  it('block sequence of mappings (sources)', () => {
    const { data, warnings } = parse(`---
type: T
sources:
  - id: ga4-schema
    resource: https://developers.google.com/x
    title: GA4 schema
    usage_count: 5000
  - resource: /references/policy.md
---`)
    assert.deepEqual(warnings, [])
    assert.equal(data.sources.length, 2)
    assert.equal(data.sources[0].id, 'ga4-schema')
    assert.equal(data.sources[0].usage_count, 5000)
    assert.equal(data.sources[1].resource, '/references/policy.md')
  })

  it('block sequence of scalars (verified list)', () => {
    const { data } = parse(`---
type: T
verified:
  - { by: "human:ahormati", at: "2026-06-25T09:00:00Z" }
  - { by: "process:finance-nightly", at: "2026-06-26T02:00:00Z" }
---`)
    assert.equal(data.verified.length, 2)
    assert.equal(data.verified[0].by, 'human:ahormati')
  })

  it('sequence at the same indentation as its key', () => {
    const { data } = parse(`---
type: T
verified:
- { by: "human:x", at: "2026-06-25T09:00:00Z" }
---`)
    assert.equal(data.verified.length, 1)
    assert.equal(data.verified[0].by, 'human:x')
  })

  it('bare mapping is a one-item structure', () => {
    const { data } = parse('---\ntype: T\nverified: { by: "human:jsmith", at: "2026-08-25T09:00:00Z" }\n---')
    assert.deepEqual(data.verified, { by: 'human:jsmith', at: '2026-08-25T09:00:00Z' })
  })

  it('nested flow sequence in flow mapping', () => {
    const { data } = parse('---\ntype: T\nexecutor: { resource: /references/skills/run-on-bq.md, receipt: [job_id, executed_sql, result] }\n---')
    assert.deepEqual(data.executor.receipt, ['job_id', 'executed_sql', 'result'])
  })
})

describe('parseFrontmatter — lenience (SPEC §11.2)', () => {
  it('keeps unknown keys', () => {
    const { data } = parse('---\ntype: T\nx-acme-owner: "team:platform"\nsources:\n  - resource: /x.md\n    x-acme-note: kept\n---')
    assert.equal(data['x-acme-owner'], 'team:platform')
    assert.equal(data.sources[0]['x-acme-note'], 'kept')
  })

  it('warns on duplicate keys and keeps the later value', () => {
    const { data, warnings } = parse('---\ntype: T\ntitle: a\ntitle: b\n---')
    assert.equal(data.title, 'b')
    assert.ok(warnings.some((w) => w.includes('duplicate key "title"')))
  })

  it('warns and skips key:value without space', () => {
    const { data, warnings } = parse('---\ntype: T\ntitle:x\n---')
    assert.equal(data.title, undefined)
    assert.ok(warnings.some((w) => w.includes('cannot parse')))
  })

  it('warns on block scalars instead of failing', () => {
    const { data, warnings } = parse('---\ntype: T\ndescription: |\n  multi\n  line\n---')
    assert.equal(data.description, null)
    assert.ok(warnings.some((w) => w.includes('block scalars')))
  })

  it('warns on malformed flow values and keeps the text', () => {
    const { data, warnings } = parse('---\ntype: T\ntags: [a, b\n---')
    assert.equal(data.tags, '[a, b')
    assert.ok(warnings.some((w) => w.includes('malformed flow')))
  })

  it('skips comments and blank lines', () => {
    const { data, warnings } = parse('---\n# comment\ntype: T\n\nstatus: draft # trailing comment not supported but inline text is kept\n---')
    assert.equal(data.type, 'T')
    assert.deepEqual(warnings, [])
  })
})