import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyInboxRollup, hardenedApplyInboxRollup } from '../github/inbox.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')

const LEDGER_AND_RENDERED_FILES = [
  '.eng/events.jsonl',
  '.eng/state.json',
  '.eng/project.json',
  'TASKS.md',
  'PROGRESS.md',
  'HANDOVER.md',
  'BLOCKERS.md',
  'docs/TRACEABILITY.md',
  'DEVELOPMENT.html',
]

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

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-eng22-atomicity-'))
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
      'fix-eng22-atomicity-test',
      '--name',
      'FIX-ENG-22 Atomicity Test',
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
    '<!doctype html><html><body><main><h2>变更记录</h2>\n<article><h3>baseline</h3></article>\n</main></body></html>\n',
  )
  const runEng = makeEngRunner(dir)
  const addTask = runEng('test', ['task', 'add', '--id', 'T-VALID', '--title', '基线有效任务', '--kind', 'feature', '--priority', 'P1', '--accept', 'ok'])
  assert.equal(addTask.ok, true, addTask.error)
  const ren = runEng('test', ['render'])
  assert.equal(ren.ok, true, ren.error)
  return { dir, runEng }
}

function captureBytes(dir) {
  const map = new Map()
  for (const rel of LEDGER_AND_RENDERED_FILES) {
    const abs = path.join(dir, rel)
    map.set(rel, fs.existsSync(abs) ? fs.readFileSync(abs) : null)
  }
  return map
}

function assertBytesEqual(before, dir, context) {
  for (const [rel, expected] of before.entries()) {
    const abs = path.join(dir, rel)
    const actual = fs.existsSync(abs) ? fs.readFileSync(abs) : null
    if (expected === null) {
      assert.equal(actual, null, `${context}: ${rel} 原不存在，回滚后不应残留`)
    } else {
      assert.notEqual(actual, null, `${context}: ${rel} 原存在，回滚后不应丢失`)
      assert.equal(actual.equals(expected), true, `${context}: ${rel} 未回滚到分片前字节一致状态`)
    }
  }
}

