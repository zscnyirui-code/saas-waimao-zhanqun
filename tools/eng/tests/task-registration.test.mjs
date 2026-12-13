// #321：只由拥有者在指定控制 PR 创建单行登记指令。只用本地合成 Git 仓库，不联系 GitHub。
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseRegistrationEvent, prepareRegistration } from '../github/task-registration.mjs'
import { makeProject, okData } from './helpers.mjs'

const owner = { login: 'zscnyirui-code', id: 257799537, type: 'User' }
const repo = owner.login + '/saas-waimao-zhanqun'
const fields = { id: 'TEST-ADMIN-PROFILE', title: '测试服后台启动时必须显式指定档位', kind: 'fix', base: 'a'.repeat(40) }
const command = (data) => '/eng-register ' + JSON.stringify(data)
const event = (body = command(fields)) => ({
  action: 'created',
  repository: { full_name: repo, id: 1475959695, owner: { ...owner } },
  issue: { number: 321, state: 'closed', pull_request: { url: 'https://api.github.com/repos/' + repo + '/pulls/321' } },
  sender: { ...owner },
  comment: { id: 27, user: { ...owner }, body },
})
const request = (changes = {}) => parseRegistrationEvent(event(command({ ...fields, ...changes })))
const ledger = ['.eng/events.jsonl', '.eng/state.json']

test('321: exact owner command gives only a new task intent, default priority and derived work branch', () => {
  const r = request()
  assert.deepEqual(r, { ...fields, priority: 'P2', deps: [], branch: 'agent/dot5-register-test-admin-profile' })
  const withDeps = request({ kind: 'feature', priority: 'P1', deps: ['BASE-1', 'BASE-2'] })
  assert.deepEqual(withDeps.deps, ['BASE-1', 'BASE-2'])
  assert.equal(withDeps.priority, 'P1')
  assert.equal(withDeps.kind, 'feature')
})

test('321: editing, wrong repository, ordinary issue, other PR, open PR or identity mismatch all fail closed', () => {
  const reject = (mutate) => {
    const e = event()
    mutate(e)
    assert.throws(() => parseRegistrationEvent(e))
  }
  reject((e) => { e.action = 'edited' })
  reject((e) => { e.repository.full_name = 'other/saas-waimao-zhanqun' })
  reject((e) => { e.repository.id += 1 })
  reject((e) => { e.repository.owner.id += 1 })
  reject((e) => { e.repository.owner.login = 'another-account' })
  reject((e) => { delete e.issue.pull_request })
  reject((e) => { e.issue.number = 322 })
  reject((e) => { e.issue.state = 'open' })
  for (const who of [(e) => e.sender, (e) => e.comment.user]) {
    reject((e) => { who(e).id += 1 })
    reject((e) => { who(e).login = 'another-account' })
    reject((e) => { who(e).type = 'Bot' })
  }
})

test('321: only one single-line /eng-register object, never free text or historical data', () => {
  const valid = command(fields)
  for (const body of [
    '', '{}', '/eng-register ', '/eng-register null', '/eng-register []', '/eng-register {', ' ' + valid,
    'prefix ' + valid, valid + '\n', valid + '\r\n' + valid, valid + ' tail',
    '/eng-register ' + JSON.stringify(fields, null, 2),
    command({ ...fields, events: [{ seq: 1, type: 'task.added', data: { id: 'OTHER-1' } }] }),
    command({ ...fields, state: { tasks: {} } }), command({ ...fields, branch: 'main' }),
    command({ ...fields, actor: 'someone' }), command({ ...fields, path: '.eng/events.jsonl' }),
  ]) assert.throws(() => parseRegistrationEvent(event(body)))
})

