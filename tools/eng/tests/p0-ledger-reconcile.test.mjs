// P0 台账与 Git-v2 审计异常串行核销器独立验收测试：
// 1) 未获 agents:manual 授权的 PR 触碰 .eng/reconcile/ 一律被策略拦截；获授权则放行；
// 2) applyReconcileManifests 在最小工程仓库中原子完成无锁进行中任务、滞留工位、阻塞项与 P0 任务闭环，verify 与 audit 均为 0 问题且清单自动消费。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyReconcileManifests, reconcilePolicyProblems } from '../github/reconcile.mjs'
import { makeCtx } from '../lib/store.mjs'
import { audit, verify } from '../lib/verify.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'tools/eng/cli.mjs')

function runCli(proj, args) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--root', proj, '--actor', 'tester'], {
    cwd: proj,
    encoding: 'utf8',
    timeout: 20_000,
  })
  assert.equal(r.status, 0, `eng ${args.join(' ')} failed: ${r.stderr || r.stdout}`)
  return r.stdout
}

test('策略守卫：未贴最新 agents:manual 的 PR 修改 .eng/reconcile/ 必须被拒绝，授权后放行合法路径', () => {
  const files = [{ path: '.eng/reconcile/batch-1.json', status: 'added' }]
  const denied = reconcilePolicyProblems({ files, manualAuthorized: false })
  assert.equal(denied.length, 1)
  assert.match(denied[0], /agents:manual/)

  const allowed = reconcilePolicyProblems({ files, manualAuthorized: true })
  assert.deepEqual(allowed, [])

  const badPath = reconcilePolicyProblems({
    files: [{ path: '.eng/reconcile/sub/nested.json', status: 'added' }],
    manualAuthorized: true,
  })
  assert.equal(badPath.length, 1)
  assert.match(badPath[0], /路径不合法/)
})

test('端到端核销：applyReconcileManifests 批量闭环跨依赖 P0 任务、无锁活跃任务、滞留工位与阻塞项，且 verify/audit 零异常', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-reconcile-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  spawnSync('git', ['init', '-q'], { cwd: dir })

  runCli(dir, ['init', '--project-id', 'p0-rec', '--name', '核销测试', '--baseline-version', 'V1', '--arch-version', 'A1'])
  runCli(dir, ['task', 'add', '--id', 'P0-BASE', '--title', '底座任务', '--kind', 'infra', '--priority', 'P0'])
  runCli(dir, ['task', 'add', '--id', 'P0-CHILD', '--title', '子任务', '--kind', 'feature', '--priority', 'P0', '--deps', 'P0-BASE'])
  runCli(dir, ['task', 'add', '--id', 'P1-STALE', '--title', '无锁进行中任务', '--kind', 'fix', '--priority', 'P1'])
  runCli(dir, ['task', 'claim', 'P1-STALE', '--agent', 'worker-stale'])
  runCli(dir, ['agent', 'register', '--id', 'worker-orphan', '--role', 'dev', '--task', 'P0-BASE'])
  runCli(dir, ['blocker', 'add', '--kind', 'owner_approval', '--title', '待核销阻塞'])

  // 模拟历史丢失本地锁文件产生 in_progress_without_lock
  fs.rmSync(path.join(dir, '.eng/locks/task-P1-STALE.lock'), { force: true })
  const ctx = makeCtx({ root: dir, actor: 'gemini' })
  const preAudit = audit(ctx)
  assert.equal(preAudit.ok, false)

  const manifestDir = path.join(dir, '.eng/reconcile')
  fs.mkdirSync(manifestDir, { recursive: true })
  fs.writeFileSync(
    path.join(manifestDir, 'reconcile-01.json'),
    JSON.stringify(
      {
        schema: 1,
        actor: 'gemini',
        checkpointNote: '测试总平账检查点',
        autoCleanAuditMismatches: true,
        resolveActiveWithoutLock: [{ id: 'P1-STALE', to: 'ready', reason: '释放无锁任务' }],
        completeTasks: [
          { id: 'P0-BASE', note: '底座已合入', reason: '核销归档' },
          { id: 'P0-CHILD', note: '子任务已合入', reason: '核销归档' },
        ],
        resolveBlockers: [{ id: 'B-001', resolution: '实机已闭环' }],
      },
      null,
      2,
    ),
  )

  const res = applyReconcileManifests({ root: dir })
  assert.deepEqual(res.processed, ['reconcile-01.json'])
  assert.equal(res.reconciledTasksCount, 3)
  assert.equal(fs.existsSync(path.join(manifestDir, 'reconcile-01.json')), false)

  assert.equal(verify(ctx).ok, true)
  const postAudit = audit(ctx)
  assert.equal(postAudit.ok, true, JSON.stringify(postAudit.problems))

  const finalState = JSON.parse(fs.readFileSync(path.join(dir, '.eng/state.json'), 'utf8'))
  assert.equal(finalState.tasks['P0-BASE'].status, 'completed')
  assert.equal(finalState.tasks['P0-CHILD'].status, 'completed')
  assert.equal(finalState.tasks['P1-STALE'].status, 'ready')
  assert.equal(finalState.blockers['B-001'].status, 'resolved')
  assert.equal(finalState.agents['worker-orphan'].status, 'done')
})
