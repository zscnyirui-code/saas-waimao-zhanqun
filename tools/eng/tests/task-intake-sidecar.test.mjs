import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createTaskIntakeSidecar, taskIntakeCheckoutId } from '../lib/task-intake-sidecar.mjs'

const id = 'FRZ09-UI-DEMO'
const branch = 'agent/demo'
const repository = 'github.com/zscnyirui-code/saas-waimao-zhanqun', repositoryId = '42'
const endpoint = 'https://' + repository + '.git', commit = '3'.repeat(40), generation = '4'.repeat(64)
const digest = s => createHash('sha256').update(s).digest('hex')
const code = code => ({ code })

function setup(t) {
  const base = fs.mkdtempSync(join(os.tmpdir(), 'eng-sidecar-fixture-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const main = join(base, 'main'), worker = join(base, 'work')
  fs.mkdirSync(main)
  function git(cwd, ...args) {
    return execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test',
      '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: { PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '',
        GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' },
      stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim()
  }
  git(main, 'init', '-q', '-b', 'main')
  // Synthetic additive manifest only; no real repository, leases or network.
  const manifest = '.eng/task-intake/' + id + '.json'
  fs.mkdirSync(join(main, '.eng/task-intake'), { recursive: true })
  fs.writeFileSync(join(main, manifest), JSON.stringify({ id }))
  git(main, 'add', '--', manifest)
  git(main, 'commit', '-q', '-m', 'fixture')
  git(main, 'remote', 'add', 'origin', endpoint)
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  git(main, 'worktree', 'add', '-q', '-b', branch, worker)
  const gitdir = git(worker, 'rev-parse', '--absolute-git-dir')
  const side = join(gitdir, 'eng-intake-private-v1')
  let time = 100000, admits = 0, leases = 0
  const checkoutId = taskIntakeCheckoutId(worker)
  const proof = () => {
    const mainSha = git(main, 'rev-parse', 'main')
    const manifestOid = git(main, 'rev-parse', mainSha + ':' + manifest)
    return { repository, repositoryId, checkoutId, mainSha, manifestOid, admissionProofId: digest('attestation:' + mainSha) }
  }
  function advance(content, sync = true) {
    if (content) { fs.writeFileSync(join(main, manifest), content); git(main, 'add', '--', manifest) }
    git(main, 'commit', '-q', '--allow-empty', '-m', 'advance')
    if (sync) { git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); git(worker, 'merge', '-q', '--ff-only', 'main') }
  }
  const readAdmission = () => { admits++; return { ...proof(), id, status: 'ready', checkedAt: time } }
  const readOwnLease = () => { leases++; return { ...proof(), generation, id, mode: 'git-v2', ref: 'refs/heads/eng-claim-v2/' + digest(id),
    branchDigest: digest('eng-claim-branch-v2:' + branch), ownerVerified: true, cutoverVerified: true, commit, expiry: time + 60000, checkedAt: time } }
  const open = (opts = {}) => createTaskIntakeSidecar({ root: worker, repositoryId, readAdmission, readOwnLease, now: () => time, ...opts })
  return { base, main, worker, gitdir, side, git, open, advance, readAdmission, readOwnLease, tick: n => { time += n }, reads: () => [admits, leases] }
}

test('three local stages, idempotent restart, independent live proof for every write; never a completion', async t => {
  const f = setup(t), s = f.open()
  assert.deepEqual(s.inspect(id), { id, localStage: 'unrecorded', sequence: 0 })
  assert.equal(fs.existsSync(f.side), false)
  assert.deepEqual(await s.record(id, 'claimed'), { id, localStage: 'claimed', sequence: 1 })
  assert.deepEqual(await f.open().record(id, 'claimed'), s.inspect(id))
  assert.equal((await s.record(id, 'working')).sequence, 2)
  assert.equal((await s.record(id, 'awaiting-verification')).sequence, 3)
  assert.deepEqual(f.reads(), [4, 4])
  for (const stage of ['working', 'completed', 'delivered', 'ready']) await assert.rejects(s.record(id, stage), code('invalid_transition'))
  assert.deepEqual(fs.readdirSync(join(f.side, id)).sort(), ['1.json', '2.json', '3.json'])
  assert.equal(fs.statSync(join(f.side, id)).mode & 0o777, 0o700)
  assert.equal(fs.statSync(join(f.side, id, '1.json')).mode & 0o777, 0o600)
  assert.deepEqual(fs.readdirSync(join(f.worker, '.eng')), ['task-intake'])
  assert.equal(f.git(f.worker, 'status', '--porcelain'), '')
  assert.equal(f.git(f.worker, 'remote'), 'origin')
})

test('missing, old, foreign, baseline and lease mismatches refuse all writes', async t => {
  const f = setup(t)
  for (const patch of [{ repository: 'github.com/other/repo' }, { repositoryId: '43' }, { checkoutId: null }, { admissionProofId: '' }, { status: 'candidate' }, { status: 'delivered' }, { id: 'other' }, { mainSha: 'HEAD' }, { manifestOid: '' }, { checkedAt: 99999 }])
    await assert.rejects(f.open({ readAdmission: () => ({ ...f.readAdmission(), ...patch }) }).record(id, 'claimed'), code('admission_not_verified'))
  for (const patch of [{ repository: 'github.com/other/repo' }, { repositoryId: '43' }, { checkoutId: null }, { admissionProofId: 'f'.repeat(64) }, { generation: null }, { generation: 100000 }, { mainSha: 'f'.repeat(40) }, { mode: 'local' }, { cutoverVerified: false }, { ownerVerified: false }, { branchDigest: digest('elsewhere') },
    { ref: 'refs/heads/main' }, { id: 'other' }, { commit: null }, { checkedAt: 99999 }, { checkedAt: 100001 }, { expiry: 100000 }])
    await assert.rejects(f.open({ readOwnLease: () => ({ ...f.readOwnLease(), ...patch }) }).record(id, 'claimed'), code('lease_not_verified'))
  await assert.rejects(f.open({ readOwnLease: () => Object.create(f.readOwnLease()) }).record(id, 'claimed'), code('lease_not_verified'))
  await assert.rejects(f.open({ readOwnLease: () => { throw Error('private upstream failure') } }).record(id, 'claimed'), code('authority_unavailable'))
  await assert.rejects(f.open().record(id, 'working'), code('invalid_transition'))
  await assert.rejects(f.open().record('../outside', 'claimed'), code('invalid_transition'))
  assert.equal(fs.existsSync(f.side), false)
})

test('rechecks live context, manifest identity and lease even when local journal exists', async t => {
  const f = setup(t), s = f.open()
  await s.record(id, 'claimed')
  await assert.rejects(f.open({ readOwnLease: () => null }).record(id, 'claimed'), code('lease_not_verified'))
  await assert.rejects(f.open({ readAdmission: () => ({ ...f.readAdmission(), manifestOid: '4'.repeat(40) }) }).record(id, 'working'), code('admission_not_verified'))
  await assert.rejects(f.open({ readOwnLease: () => { const l = f.readOwnLease(); f.tick(30001); return l } }).record(id, 'working'), code('admission_not_verified'))
  f.advance(null)
  assert.equal((await f.open().record(id, 'working')).sequence, 2)
  await assert.rejects(f.open({ readOwnLease: () => { f.git(f.worker, 'switch', '-q', '-c', 'agent/new'); return f.readOwnLease() } }).record(id, 'awaiting-verification'), code('worktree_changed'))
  f.git(f.worker, 'switch', '-q', branch)
  assert.equal(s.inspect(id).sequence, 2)
})

test('private linked worktree only; different gitdir sees none; no checkout data modified', async t => {
  const f = setup(t)
  const sentinel = join(f.worker, '.eng', 'fixture.json')
  fs.writeFileSync(sentinel, 'unchanged')
  await f.open().record(id, 'claimed')
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'unchanged')
  assert.deepEqual(fs.readdirSync(join(f.worker, '.eng')).sort(), ['fixture.json', 'task-intake'])
  assert.throws(() => f.open({ root: f.main }).inspect(id), code('worktree_required'))
  const other = join(f.base, 'second')
  f.git(f.main, 'worktree', 'add', '-q', '-b', 'agent/two', other)
  assert.equal(f.open({ root: other }).inspect(id).sequence, 0)
  await assert.rejects(f.open({ root: other }).record(id, 'claimed'), code('admission_not_verified'))
  f.git(f.worker, 'switch', '-q', '--detach')
  assert.throws(() => f.open().inspect(id), code('worktree_required'))
})

