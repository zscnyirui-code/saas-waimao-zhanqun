import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  applyInboxRollup,
  hardenedApplyInboxRollup,
  hardenedInboxPolicyCheck,
  inboxPolicyCheck,
  validateInboxFile,
} from '../github/inbox.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-fix-inbox-trans-'))
  const r = spawnSync(
    process.execPath,
    [
      ENG_CLI,
      '--root',
      dir,
      '--actor',
      'test',
      'init',
      '--project-id',
      'inbox-transition-guard-test',
      '--name',
      'Inbox Transition Guard Test',
      '--baseline-version',
      'V4.4',
      '--baseline-file',
      'README.md',
      '--arch-version',
      'A1',
      '--arch-doc',
      'ARCHITECTURE.md',
      '--json',
    ],
    { encoding: 'utf8', env: { ...process.env, ENG_CLAIMS: 'off' } },
  )
  assert.equal(r.status, 0, `init 失败: ${r.stderr} ${r.stdout}`)
  fs.writeFileSync(
    path.join(dir, 'DEVELOPMENT.html'),
    '<!doctype html><html><body><main><h2>变更记录</h2>\n<article><h3>existing</h3></article>\n</main></body></html>\n',
  )
  return dir
}

function makeEngRunner(dir) {
  return (actor, args) => {
    const r = spawnSync(process.execPath, [ENG_CLI, '--root', dir, '--actor', actor, ...args, '--json'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ENG_CLAIMS: 'off' },
    })
    let parsed = null
    try {
      parsed = JSON.parse((r.stdout ?? '').trim().split('\n').filter(Boolean).pop() || 'null')
    } catch {}
    return {
      ok: r.status === 0 && parsed?.ok !== false,
      data: parsed?.data,
      error: parsed?.error?.message ?? (r.stderr ?? '').slice(-400),
    }
  }
}

test('validateInboxFile: 拦截违反 TRANSITIONS 状态机的 task_set（含 ready→testing）并放行合法流转', () => {
  const baseTasks = {
    'D1-STOREFRONT-FORM-TRANSPORT': { id: 'D1-STOREFRONT-FORM-TRANSPORT', status: 'ready', evidence: [] },
    'PENDING-TASK': { id: 'PENDING-TASK', status: 'pending', evidence: [] },
    'INPROG-TASK': { id: 'INPROG-TASK', status: 'in_progress', evidence: [] },
    'BLOCKED-TASK': { id: 'BLOCKED-TASK', status: 'blocked', evidence: [] },
    'XR-READY': { id: 'XR-READY', status: 'ready', evidence: [] },
    'XR-PASSED': { id: 'XR-PASSED', status: 'passed', evidence: ['TR-000010'] },
    'DONE-DEP': { id: 'DONE-DEP', status: 'completed', evidence: ['TR-000001'] },
  }

  for (const [id, status] of [
    ['D1-STOREFRONT-FORM-TRANSPORT', 'testing'],
    ['D1-STOREFRONT-FORM-TRANSPORT', 'under_review'],
    ['D1-STOREFRONT-FORM-TRANSPORT', 'ready'],
    ['PENDING-TASK', 'in_progress'],
    ['PENDING-TASK', 'testing'],
    ['BLOCKED-TASK', 'testing'],
    ['XR-READY', 'completed'],
    ['NO-SUCH-TASK', 'testing'],
  ]) {
    const res = validateInboxFile(
      `.eng/inbox/BAD-${id}-${status}.json`,
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [{ op: 'task_set', id, status }],
      }),
      baseTasks,
    )
    assert.equal(res.ok, false, `${id} → ${status} 必须被 validateInboxFile 拦截`)
  }

  const sameShardAddTesting = validateInboxFile(
    '.eng/inbox/NEW-DIRECT-TEST.json',
    JSON.stringify({
      schema: 1,
      actor: 'gemini',
      operations: [
        { op: 'task_add', id: 'NEW-DIRECT-TEST', title: '同分片直跳 testing' },
        { op: 'task_set', id: 'NEW-DIRECT-TEST', status: 'testing' },
      ],
    }),
    baseTasks,
  )
  assert.equal(sameShardAddTesting.ok, false, '同分片 task_add 后直接 task_set testing 必须被拦截')

  const pendingDepInProgress = validateInboxFile(
    '.eng/inbox/NEW-PENDING-DEP.json',
    JSON.stringify({
      schema: 1,
      actor: 'gemini',
      operations: [
        {
          op: 'task_add',
          id: 'NEW-PENDING-DEP',
          title: '含未完成依赖的任务',
          deps: ['D1-STOREFRONT-FORM-TRANSPORT'],
        },
        { op: 'task_set', id: 'NEW-PENDING-DEP', status: 'in_progress' },
      ],
    }),
    baseTasks,
  )
  assert.equal(pendingDepInProgress.ok, false, '依赖未完成（pending）时同分片不得设为 in_progress')

  // 合法流转应放行
  for (const [id, ops] of [
    ['D1-STOREFRONT-FORM-TRANSPORT', [{ op: 'task_set', id: 'D1-STOREFRONT-FORM-TRANSPORT', status: 'in_progress' }]],
    [
      'D1-STOREFRONT-FORM-TRANSPORT',
      [
        { op: 'task_set', id: 'D1-STOREFRONT-FORM-TRANSPORT', status: 'in_progress' },
        { op: 'task_set', id: 'D1-STOREFRONT-FORM-TRANSPORT', status: 'testing' },
      ],
    ],
    ['INPROG-TASK', [{ op: 'task_set', id: 'INPROG-TASK', status: 'testing' }]],
    ['XR-PASSED', [{ op: 'task_set', id: 'XR-PASSED', status: 'completed' }]],
  ]) {
    const ok = validateInboxFile(
      `.eng/inbox/OK-${id}.json`,
      JSON.stringify({ schema: 1, actor: 'gemini', operations: ops }),
      baseTasks,
    )
    assert.equal(ok.ok, true, `${id} 合法流转应放行：${ok.problems.join('; ')}`)
  }
})

