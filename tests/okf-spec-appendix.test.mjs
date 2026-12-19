// Conformance check against the SPEC's own worked example (Appendix A:
// "an income statement"). The spec publishes the consumer table for a reader
// between 2026-06-15 and 2026-12-31; we reproduce it exactly.
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { scanBundle, trustOf, staleOf, lintBundle } from '../plugins/okf-memory/server/okf/core.mjs'

let root
let tmp

const w = (rel, text) => {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'okf-spec-'))
  root = path.join(tmp, 'finance')

  w(
    'index.md',
    `---
okf_version: "0.3"
title: Acme finance
description: Income-statement metrics and their sanctioned computations. Use it for revenue and profit questions.
license: CC-BY-4.0
---

# Metrics

* [Income statement (fiscal year)](metrics/income-statement.md) - Headline income-statement figures for a fiscal year.

# Computations

* [Revenue for fiscal year](computations/revenue.md) - Recognized revenue for a fiscal year, per Finance's definition.
* [Gross profit for fiscal year](computations/profit.md) - Gross profit by segment, per the cost-allocation standard.
`,
  )

  w(
    'metrics/income-statement.md',
    `---
type: Metric
title: Income statement (fiscal year)
description: Headline income-statement figures for a fiscal year.
tags: [finance, income-statement]
status: stable
generated: { by: reference_agent/gemini-2.5-pro, at: "2026-06-20T22:53:05Z" }
verified: { by: "human:ahormati", at: "2026-06-25T09:00:00Z" }
stale_after: "2026-12-31T00:00:00Z"
sources:
  - id: fpa-handbook
    resource: https://wiki.acme/finance/fpa-recognition
    title: FP&A reporting handbook
---

# Definition

The income statement reports [revenue](../computations/revenue.md) and
[gross profit](../computations/profit.md) for a fiscal year, per the recognition
policy.[^fpa-handbook]

[^fpa-handbook]: FP&A reporting handbook
`,
  )

  w(
    'computations/revenue.md',
    `---
type: Attested Computation
title: Revenue for fiscal year
description: Recognized revenue for a fiscal year, per Finance's definition.
tags: [finance, revenue]
status: stable
runtime: bigquery
parameters:
  - { name: year, type: integer, required: true }
executor:
  resource: /references/skills/run-on-bq.md
  receipt: [job_id, executed_sql, result]
attester:
  resource: /references/attesters/sql-equality.py
generated: { by: reference_agent/gemini-2.5-pro, at: "2026-06-20T14:00:00Z" }
verified: { by: "human:ahormati", at: "2026-06-25T09:00:00Z" }
stale_after: "2026-12-31T00:00:00Z"
sources:
  - id: rev-policy
    resource: https://wiki.acme/finance/revenue-recognition
    title: Revenue recognition policy
    author: "team:finance-fpa"
    last_modified: "2026-04-02T00:00:00Z"
  - id: exec-rev-dash
    resource: https://bi.acme.example/dashboards/exec-revenue
    title: Executive revenue dashboard
    author: "team:finance-fpa"
    usage_count: 5000
    last_modified: "2026-06-18T00:00:00Z"
usage_window: { from: "2026-06-01T00:00:00Z", to: "2026-06-30T00:00:00Z" }
---

# Computation

\`\`\`sql
SELECT SUM(amount) AS revenue
FROM finance.recognized_revenue
WHERE fiscal_year = @year
\`\`\`

Recognized revenue per the recognition policy,[^rev-policy] corroborated by
the executive revenue dashboard.[^exec-rev-dash]

[^rev-policy]: Revenue recognition policy
[^exec-rev-dash]: Executive revenue dashboard
`,
  )

  w(
    'computations/profit.md',
    `---
type: Attested Computation
title: Gross profit for fiscal year
description: Gross profit by segment, per the cost-allocation standard.
tags: [finance, profit]
status: stable
runtime: dbt
parameters:
  - { name: year, type: integer, required: true }
  - { name: segment, type: string, required: true }
executor:
  resource: /references/skills/run-dbt.md
  receipt: [run_id, compiled_sql, result]
attester:
  resource: /references/attesters/dbt-binding.py
generated: { by: reference_agent/gemini-2.5-pro, at: "2026-06-10T00:00:00Z" }
verified: { by: "process:finance-nightly", at: "2026-06-12T08:00:00Z" }
stale_after: "2026-06-15T00:00:00Z"
sources:
  - id: cost-alloc
    resource: https://wiki.acme/finance/cost-allocation
    title: Cost allocation standard
---

# Computation

\`\`\`sql
SELECT SUM(amount) AS gross_profit
FROM {{ ref('fct_income_statement') }}
WHERE fiscal_year = {{ var('year') }}
  AND segment = {{ var('segment') }}
\`\`\`

[^cost-alloc]: Cost allocation standard
`,
  )
})

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('SPEC Appendix A (income statement)', () => {
  // The spec's consumer table applies "on or after 2026-06-15 and before 2026-12-31".
  const now = Date.parse('2026-09-01T00:00:00Z')

  it('reproduces the published consumer table', () => {
    const insp = scanBundle(root)
    const byId = new Map(insp.concepts.map((c) => [c.id, c]))

    const revenue = byId.get('computations/revenue')
    assert.equal(trustOf(revenue, now).tier, 'human-reviewed')
    assert.equal(staleOf(revenue, now).stale, false)

    const profit = byId.get('computations/profit')
    assert.equal(trustOf(profit, now).tier, 'machine-confirmed')
    assert.equal(staleOf(profit, now).stale, true)

    const narrative = byId.get('metrics/income-statement')
    assert.equal(trustOf(narrative, now).tier, 'human-reviewed')
    assert.equal(staleOf(narrative, now).stale, false)
  })

  it('lints the example without errors or warnings', () => {
    const report = lintBundle(scanBundle(root), now)
    assert.deepEqual(report.errors, [])
    assert.deepEqual(report.warnings, [])
    assert.ok(report.infos.some((i) => i.includes('stale since')))
  })

  it('reads bundle metadata and parameters from the example', () => {
    const insp = scanBundle(root)
    assert.equal(insp.meta.okfVersion, '0.3')
    assert.equal(insp.meta.title, 'Acme finance')
    const revenue = insp.concepts.find((c) => c.id === 'computations/revenue')
    assert.deepEqual(revenue.frontmatter.parameters, [{ name: 'year', type: 'integer', required: true }])
    assert.deepEqual(revenue.frontmatter.executor.receipt, ['job_id', 'executed_sql', 'result'])
    assert.equal(revenue.sources.length, 2)
    assert.equal(revenue.sources[1].usageCount, 5000)
  })
})