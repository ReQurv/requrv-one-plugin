#!/usr/bin/env node
// OKF Memory — MCP stdio server (zero dependencies, Node >= 18).
//
// Exposes the okf_* tools over the Model Context Protocol (newline-delimited
// JSON-RPC 2.0 on stdin/stdout). The host (ReQurv One) spawns this process
// with cwd = the chat's working folder; `{{pluginDir}}` and OKF_GLOBAL_DIR
// come from mcp.json.
//
// Bundle roots:
//   "project" → <cwd>/okf            (knowledge about the working project)
//   "global"  → $OKF_GLOBAL_DIR      (durable cross-project agent memory)
//   <path>    → absolute or cwd-relative path

import { createInterface } from 'node:readline'
import path from 'node:path'
import fs from 'node:fs'
import { scanBundle, trustOf, staleOf, lintBundle, isLegacyVersion, resolveRef } from './okf/core.mjs'
import { initBundle, putConcept, verifyConcept, deprecateConcept } from './okf/write.mjs'

const SERVER_NAME = 'okf-memory'
const SERVER_VERSION = '0.2.0'
const DEFAULT_PROTOCOL = '2025-06-18'

// ── bundle root resolution ─────────────────────────────────────────────────

/** Id di un bundle condiviso: stesso charset del validator dell'app (`okfshared.rs`). */
const SHARED_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

function sharedDir() {
  const dir = process.env.OKF_SHARED_DIR
  if (!dir || !dir.trim()) {
    throw new Error('bundle "shared" non configurato: OKF_SHARED_DIR non è impostato')
  }
  return path.resolve(dir.trim())
}

/**
 * Radice di un bundle. `shared` (senza id) è la radice multipla: solo
 * `okf_scan` la accetta e la enumera; gli altri tool richiedono `shared:<id>`.
 */
function resolveRoot(bundleArg, { allowMulti = false } = {}) {
  const arg = bundleArg == null || String(bundleArg).trim() === '' ? 'project' : String(bundleArg).trim()
  if (arg === 'global') {
    const dir = process.env.OKF_GLOBAL_DIR
    if (!dir || !dir.trim()) {
      throw new Error('bundle "global" non configurato: OKF_GLOBAL_DIR non è impostato')
    }
    return path.resolve(dir.trim())
  }
  if (arg === 'shared') {
    if (!allowMulti) {
      throw new Error(
        'bundle "shared" è solo per okf_scan (enumerazione): per leggere/scrivere usa "shared:<bundleId>"',
      )
    }
    return sharedDir()
  }
  if (arg.startsWith('shared:')) {
    const id = arg.slice('shared:'.length).trim()
    if (!SHARED_ID_RE.test(id) || id.includes('..')) {
      throw new Error(`bundle id non valido: ${id}`)
    }
    return path.join(sharedDir(), id)
  }
  if (arg === 'project') return path.resolve(process.cwd(), 'okf')
  if (path.isAbsolute(arg)) return path.resolve(arg)
  return path.resolve(process.cwd(), arg)
}

/** Id dei bundle condivisi presenti (cartelle valide sotto OKF_SHARED_DIR). */
function listSharedBundleIds() {
  const dir = sharedDir()
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(
      (e) =>
        e.isDirectory() &&
        !e.name.startsWith('.') &&
        SHARED_ID_RE.test(e.name) &&
        !e.name.includes('..'),
    )
    .map((e) => e.name)
    .sort()
}

// ── tool implementations ───────────────────────────────────────────────────

function toolInit(args) {
  const title = typeof args.title === 'string' ? args.title.trim() : ''
  if (!title) throw new Error('title: obbligatorio (una riga, per gli utenti e per il routing degli agenti)')
  const root = resolveRoot(args.bundle)
  const res = initBundle(root, {
    title,
    description: typeof args.description === 'string' ? args.description.trim() : undefined,
    license: typeof args.license === 'string' ? args.license.trim() : undefined,
  })
  return { ok: true, root, ...res }
}

