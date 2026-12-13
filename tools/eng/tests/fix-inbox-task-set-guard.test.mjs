import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyInboxRollup, inboxPolicyCheck, validateInboxFile } from '../github/inbox.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-fix-inbox-'))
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
      'inbox-guard-test',
      '--name',
      'Inbox Guard Test',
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

test('validateInboxFile: 拦截同分片 task_add + task_set passed 与非 testing/无证据任务的 task_set passed', () => {
  const sameFileAddAndSetStatus = validateInboxFile(
    '.eng/inbox/C3-PUCK-DND-CANVAS.json',
    JSON.stringify({
      schema: 1,
      actor: 'gemini',
      operations: [
        { op: 'task_add', id: 'C3-PUCK-DND-CANVAS', title: '所见即所得画布' },
        { op: 'task_set', id: 'C3-PUCK-DND-CANVAS', status: 'passed', reason: 'test pass' },
      ],
    }),
    {},
  )
  assert.equal(sameFileAddAndSetStatus.ok, false)
  assert.ok(sameFileAddAndSetStatus.problems.some((p) => p.includes('passed')))

  for (const [id, task] of [
    ['TASK-READY', { id: 'TASK-READY', status: 'ready', evidence: [] }],
    ['TASK-INPROG', { id: 'TASK-INPROG', status: 'in_progress', evidence: ['TR-000001'] }],
    ['TASK-NO-EVID', { id: 'TASK-NO-EVID', status: 'testing', evidence: [] }],
  ]) {
    const res = validateInboxFile(
      `.eng/inbox/${id}.json`,
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [{ op: 'task_set', id, status: 'passed', reason: 'done' }],
      }),
      { [id]: task },
    )
    assert.equal(res.ok, false, `${id} 不应通过 validateInboxFile`)
    assert.ok(res.problems.some((p) => p.includes('passed')))
  }

  const missingTask = validateInboxFile(
    '.eng/inbox/NO-SUCH-TASK.json',
    JSON.stringify({
      schema: 1,
      actor: 'gemini',
      operations: [{ op: 'task_set', id: 'NO-SUCH-TASK', status: 'passed' }],
    }),
    { 'ENG-01': { id: 'ENG-01', status: 'completed' } },
  )
  assert.equal(missingTask.ok, false)

  const validTesting = validateInboxFile(
    '.eng/inbox/TESTED-TASK.json',
    JSON.stringify({
      schema: 1,
      actor: 'gemini',
      operations: [{ op: 'task_set', id: 'TESTED-TASK', status: 'passed', reason: 'verified' }],
    }),
    { 'TESTED-TASK': { id: 'TESTED-TASK', status: 'testing', evidence: ['TR-000123'] } },
  )
  assert.equal(validTesting.ok, true, validTesting.problems.join('; '))
})

test('inboxPolicyCheck: 在 PR 门禁阶段拒绝含越级 task_set passed 的分片', () => {
  const bad = inboxPolicyCheck({
    files: [{ path: '.eng/inbox/C1-BLK2.json', status: 'added' }],
    readMergedFile: () =>
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_note', id: 'C1-BLK2', text: '验收通过' },
          { op: 'task_set', id: 'C1-BLK2', status: 'passed', reason: '195/195' },
          { op: 'changelog', task: 'C1-BLK2', title: '区块补齐', summary: '完成' },
        ],
      }),
    baseTasks: { 'C1-BLK2': { id: 'C1-BLK2', status: 'ready', evidence: [] } },
  })
  assert.ok(bad.problems.length > 0)
  assert.ok(bad.problems.some((p) => p.includes('passed')))

  const good = inboxPolicyCheck({
    files: [{ path: '.eng/inbox/C1-BLK2.json', status: 'added' }],
    readMergedFile: () =>
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_note', id: 'C1-BLK2', text: '验收通过' },
          { op: 'changelog', task: 'C1-BLK2', title: '区块补齐', summary: '完成' },
        ],
      }),
    baseTasks: { 'C1-BLK2': { id: 'C1-BLK2', status: 'ready', evidence: [] } },
  })
  assert.deepEqual(good.problems, [])
})

test('applyInboxRollup: 清理模式分片可无阻塞补登 C3-PUCK-DND-CANVAS 备注与变更记录，且仓库无被隔离残片', () => {
  const rejectedFiles = ['C3-PUCK-DND-CANVAS.json', 'C3-PUCK-DND-CANVAS.json.reason.txt']
  for (const name of rejectedFiles) {
    assert.equal(fs.existsSync(path.join(ROOT, '.eng', 'inbox-rejected', name)), false, `.eng/inbox-rejected/${name} 不应继续残留`)
  }

  const dir = makeTempProject()
  try {
    const runEng = makeEngRunner(dir)
    const addExisting = runEng('gemini', ['task', 'add', '--id', 'C3-PUCK-DND-CANVAS', '--title', '所见即所得画布'])
    assert.equal(addExisting.ok, true)

    const inboxDir = path.join(dir, '.eng', 'inbox')
    fs.mkdirSync(inboxDir, { recursive: true })
    fs.writeFileSync(
      path.join(inboxDir, 'FIX-INBOX-C3-PUCK-DND.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_add', id: 'FIX-INBOX-C3-PUCK-DND', title: '清理被隔离分片并加固校验' },
          { op: 'task_note', id: 'C3-PUCK-DND-CANVAS', text: 'PR #434 已合入主线，15/15 锁测复核通过' },
          {
            op: 'changelog',
            date: '2026-12-13',
            task: 'C3-PUCK-DND-CANVAS',
            title: '可视化编辑器升级真区块所见即所得画布与交互式属性面板',
            summary: '补登 PR #434 变更记录。',
          },
        ],
      }),
    )

    const res = applyInboxRollup({ root: dir, runEng })
    assert.deepEqual(res.processed, ['FIX-INBOX-C3-PUCK-DND.json'])
    assert.deepEqual(res.rejected, [])
    const html = fs.readFileSync(path.join(dir, 'DEVELOPMENT.html'), 'utf8')
    assert.ok(html.includes('C3-PUCK-DND-CANVAS'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
