// Line-oriented OKF writer.
//
// Guarantees (SPEC §4.1): a producer that modifies a file keeps the keys it
// does not understand and MUST NOT re-serialize values it did not change.
// Every edit here touches whole frontmatter key blocks and appends body/log
// lines — everything else stays byte-identical (the file's own EOL is kept).

import fs from 'node:fs'
import path from 'node:path'
import { nowRfc3339, todayUtc } from './core.mjs'

/** Quotes a string as a YAML double-quoted scalar (JSON quoting is a subset). */
export function q(value) {
  return JSON.stringify(String(value))
}

function readLines(abs) {
  const text = fs.readFileSync(abs, 'utf8')
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return { lines: text.split(/\r?\n/), eol }
}

function writeLines(abs, lines, eol) {
  fs.writeFileSync(abs, lines.join(eol))
}

/** Indices of the opening/closing `---` delimiter lines, or null. */
function fmRange(lines) {
  if (lines.length === 0 || lines[0].trim() !== '---') return null
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') return { start: 0, end: i }
  }
  return null
}

function topKeyRe(key) {
  return new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`)
}

/**
 * Replaces the top-level `key` block (its line + deeper-indented continuation)
 * with `newLines`. When the key is absent, appends the block before the
 * closing delimiter (after the last top-level line). The frontmatter range is
 * recomputed on every call so consecutive edits never use a stale range.
 */
function setKeyBlock(lines, key, newLines) {
  const range = fmRange(lines)
  if (!range) throw new Error('frontmatter: range non trovato')
  const { start, end } = range
  const re = topKeyRe(key)
  for (let i = start + 1; i <= end; i++) {
    if (re.test(lines[i])) {
      let j = i + 1
      while (j <= end && (lines[j].trim() === '' || /^\s/.test(lines[j]))) j++
      lines.splice(i, j - i, ...newLines)
      return true
    }
  }
  // Not present: append before the closing delimiter. (Inserting "after the
  // last top-level line" would land INSIDE the last key's block when that
  // value is a block sequence — mapping order is irrelevant in YAML.)
  lines.splice(end, 0, ...newLines)
  return false
}

function removeKeyBlock(lines, key) {
  const range = fmRange(lines)
  if (!range) return false
  const { start, end } = range
  const re = topKeyRe(key)
  for (let i = start + 1; i <= end; i++) {
    if (re.test(lines[i])) {
      let j = i + 1
      while (j <= end && (lines[j].trim() === '' || /^\s/.test(lines[j]))) j++
      lines.splice(i, j - i)
      return true
    }
  }
  return false
}

function hasTopKey(lines, key) {
  const range = fmRange(lines)
  if (!range) return false
  const re = topKeyRe(key)
  for (let i = range.start + 1; i <= range.end; i++) {
    if (re.test(lines[i])) return true
  }
  return false
}

function pickFrontmatterValue(lines, key) {
  const range = fmRange(lines)
  if (!range) return null
  const re = topKeyRe(key)
  for (let i = range.start + 1; i <= range.end; i++) {
    const m = re.exec(lines[i])
    if (m) return unquoteYaml(lines[i].slice(m[0].length).trim())
  }
  return null
}

function unquoteYaml(v) {
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1)
  }
  return v
}

function validateId(id) {
  if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(id)) {
    throw new Error(`id non valido (segmenti [A-Za-z0-9._-] separati da /): ${id}`)
  }
}

function assertInsideRoot(root, rel) {
  if (typeof rel !== 'string' || !rel.trim()) throw new Error('id: vuoto')
  const cleaned = rel.trim().replace(/\.md$/, '')
  if (
    path.isAbsolute(cleaned) ||
    cleaned.split('/').some((p) => p === '' || p === '.' || p === '..')
  ) {
    throw new Error(`id non valido (percorso relativo dentro il bundle): ${rel}`)
  }
  const base = path.basename(cleaned)
  if (base === 'index' || base === 'log') {
    throw new Error(`"${base}.md" è riservato: non è un concept`)
  }
  return { id: cleaned, abs: path.resolve(root, `${cleaned}.md`) }
}

function requireConceptFile(abs, relForError) {
  if (!fs.existsSync(abs)) {
    throw new Error(`concept non trovato: ${relForError} (esiste? usa okf_put per crearlo)`)
  }
  const { lines, eol } = readLines(abs)
  if (!fmRange(lines)) {
    throw new Error(
      `${relForError}: il file esiste ma non ha frontmatter OKF — sistemalo a mano prima di modificarlo via tool`,
    )
  }
  return { lines, eol }
}

// ── init ───────────────────────────────────────────────────────────────────

export function initBundle(root, { title, description, license }) {
  fs.mkdirSync(root, { recursive: true })
  const created = []
  const warnings = []

  const indexAbs = path.join(root, 'index.md')
  if (fs.existsSync(indexAbs)) {
    const { lines } = readLines(indexAbs)
    if (!fmRange(lines)) {
      warnings.push('index.md esiste ma non ha frontmatter: non lo tocco (aggiungilo a mano se serve)')
    }
  } else {
    const fm = ['---', `okf_version: ${q('0.3')}`, `title: ${q(title)}`]
    if (description) fm.push(`description: ${q(description)}`)
    if (license) fm.push(`license: ${q(license)}`)
    fm.push('---', '')
    writeLines(indexAbs, [...fm, `# ${title}`, ''], '\n')
    created.push('index.md')
  }

  const logAbs = path.join(root, 'log.md')
  if (!fs.existsSync(logAbs)) {
    writeLines(
      logAbs,
      ['# Directory Update Log', '', `## ${todayUtc()}`, `* **Initialization**: Created the bundle "${title}".`, ''],
      '\n',
    )
    created.push('log.md')
  }
  return { root, created, warnings }
}

