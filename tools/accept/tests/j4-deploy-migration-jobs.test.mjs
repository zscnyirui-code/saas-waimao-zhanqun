// J4-DEPLOY-MIGRATION-PROOF / S2：完整 jobs 页必须来自同次运行，非部署作业允许正常跳过。
// 只在临时目录中创建合成 Git 对象与离线清单，无真实服务或凭证。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const cli = resolve(import.meta.dirname, '../deploy-migration-proof.mjs')
const repo = 'zscnyirui-code/saas-waimao-zhanqun'
const name = '0001_fixture.sql'
const sql = 'SELECT 1;\n'
const success = { status: 'completed', conclusion: 'success' }

function checkPage(t, patch = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'proof-jobs-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' }
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  git('init', '-q', '--initial-branch=main', '--object-format=sha1')
  git('remote', 'add', 'origin', 'https://github.com/' + repo + '.git')
  const migrations = join(cwd, 'packages/db/migrations')
  mkdirSync(migrations, { recursive: true })
  writeFileSync(join(migrations, name), sql)
  git('add', '--', 'packages')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  const sha = git('rev-parse', 'HEAD')
  const run = {
    ...success,
    id: 61,
    run_attempt: 4,
    head_sha: sha,
    head_branch: 'main',
    event: 'push',
    name: 'deploy',
    path: '.github/workflows/deploy.yml',
    repository: { full_name: repo },
  }
  const source = { run_id: run.id, run_attempt: run.run_attempt, workflow_name: run.name, head_branch: run.head_branch, head_sha: sha }
  const deploy = {
    ...source,
    ...success,
    id: 82,
    name: 'deploy',
    steps: ['准备 SSH（核对服务器指纹）', '同步代码到服务器', '装依赖、迁移数据库、构建、重启、健康检查'].map((label, i) => ({
      ...success,
      number: i + 1,
      name: label,
    })),
  }
  const summary = { ...source, ...success, id: 81, name: 'summary', steps: [] }
  const other = { ...source, id: 83, name: 'reject-non-main', status: 'completed', conclusion: 'skipped', steps: [], ...patch }
  const jobs = { total_count: 3, jobs: [summary, deploy, other] }
  const receipt = {
    run_id: run.id,
    run_attempt: run.run_attempt,
    job_id: deploy.id,
    text:
      [
        '迁移就绪：没有待应用的迁移，最新 ' + name,
        '后台健康状态码：200',
        '后台健康：{"ok":true,"db":"ok"}',
        '经 nginx 访问（不带密码应为 401）：401',
        '已部署提交：' + sha,
      ].join('\n') + '\n',
  }
  writeFileSync(join(cwd, 'run.json'), JSON.stringify({ schema: 1, run, jobs, receipt }))
  writeFileSync(join(cwd, 'history.json'), JSON.stringify([{ name, sha256: createHash('sha256').update(sql).digest('hex') }]))
  const result = spawnSync(process.execPath, [cli, '--sha', sha, '--evidence', 'run.json', '--history', 'history.json'], {
    cwd,
    env,
    timeout: 10000,
    encoding: 'utf8',
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  return { code: result.status, report: JSON.parse(result.stdout) }
}

test('同源清单允许非部署作业 skipped，回执仍绑定部署作业', (t) => {
  const { code, report } = checkPage(t)
  assert.equal(code, 0)
  assert.equal(report.ok, true)
  assert.equal(report.jobId, 82)
})

for (const [label, patch] of [
  ['其他运行', { run_id: 62 }],
  ['其他尝试', { run_attempt: 3 }],
  ['其他 SHA', { head_sha: 'a'.repeat(40) }],
  ['其他分支', { head_branch: 'preview' }],
  ['其他工作流', { workflow_name: 'test' }],
  ['缺少尝试', { run_attempt: undefined }],
  ['两条非部署作业 ID 重复', { id: 81 }],
  ['与部署作业 ID 重复', { id: 82 }],
  ['没有 ID', { id: undefined }],
  ['ID 为零', { id: 0 }],
  ['ID 为负数', { id: -1 }],
  ['ID 是字符串', { id: '83' }],
  ['ID 不是整数', { id: 83.5 }],
  ['ID 超出安全整数范围', { id: Number.MAX_SAFE_INTEGER + 1 }],
])
  test('完整作业清单拒绝非部署项：' + label, (t) => {
    const { code, report } = checkPage(t, patch)
    assert.ok(code === 1 || code === 2)
    assert.equal(report.ok, false)
  })
