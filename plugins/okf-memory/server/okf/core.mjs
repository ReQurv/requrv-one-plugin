// OKF v0.3 core: bundle discovery, trust tiers, freshness, path resolution,
// and conformance linting. Pure reading — never writes.
//
// Consumer rules follow SPEC §11.2: missing optional fields, unknown types,
// unknown extension keys and broken links are never reasons to reject.

import fs from 'node:fs'
import path from 'node:path'
import { splitFrontmatter, parseFrontmatter } from './frontmatter.mjs'

const RESERVED = new Set(['index.md', 'log.md'])
const KNOWN_STATUS = new Set(['draft', 'stable', 'deprecated'])
const RFC3339_RE = /^\d{4}-\d{2}-\d{2}([Tt ].*)?$/

/** Parses an RFC 3339 timestamp (or a Date). Returns epoch ms or null. */
export function parseTs(value) {
  if (value == null) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime()
  if (typeof value !== 'string') return null
  const t = value.trim()
  if (!t) return null
  if (!RFC3339_RE.test(t)) return null
  const ms = Date.parse(t)
  return Number.isNaN(ms) ? null : ms
}

/** Current UTC date as `YYYY-MM-DD`. */
export function todayUtc(now = new Date()) {
  return now.toISOString().slice(0, 10)
}

/**
 * Current time as an RFC 3339 date-time with Z. Milliseconds are kept:
 * RFC 3339 allows fractional seconds, and they keep the "current
 * verification" rule (§5.3) meaningful when a write and a verification
 * land in the same second.
 */
export function nowRfc3339(now = new Date()) {
  return now.toISOString()
}

function isInside(target, root) {
  return target === root || target.startsWith(root + path.sep)
}

/**
 * Scans a bundle root. Returns:
 * {
 *   root, meta: {okfVersion, title, description, license} | null,
 *   concepts: Concept[], skipped: [{path, reason}],
 *   warnings: string[], errors: string[]
 * }
 */
export function scanBundle(root) {
  const abs = path.resolve(String(root))
  let st
  try {
    st = fs.statSync(abs)
  } catch {
    throw new Error(`bundle root non trovato: ${abs}`)
  }
  if (!st.isDirectory()) throw new Error(`bundle root non è una directory: ${abs}`)

  const warnings = []
  const errors = []
  const skipped = []
  const concepts = []
  let meta = null

  const walk = (dir, rel) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      warnings.push(`cannot read ${rel || '.'}: ${e instanceof Error ? e.message : e}`)
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1))
    for (const ent of entries) {
      const name = ent.name
      if (name.startsWith('.')) continue // dot-paths are not part of the bundle (§3.2)
      const childRel = rel ? `${rel}/${name}` : name
      const childAbs = path.join(dir, name)
      if (ent.isSymbolicLink()) {
        warnings.push(`symlink skipped: ${childRel}`)
        continue
      }
      if (ent.isDirectory()) {
        walk(childAbs, childRel)
        continue
      }
      if (!ent.isFile() || !name.endsWith('.md')) continue // assets: not concepts
      if (RESERVED.has(name)) {
        const text = fs.readFileSync(childAbs, 'utf8')
        const { fm } = splitFrontmatter(text)
        if (name === 'index.md' && !rel) {
          // Bundle-root index.md: carries bundle metadata (§8.1).
          if (fm) {
            const { data, warnings: fw } = parseFrontmatter(fm)
            warnings.push(...fw.map((w) => `index.md: ${w}`))
            if (data) {
              meta = {
                okfVersion: data.okf_version != null ? String(data.okf_version) : null,
                title: data.title != null ? String(data.title) : null,
                description: data.description != null ? String(data.description) : null,
                license: data.license != null ? String(data.license) : null,
              }
            }
          }
        } else if (fm) {
          errors.push(`${childRel}: reserved file has frontmatter`)
        }
        skipped.push({ path: childRel, reason: 'reserved' })
        continue
      }
      const text = fs.readFileSync(childAbs, 'utf8')
      const { fm, body } = splitFrontmatter(text)
      if (!fm) {
        skipped.push({ path: childRel, reason: 'no frontmatter (not a concept)' })
        continue
      }
      const { data, warnings: fw } = parseFrontmatter(fm)
      warnings.push(...fw.map((w) => `${childRel}: ${w}`))
      if (!data) {
        errors.push(`${childRel}: frontmatter is not a YAML mapping`)
        skipped.push({ path: childRel, reason: 'unparseable frontmatter' })
        continue
      }
      if (typeof data.type !== 'string' || !data.type.trim()) {
        warnings.push(`${childRel}: .md file with frontmatter but no type (not a concept)`)
        skipped.push({ path: childRel, reason: 'no type (not a concept)' })
        continue
      }
      concepts.push(buildConcept(childRel, childAbs, data, text, body, warnings))
    }
  }
  walk(abs, '')

  return { root: abs, meta, concepts, skipped, warnings, errors }
}

