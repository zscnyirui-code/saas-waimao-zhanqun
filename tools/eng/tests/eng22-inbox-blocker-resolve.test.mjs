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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng22-inbox-blocker-'))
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
      'eng22-blocker-test',
      '--name',
      'ENG-22 Blocker Resolve Test',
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

test('validateInboxFile: blocker_resolve 校验合法 B-* 编号与非空销项说明', () => {
  for (const id of ['B-023', 'B-001', 'B-ext-1']) {
    const ok = validateInboxFile(
      `.eng/inbox/RESOLVE-${id}.json`,
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          {
            op: 'blocker_resolve',
            id,
            resolution: 'PR #848 已合入 main，阻塞项完成销项。',
          },
        ],
      }),
      {},
    )
    assert.equal(ok.ok, true, `${id} 应通过校验：${ok.problems.join('; ')}`)
  }

  for (const badId of ['', '   ', 'T-001', 'B-', 'B-__proto__', '__proto__', '../B-001', '-flag', 'B-001;rm', 'B-001\n']) {
    const bad = validateInboxFile(
      '.eng/inbox/BAD-BLOCKER-ID.json',
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [{ op: 'blocker_resolve', id: badId, resolution: '已解决' }],
      }),
      {},
    )
    assert.equal(bad.ok, false, `非法阻塞项编号 ${JSON.stringify(badId)} 必须被拒绝`)
  }

  for (const badRes of [undefined, null, '', '   ', 123, 'x'.repeat(2001)]) {
    const op = { op: 'blocker_resolve', id: 'B-023' }
    if (badRes !== undefined) op.resolution = badRes
    const bad = validateInboxFile(
      '.eng/inbox/BAD-BLOCKER-RES.json',
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [op],
      }),
      {},
    )
    assert.equal(bad.ok, false, `非法销项说明 ${JSON.stringify(badRes)?.slice(0, 30)} 必须被拒绝`)
  }
})

test('inboxPolicyCheck: 放行合法 blocker_resolve 分片并拦截非法载荷', () => {
  const okRes = inboxPolicyCheck({
    files: [{ path: '.eng/inbox/RESOLVE-B-023.json', status: 'added' }],
    readMergedFile: () =>
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          {
            op: 'blocker_resolve',
            id: 'B-023',
            resolution: 'PR #848 已合入 main。',
          },
        ],
      }),
    baseTasks: {},
  })
  assert.deepEqual(okRes.problems, [])

  const badRes = inboxPolicyCheck({
    files: [{ path: '.eng/inbox/RESOLVE-BAD.json', status: 'added' }],
    readMergedFile: () =>
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [{ op: 'blocker_resolve', id: 'INVALID-1', resolution: '' }],
      }),
    baseTasks: {},
  })
  assert.ok(badRes.problems.length >= 2)
})

test('applyInboxRollup: 回放 blocker_resolve 更新状态与视图，未知编号隔离、重复销项幂等', () => {
  const dir = makeTempProject()
  try {
    const runEng = makeEngRunner(dir)
    const add1 = runEng('gemini', ['blocker', 'add', '--kind', 'owner_approval', '--title', '等待 PR #848 裁定'])
    assert.equal(add1.ok, true)
    const add2 = runEng('gemini', ['blocker', 'add', '--kind', 'environment', '--title', '环境等待项'])
    assert.equal(add2.ok, true)

    const inboxDir = path.join(dir, '.eng', 'inbox')
    fs.mkdirSync(inboxDir, { recursive: true })
    // 1) 不存在的阻塞项：必须隔离进 .eng/inbox-rejected/，不能阻塞后续合法销项
    fs.writeFileSync(
      path.join(inboxDir, '01-missing-blocker.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [{ op: 'blocker_resolve', id: 'B-999', resolution: '不存在的阻塞项' }],
      }),
    )
    // 2) 合法销项 B-001（包含以 -- 开头的说明，验证不会误触发 CLI 参数解析）
    fs.writeFileSync(
      path.join(inboxDir, '02-resolve-b001.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'blocker_resolve', id: 'B-001', resolution: '--PR #848 已由所有者合入 main，完成销项' },
          { op: 'changelog', date: '2026-12-14', title: '销项 B-001', summary: '经分片台账完成阻塞项销项。' },
        ],
      }),
    )

    const res = applyInboxRollup({ root: dir, runEng })
    assert.deepEqual(res.processed, ['02-resolve-b001.json'])
    assert.equal(res.rejected.length, 1)
    assert.equal(res.rejected[0].file, '01-missing-blocker.json')
    assert.equal(fs.existsSync(path.join(dir, '.eng', 'inbox-rejected', '01-missing-blocker.json')), true)
    assert.equal(fs.existsSync(path.join(dir, '.eng', 'inbox-rejected', '01-missing-blocker.json.reason.txt')), true)

    const state = JSON.parse(fs.readFileSync(path.join(dir, '.eng', 'state.json'), 'utf8'))
    assert.equal(state.blockers['B-001']?.status, 'resolved')
    assert.equal(state.blockers['B-001']?.resolution, '--PR #848 已由所有者合入 main，完成销项')
    assert.equal(state.blockers['B-002']?.status, 'open')

    const blockersMd = fs.readFileSync(path.join(dir, 'BLOCKERS.md'), 'utf8')
    assert.ok(blockersMd.includes('### 未解决 · 1'))
    assert.ok(blockersMd.includes('### 已解决 · 1'))
    assert.ok(blockersMd.includes('--PR #848 已由所有者合入 main，完成销项'))

    // 3) 重复销项保持幂等
    fs.writeFileSync(
      path.join(inboxDir, '03-resolve-b001-again.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [{ op: 'blocker_resolve', id: 'B-001', resolution: '重复销项应幂等放行' }],
      }),
    )
    const res2 = applyInboxRollup({ root: dir, runEng })
    assert.deepEqual(res2.processed, ['03-resolve-b001-again.json'])
    assert.deepEqual(res2.rejected, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
