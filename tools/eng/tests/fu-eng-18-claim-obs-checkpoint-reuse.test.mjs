// Supplement to FU-ENG-18-CLAIM-OBS. The manifest being reused is history, not the selected lease.
// All identities, references and databases are disposable. Only Git's local file transport is permitted.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import test from 'node:test'
import { gitIn, makeProject, okData } from './helpers.mjs'

const A = 'OBS-TASK-A', B = 'OBS-TASK-B'
const refOf = id => 'refs/heads/eng-claim-v2/' + createHash('sha256').update(id).digest('hex')
const epoch = Date.UTC(2030, 0, 1)

function activeWorkbench(t) {
  const p = makeProject()
  t.after(p.cleanup)
  for (const id of [A, B]) okData(p.run(['task', 'add', '--id', id, '--title', 'synthetic ' + id]))
  p.commitAll('synthetic base')
  const bare = p.scratch('origin.git')
  gitIn(p.base, ['init', '-q', '--bare', '-b', 'main', bare])
  p.git(['remote', 'add', 'origin', bare])
  p.git(['push', '-q', 'origin', 'main'])
  gitIn(bare, ['update-ref', 'refs/heads/eng-claim-v2-active', 'refs/heads/main'])
  p.git(['switch', '-qc', 'agent/synthetic-two-leases'])
  const prs = p.scratch('prs.json'), clock = p.scratch('clock.cjs')
  fs.writeFileSync(prs, '[]')
  fs.writeFileSync(clock, 'Date.now = () => Number(process.env.SYNTHETIC_CHECKPOINT_TIME)\n')
  const token = randomBytes(32).toString('base64url')
  const run = (args, minutes) => okData(p.run(args, { env: {
    ENG_CLAIMS_MODE: 'git-v2', ENG_CLAIMS_GIT_TOKEN: token,
    ENG_NOW: new Date(epoch + minutes * 60_000).toISOString(),
    SYNTHETIC_CHECKPOINT_TIME: epoch + minutes * 60_000, NODE_OPTIONS: '--require=' + clock,
    ENG_OPEN_PRS_FILE: prs, GH_TOKEN: undefined, GITHUB_TOKEN: undefined, GIT_ALLOW_PROTOCOL: 'file',
  } }))
  const observe = id => ({
    tip: gitIn(bare, ['rev-parse', '--verify', refOf(id)]).stdout.trim(),
    bytes: gitIn(bare, ['show', refOf(id) + ':lease.json']).stdout,
  })
  for (const id of [A, B]) {
    run(['task', 'claim', id, '--agent', 'synthetic-workbench'], 0)
    assert.deepEqual(run(['claims', 'list', id], 0), { task: id, held: true, mine: true })
  }
  const first = run(['checkpoint', 'save', '--task', A, '--note', 'saved against A'], 1)
  assert.equal(first.skipped, false)
  assert.equal(first.checkpoint.task, A)
  assert.deepEqual(first.claim_renewal, { status: 'not_due' })
  const id = first.checkpoint.id, manifest = () => p.read('.eng/checkpoints/' + id + '.json')
  const original = manifest()
  function reuse(args) {
    const saved = run(['checkpoint', 'save', '--if-changed', '--note', 'unchanged save', ...args], 31)
    assert.equal(saved.skipped, true)
    assert.equal(saved.checkpoint.id, id)
    assert.equal(saved.checkpoint.task, A)
    assert.equal(manifest(), original)
    assert.equal(run(['checkpoint', 'verify', id], 31).ok, true)
    return saved.claim_renewal
  }
  return { observe, reuse }
}

test('unchanged save with explicit task B renews only B, not the task recorded in the reused checkpoint', t => {
  const s = activeWorkbench(t), a = s.observe(A), b = s.observe(B)
  const receipt = s.reuse(['--task', B]), next = s.observe(B)
  assert.deepEqual(receipt, { status: 'renewed' })
  const prior = s.observe(A)
  assert.deepEqual({
    priorTaskUntouched: prior.tip === a.tip && prior.bytes === a.bytes,
    targetTipChanged: next.tip !== b.tip,
    targetExpiryExtended: JSON.parse(next.bytes).expiry > JSON.parse(b.bytes).expiry,
  }, { priorTaskUntouched: true, targetTipChanged: true, targetExpiryExtended: true })
})

test('unchanged save without an explicit task cannot borrow the historic task to renew any lease', t => {
  const s = activeWorkbench(t), a = s.observe(A), b = s.observe(B)
  const receipt = s.reuse([])
  const nextA = s.observe(A), nextB = s.observe(B)
  assert.deepEqual({
    aUnchanged: nextA.tip === a.tip && nextA.bytes === a.bytes,
    bUnchanged: nextB.tip === b.tip && nextB.bytes === b.bytes,
    receipt,
  }, { aUnchanged: true, bUnchanged: true, receipt: { status: 'not_due' } })
})