/** Scan di una singola root → risposta (usata sia da okf_scan che dall'enumerazione shared). */
function scanBundleResponse(root, args, now, bundleId = null) {
  const inspection = scanBundle(root)
  const legacy = isLegacyVersion(inspection.meta)
  let concepts = inspection.concepts.map((c) => {
    const trust = trustOf(c, now)
    const stale = staleOf(c, now)
    return {
      concept: c,
      tier: trust.tier,
      stale: stale.stale,
      staleMalformed: stale.malformed,
    }
  })
  if (typeof args.type === 'string' && args.type.trim()) {
    const t = args.type.trim().toLowerCase()
    concepts = concepts.filter((x) => x.concept.type.toLowerCase() === t)
  }
  if (typeof args.tag === 'string' && args.tag.trim()) {
    const tag = args.tag.trim().toLowerCase()
    concepts = concepts.filter((x) => x.concept.tags.some((t) => t.toLowerCase() === tag))
  }
  if (typeof args.grep === 'string' && args.grep.trim()) {
    const g = args.grep.trim().toLowerCase()
    concepts = concepts.filter(
      (x) =>
        x.concept.id.toLowerCase().includes(g) ||
        x.concept.title.toLowerCase().includes(g) ||
        (x.concept.description ?? '').toLowerCase().includes(g) ||
        x.concept.type.toLowerCase().includes(g) ||
        x.concept.body.toLowerCase().includes(g),
    )
  }
  if (args.current) {
    concepts = concepts.filter((x) => x.concept.status === 'stable' || x.concept.status === 'draft')
  }
  if (args.stale) concepts = concepts.filter((x) => x.stale)
  if (args.deprecated) concepts = concepts.filter((x) => x.concept.status === 'deprecated')
  if (args.unverified) concepts = concepts.filter((x) => x.tier === 'unverified')

  return {
    ok: true,
    ...(bundleId ? { bundleId } : {}),
    root,
    okfVersion: inspection.meta?.okfVersion ?? null,
    title: inspection.meta?.title ?? null,
    description: inspection.meta?.description ?? null,
    legacyVersion: legacy,
    count: concepts.length,
    concepts: concepts.map((x) => ({
      id: x.concept.id,
      type: x.concept.type,
      title: x.concept.title,
      description: x.concept.description,
      trustTier: x.tier,
      status: x.concept.status,
      stale: x.stale,
      staleAfter: x.concept.staleAfter,
      supersededBy: x.concept.supersededBy,
      generatedBy: x.concept.generated?.by ?? null,
      generatedAt: x.concept.generated?.at ?? null,
      tags: x.concept.tags,
    })),
    warnings: inspection.warnings,
  }
}

function toolScan(args) {
  const raw = args.bundle == null || String(args.bundle).trim() === '' ? 'project' : String(args.bundle).trim()
  const now = Date.now()
  if (raw === 'shared') {
    // Enumerazione: ogni cartella valida sotto OKF_SHARED_DIR è un bundle
    // (i bundle di progetto sincronizzati via mesh — SPEC app/okf-memory).
    const root = sharedDir()
    const bundles = listSharedBundleIds().map((id) => {
      try {
        return scanBundleResponse(path.join(root, id), args, now, id)
      } catch (e) {
        return { ok: false, bundleId: id, error: e instanceof Error ? e.message : String(e) }
      }
    })
    return { ok: true, root, count: bundles.length, bundles }
  }
  const bundleId = raw.startsWith('shared:') ? raw.slice('shared:'.length).trim() : null
  return scanBundleResponse(resolveRoot(args.bundle), args, now, bundleId)
}

function toolGet(args) {
  const root = resolveRoot(args.bundle)
  const id = typeof args.id === 'string' ? args.id.trim().replace(/\.md$/, '') : ''
  if (!id) throw new Error('id: obbligatorio')
  const inspection = scanBundle(root)
  const concept = inspection.concepts.find((c) => c.id === id)
  if (!concept) {
    throw new Error(`concept non trovato: ${id} (concepts disponibili: ${inspection.concepts.map((c) => c.id).join(', ') || 'nessuno'})`)
  }
  const now = Date.now()
  const trust = trustOf(concept, now)
  const stale = staleOf(concept, now)
  const legacy = isLegacyVersion(inspection.meta)
  // Resolve in-bundle links with the same rules as path fields (§6).
  const links = []
  const linkRe = /\[[^\]]*\]\(\s*([^)\s]+?)(?:\s+"[^"]*")?\s*\)/g
  const fromDir = path.join(inspection.root, concept.dir)
  for (const m of concept.body.matchAll(linkRe)) {
    const ref = resolveRef(m[1], fromDir, inspection.root, legacy)
    if (ref?.kind === 'inside') links.push({ target: m[1], path: ref.path, exists: fs.existsSync(ref.path) })
    else if (ref?.kind === 'external') links.push({ target: m[1], kind: 'external' })
  }
  return {
    ok: true,
    id: concept.id,
    path: concept.relPath,
    type: concept.type,
    title: concept.title,
    description: concept.description,
    tags: concept.tags,
    status: concept.status,
    trustTier: trust.tier,
    trustHistory: trust.history.map((e) => ({ by: e.by, at: e.at })),
    currentVerifications: trust.current.map((e) => ({ by: e.by, at: e.at })),
    stale: stale.stale,
    staleMalformed: stale.malformed,
    staleAfter: concept.staleAfter,
    supersededBy: concept.supersededBy,
    generated: concept.generated,
    sources: concept.sources.map((s) => ({ id: s.id, resource: s.resource, title: s.title, author: s.author })),
    links,
    body: concept.body.trim(),
    warnings: [...inspection.warnings, ...concept.warnings, ...trust.warnings],
  }
}

