// Private single-host reference store. Only a trusted service may pass a verified grant;
// never pass request JSON as the grant or mount the database in a public/Git directory.
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const TTL_MS = 6 * 60 * 60 * 1000
const TASK = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/
const REPOSITORY = /^[1-9][0-9]{0,19}$/
const VERSION = /^[a-f0-9-]{36}$/
const operations = new Set(['availability', 'acquire', 'renew', 'release'])
const reject = (code) => ({ ok: false, code })
function text(value, max) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return false
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 32 || code === 127) return false
  }
  return true
}
const match = (value, pattern) => typeof value === 'string' && pattern.test(value)
const held = (row, now) => !!row && row.expires_at_ms > now
const result = (row) => ({ ok: true, version: row.version, expiresAtMs: row.expires_at_ms })

export function openClaimStore(path, { now = Date.now } = {}) {
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS eng_claims_v2 (
        repository_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        branch TEXT NOT NULL,
        subject TEXT NOT NULL,
        version TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        PRIMARY KEY (repository_id, task_id)
      ) STRICT;
    `)
    const read = db.prepare('SELECT branch, subject, version, expires_at_ms FROM eng_claims_v2 WHERE repository_id = ? AND task_id = ?')
    const acquire = db.prepare(`
      INSERT INTO eng_claims_v2 (repository_id, task_id, branch, subject, version, expires_at_ms)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (repository_id, task_id) DO UPDATE SET branch = excluded.branch, subject = excluded.subject,
        version = excluded.version, expires_at_ms = excluded.expires_at_ms
    `)
    const renew = db.prepare('UPDATE eng_claims_v2 SET version = ?, expires_at_ms = ? WHERE repository_id = ? AND task_id = ?')
    const release = db.prepare('DELETE FROM eng_claims_v2 WHERE repository_id = ? AND task_id = ?')
    function time() {
      const value = now()
      if (!Number.isSafeInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER - TTL_MS) throw new Error('invalid clock')
      return value
    }
    function operate(grant, request) {
      const { repositoryId, branch, subject } = grant
      const { operation, taskId, version } = request
      if (operation === 'availability') {
        const row = read.get(repositoryId, taskId)
        return { ok: true, available: !held(row, time()) }
      }
      db.exec('BEGIN IMMEDIATE')
      try {
        // Read the clock after acquiring SQLite's write lock: a waiter cannot use stale time.
        const at = time()
        const row = read.get(repositoryId, taskId)
        const active = held(row, at)
        const sameHolder = active && row.branch === branch && row.subject === subject
        const next = () => ({ version: randomUUID(), expires_at_ms: at + TTL_MS })
        let response
        if (operation === 'acquire') {
          if (active) response = sameHolder ? result(row) : reject('claimed_elsewhere')
          else {
            const record = next()
            acquire.run(repositoryId, taskId, branch, subject, record.version, record.expires_at_ms)
            response = result(record)
          }
        } else if (!sameHolder || row.version !== version) response = reject('not_current')
        else if (operation === 'release') {
          release.run(repositoryId, taskId)
          response = { ok: true }
        } else {
          const record = next()
          renew.run(record.version, record.expires_at_ms, repositoryId, taskId)
          response = result(record)
        }
        db.exec('COMMIT')
        return response
      } catch (error) {
        try { db.exec('ROLLBACK') } catch {}
        throw error
      }
    }
    return {
      handle(grant, request) {
        if (!grant || !match(grant.repositoryId, REPOSITORY) || !text(grant.branch, 255) || !text(grant.subject, 255)) return reject('unauthorized')
        if (!request || typeof request !== 'object' || Array.isArray(request)) return reject('invalid_request')
        const { operation, taskId, version } = request
        const versioned = operation === 'renew' || operation === 'release'
        if (!operations.has(operation) || !match(taskId, TASK) || !Object.hasOwn(request, 'operation') ||
          !Object.hasOwn(request, 'taskId') || Object.keys(request).some(k => k !== 'operation' && k !== 'taskId' && !(versioned && k === 'version')) ||
          (versioned && (!Object.hasOwn(request, 'version') || !match(version, VERSION)))) return reject('invalid_request')
        try { return operate(grant, request) } catch { return reject('claims_unavailable') }
      },
      close() { db.close() },
    }
  } catch (error) {
    db.close()
    throw error
  }
}
