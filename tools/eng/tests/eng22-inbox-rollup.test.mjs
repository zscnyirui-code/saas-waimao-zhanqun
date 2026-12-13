import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyInboxRollup, inboxPolicyCheck, isInboxPath, validateInboxFile } from '../github/inbox.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng22-inbox-'))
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
      'eng22-test',
      '--name',
      'ENG-22 Inbox Test',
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

test('ENG-22 inbox: validateInboxFile 校验合法分片与各类非法输入', () => {
  assert.equal(isInboxPath('.eng/inbox/DEPLOY-ADMIN-PROFILE.json'), true)
  assert.equal(isInboxPath('.eng/inbox/sub/file.json'), false)
  assert.equal(isInboxPath('.eng/inbox/../state.json'), false)
  assert.equal(isInboxPath('.eng/inbox/readme.md'), false)

  const valid = validateInboxFile(
    '.eng/inbox/DEPLOY-ADMIN-PROFILE.json',
    JSON.stringify({
      schema: 1,
      actor: 'codex:dot5',
      operations: [
        {
          op: 'task_add',
          id: 'DEPLOY-ADMIN-PROFILE',
          title: '测试服后台启动显式 APP_PROFILE=local 守卫',
          kind: 'fix',
          priority: 'P1',
          module: 'J4',
          accept: '只接受显式 local',
        },
        { op: 'task_note', id: 'DEPLOY-ADMIN-PROFILE', text: '通过分片台账登记' },
        {
          op: 'changelog',
          date: '2026-12-12',
          task: 'DEPLOY-ADMIN-PROFILE',
          title: '登记后台启动档位守卫',
          summary: '测试 <script> 转义',
        },
      ],
    }),
    { 'ENG-01': { id: 'ENG-01', status: 'completed' } },
  )
  assert.equal(valid.ok, true, valid.problems.join('; '))
  assert.equal(valid.addedTasks['DEPLOY-ADMIN-PROFILE']?.addedInInbox, true)
  assert.equal(valid.addedTasks['DEPLOY-ADMIN-PROFILE']?.status, 'ready')

  // 重复登记已有任务必须拒绝
  const dupBase = validateInboxFile(
    '.eng/inbox/ENG-01.json',
    JSON.stringify({
      schema: 1,
      actor: 'codex:dot5',
      operations: [{ op: 'task_add', id: 'ENG-01', title: '重复任务' }],
    }),
    { 'ENG-01': { id: 'ENG-01', status: 'completed' } },
  )
  assert.equal(dupBase.ok, false)
  assert.ok(dupBase.problems.some((p) => p.includes('已存在')))

  // 同文件重复 task_add 拒绝
  const dupSelf = validateInboxFile(
    '.eng/inbox/DUP.json',
    JSON.stringify({
      schema: 1,
      actor: 'codex:dot5',
      operations: [
        { op: 'task_add', id: 'NEW-TASK-1', title: 'A' },
        { op: 'task_add', id: 'NEW-TASK-1', title: 'B' },
      ],
    }),
    {},
  )
  assert.equal(dupSelf.ok, false)

  // 非 XR 任务禁止通过分片台账直接标 completed（守住 J2-04 交叉评审底线）
  const illegalComplete = validateInboxFile(
    '.eng/inbox/ILLEGAL.json',
    JSON.stringify({
      schema: 1,
      actor: 'codex:dot2',
      operations: [{ op: 'task_set', id: 'A1-LOGIN-PG', status: 'completed' }],
    }),
    {},
  )
  assert.equal(illegalComplete.ok, false)
  assert.ok(illegalComplete.problems.some((p) => p.includes('completed')))

  // XR 任务允许标 completed
  const xrComplete = validateInboxFile(
    '.eng/inbox/XR-A1-LOGIN-PG.json',
    JSON.stringify({
      schema: 1,
      actor: 'codex:dot5',
      operations: [{ op: 'task_set', id: 'XR-A1-LOGIN-PG', status: 'completed' }],
    }),
    {},
  )
  assert.equal(xrComplete.ok, true, xrComplete.problems.join('; '))

  // 超大文件（> 64KB）拒绝，防止连接器大载荷回归
  const oversized = validateInboxFile(
    '.eng/inbox/BIG.json',
    JSON.stringify({ schema: 1, actor: 'gemini', operations: [{ op: 'task_note', id: 'ENG-01', text: 'x'.repeat(70000) }] }),
    {},
  )
  assert.equal(oversized.ok, false)

  // 非法 JSON / 未知 op 拒绝
  assert.equal(validateInboxFile('.eng/inbox/BAD.json', '{broken', {}).ok, false)
  assert.equal(validateInboxFile('.eng/inbox/UNKNOWN.json', JSON.stringify({ schema: 1, actor: 'gemini', operations: [{ op: 'delete_all' }] }), {}).ok, false)
})