test('unsafe symlinks, world-readable directories, broken events and chain gaps fail closed', async t => {
  const f = setup(t), s = f.open()
  fs.symlinkSync(f.base, f.side)
  await assert.rejects(s.record(id, 'claimed'), code('unsafe_dir'))
  fs.unlinkSync(f.side)
  fs.mkdirSync(f.side, { mode: 0o755 }); fs.chmodSync(f.side, 0o755)
  assert.throws(() => s.inspect(id), code('unsafe_dir'))
  fs.chmodSync(f.side, 0o700)
  await s.record(id, 'claimed')
  const p = join(f.side, id, '1.json'), text = fs.readFileSync(p)
  fs.writeFileSync(p, 'not json'); assert.throws(() => s.inspect(id), code('invalid_entry'))
  fs.writeFileSync(p, 'null'); assert.throws(() => s.inspect(id), code('invalid_entry'))
  fs.writeFileSync(p, text)
  await s.record(id, 'working')
  fs.unlinkSync(p); assert.throws(() => s.inspect(id), code('invalid_entry'))
  fs.symlinkSync(join(f.side, id, '2.json'), p); assert.throws(() => s.inspect(id), code('unsafe_entry'))
})

test('same task, branch and commit in another checkout cannot borrow receipts or transplant the local journal', async t => {
  const a = setup(t), b = setup(t)
  assert.equal(a.git(a.worker, 'rev-parse', 'HEAD'), b.git(b.worker, 'rev-parse', 'HEAD'))
  assert.notEqual(taskIntakeCheckoutId(a.worker), taskIntakeCheckoutId(b.worker))
  await assert.rejects(b.open({ readAdmission: a.readAdmission, readOwnLease: a.readOwnLease }).record(id, 'claimed'), code('admission_not_verified'))
  await assert.rejects(b.open({ readOwnLease: a.readOwnLease }).record(id, 'claimed'), code('lease_not_verified'))
  assert.equal(fs.existsSync(b.side), false)
  await a.open().record(id, 'claimed')
  fs.cpSync(a.side, b.side, { recursive: true })
  // Node 22's recursive cp may use default directory permissions. This fixture
  // must pass the permission gate to exercise the checkout-binding rejection.
  for (const dir of [b.side, join(b.side, id)]) fs.chmodSync(dir, 0o700)
  assert.throws(() => b.open().inspect(id), code('invalid_entry'))
  assert.throws(() => a.open({ repositoryId: '43' }).inspect(id), code('invalid_entry'))
  b.git(b.worker, 'remote', 'set-url', 'origin', 'https://github.com/other/repo.git')
  await assert.rejects(b.open().record(id, 'working'), code('wrong_remote'))
  b.git(b.worker, 'remote', 'set-url', 'origin', endpoint)
  b.git(b.worker, 'remote', 'set-url', '--push', 'origin', 'https://github.com/other/repo.git')
  assert.throws(() => b.open().inspect(id), code('wrong_remote'))
})