// ── put ────────────────────────────────────────────────────────────────────

/**
 * Creates or updates a concept. `generated` is always stamped (by + at):
 * callers must only invoke this when the meaning changed. Existing
 * `verified` history and unknown keys are preserved.
 */
export function putConcept(root, args) {
  const id = String(args.id ?? '')
  validateId(id)
  const { abs } = assertInsideRoot(root, id)
  if (typeof args.type !== 'string' || !args.type.trim()) throw new Error('type: obbligatorio')
  const generatedBy = String(args.generated_by || process.env.OKF_ACTOR || 'requrv-one/agent')
  const at = nowRfc3339()
  const notes = []

  const exists = fs.existsSync(abs)
  if (!exists) {
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    const lines = ['---', `type: ${q(args.type.trim())}`]
    if (typeof args.title === 'string') lines.push(`title: ${q(args.title)}`)
    if (typeof args.description === 'string') lines.push(`description: ${q(args.description)}`)
    if (Array.isArray(args.tags) && args.tags.length) {
      lines.push(`tags: [${args.tags.map((t) => q(t)).join(', ')}]`)
    }
    if (typeof args.status === 'string') lines.push(`status: ${q(args.status)}`)
    if (args.stale_after !== undefined && args.stale_after !== null) {
      lines.push(`stale_after: ${q(String(args.stale_after))}`)
    }
    if (Array.isArray(args.sources) && args.sources.length) lines.push(...sourcesLines(args.sources))
    if (args.usage_window !== undefined && args.usage_window !== null) {
      lines.push(`usage_window: { from: ${q(String(args.usage_window.from))}, to: ${q(String(args.usage_window.to))} }`)
    }
    lines.push(`generated: { by: ${q(generatedBy)}, at: ${q(at)} }`)
    lines.push('---', '')
    const body = typeof args.body === 'string' ? args.body.trim() : ''
    if (body) lines.push(body, '')
    writeLines(abs, lines, '\n')
    notes.push(`creato: ${id}`)
    ensureIndexEntry(root, id, args.title ?? path.basename(id), args.description ?? '')
    appendLog(root, 'Creation', `Stabilito il concept [${args.title ?? path.basename(id)}](${id}.md).`)
    return { ok: true, created: true, id, path: abs, notes }
  }

  const { lines, eol } = requireConceptFile(abs, id)

  // Existing concept: edit keys in place, keep everything else.
  const existingType = pickFrontmatterValue(lines, 'type')
  if (existingType === null) {
    setKeyBlock(lines, 'type', [`type: ${q(args.type.trim())}`])
    notes.push('type aggiunto (il file non era un concept OKF)')
  } else if (existingType !== args.type.trim()) {
    notes.push(`type cambiato: ${existingType} → ${args.type.trim()}`)
  }
  if (typeof args.title === 'string') setKeyBlock(lines, 'title', [`title: ${q(args.title)}`])
  if (typeof args.description === 'string') {
    setKeyBlock(lines, 'description', [`description: ${q(args.description)}`])
  }
  if (Array.isArray(args.tags)) {
    setKeyBlock(lines, 'tags', [`tags: [${args.tags.map((t) => q(t)).join(', ')}]`])
  }
  if (typeof args.status === 'string') setKeyBlock(lines, 'status', [`status: ${q(args.status)}`])
  if (args.stale_after !== undefined && args.stale_after !== null) {
    setKeyBlock(lines, 'stale_after', [`stale_after: ${q(String(args.stale_after))}`])
  }
  if (args.usage_window !== undefined && args.usage_window !== null) {
    const uw = args.usage_window
    if (uw.from == null || uw.to == null) throw new Error('usage_window: richiede from e to')
    setKeyBlock(lines, 'usage_window', [`usage_window: { from: ${q(String(uw.from))}, to: ${q(String(uw.to))} }`])
  }
  if (Array.isArray(args.sources)) {
    removeKeyBlock(lines, 'sources')
    setKeyBlock(lines, 'sources', sourcesLines(args.sources))
  }
  // Always stamp generation on a meaning-changing write.
  removeKeyBlock(lines, 'generated')
  setKeyBlock(lines, 'generated', [`generated: { by: ${q(generatedBy)}, at: ${q(at)} }`])
  notes.push(`generated aggiornato: ${generatedBy} @ ${at}`)
  if (hasTopKey(lines, 'verified')) {
    notes.push(
      'le verifiche esistenti precedono il nuovo generated.at: il concept ha bisogno di una nuova verifica per tenere il tier (SPEC §5.3)',
    )
  }

  writeLines(abs, lines, eol)
  const title = pickFrontmatterValue(lines, 'title') ?? path.basename(id)
  const description = pickFrontmatterValue(lines, 'description') ?? ''
  ensureIndexEntry(root, id, title, description)
  appendLog(root, 'Update', `Aggiornato [${title}](${id}.md).`)
  return { ok: true, created: false, id, path: abs, notes }
}