function buildConcept(relPath, absPath, data, raw, body, warnings) {
  const id = relPath.replace(/\.md$/, '')
  const fileWarnings = []
  const status =
    typeof data.status === 'string'
      ? data.status
      : data.status != null
        ? String(data.status)
        : 'stable'
  if (data.status != null && !KNOWN_STATUS.has(status)) {
    fileWarnings.push(`unknown status "${status}" (kept raw; not stable per §5.4)`)
  }
  return {
    id,
    relPath,
    absPath,
    dir: path.dirname(relPath),
    type: data.type.trim(),
    title: data.title != null ? String(data.title) : path.basename(id),
    description: data.description != null ? String(data.description) : null,
    resource: data.resource != null ? String(data.resource) : null,
    tags: normalizeTags(data.tags, fileWarnings),
    status,
    supersededBy: data.superseded_by != null ? String(data.superseded_by) : null,
    staleAfter: data.stale_after != null ? data.stale_after : null,
    generated: normalizeGenerated(data.generated, fileWarnings),
    verified: normalizeVerified(data.verified, fileWarnings),
    sources: normalizeSources(data.sources, fileWarnings),
    usageWindow: data.usage_window != null ? data.usage_window : null,
    frontmatter: data,
    raw,
    body,
    warnings: fileWarnings,
  }
}

function normalizeTags(tags, warnings) {
  if (tags == null) return []
  if (Array.isArray(tags)) {
    const out = tags.filter((t) => t != null && t !== '')
    if (out.some((t) => typeof t !== 'string')) {
      warnings.push('tags: non-string entries dropped')
    }
    return out.filter((t) => typeof t === 'string').map(String)
  }
  // A scalar is ONE tag — never split at commas (§11.2).
  if (typeof tags === 'string' || typeof tags === 'number') {
    if (typeof tags === 'string') warnings.push('tags: scalar value treated as a single tag')
    return [String(tags)]
  }
  warnings.push('tags: unsupported shape (dropped)')
  return []
}

function normalizeGenerated(generated, warnings) {
  if (generated == null) return null
  if (typeof generated !== 'object' || Array.isArray(generated)) {
    warnings.push('generated: expected a mapping (ignored)')
    return null
  }
  if (typeof generated.by !== 'string' || !generated.by.trim()) {
    warnings.push('generated: missing "by" (actor)')
  }
  const at = generated.at != null ? String(generated.at) : null
  if (at !== null && parseTs(at) === null) {
    warnings.push(`generated: unparseable timestamp "${at}"`)
  }
  return { by: generated.by != null ? String(generated.by) : null, at }
}