function toolPut(args) {
  const root = resolveRoot(args.bundle)
  return putConcept(root, args)
}

function toolVerify(args) {
  const root = resolveRoot(args.bundle)
  const id = String(args.id ?? '')
  const res = verifyConcept(root, id, args.by)
  // Recompute the tier after recording.
  const inspection = scanBundle(root)
  const concept = inspection.concepts.find((c) => c.id === id.replace(/\.md$/, ''))
  if (concept) res.trustTier = trustOf(concept).tier
  return res
}

function toolDeprecate(args) {
  const root = resolveRoot(args.bundle)
  const id = String(args.id ?? '')
  return deprecateConcept(root, id, {
    supersededBy: typeof args.superseded_by === 'string' ? args.superseded_by : undefined,
    reason: typeof args.reason === 'string' ? args.reason : undefined,
  })
}

function toolLint(args) {
  const root = resolveRoot(args.bundle)
  const inspection = scanBundle(root)
  const report = lintBundle(inspection)
  return { ok: true, root, ...report }
}

// ── tool schemas ───────────────────────────────────────────────────────────

const BUNDLE_SCHEMA = {
  type: 'string',
  description:
    'Bundle root: "project" (<cwd>/okf, default), "global" (durable cross-project memory), ' +
    '"shared:<bundleId>" (project bundle synced across members via the app mesh — enumerate with okf_scan bundle "shared"), or a path.',
}