test('applyInboxRollup: 多操作分片某步在 runOp 失败时整片字节级回滚且不阻断前后合法分片', () => {
  const { dir, runEng } = makeTempProject()
  try {
    const inboxDir = path.join(dir, '.eng', 'inbox')
    fs.mkdirSync(inboxDir, { recursive: true })

    // 阶段一：独立验证单个半路失败分片的精确字节级回滚
    const preFail = captureBytes(dir)
    fs.writeFileSync(
      path.join(inboxDir, '01-partial-fail.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_add', id: 'T-ROLLBACK-ONLY', title: '不应落盘的新任务', kind: 'infra', priority: 'P1', accept: 'no' },
          { op: 'task_note', id: 'T-VALID', text: 'MUST_ROLLBACK_NOTE' },
          { op: 'blocker_add', kind: 'environment', title: 'MUST_ROLLBACK_BLOCKER' },
          { op: 'changelog', date: '2026-12-15', title: 'MUST_ROLLBACK_CHANGELOG', summary: '应整片回滚不得残留在 DEVELOPMENT.html' },
          { op: 'blocker_resolve', id: 'B-999', resolution: '触发第5步 runOp 失败' },
        ],
      }),
    )

    const fakeAuth = () => ({
      'B-999': { id: 'B-999', kind: 'environment', status: 'open' },
      'B-998': { id: 'B-998', kind: 'environment', status: 'open' },
    })
    const resFail = hardenedApplyInboxRollup({ root: dir, runEng, readAuthoritativeBlockers: fakeAuth })
    assert.deepEqual(resFail.processed, [])
    assert.deepEqual(
      resFail.rejected.map((x) => x.file),
      ['01-partial-fail.json'],
    )
    assert.equal(fs.existsSync(path.join(dir, '.eng', 'inbox-rejected', '01-partial-fail.json')), true)
    const reasonText = fs.readFileSync(path.join(dir, '.eng', 'inbox-rejected', '01-partial-fail.json.reason.txt'), 'utf8')
    assert.match(reasonText, /operations\[4\].*blocker_resolve.*(B-999|找不到)/)
    assertBytesEqual(preFail, dir, '单坏分片 runOp[4] 失败回滚')

    // 阶段二：混合批次 [合法 -> 半路失败 -> 合法] 串行执行，坏片不得污染前置或阻塞后续合法分片
    fs.writeFileSync(
      path.join(inboxDir, '10-valid-before.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_note', id: 'T-VALID', text: 'KEEP_BEFORE_NOTE' },
          { op: 'changelog', date: '2026-12-15', title: 'KEEP_BEFORE_LOG', summary: '前置合法分片' },
        ],
      }),
    )
    fs.writeFileSync(
      path.join(inboxDir, '20-partial-middle-fail.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_add', id: 'T-MIDDLE-LEAK', title: '中间坏片不得泄漏', kind: 'infra', priority: 'P1', accept: 'no' },
          { op: 'task_note', id: 'T-VALID', text: 'MIDDLE_LEAK_NOTE' },
          { op: 'changelog', date: '2026-12-15', title: 'MIDDLE_LEAK_LOG', summary: '中间坏片不得写 HTML' },
          { op: 'blocker_resolve', id: 'B-998', resolution: '未知阻塞导致失败' },
        ],
      }),
    )
    fs.writeFileSync(
      path.join(inboxDir, '30-valid-after.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_note', id: 'T-VALID', text: 'KEEP_AFTER_NOTE' },
          { op: 'changelog', date: '2026-12-15', title: 'KEEP_AFTER_LOG', summary: '后置合法分片' },
        ],
      }),
    )

    const resMix = hardenedApplyInboxRollup({ root: dir, runEng, readAuthoritativeBlockers: fakeAuth })
    assert.deepEqual(resMix.processed, ['10-valid-before.json', '30-valid-after.json'])
    assert.deepEqual(
      resMix.rejected.map((x) => x.file),
      ['20-partial-middle-fail.json'],
    )
    assert.equal(runEng('github', ['verify']).ok, true, '混合批次回滚后 verify 必须通过')

    const eventsRaw = fs.readFileSync(path.join(dir, '.eng', 'events.jsonl'), 'utf8')
    assert.ok(eventsRaw.includes('KEEP_BEFORE_NOTE'))
    assert.ok(eventsRaw.includes('KEEP_AFTER_NOTE'))
    assert.equal(eventsRaw.includes('T-MIDDLE-LEAK'), false, '中间坏片 op[0] 不得保留在 events.jsonl')
    assert.equal(eventsRaw.includes('MIDDLE_LEAK_NOTE'), false, '中间坏片 op[1] 不得保留在 events.jsonl')

    const htmlRaw = fs.readFileSync(path.join(dir, 'DEVELOPMENT.html'), 'utf8')
    assert.ok(htmlRaw.includes('KEEP_BEFORE_LOG'))
    assert.ok(htmlRaw.includes('KEEP_AFTER_LOG'))
    assert.equal(htmlRaw.includes('MIDDLE_LEAK_LOG'), false, '中间坏片 op[2] 不得残留在 DEVELOPMENT.html')

    const state = JSON.parse(fs.readFileSync(path.join(dir, '.eng', 'state.json'), 'utf8'))
    assert.equal(Object.hasOwn(state.tasks, 'T-MIDDLE-LEAK'), false)
    assert.deepEqual(
      state.tasks['T-VALID'].notes.map((n) => n.text),
      ['KEEP_BEFORE_NOTE', 'KEEP_AFTER_NOTE'],
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('applyInboxRollup: 分片 ops 通过但本片引发 verify 失败时回滚并隔离该片，不影响干净片与基线状态', () => {
  const { dir, runEng } = makeTempProject()
  try {
    const inboxDir = path.join(dir, '.eng', 'inbox')
    fs.mkdirSync(inboxDir, { recursive: true })

    const wrappedRunEng = (actor, args) => {
      if (args[0] === 'verify') {
        const events = fs.readFileSync(path.join(dir, '.eng', 'events.jsonl'), 'utf8')
        if (events.includes('TRIGGER_SHARD_VERIFY_FAIL')) {
          return { ok: false, error: 'synthetic shard verify failed' }
        }
      }
      return runEng(actor, args)
    }

    fs.writeFileSync(
      path.join(inboxDir, '01-bad-post-verify.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_note', id: 'T-VALID', text: 'TRIGGER_SHARD_VERIFY_FAIL' },
          { op: 'changelog', date: '2026-12-15', title: 'BAD_VERIFY_LOG', summary: '应随 verify 失败回滚' },
        ],
      }),
    )
    fs.writeFileSync(
      path.join(inboxDir, '02-good-after-verify-fail.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [{ op: 'task_note', id: 'T-VALID', text: 'CLEAN_SECOND_SHARD' }],
      }),
    )

    const res = applyInboxRollup({ root: dir, runEng: wrappedRunEng })
    assert.deepEqual(res.processed, ['02-good-after-verify-fail.json'])
    assert.deepEqual(
      res.rejected.map((x) => x.file),
      ['01-bad-post-verify.json'],
    )
    assert.equal(fs.existsSync(path.join(dir, '.eng', 'inbox-rejected', '01-bad-post-verify.json')), true)
    const postVerifyReason = fs.readFileSync(path.join(dir, '.eng', 'inbox-rejected', '01-bad-post-verify.json.reason.txt'), 'utf8')
    assert.match(postVerifyReason, /verify.*synthetic shard verify failed/)

    const eventsRaw = fs.readFileSync(path.join(dir, '.eng', 'events.jsonl'), 'utf8')
    assert.equal(eventsRaw.includes('TRIGGER_SHARD_VERIFY_FAIL'), false)
    assert.equal(eventsRaw.includes('CLEAN_SECOND_SHARD'), true)
    assert.equal(fs.readFileSync(path.join(dir, 'DEVELOPMENT.html'), 'utf8').includes('BAD_VERIFY_LOG'), false)
    assert.equal(runEng('github', ['verify']).ok, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('applyInboxRollup: 全局 verify 持续失败时回滚当前分片变更、保留原分片在 .eng/inbox/ 并抛错阻断推送', () => {
  const { dir, runEng } = makeTempProject()
  try {
    const inboxDir = path.join(dir, '.eng', 'inbox')
    fs.mkdirSync(inboxDir, { recursive: true })

    fs.writeFileSync(
      path.join(inboxDir, '01-good-shard.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'task_note', id: 'T-VALID', text: 'SHOULD_NOT_STICK_ON_GLOBAL_VERIFY_FAIL' },
          { op: 'changelog', date: '2026-12-15', title: 'GLOBAL_VERIFY_FAIL_LOG', summary: '不能半写入落盘' },
        ],
      }),
    )
    const before = captureBytes(dir)

    const brokenVerifyRunner = (actor, args) => {
      if (args[0] === 'verify') return { ok: false, error: 'global verify broken' }
      return runEng(actor, args)
    }

    assert.throws(() => applyInboxRollup({ root: dir, runEng: brokenVerifyRunner }), /inbox-rollup verify 失败/)
    assertBytesEqual(before, dir, '全局 verify 失败后强制回滚')
    assert.equal(fs.existsSync(path.join(inboxDir, '01-good-shard.json')), true, '环境 verify 故障时不得误删或误隔离无辜合法分片')
    assert.equal(fs.existsSync(path.join(dir, '.eng', 'inbox-rejected', '01-good-shard.json')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('workflow 契约: eng-ledger-rollup.yml 与 agents-automerge.yml 在提交推送前显式执行 eng verify', () => {
  for (const rel of ['.github/workflows/eng-ledger-rollup.yml', '.github/workflows/agents-automerge.yml']) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    const idxRollup = raw.indexOf('tools/eng/github/cli.mjs inbox-rollup')
    const idxVerify = raw.indexOf('node tools/eng/cli.mjs verify')
    const idxCommit = raw.indexOf('git commit -m')
    assert.ok(idxRollup !== -1, `${rel} 必须执行 inbox-rollup`)
    assert.ok(idxVerify !== -1, `${rel} 必须在提交前显式执行 node tools/eng/cli.mjs verify`)
    assert.ok(idxCommit !== -1, `${rel} 应包含提交步骤`)
    assert.ok(idxRollup < idxVerify && idxVerify < idxCommit, `${rel} 顺序必须为 inbox-rollup -> verify -> git commit`)
  }
})
