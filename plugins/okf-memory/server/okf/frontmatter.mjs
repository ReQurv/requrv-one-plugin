// Targeted YAML-subset parser for OKF frontmatter.
//
// This is NOT a general YAML implementation. It covers the constructs the
// OKF v0.3 spec uses — block mappings, block sequences (indented or at key
// level), flow sequences `[a, b]`, flow mappings `{a: b}`, quoted and plain
// scalars, comments — and it never throws: anything unexpected surfaces as a
// warning so consumers stay lenient (SPEC §11.2: a bundle never fails because
// an optional field is missing or malformed).
//
// Unknown keys are parsed and kept: OKF producers must preserve keys they do
// not understand, and this parser must not lose them either.

const COMMENT_RE = /^\s*#/
const BLANK_RE = /^\s*$/
// Block-context key line: a key (quoted or plain) followed by ':' and then
// whitespace or end-of-line. `key:value` (no space) is NOT a key line.
const KEY_RE = /^(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^:#\s][^:]*?))\s*:(?:\s+(.*))?$/
const FLOW_START_RE = /^[[{]/

/**
 * Splits a file into frontmatter lines and body.
 * Returns `{ fm: string[] | null, body: string }`; `fm` is null when the file
 * does not start with a `---` line or the block is never closed (treated as
 * "no frontmatter" → not a concept).
 */
export function splitFrontmatter(text) {
  const all = String(text ?? '').split('\n')
  if (all.length === 0 || all[0].trim() !== '---') return { fm: null, body: String(text ?? '') }
  for (let i = 1; i < all.length; i++) {
    if (all[i].trim() === '---') {
      return { fm: all.slice(1, i), body: all.slice(i + 1).join('\n') }
    }
  }
  return { fm: null, body: String(text ?? '') }
}

/** Parses frontmatter lines into a plain object. `{ data, warnings }`. */
export function parseFrontmatter(lines) {
  const warnings = []
  if (!Array.isArray(lines)) return { data: null, warnings: ['frontmatter: no lines'] }
  const meaningful = []
  lines.forEach((raw, idx) => {
    if (BLANK_RE.test(raw) || COMMENT_RE.test(raw)) return
    meaningful.push({ raw, idx, indent: raw.length - raw.trimStart().length, content: raw.trim() })
  })
  if (meaningful.length === 0) return { data: {}, warnings }
  try {
    const [value] = parseNodes(meaningful, 0, meaningful.length, meaningful[0].indent, warnings)
    if (value && typeof value === 'object' && !Array.isArray(value)) return { data: value, warnings }
    warnings.push('frontmatter: expected a mapping at the top level')
    return { data: null, warnings }
  } catch (e) {
    warnings.push(`frontmatter: ${e instanceof Error ? e.message : String(e)}`)
    return { data: null, warnings }
  }
}

function parseNodes(list, from, to, indent, warnings) {
  if (from >= to) return [null, from]
  const node = list[from]
  if (isSeqItem(node)) return parseSeq(list, from, to, indent, warnings)
  return parseMap(list, from, to, indent, warnings)
}

function isSeqItem(node) {
  return node.content === '-' || node.content.startsWith('- ')
}

function parseSeq(list, i, to, indent, warnings) {
  const items = []
  while (i < to) {
    const node = list[i]
    if (node.indent !== indent || !isSeqItem(node)) break
    // Position of the item content after the dash and following spaces.
    let k = 1
    while (k < node.content.length && node.content[k] === ' ') k++
    const rest = node.content.slice(k)
    const contentStart = indent + k
    i++
    if (rest === '') {
      // Item value is a nested block starting on the following lines.
      if (i < to && list[i].indent > indent) {
        const [val, next] = parseNodes(list, i, to, list[i].indent, warnings)
        items.push(val)
        i = next
      } else {
        items.push(null)
      }
      continue
    }
    if (rest.startsWith('[') || rest.startsWith('{')) {
      // Flow collection item (e.g. `- { by: …, at: … }`).
      items.push(parseInline(rest, warnings, node.idx + 1))
      continue
    }
    const asMap = KEY_RE.exec(rest)
    if (asMap) {
      // Mapping whose first key sits on the dash line: rebuild it as a node
      // at `contentStart` and parse the remaining sibling keys after it.
      const synthetic = { raw: rest, idx: node.idx, indent: contentStart, content: rest }
      const sub = [synthetic]
      let j = i
      while (j < to && list[j].indent === contentStart && !isSeqItem(list[j])) {
        sub.push(list[j])
        j++
      }
      const [val, consumed] = parseMap(sub, 0, sub.length, contentStart, warnings)
      items.push(val)
      i += j - i
    } else {
      items.push(parseInline(rest, warnings, node.idx + 1))
    }
  }
  return [items, i]
}

function parseMap(list, i, to, indent, warnings) {
  const map = {}
  const seen = new Set()
  while (i < to) {
    const node = list[i]
    if (node.indent < indent) break
    if (node.indent > indent) {
      warnings.push(`line ${node.idx + 1}: unexpected indentation (skipped)`)
      i++
      continue
    }
    if (isSeqItem(node)) {
      // A sequence at key level is valid YAML but unexpected inside a mapping
      // we are mid-parse on; let the caller decide by breaking.
      break
    }
    const m = KEY_RE.exec(node.content)
    if (!m) {
      warnings.push(`line ${node.idx + 1}: cannot parse "${node.content}" (skipped)`)
      i++
      continue
    }
    const key = m[1] !== undefined ? unescapeDouble(m[1]) : m[2] !== undefined ? m[2] : m[3].trim()
    const rawVal = m[4]
    if (seen.has(key)) {
      warnings.push(`line ${node.idx + 1}: duplicate key "${key}" (kept the later value)`)
    }
    seen.add(key)
    i++
    if (rawVal === undefined || rawVal.trim() === '') {
      // Value is a nested block, or null.
      if (i < to && list[i].indent > indent) {
        const [val, next] = parseNodes(list, i, to, list[i].indent, warnings)
        map[key] = val
        i = next
      } else if (i < to && list[i].indent === indent && isSeqItem(list[i])) {
        // Sequence written at the same indentation as its key (valid YAML).
        const [val, next] = parseSeq(list, i, to, indent, warnings)
        map[key] = val
        i = next
      } else {
        map[key] = null
      }
    } else {
      map[key] = parseInline(rawVal.trim(), warnings, node.idx + 1)
    }
  }
  return [map, i]
}

/** Parses an inline (single-line) value: flow collection or scalar. */
function parseInline(text, warnings, lineNo) {
  const t = text.trim()
  if (FLOW_START_RE.test(t)) {
    try {
      const [value, end] = parseFlow(t, 0)
      if (end !== t.length) {
        warnings.push(`line ${lineNo}: trailing content after flow value (kept parsed prefix)`)
      }
      return value
    } catch (e) {
      warnings.push(`line ${lineNo}: malformed flow value "${t}" (${e instanceof Error ? e.message : e})`)
      return t
    }
  }
  if (t === '|' || t === '>' || t.startsWith('|') || t.startsWith('>')) {
    warnings.push(`line ${lineNo}: block scalars are not supported (value dropped)`)
    return null
  }
  return parseScalar(t)
}

function parseScalar(t) {
  if (t === '') return null
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) return unescapeDouble(t.slice(1, -1))
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return t.slice(1, -1).replace(/''/g, "'")
  if (t === 'true') return true
  if (t === 'false') return false
  if (t === 'null' || t === '~') return null
  if (/^-?\d+$/.test(t)) return Number(t)
  if (/^-?\d*\.\d+(?:[eE][+-]?\d+)?$/.test(t)) return Number(t)
  return t
}

// ── Flow collections: `[item, ...]` and `{key: value, ...}` ───────────────

function parseFlow(s, i) {
  // Returns [value, nextIndex].
  i = skipWs(s, i)
  if (s[i] === '[') return parseFlowSeq(s, i)
  if (s[i] === '{') return parseFlowMap(s, i)
  return parseFlowScalar(s, i) // already [value, nextIndex]
}

function parseFlowSeq(s, i) {
  const items = []
  i++ // '['
  for (;;) {
    i = skipWs(s, i)
    if (i >= s.length) throw new Error('unterminated sequence')
    if (s[i] === ']') return [items, i + 1]
    const [val, next] = parseFlow(s, i)
    items.push(val)
    i = skipWs(s, next)
    if (i >= s.length) throw new Error('unterminated sequence')
    if (s[i] === ',') {
      i++
      continue
    }
    if (s[i] === ']') return [items, i + 1]
    throw new Error(`expected "," or "]" at position ${i}`)
  }
}

function parseFlowMap(s, i) {
  const map = {}
  i++ // '{'
  for (;;) {
    i = skipWs(s, i)
    if (i >= s.length) throw new Error('unterminated mapping')
    if (s[i] === '}') return [map, i + 1]
    // Key: quoted scalar or plain scalar up to ':'.
    let key
    if (s[i] === '"' || s[i] === "'") {
      const [val, next] = parseFlowScalar(s, i)
      key = val
      i = skipWs(s, next)
    } else {
      const start = i
      while (i < s.length && s[i] !== ':' && s[i] !== ',' && s[i] !== '}') i++
      key = s.slice(start, i).trim()
      i = skipWs(s, i)
    }
    if (s[i] !== ':') throw new Error(`expected ":" in mapping at position ${i}`)
    i = skipWs(s, i + 1)
    const [val, next] = parseFlow(s, i)
    map[key] = val
    i = skipWs(s, next)
    if (i >= s.length) throw new Error('unterminated mapping')
    if (s[i] === ',') {
      i++
      continue
    }
    if (s[i] === '}') return [map, i + 1]
    throw new Error(`expected "," or "}" at position ${i}`)
  }
}

function parseFlowScalar(s, i) {
  if (s[i] === '"') {
    let j = i + 1
    let out = ''
    while (j < s.length) {
      if (s[j] === '\\' && j + 1 < s.length) {
        out += s[j] + s[j + 1]
        j += 2
        continue
      }
      if (s[j] === '"') return [unescapeDouble(out), j + 1]
      out += s[j]
      j++
    }
    throw new Error('unterminated quoted string')
  }
  if (s[i] === "'") {
    let j = i + 1
    let out = ''
    while (j < s.length) {
      if (s[j] === "'") {
        if (s[j + 1] === "'") {
          out += "'"
          j += 2
          continue
        }
        return [out, j + 1]
      }
      out += s[j]
      j++
    }
    throw new Error('unterminated quoted string')
  }
  const end = flowScalarEnd(s, i)
  // Trailing spaces are not part of a plain scalar (YAML flow context).
  return [parseScalar(s.slice(i, end).trim()), skipWs(s, end)]
}

function flowScalarEnd(s, start) {
  let i = start
  while (i < s.length && s[i] !== ',' && s[i] !== ']' && s[i] !== '}') i++
  return i
}

function skipWs(s, i) {
  while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++
  return i
}

function unescapeDouble(raw) {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const c = raw[i + 1]
      if (c === 'n') out += '\n'
      else if (c === 't') out += '\t'
      else out += c // \" \\ \/ \u… kept as-is (close enough for OKF content)
      i++
      continue
    }
    out += raw[i]
  }
  return out
}