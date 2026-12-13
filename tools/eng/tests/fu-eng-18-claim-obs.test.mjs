// Independent FU-ENG-18-CLAIM-OBS black-box acceptance for the Git-v2 entry point.
// Real CLI and Git, but every remote is a disposable local bare repository. No host bridge.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { expectError, gitIn, makeProject, okData } from './helpers.mjs'

const TASK = 'TEST-CLAIM-OBS'
const DEFAULT_TTL = 6 * 3600_000
const ref = 'refs/heads/eng-claim-v2/' + createHash('sha256').update(TASK).digest('hex')

function fixture(t) {
  const p = makeProject()
  t.after(p.cleanup)
  okData(p.run(['task', 'add', '--id', TASK, '--title', 'Synthetic receipt acceptance']))
  p.commitAll('test fixture')
  const bare = p.scratch('synthetic.git')
  gitIn(p.base, ['init', '-q', '--bare', '-b', 'main', bare])
  p.git(['remote', 'add', 'origin', bare])
  p.git(['remote', 'add', 'offline', p.scratch('nonexistent.git')])
  p.git(['push', '-q', 'origin', 'main'])
  gitIn(bare, ['update-ref', 'refs/heads/eng-claim-v2-active', 'refs/heads/main'])
  p.git(['switch', '-qc', 'agent/synthetic-claim-observer'])

  const secret = randomBytes(32).toString('base64url')
  const prs = p.scratch('empty-prs.json')
  const clock = p.scratch('synthetic-clock.cjs')
  fs.writeFileSync(prs, '[]')
  fs.writeFileSync(clock, 'Date.now = () => Number(process.env.SYNTHETIC_RECEIPT_CLOCK)\n')
  const epoch = Date.UTC(2030, 0, 1)
  function run(args, minute = 0, extras = {}) {
    const now = epoch + minute * 60_000
    return p.run(args, { env: {
      ENG_CLAIMS_MODE: 'git-v2', ENG_CLAIMS_GIT_TOKEN: secret, ENG_OPEN_PRS_FILE: prs,
      ENG_NOW: new Date(now).toISOString(), SYNTHETIC_RECEIPT_CLOCK: now, NODE_OPTIONS: '--require=' + clock,
      GH_TOKEN: undefined, GITHUB_TOKEN: undefined, ENG_GITHUB_REPO: undefined, GIT_ALLOW_PROTOCOL: 'file',
      ...extras,
    } })
  }
  const claim = () => okData(run(['task', 'claim', TASK, '--agent', 'test-agent']))
  const checkpoint = (at, opts = {}) => okData(run(['checkpoint', 'save', '--task', TASK, '--note', 'synthetic receipt'], at, opts))
  const tip = () => gitIn(bare, ['rev-parse', '--verify', ref]).stdout.trim()
  const expiry = () => JSON.parse(gitIn(bare, ['show', ref + ':lease.json']).stdout).expiry
  return { p, bare, run, claim, checkpoint, tip, expiry, epoch, secret }
}

// The receipt itself contains only status and, for an unverifiable result, an operational error code.
function verifyReceipt(cp, status, code) {
  assert.deepEqual(cp.claim_renewal, code ? { status, code } : { status })
}

test('fresh own lease reports not_due without touching its tip, including the exact 30-minute boundary', t => {
  const s = fixture(t)
  s.claim()
  const prior = s.tip()
  assert.equal(s.expiry(), s.epoch + DEFAULT_TTL)
  const cp = s.checkpoint(30)
  assert.equal(s.tip(), prior)
  verifyReceipt(cp, 'not_due')
})

test('due own lease reports renewed only after a remote renewal and keeps the existing six-hour default', t => {
  const s = fixture(t)
  s.claim()
  const old = s.tip()
  const cp = s.checkpoint(31)
  assert.notEqual(s.tip(), old)
  assert.equal(s.expiry(), s.epoch + 31 * 60_000 + DEFAULT_TTL)
  verifyReceipt(cp, 'renewed')
})

test('a verified absent lease is not a read outage; listing preserves the established shape', t => {
  const s = fixture(t)
  const data = okData(s.run(['claims', 'list', TASK]))
  assert.deepEqual(data, { task: TASK, held: false, mine: false })
  assert.notEqual(gitIn(s.bare, ['show-ref', '--verify', '--quiet', ref], { check: false }).code, 0)
  verifyReceipt(s.checkpoint(1), 'no_active_own_claim')
})

test('another active owner or an expired own lease is not eligible to renew and remains untouched', t => {
  const s = fixture(t)
  s.claim()
  const old = s.tip()
  const different = { ENG_CLAIMS_GIT_TOKEN: randomBytes(32).toString('base64url') }
  const otherList = okData(s.run(['claims', 'list', TASK], 31, different))
  assert.deepEqual(otherList, { task: TASK, held: true, mine: false })
  const foreign = s.checkpoint(31, different)
  const expired = s.checkpoint(361)
  assert.equal(s.tip(), old)
  verifyReceipt(foreign, 'no_active_own_claim')
  verifyReceipt(expired, 'no_active_own_claim')
})

test('an unreachable coordinator is not a verified empty list', t => {
  const s = fixture(t)
  const r = s.run(['claims', 'list', TASK], 0, { ENG_CLAIMS_REMOTE: 'offline' })
  expectError(r, 1, 'claims_unreachable')
  assert.equal(r.json.data?.held, undefined)
  assert.ok(!JSON.stringify(r.json).includes(s.secret))
})

test('an unavailable read reports unverifiable while the local checkpoint still verifies', t => {
  const s = fixture(t)
  const cp = s.checkpoint(31, { ENG_CLAIMS_REMOTE: 'offline' })
  assert.equal(okData(s.run(['checkpoint', 'verify', cp.checkpoint.id], 32)).ok, true)
  verifyReceipt(cp, 'unverifiable', 'claims_unreachable')
})

test('an actual rejected renewal leaves the previous lease intact and does not discard the local checkpoint', t => {
  const s = fixture(t)
  s.claim()
  const old = s.tip()
  // Local, synthetic bare only: fail a later push, after normal reads have succeeded.
  fs.writeFileSync(path.join(s.bare, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const cp = s.checkpoint(31)
  assert.equal(s.tip(), old)
  assert.equal(okData(s.run(['checkpoint', 'verify', cp.checkpoint.id], 32)).ok, true)
  verifyReceipt(cp, 'unverifiable', 'claims_unreachable')
})

test('a malformed Git-v2 record is unverifiable, never a free task; the diagnostic does not rewrite it', t => {
  const s = fixture(t)
  // In this synthetic bare fixture main is an ordinary tree, not a one-record lease.
  gitIn(s.bare, ['update-ref', ref, 'refs/heads/main'])
  const prior = s.tip()
  const listed = s.run(['claims', 'list', TASK], 31)
  expectError(listed, 1, 'claims_corrupt')
  assert.equal(listed.json.data?.held, undefined)
  const cp = s.checkpoint(31)
  assert.equal(s.tip(), prior)
  assert.equal(okData(s.run(['checkpoint', 'verify', cp.checkpoint.id], 32)).ok, true)
  verifyReceipt(cp, 'unverifiable', 'claims_corrupt')
})