test('hardenedInboxPolicyCheck: PR 门禁阶段拒绝含 ready→testing 的 D1-STOREFRONT-FORM-TRANSPORT 原分片', () => {
  const baseTasks = {
    'D1-STOREFRONT-FORM-TRANSPORT': { id: 'D1-STOREFRONT-FORM-TRANSPORT', status: 'ready', evidence: [] },
  }
  const bad = hardenedInboxPolicyCheck({
    files: [{ path: '.eng/inbox/D1-STOREFRONT-FORM-TRANSPORT.json', status: 'added' }],
    readMergedFile: () =>
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_note', id: 'D1-STOREFRONT-FORM-TRANSPORT', text: '测试备注' },
          { op: 'task_set', id: 'D1-STOREFRONT-FORM-TRANSPORT', status: 'testing', note: '流转测试' },
          { op: 'changelog', date: '2026-12-14', task: 'D1-STOREFRONT-FORM-TRANSPORT', title: '对齐格式', summary: '完成' },
        ],
      }),
    baseTasks,
    baseBlockers: {},
  })
  assert.ok(bad.problems.length > 0, 'PR 门禁应拦截 ready -> testing')
  assert.ok(bad.problems.some((p) => p.includes('ready') && p.includes('testing')))

  const good = inboxPolicyCheck({
    files: [{ path: '.eng/inbox/FIX-INBOX-D1-FORM-TRANSPORT.json', status: 'added' }],
    readMergedFile: () =>
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_add', id: 'FIX-INBOX-D1-FORM-TRANSPORT', title: '清理被隔离分片并补充状态机前置校验' },
          { op: 'task_note', id: 'D1-STOREFRONT-FORM-TRANSPORT', text: '已清理残留并补登变更记录' },
          { op: 'changelog', date: '2026-12-14', task: 'D1-STOREFRONT-FORM-TRANSPORT', title: '对齐表单传输格式', summary: '补登 PR #1009' },
        ],
      }),
    baseTasks,
  })
  assert.deepEqual(good.problems, [])
})

test('hardenedApplyInboxRollup: 清理 D1-STOREFRONT-FORM-TRANSPORT 残留后可无阻塞补登变更记录与备注', () => {
  const rejectedFiles = ['D1-STOREFRONT-FORM-TRANSPORT.json', 'D1-STOREFRONT-FORM-TRANSPORT.json.reason.txt']
  for (const name of rejectedFiles) {
    assert.equal(fs.existsSync(path.join(ROOT, '.eng', 'inbox-rejected', name)), false, `.eng/inbox-rejected/${name} 不应继续残留`)
  }

  const dir = makeTempProject()
  try {
    const runEng = makeEngRunner(dir)
    const addExisting = runEng('gemini', ['task', 'add', '--id', 'D1-STOREFRONT-FORM-TRANSPORT', '--title', '对齐买家站普通联系表单'])
    assert.equal(addExisting.ok, true)

    const inboxDir = path.join(dir, '.eng', 'inbox')
    fs.mkdirSync(inboxDir, { recursive: true })
    fs.writeFileSync(
      path.join(inboxDir, 'FIX-INBOX-D1-FORM-TRANSPORT.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_add', id: 'FIX-INBOX-D1-FORM-TRANSPORT', title: '清理 D1-STOREFRONT-FORM-TRANSPORT 被隔离分片并补充状态流转门禁' },
          { op: 'task_note', id: 'D1-STOREFRONT-FORM-TRANSPORT', text: 'PR #1009 变更记录与隔离分片已补登清理' },
          {
            op: 'changelog',
            date: '2026-12-14',
            task: 'D1-STOREFRONT-FORM-TRANSPORT',
            title: '对齐买家站普通联系/询盘表单与 storefront-worker 的安全表单传输格式',
            summary: '补登 PR #1009 变更记录。',
          },
        ],
      }),
    )

    const res = applyInboxRollup({ root: dir, runEng })
    assert.deepEqual(res.processed, ['FIX-INBOX-D1-FORM-TRANSPORT.json'])
    assert.deepEqual(res.rejected, [])
    const html = fs.readFileSync(path.join(dir, 'DEVELOPMENT.html'), 'utf8')
    assert.ok(html.includes('D1-STOREFRONT-FORM-TRANSPORT'))

    // 确认 hardenedApplyInboxRollup 对合法分片同样正常放行
    fs.writeFileSync(
      path.join(inboxDir, 'FIX-NOTE-2.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [{ op: 'task_note', id: 'FIX-INBOX-D1-FORM-TRANSPORT', text: '二次核对通过' }],
      }),
    )
    const res2 = hardenedApplyInboxRollup({ root: dir, runEng, readAuthoritativeBlockers: () => ({}) })
    assert.deepEqual(res2.processed, ['FIX-NOTE-2.json'])
    assert.deepEqual(res2.rejected, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