function normalizeVerified(verified, warnings) {
  if (verified == null) return []
  let events
  if (Array.isArray(verified)) {
    events = verified
  } else if (typeof verified === 'object') {
    // A bare mapping is a list with one item (§5.2).
    events = [verified]
  } else {
    warnings.push('verified: expected a list of events (ignored)')
    return []
  }
  return events
    .filter((e) => e != null && typeof e === 'object' && !Array.isArray(e))
    .map((e) => {
      const by = typeof e.by === 'string' ? e.by : null
      const at = e.at != null ? String(e.at) : null
      if (!by || !at) warnings.push('verified: event missing "by" or "at" (ignored by consumers)')
      if (at !== null && parseTs(at) === null) {
        warnings.push(`verified: unparseable timestamp "${at}" in event by ${by ?? '?'}`)
      }
      return { by, at, valid: Boolean(by && at && parseTs(at) !== null) }
    })
}

function normalizeSources(sources, warnings) {
  if (sources == null) return []
  let list
  if (Array.isArray(sources)) list = sources
  else if (typeof sources === 'object') list = [sources]
  else {
    warnings.push('sources: expected a list (ignored)')
    return []
  }
  return list
    .filter((s) => s != null && typeof s === 'object' && !Array.isArray(s))
    .map((s) => {
      if (typeof s.resource !== 'string' || !s.resource.trim()) {
        warnings.push(`sources: entry without "resource" ignored${s.id ? ` (id: ${s.id})` : ''}`)
        return null
      }
      return {
        id: s.id != null ? String(s.id) : null,
        resource: String(s.resource),
        title: s.title != null ? String(s.title) : null,
        author: s.author != null ? String(s.author) : null,
        usageCount: s.usage_count != null ? s.usage_count : null,
        lastModified: s.last_modified != null ? String(s.last_modified) : null,
        raw: s,
      }
    })
    .filter(Boolean)
}

/**
 * Trust tier from CURRENT verifications only (§5.3). An event is current when
 * its `at` is equal to or later than `generated.at`, or when `generated` is
 * absent. Returns `{ tier, current, history, warnings }`.
 */
export function trustOf(concept, now = Date.now()) {
  const warnings = []
  const events = (concept.verified ?? []).filter((e) => e.valid)
  const gen = concept.generated
  let genMs = null
  if (gen) {
    if (gen.at === null) {
      warnings.push('generated without "at": verifications cannot be judged current')
    } else {
      genMs = parseTs(gen.at)
      if (genMs === null) warnings.push(`generated: unparseable "at" (${gen.at})`)
    }
  }
  const current = []
  const history = []
  for (const e of events) {
    if (genMs === null && !gen) {
      current.push(e)
      continue
    }
    if (gen === null || genMs === null) {
      history.push(e) // cannot establish currency → safe direction: not current
      continue
    }
    const eMs = parseTs(e.at)
    if (eMs === null) {
      history.push(e)
      continue
    }
    if (eMs >= genMs) current.push(e)
    else history.push(e)
  }
  void now
  let tier = 'unverified'
  if (current.length > 0) {
    tier = current.some((e) => e.by.startsWith('human:')) ? 'human-reviewed' : 'machine-confirmed'
  }
  return { tier, current, history, warnings }
}

/** Freshness (§5.5): stale when now >= stale_after; unparseable = stale. */
export function staleOf(concept, now = Date.now()) {
  const raw = concept.staleAfter
  if (raw == null || raw === '') return { stale: false, malformed: false }
  const ms = parseTs(raw)
  if (ms === null) return { stale: true, malformed: true }
  return { stale: now >= ms, malformed: false }
}

/** True for bundles that may use the v0.2 path fallback (§12.1). */
export function isLegacyVersion(meta) {
  const v = meta?.okfVersion
  if (!v) return true
  const m = /^(\d+)\.(\d+)/.exec(String(v).trim())
  if (!m) return true
  const major = Number(m[1])
  const minor = Number(m[2])
  return major === 0 && minor <= 2
}

/**
 * Resolves a link target or path field (§6). Returns:
 * `{kind: 'url'}` | `{kind: 'inside', path}` | `{kind: 'external', value}` | null
 */
