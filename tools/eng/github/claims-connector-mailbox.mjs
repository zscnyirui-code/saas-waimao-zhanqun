#!/usr/bin/env node
// Optional helper for hosted tools unable to expose a subprocess directly.
// Use a fresh private directory for one CLI invocation and remove it after.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_MAILBOX_TIMEOUT_MS = 115_000
const MIN_MAILBOX_TIMEOUT_MS = 50
const MAX_MAILBOX_TIMEOUT_MS = 300_000

export function resolveMailboxTimeoutMs(env = process.env) {
  const raw = env?.ENG_CLAIMS_MAILBOX_TIMEOUT_MS
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return DEFAULT_MAILBOX_TIMEOUT_MS
  const parsed = Number(raw.trim())
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return DEFAULT_MAILBOX_TIMEOUT_MS
  return Math.min(MAX_MAILBOX_TIMEOUT_MS, Math.max(MIN_MAILBOX_TIMEOUT_MS, parsed))
}

export function runMailbox(env = process.env) {
  const dir = env.ENG_CLAIMS_CONNECTOR_MAILBOX
  const sleep = new Int32Array(new SharedArrayBuffer(4))
  const bad = () => {
    throw new Error('GitHub connector mailbox unavailable')
  }
  let request
  let answer
  try {
    if (!dir || !isAbsolute(dir)) bad()
    const stat = fs.lstatSync(dir)
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) bad()
    const input = fs.readFileSync(0, 'utf8')
    if (Buffer.byteLength(input) > 4096) bad()
    const id = randomUUID()
    request = join(dir, `${id}.request.json`)
    answer = join(dir, `${id}.response.json`)
    const tmp = `${request}.tmp`
    fs.writeFileSync(tmp, input, { mode: 0o600, flag: 'wx' })
    fs.renameSync(tmp, request)
    const until = Date.now() + resolveMailboxTimeoutMs(env)
    for (;;) {
      if (fs.existsSync(answer)) {
        const s = fs.lstatSync(answer)
        if (!s.isFile() || s.size > 4096) bad()
        process.stdout.write(fs.readFileSync(answer, 'utf8'))
        break
      }
      if (Date.now() >= until) bad()
      Atomics.wait(sleep, 0, 0, 100)
    }
  } catch {
    process.stderr.write('GitHub connector mailbox unavailable\n')
    process.exitCode = 1
  } finally {
    if (request) fs.rmSync(request, { force: true })
    if (answer) fs.rmSync(answer, { force: true })
  }
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isMain) runMailbox()