test('321: reject missing fields, malformed identifiers, unsafe title, invalid priority, dependencies or base', () => {
  for (const k of Object.keys(fields)) assert.throws(() => request({ [k]: undefined }))
  for (const bad of [
    { id: 'bad-task' }, { id: 'XR-TEST-1' }, { id: 'A-' + 'A'.repeat(63) }, { id: '../TASK' },
    { title: '' }, { title: ' x ' }, { title: 'x\nsecond line' }, { title: 'x\u200by' },
    { title: '-x' }, { title: 'x'.repeat(121) }, { title: 'x; y' }, { title: ['other'] },
    { kind: 'review' }, { kind: 'not-a-kind' }, { priority: 'P9' }, { base: 'main' }, { base: 'g'.repeat(40) },
    { deps: 'BASE-1' }, { deps: [fields.id] }, { deps: ['bad-task'] }, { deps: ['BASE-1', 'BASE-1'] },
    { deps: Array.from({ length: 17 }, (_, i) => 'BASE-' + i) },
  ]) assert.throws(() => request(bad), JSON.stringify(bad))
})

function fixture(t) {
  const p = makeProject()
  t.after(p.cleanup)
  okData(p.run(['task', 'add', '--id', 'ORIGINAL-1', '--title', '保留原任务']))
  const base = p.commitAll('synthetic ledger only')
  assert.equal(p.git(['remote']).stdout, '')
  return { p, base }
}

function snapshot(p) {
  return {
    files: ledger.map((path) => p.read(path)),
    head: p.git(['rev-parse', 'HEAD']).stdout,
    refs: p.git(['show-ref']).stdout,
    status: p.git(['status', '--porcelain', '--untracked-files=all']).stdout,
    index: p.git(['diff', '--cached', '--name-only']).stdout,
  }
}

test('321: stale SHA, tampered work branch and dirty index, tracked or untracked changes preserve input', (t) => {
  const { p, base } = fixture(t)
  const reject = (r) => {
    const before = snapshot(p)
    assert.throws(() => prepareRegistration({ root: p.root, request: r }))
    assert.deepEqual(snapshot(p), before)
  }
  const r = request({ base })
  reject(request({ base: p.git(['rev-parse', 'HEAD^']).stdout.trim() }))
  reject({ ...r, branch: 'main' })
  p.write('extra.txt', 'other work')
  reject(r)
  p.rm('extra.txt')
  p.write('README.md', 'preserve')
  reject(r)
  p.git(['add', 'README.md'])
  reject(r)
  assert.equal(p.read('README.md'), 'preserve')
})

test('321: actual CLI appends just one event, verifies the projection, never claims or publishes, and rejects duplicate ID on fresh base', (t) => {
  const { p, base } = fixture(t)
  const before = snapshot(p)
  const old = p.readJson(ledger[1])
  prepareRegistration({ root: p.root, request: request({ base }) })
  const after = snapshot(p)
  assert.deepEqual(after.status.trimEnd().split('\n').sort(), ledger.map((f) => ' M ' + f))
  assert.equal(after.head, before.head)
  assert.equal(after.refs, before.refs)
  assert.equal(after.index, '')
  assert.ok(after.files[0].startsWith(before.files[0]))
  const tail = after.files[0].slice(before.files[0].length)
  assert.equal(tail.split('\n').length, 2)
  assert.ok(tail.endsWith('\n'))
  const row = JSON.parse(tail)
  assert.equal(row.prev, old.head)
  assert.equal(row.seq, old.seq + 1)
  assert.equal(row.type, 'task.added')
  assert.equal(row.data.id, fields.id)
  assert.equal(row.data.title, fields.title)
  assert.equal(row.data.kind, fields.kind)
  const next = p.readJson(ledger[1])
  const task = next.tasks[fields.id]
  assert.equal(task.status, 'ready')
  assert.equal(task.attempts, 0)
  assert.equal(task.claimed_by ?? null, null)
  assert.deepEqual(task.evidence, [])
  assert.equal(task.priority, 'P2')
  assert.deepEqual(task.deps, [])
  delete next.tasks[fields.id]
  assert.deepEqual(next.tasks, old.tasks)
  const verification = okData(p.run(['verify']))
  assert.equal(verification.ok, true)
  assert.equal(verification.events, old.seq + 1)
  const freshBase = p.commitAll('simulated accepted registration')
  const frozen = snapshot(p)
  assert.throws(() => prepareRegistration({ root: p.root, request: request({ base: freshBase }) }))
  assert.deepEqual(snapshot(p), frozen)
})
