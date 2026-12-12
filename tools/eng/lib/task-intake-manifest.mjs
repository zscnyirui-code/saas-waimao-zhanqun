// Untrusted public intake data only. This module never reads files, runs commands, grants
// authority, claims work, updates the ledger, or decides whether an existing asset is immutable.
// Ingress must separately verify a new regular Git blob, trusted baseline, deps and policy.
import { Buffer } from 'node:buffer'
import { TextDecoder } from 'node:util'
import { redact } from '../conductor/safety.mjs'
import { KINDS, PRIORITIES } from './reducer.mjs'

const PREFIX = '.eng/task-intake/'
const FIELDS = ['id', 'title', 'kind', 'priority', 'deps', 'accept']
const MAX_BYTES = 8192
const ID = /^[A-Z][A-Z0-9]*(?:[-._][A-Z0-9]+)*$/
const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/
// Checked after JSON escapes have been decoded. No terminal/bidi controls or multiline prose.
const CONTROL = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
const ACTIVE = /[\x60]|<\/?[A-Za-z!]|(?:javascript|vbscript|data)\s*:|\$(?:\(|\{)|\{\{/iu
// These checks catch recognizable credentials/PII, not arbitrary names or unclassified secrets.
// Never include rejected values (including JSON.parse diagnostics) in error messages/logs.
const SENSITIVE = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu,
  /(?:\+\d[\d ()-]{7,23}\d|\b\d{3}-\d{2}-\d{4}\b|\b1[3-9]\d{9}\b)/u,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/u,
  /\b(?:bearer|basic)\s+[A-Za-z0-9+/_=.-]{8,}/iu,
  /\b(?:[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API[_-]?KEY|CREDENTIAL)[A-Z0-9_]*)\s*[:=]\s*\S/iu,
]

function invalid(code) {
  throw Object.assign(new TypeError('Invalid task intake manifest: ' + code), { code })
}

function validId(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 64 &&
    !/[^A-Z0-9._-]/u.test(value) && ID.test(value) && !DEVICE.test(value)
}

function publicValue(value) {
  if (redact(value) !== value || SENSITIVE.some(pattern => pattern.test(value))) invalid('intake_sensitive')
}

export function isTaskIntakePath(path) {
  if (typeof path !== 'string' || !path.startsWith(PREFIX) || !path.endsWith('.json')) return false
  return validId(path.slice(PREFIX.length, -5))
}

function sourceText(source) {
  if (typeof source === 'string') {
    if (source.length > MAX_BYTES || Buffer.byteLength(source, 'utf8') > MAX_BYTES) invalid('intake_size')
    return source
  }
  if (!(source instanceof Uint8Array)) invalid('intake_source')
  if (source.byteLength > MAX_BYTES) invalid('intake_size')
  try {
    // Preserve BOM for strict JSON.parse, instead of silently normalizing the blob.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source)
  } catch { invalid('intake_encoding') }
}

// Called only after JSON.parse has validated JSON grammar. At object depth one, a string
// followed by ':' is a member name. Decode escapes so equivalent spellings count as duplicates.
function uniqueMembers(text) {
  let depth = 0
  const seen = new Set()
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') depth--
    else if (ch === '"') {
      const from = i
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\') i++
      }
      if (depth !== 1) continue
      let k = i + 1
      while (k < text.length && /[ \r\n\t]/u.test(text[k])) k++
      if (text[k] !== ':') continue
      const key = JSON.parse(text.slice(from, i + 1))
      if (seen.has(key)) invalid('intake_duplicate_key')
      seen.add(key)
    }
  }
}

function prose(value, cap) {
  if (typeof value !== 'string' || !value || value !== value.trim() ||
      [...value].length > cap || CONTROL.test(value) || ACTIVE.test(value)) invalid('intake_text')
  publicValue(value)
  return value
}

/**
 * Parse .eng/task-intake/<ID>.json from an exact, case-sensitive Git path and raw UTF-8 bytes
 * (or an already strictly decoded string). Returns frozen data; throws a coded TypeError.
 * Whitespace in JSON is allowed, but free-text fields must each be one plain-text line.
 */
export function parseTaskIntakeManifest(path, source) {
  if (!isTaskIntakePath(path)) invalid('intake_path')
  const text = sourceText(source)
  let value
  try { value = JSON.parse(text) } catch { invalid('intake_json') }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('intake_fields')
  uniqueMembers(text)
  if (Object.keys(value).length !== FIELDS.length || !FIELDS.every(key => Object.hasOwn(value, key))) invalid('intake_fields')
  const { id, title, kind, priority, deps, accept } = value
  if (!validId(id) || path !== PREFIX + id + '.json') invalid('intake_id')
  publicValue(id)
  if (!KINDS.includes(kind)) invalid('intake_kind')
  if (!PRIORITIES.includes(priority)) invalid('intake_priority')
  if (!Array.isArray(deps) || deps.length > 32 || new Set(deps).size !== deps.length ||
      deps.some(dep => !validId(dep) || dep === id)) invalid('intake_deps')
  for (const dep of deps) publicValue(dep)
  return Object.freeze({
    id,
    title: prose(title, 160),
    kind,
    priority,
    deps: Object.freeze([...deps]),
    accept: prose(accept, 1200),
  })
}