export function resolveRef(value, fromDir, root, legacy = false) {
  if (typeof value !== 'string' || !value.trim()) return null
  let v = value.trim()
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(v)) return { kind: 'url', value: v }
  v = v.split('#')[0]
  if (!v) return null
  try {
    v = decodeURIComponent(v)
  } catch {
    /* keep as-is */
  }
  const inside = (p) => (isInside(p, root) ? { kind: 'inside', path: p } : null)
  if (v.startsWith('/')) {
    const target = path.resolve(root, `.${v}`)
    return inside(target) ?? { kind: 'external', value }
  }
  const target = path.resolve(fromDir, v)
  const direct = inside(target)
  if (direct && (!legacy || fs.existsSync(target))) return direct
  if (legacy) {
    // v0.2 fallback (§12.1): a bare path that does not resolve from its file
    // directory may have been written from the bundle root.
    const alt = path.resolve(root, v)
    if (inside(alt) && (fs.existsSync(alt) || !direct)) {
      return { kind: 'inside', path: alt, fallback: true }
    }
  }
  return direct ?? { kind: 'external', value }
}

const LINK_RE = /\[[^\]]*\]\(\s*([^)\s]+?)(?:\s+"[^"]*")?\s*\)/g

/**
 * Conformance report (§11.1 errors, warnings for real-world input, infos).
 */
export function lintBundle(inspection, now = Date.now()) {
  const errors = [...inspection.errors]
  const warnings = [...inspection.warnings]
  const infos = []
  const legacy = isLegacyVersion(inspection.meta)

  if (!inspection.meta) {
    infos.push('bundle root has no index.md with frontmatter (producers SHOULD add one)')
  } else if (!inspection.meta.okfVersion) {
    warnings.push('bundle-root index.md has no okf_version')
  }

  for (const c of inspection.concepts) {
    for (const w of c.warnings) warnings.push(`${c.relPath}: ${w}`)

    // Provenance shape.
    for (const s of c.sources) {
      if (!s.resource) warnings.push(`${c.relPath}: sources entry without resource`)
    }
    // generated shape.
    if (c.generated && !c.generated.by) {
      warnings.push(`${c.relPath}: generated without "by"`)
    }
    if (c.generated?.at && parseTs(c.generated.at) === null) {
      warnings.push(`${c.relPath}: generated.at unparseable ("${c.generated.at}")`)
    }
    // stale_after.
    if (c.staleAfter != null && c.staleAfter !== '') {
      if (parseTs(c.staleAfter) === null) {
        warnings.push(`${c.relPath}: stale_after unparseable ("${c.staleAfter}") — treated as stale`)
      } else if (now >= parseTs(c.staleAfter)) {
        infos.push(`${c.relPath}: stale since ${c.staleAfter}`)
      }
    }
    // Lifecycle.
    if (c.status === 'deprecated') {
      infos.push(`${c.relPath}: deprecated${c.supersededBy ? ` → ${c.supersededBy}` : ' (no superseded_by)'}`)
      if (c.supersededBy) {
        const ref = resolveRef(c.supersededBy, c.dir, inspection.root, legacy)
        if (ref?.kind === 'inside' && !fs.existsSync(ref.path)) {
          warnings.push(`${c.relPath}: superseded_by target missing (${c.supersededBy})`)
        }
      }
    }
    // Trust history.
    const trust = trustOf(c, now)
    for (const w of trust.warnings) warnings.push(`${c.relPath}: ${w}`)
    if (trust.history.length > 0) {
      infos.push(`${c.relPath}: ${trust.history.length} verification(s) predate the last change`)
    }
    // Links inside the bundle.
    for (const match of c.body.matchAll(LINK_RE)) {
      const ref = resolveRef(match[1], c.dir, inspection.root, legacy)
      if (ref?.kind === 'inside' && !fs.existsSync(ref.path)) {
        infos.push(`${c.relPath}: broken in-bundle link (${match[1]})`)
      }
    }
  }

  for (const s of inspection.skipped) {
    if (s.reason.startsWith('no frontmatter')) continue // README.md & co: correct, not a warning
    infos.push(`${s.path}: skipped (${s.reason})`)
  }

  return { errors, warnings, infos, counts: { errors: errors.length, warnings: warnings.length, infos: infos.length } }
}