function sourcesLines(sources) {
  const out = ['sources:']
  for (const s of sources) {
    if (s == null || typeof s !== 'object') continue
    if (typeof s.resource !== 'string' || !s.resource.trim()) {
      throw new Error('sources: ogni entry richiede "resource"')
    }
    const entry = []
    if (s.id != null) entry.push(`id: ${q(String(s.id))}`)
    entry.push(`resource: ${q(s.resource)}`)
    if (s.title != null) entry.push(`title: ${q(String(s.title))}`)
    if (s.author != null) entry.push(`author: ${q(String(s.author))}`)
    if (s.usage_count != null) entry.push(`usage_count: ${Number(s.usage_count)}`)
    if (s.last_modified != null) entry.push(`last_modified: ${q(String(s.last_modified))}`)
    out.push(`  - ${entry[0]}`)
    for (const k of entry.slice(1)) out.push(`    ${k}`)
  }
  return out
}

// ── verify ─────────────────────────────────────────────────────────────────

const ACTOR_RE = /^([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|[a-z][a-z0-9-]*:[A-Za-z0-9._-]+)$/

/**
 * Appends a verification event `{by, at}`. The tool records what it is told;
 * honesty is enforced by the skill, not here.
 */
export function verifyConcept(root, id, by) {
  validateId(id)
  const { abs } = assertInsideRoot(root, id)
  const { lines, eol } = requireConceptFile(abs, id)
  if (typeof by !== 'string' || !by.trim()) throw new Error('by: obbligatorio (actor, es. "human:jsmith")')
  const actor = by.trim()
  const notes = []
  if (!ACTOR_RE.test(actor)) {
    notes.push(
      `actor inatteso "${actor}": formato atteso <producer>/<version> oppure <scheme>:<id> (human:, team:, process:)`,
    )
  }
  const at = nowRfc3339()
  const newLine = `  - { by: ${q(actor)}, at: ${q(at)} }`
  const existing = verifiedBlockKind(lines)
  if (existing === 'none') {
    setKeyBlock(lines, 'verified', ['verified:', newLine])
  } else if (existing === 'flow') {
    // `verified: { by: …, at: … }` → normalize to a block list, event preserved.
    const oldText = pickFrontmatterValueRaw(lines, 'verified') ?? '{}'
    removeKeyBlock(lines, 'verified')
    setKeyBlock(lines, 'verified', ['verified:', `  - ${oldText}`, newLine])
    notes.push('verified normalizzato da mapping singolo a lista (evento preservato)')
  } else {
    // Block list: append after the last item line of the block.
    const range = fmRange(lines)
    let insertAt = range.end
    for (let i = range.end - 1; i > range.start; i--) {
      if (/^\s/.test(lines[i]) && lines[i].trim() !== '') {
        insertAt = i + 1
        break
      }
    }
    lines.splice(insertAt, 0, newLine)
  }
  writeLines(abs, lines, eol)
  appendLog(root, 'Verification', `Verifica registrata per [${id}](${id}.md): ${actor}.`)
  return { ok: true, by: actor, at, notes }
}

/** `'none' | 'flow' | 'block'` for the current `verified` key. */
function verifiedBlockKind(lines) {
  const range = fmRange(lines)
  if (!range) return 'none'
  const re = topKeyRe('verified')
  for (let i = range.start + 1; i <= range.end; i++) {
    if (!re.test(lines[i])) continue
    const content = lines[i].slice(lines[i].indexOf(':') + 1).trim()
    if (content === '') return 'block'
    return 'flow'
  }
  return 'none'
}

function pickFrontmatterValueRaw(lines, key) {
  const range = fmRange(lines)
  if (!range) return null
  const re = topKeyRe(key)
  for (let i = range.start + 1; i <= range.end; i++) {
    const m = re.exec(lines[i])
    if (m) return lines[i].slice(m[0].length).trim()
  }
  return null
}

// ── deprecate ──────────────────────────────────────────────────────────────

export function deprecateConcept(root, id, { supersededBy, reason } = {}) {
  validateId(id)
  const { abs } = assertInsideRoot(root, id)
  const { lines, eol } = requireConceptFile(abs, id)
  const notes = []

  setKeyBlock(lines, 'status', [`status: ${q('deprecated')}`])
  const target = supersededBy != null ? String(supersededBy).trim() : ''
  if (target) {
    setKeyBlock(lines, 'superseded_by', [`superseded_by: ${q(target)}`])
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target)) {
      // Absolute URL: nothing to check locally.
    } else if (target.startsWith('/')) {
      const targetAbs = path.resolve(root, target.replace(/^\//, ''))
      if (!fs.existsSync(targetAbs)) notes.push(`superseded_by punta a un file inesistente: ${target}`)
    } else {
      notes.push('superseded_by dovrebbe iniziare con "/" (risolto dalla root del bundle, SPEC §6)')
    }
  } else {
    removeKeyBlock(lines, 'superseded_by')
  }
  if (typeof reason === 'string' && reason.trim()) {
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
    lines.push('', `> Deprecated: ${reason.trim()}`, '')
  }
  writeLines(abs, lines, eol)
  appendLog(root, 'Deprecation', `Deprecato [${id}](${id}.md)${target ? ` → ${target}` : ''}.`)
  return { ok: true, notes }
}

// ── index.md / log.md upkeep ───────────────────────────────────────────────

export function ensureIndexEntry(root, id, title, description) {
  const dirAbs = path.resolve(root, path.dirname(`${id}.md`))
  const indexAbs = path.join(dirAbs, 'index.md')
  const entryPath = path.basename(`${id}.md`)
  const desc = description ? ` - ${description}` : ''
  const entryLine = `* [${title || path.basename(id)}](${entryPath})${desc}`

  if (!fs.existsSync(indexAbs)) {
    const dirName = path.basename(dirAbs) || 'Bundle'
    writeLines(indexAbs, [`# ${dirName}`, '', entryLine, ''], '\n')
    return { created: true }
  }
  const { lines, eol } = readLines(indexAbs)
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(`](${entryPath})`)) {
      lines[i] = entryLine
      writeLines(indexAbs, lines, eol)
      return { replaced: true }
    }
  }
  if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('')
  lines.push(entryLine, '')
  writeLines(indexAbs, lines, eol)
  return { appended: true }
}