test('latest independent baseline, actual branch ancestry and manifest blob are all required', async t => {
  const f = setup(t), s = f.open()
  await s.record(id, 'claimed')
  f.advance(null, false)
  await assert.rejects(s.record(id, 'working'), code('admission_not_verified'))
  f.git(f.main, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await assert.rejects(s.record(id, 'working'), code('checkout_baseline'))
  f.git(f.worker, 'merge', '-q', '--ff-only', 'main')
  f.advance(JSON.stringify({ id, changed: true }))
  await assert.rejects(s.record(id, 'working'), code('definition_changed'))
})

test('same-owner renewal continues the same generation; release and reacquire cannot resume it', async t => {
  const f = setup(t), s = f.open()
  await s.record(id, 'claimed')
  const renewed = f.open({ readOwnLease: () => ({ ...f.readOwnLease(), commit: '6'.repeat(40), expiry: 200000 }) })
  assert.equal((await renewed.record(id, 'working')).sequence, 2)
  const ev = n => JSON.parse(fs.readFileSync(join(f.side, id, n + '.json'), 'utf8')).event
  assert.equal(ev(1).generation, ev(2).generation)
  assert.notEqual(ev(1).leaseCommit, ev(2).leaseCommit)
  assert.equal(ev(1).repositoryId, repositoryId)
  assert.equal(ev(1).repository, repository)
  assert.equal(ev(1).admissionProofId, f.readAdmission().admissionProofId)
  // The verifier reports no live lease after release. Neither replay nor advancement
  // is allowed under the next valid generation, even with identical owner/branch.
  await assert.rejects(f.open({ readOwnLease: () => null }).record(id, 'working'), code('lease_not_verified'))
  const next = f.open({ readOwnLease: () => ({ ...f.readOwnLease(), generation: '7'.repeat(64) }) })
  await assert.rejects(next.record(id, 'working'), code('lease_generation_changed'))
  await assert.rejects(next.record(id, 'awaiting-verification'), code('lease_generation_changed'))
  assert.equal(s.inspect(id).sequence, 2)
})