const TOOLS = [
  {
    name: 'okf_init',
    description:
      'Create an OKF v0.3 bundle at the root (index.md with root frontmatter + log.md). Never overwrites an existing index.md.',
    inputSchema: {
      type: 'object',
      properties: {
        bundle: BUNDLE_SCHEMA,
        title: { type: 'string', description: 'Bundle title.' },
        description: {
          type: 'string',
          description: 'One sentence written for routing: what the bundle covers and when to use it.',
        },
        license: { type: 'string', description: 'SPDX license id (e.g. CC-BY-4.0).' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'okf_scan',
    description:
      'List the concepts of a bundle with computed trust tier, status and freshness. Filters narrow the list. ' +
      'With bundle "shared", enumerates every synced project bundle ({bundles: [...]}), each scanned like a normal one.',
    inputSchema: {
      type: 'object',
      properties: {
        bundle: BUNDLE_SCHEMA,
        type: { type: 'string', description: 'Only concepts of this type.' },
        tag: { type: 'string', description: 'Only concepts with this tag.' },
        grep: { type: 'string', description: 'Case-insensitive substring over id/title/description/type/body.' },
        current: { type: 'boolean', description: 'Only current concepts (status stable or draft).' },
        stale: { type: 'boolean', description: 'Only stale concepts.' },
        deprecated: { type: 'boolean', description: 'Only deprecated concepts.' },
        unverified: { type: 'boolean', description: 'Only unverified concepts.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'okf_get',
    description:
      'Read one concept in full: frontmatter, body, computed trust tier + history, freshness, resolved links, sources.',
    inputSchema: {
      type: 'object',
      properties: { bundle: BUNDLE_SCHEMA, id: { type: 'string', description: 'Concept id (path without .md).' } },
      required: ['bundle', 'id'],
      additionalProperties: false,
    },
  },
  {
    name: 'okf_put',
    description:
      'Create or update a concept. Stamps `generated` (by + at) on every write that changes meaning — previous verifications become history and the trust tier drops until a person reconfirms. Preserves unknown keys and verified history. Update index.md/log.md automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        bundle: BUNDLE_SCHEMA,
        id: { type: 'string', description: 'Concept id: bundle-relative path without .md (e.g. "decisions/use-bun").' },
        type: { type: 'string', description: 'Concept type (e.g. "Decision", "Preference", "Fact").' },
        title: { type: 'string' },
        description: { type: 'string' },
        body: { type: 'string', description: 'Markdown body (CommonMark + GFM).' },
        tags: { type: 'array', items: { type: 'string' } },
        status: { type: 'string', description: 'draft | stable | deprecated (absent = stable).' },
        stale_after: { type: 'string', description: 'RFC 3339 instant after which the concept is stale.' },
        sources: {
          type: 'array',
          description: 'Provenance entries; each needs resource, may carry id/title/author/usage_count/last_modified.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              resource: { type: 'string' },
              title: { type: 'string' },
              author: { type: 'string' },
              usage_count: { type: 'number' },
              last_modified: { type: 'string' },
            },
            required: ['resource'],
            additionalProperties: false,
          },
        },
        usage_window: {
          type: 'object',
          properties: { from: { type: 'string' }, to: { type: 'string' } },
          required: ['from', 'to'],
          additionalProperties: false,
        },
        generated_by: {
          type: 'string',
          description: 'Actor of this write, e.g. "requrv-one/<model>". Default: $OKF_ACTOR or "requrv-one/agent".',
        },
      },
      required: ['bundle', 'id', 'type'],
      additionalProperties: false,
    },
  },
  {
    name: 'okf_verify',
    description:
      'Record a verification event {by, at=now} on a concept. Only use when a person/process actually confirmed the content; never invent one. Returns the recomputed trust tier.',
    inputSchema: {
      type: 'object',
      properties: {
        bundle: BUNDLE_SCHEMA,
        id: { type: 'string', description: 'Concept id (path without .md).' },
        by: {
          type: 'string',
          description: 'Actor: "human:<id>" for a person, "<producer>/<version>" for a tool, "process:<id>" / "team:<id>" otherwise.',
        },
      },
      required: ['bundle', 'id', 'by'],
      additionalProperties: false,
    },
  },
  {
    name: 'okf_deprecate',
    description:
      'Retire a concept: status=deprecated (+ superseded_by pointer, + reason appended to the body). Consumers following superseded_by reach the replacement.',
    inputSchema: {
      type: 'object',
      properties: {
        bundle: BUNDLE_SCHEMA,
        id: { type: 'string', description: 'Concept id (path without .md).' },
        superseded_by: { type: 'string', description: 'Path (leading /) or URL of the replacement concept.' },
        reason: { type: 'string', description: 'Why it was retired (appended to the body).' },
      },
      required: ['bundle', 'id'],
      additionalProperties: false,
    },
  },
  {
    name: 'okf_lint',
    description:
      'Conformance report for a bundle (SPEC §11): errors, warnings, infos. Never rejects a bundle — reports.',
    inputSchema: {
      type: 'object',
      properties: { bundle: BUNDLE_SCHEMA },
      additionalProperties: false,
    },
  },
]

const IMPLEMENTATIONS = {
  okf_init: toolInit,
  okf_scan: toolScan,
  okf_get: toolGet,
  okf_put: toolPut,
  okf_verify: toolVerify,
  okf_deprecate: toolDeprecate,
  okf_lint: toolLint,
}

// ── JSON-RPC transport ─────────────────────────────────────────────────────

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

function result(id, value) {
  send({ jsonrpc: '2.0', id, result: value })
}

function error(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

function toolResult(id, payload) {
  result(id, {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError: false,
  })
}

function toolError(id, message) {
  result(id, {
    content: [{ type: 'text', text: message }],
    isError: true,
  })
}

function handle(msg) {
  const { id, method, params } = msg
  const isRequest = id !== undefined && id !== null
  try {
    switch (method) {
      case 'initialize': {
        const requested = params?.protocolVersion
        result(id, {
          protocolVersion: typeof requested === 'string' && requested ? requested : DEFAULT_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        })
        return
      }
      case 'notifications/initialized':
      case 'initialized':
        return // notification: no response
      case 'ping':
        if (isRequest) result(id, {})
        return
      case 'tools/list':
        if (isRequest) result(id, { tools: TOOLS })
        return
      case 'tools/call': {
        if (!isRequest) return
        const name = params?.name
        const fn = IMPLEMENTATIONS[name]
        if (!fn) {
          toolError(id, `tool sconosciuto: ${name}`)
          return
        }
        try {
          toolResult(id, fn(params?.arguments ?? {}))
        } catch (e) {
          toolError(id, e instanceof Error ? e.message : String(e))
        }
        return
      }
      default:
        if (isRequest) error(id, -32601, `method not found: ${method}`)
    }
  } catch (e) {
    if (isRequest) error(id, -32603, e instanceof Error ? e.message : String(e))
    else process.stderr.write(`[okf-memory] ${e instanceof Error ? e.stack : e}\n`)
  }
}

const rl = createInterface({ input: process.stdin, terminal: false })
rl.on('line', (line) => {
  const text = line.trim()
  if (!text) return
  let msg
  try {
    msg = JSON.parse(text)
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
    return
  }
  handle(msg)
})
rl.on('close', () => process.exit(0))

process.on('uncaughtException', (e) => {
  process.stderr.write(`[okf-memory] uncaught: ${e instanceof Error ? e.stack : e}\n`)
})
process.on('unhandledRejection', (e) => {
  process.stderr.write(`[okf-memory] unhandled rejection: ${e}\n`)
})