export function appendLog(root, kind, text) {
  const logAbs = path.join(root, 'log.md')
  if (!fs.existsSync(logAbs)) {
    writeLines(logAbs, ['# Directory Update Log', ''], '\n')
  }
  const { lines, eol } = readLines(logAbs)
  const date = todayUtc()
  const entry = `* **${kind}**: ${text}`

  let todayIdx = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+\d{4}-\d{2}-\d{2}\s*$/.test(lines[i]) && lines[i].includes(date)) {
      todayIdx = i
      break
    }
  }
  if (todayIdx === -1) {
    // New date section, newest first: right after the `#` title (or at top).
    let insertAt = 0
    for (let i = 0; i < lines.length; i++) {
      if (/^#\s+/.test(lines[i]) && !/^##/.test(lines[i])) {
        insertAt = i + 1
        break
      }
    }
    lines.splice(insertAt, 0, '', `## ${date}`, entry, '')
    writeLines(logAbs, lines, eol)
    return { sectionCreated: true }
  }
  // Append inside the existing date section, before trailing blank lines.
  let end = todayIdx + 1
  while (end < lines.length && !/^##\s/.test(lines[end])) end++
  let insertAt = end
  while (insertAt > todayIdx + 1 && lines[insertAt - 1].trim() === '') insertAt--
  lines.splice(insertAt, 0, entry)
  writeLines(logAbs, lines, eol)
  return { sectionCreated: false }
}