import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { openClaimStore } from '../lib/claims-v2.mjs'

const exec = promisify(execFile)
const grant = (branch = 'agent/a', subject = 'user-1', repositoryId = '101') => ({ repositoryId, branch, subject })
const req = (operation, taskId = 'ENG-18', version) => ({ operation, taskId, ...(version === undefined ? {} : { version }) })
const NO_LEAK = { ok: false, code: 'claimed_elsewhere' }

test('two independent processes get exactly one winner; distinct tasks do not overwrite', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'eng-claims-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'claims.sqlite')
  openClaimStore(path).close()
  const module = new URL('../lib/claims-v2.mjs', import.meta.url).href
  const worker = `import {openClaimStore} from ${JSON.stringify(module)};
    const [file, task, branch] = process.argv.slice(1);
    const store = openClaimStore(file);
    try { console.log(JSON.stringify(store.handle({repositoryId:'101',branch,subject:branch},{operation:'acquire',taskId:task}))); }
    finally { store.close(); }`
  const run = async (task, branch) => JSON.parse((await exec(process.execPath, ['--input-type=module', '-e', worker, path, task, branch])).stdout)
  const both = await Promise.all([run('ENG-18', 'a'), run('ENG-18', 'b')])
  assert.deepEqual(both.map(x => x.ok).sort(), [false, true])
  assert.deepEqual(both.find(x => !x.ok), NO_LEAK)
  assert((await Promise.all([run('T1', 'a'), run('T2', 'b')])).every(x => x.ok))
  const store = openClaimStore(path)
  try {
    for (const id of ['ENG-18', 'T1', 'T2']) assert.deepEqual(store.handle(grant(), req('availability', id)), { ok: true, available: false })
  } finally { store.close() }
})

test('acquire retry does not extend the lease; renew and release require the current version', (t) => {
  let now = 1000
  const s = openClaimStore(':memory:', { now: () => now })
  t.after(() => s.close())
  const a = s.handle(grant(), req('acquire'))
  assert.equal(a.expiresAtMs, now + 6 * 60 * 60 * 1000)
  now++
  assert.deepEqual(s.handle(grant(), req('acquire')), a)
  for (const g of [grant('agent/b'), grant('agent/a', 'user-2')]) {
    assert.deepEqual(s.handle(g, req('acquire')), NO_LEAK)
    for (const op of ['renew', 'release']) assert.equal(s.handle(g, req(op, 'ENG-18', a.version)).code, 'not_current')
  }
  const next = s.handle(grant(), req('renew', 'ENG-18', a.version))
  assert.notEqual(next.version, a.version)
  assert(next.expiresAtMs > a.expiresAtMs)
  assert.equal(s.handle(grant(), req('release', 'ENG-18', a.version)).code, 'not_current')
  now = next.expiresAtMs
  assert.equal(s.handle(grant(), req('renew', 'ENG-18', next.version)).code, 'not_current')
  const b = s.handle(grant('agent/b'), req('acquire'))
  assert.notEqual(b.version, next.version)
  assert.equal(s.handle(grant(), req('release', 'ENG-18', next.version)).code, 'not_current')
  assert.deepEqual(s.handle(grant('agent/b'), req('release', 'ENG-18', b.version)), { ok: true })
  assert.deepEqual(s.handle(grant(), req('availability')), { ok: true, available: true })
})

test('authorization comes from the verified grant, not the request, and repos are isolated', (t) => {
  const s = openClaimStore(':memory:')
  t.after(() => s.close())
  assert.equal(s.handle(null, req('acquire')).code, 'unauthorized')
  assert.equal(s.handle(grant(), { ...req('acquire'), branch: 'spoof' }).code, 'invalid_request')
  assert.equal(s.handle(grant(), { ...req('acquire'), repositoryId: '102' }).code, 'invalid_request')
  assert.equal(s.handle(grant(), req('acquire', '../ENG-18')).code, 'invalid_request')
  assert(s.handle(grant(), req('acquire')).ok)
  assert(s.handle(grant('agent/b', 'user-2', '102'), req('acquire')).ok)
  assert.deepEqual(s.handle(grant('agent/b'), req('availability')), { ok: true, available: false })
})