test('ENG-22 inbox: inboxPolicyCheck 禁止改删既有分片、拒绝读失败与跨文件重号', () => {
  const okRes = inboxPolicyCheck({
    files: [{ path: '.eng/inbox/NEW-FEAT-1.json', status: 'added' }],
    readMergedFile: () =>
      JSON.stringify({
        schema: 1,
        actor: 'codex:dot2',
        operations: [{ op: 'task_add', id: 'NEW-FEAT-1', title: '新功能', kind: 'feature', priority: 'P1' }],
      }),
    baseTasks: {},
  })
  assert.deepEqual(okRes.problems, [])
  assert.equal(okRes.addedTasks['NEW-FEAT-1']?.id, 'NEW-FEAT-1')

  // 禁止在 PR 里修改或删除已有 inbox 文件
  const modRes = inboxPolicyCheck({
    files: [
      { path: '.eng/inbox/OLD-1.json', status: 'modified' },
      { path: '.eng/inbox/OLD-2.json', status: 'removed' },
    ],
    readMergedFile: () => null,
    baseTasks: {},
  })
  assert.ok(modRes.problems.length >= 2)

  // 读不到合并树里的分片必须失败关闭
  const unreadable = inboxPolicyCheck({
    files: [{ path: '.eng/inbox/MISSING-1.json', status: 'added' }],
    readMergedFile: () => null,
    baseTasks: {},
  })
  assert.ok(unreadable.problems.length >= 1)

  // 同一 PR 两个分片文件登记相同任务 ID 必须拒绝
  const dupAcross = inboxPolicyCheck({
    files: [
      { path: '.eng/inbox/A.json', status: 'added' },
      { path: '.eng/inbox/B.json', status: 'added' },
    ],
    readMergedFile: () =>
      JSON.stringify({
        schema: 1,
        actor: 'codex:dot2',
        operations: [{ op: 'task_add', id: 'SAME-TASK-1', title: '重号' }],
      }),
    baseTasks: {},
  })
  assert.ok(dupAcross.problems.some((p) => p.includes('SAME-TASK-1')))
})

test('ENG-22 inbox: applyInboxRollup 在真实临时台账回放、转义 HTML 并隔离坏分片', () => {
  const dir = makeTempProject()
  try {
    const inboxDir = path.join(dir, '.eng', 'inbox')
    fs.mkdirSync(inboxDir, { recursive: true })
    // 坏分片：排在前面，不能卡住后面合法分片
    fs.writeFileSync(path.join(inboxDir, '01-broken.json'), '{not-json')
    // 合法分片
    fs.writeFileSync(
      path.join(inboxDir, '02-deploy-admin.json'),
      JSON.stringify({
        schema: 1,
        actor: 'codex:dot5',
        operations: [
          {
            op: 'task_add',
            id: 'DEPLOY-ADMIN-PROFILE',
            title: '测试服后台启动显式 local',
            kind: 'fix',
            priority: 'P1',
            module: 'J4',
            accept: '只接受显式 APP_PROFILE=local',
          },
          { op: 'task_note', id: 'DEPLOY-ADMIN-PROFILE', text: '分片归并验收' },
          {
            op: 'blocker_add',
            kind: 'owner_approval',
            title: '测试服初始化',
            needs: '运行 deploy-init',
            affects: ['DEPLOY-ADMIN-PROFILE'],
          },
          {
            op: 'changelog',
            date: '2026-12-12',
            task: 'DEPLOY-ADMIN-PROFILE',
            title: '登记 <DEPLOY-ADMIN-PROFILE>',
            summary: '防止 <script>alert(1)</script> 注入',
          },
        ],
      }),
    )

    const res = applyInboxRollup({ root: dir, runEng: makeEngRunner(dir) })
    assert.deepEqual(res.processed, ['02-deploy-admin.json'])
    assert.equal(res.rejected.length, 1)
    assert.equal(res.rejected[0].file, '01-broken.json')
    assert.equal(res.changed, true)

    // 已处理分片被删，坏分片隔离进 .eng/inbox-rejected/
    assert.equal(fs.existsSync(path.join(inboxDir, '02-deploy-admin.json')), false)
    assert.equal(fs.existsSync(path.join(inboxDir, '01-broken.json')), false)
    assert.equal(fs.existsSync(path.join(dir, '.eng', 'inbox-rejected', '01-broken.json')), true)
    assert.equal(fs.existsSync(path.join(dir, '.eng', 'inbox-rejected', '01-broken.json.reason.txt')), true)

    // 台账真实写入并校验通过
    const state = JSON.parse(fs.readFileSync(path.join(dir, '.eng', 'state.json'), 'utf8'))
    assert.equal(state.tasks['DEPLOY-ADMIN-PROFILE']?.title, '测试服后台启动显式 local')
    assert.ok(state.tasks['DEPLOY-ADMIN-PROFILE']?.notes?.some((n) => n.text.includes('分片归并验收')))
    assert.ok(Object.values(state.blockers).some((b) => b.title === '测试服初始化'))

    // DEVELOPMENT.html 已插入且完成 HTML 转义
    const html = fs.readFileSync(path.join(dir, 'DEVELOPMENT.html'), 'utf8')
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
    assert.equal(html.includes('<script>alert(1)</script>'), false)
    assert.ok(html.indexOf('DEPLOY-ADMIN-PROFILE') < html.indexOf('existing'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ENG-22 workflow: eng-ledger-rollup.yml 满足并发串行与 main 触发契约', () => {
  const wfPath = path.join(ROOT, '.github', 'workflows', 'eng-ledger-rollup.yml')
  assert.equal(fs.existsSync(wfPath), true, '缺少 .github/workflows/eng-ledger-rollup.yml')
  const raw = fs.readFileSync(wfPath, 'utf8')
  assert.match(raw, /branches:\s*\[main\]/)
  assert.match(raw, /\.eng\/inbox\/\*\*/)
  assert.match(raw, /workflow_dispatch/)
  assert.match(raw, /group:\s*eng-main-write/)
  assert.match(raw, /cancel-in-progress:\s*false/)
  assert.match(raw, /tools\/eng\/github\/cli\.mjs\s+inbox-rollup/)
})
