// ENG-DEPLOY-RECEIPT S2：GitHub 在核验 CLI 执行前就要拒绝不完整的远端回执。
// 从工作流抽取实际部署步骤；只在临时副本中替换 ssh，不执行真实连接或部署。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const root = resolve(import.meta.dirname, '../../..')
const sha = '1234abcd'.repeat(5)
const proof = [
  '迁移就绪：没有待应用的迁移，最新 1011_b3_story_revision.sql',
  '后台健康状态码：200',
  '后台健康：{"ok":true,"db":"ok"}',
  '经 nginx 访问（不带密码应为 401）：401',
  '已部署提交：' + sha,
]
const raw = readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8')
const deploy = raw.split(/^ {6}- /m).filter((block) => block.startsWith('name: 装依赖、迁移数据库、构建、重启、健康检查\n'))
assert.equal(deploy.length, 1, '需要一个实际部署步骤')
const run = deploy[0].split(/^ {8}run: \|\s*$/m)
assert.equal(run.length, 2, '应提取真实 run 脚本，而非复刻其行为')
const script = run[1]
  .split('\n')
  .flatMap((line) => (line.startsWith('          ') ? [line.slice(10)] : []))
  .join('\n')

function invoke(t, lines, sshStatus = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'workflow-receipt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(join(root, 'infra/deploy'), join(dir, 'infra/deploy'), { recursive: true })
  const summary = join(dir, 'summary')
  writeFileSync(summary, '')
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  // 只允许本地核验需要的命令；不继承系统搜索路径、GitHub 变量或用户配置。
  symlinkSync(process.execPath, join(bin, 'node'))
  for (const name of ['cat', 'tee']) symlinkSync('/usr/bin/' + name, join(bin, name))
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\necho STEP_STDERR_NOISE >&2\nprintf "%s\\n" "$BODY"\nexit "$RESULT"\n', { mode: 0o700 })
  const env = { HOME: dir, PATH: bin, GITHUB_SHA: sha, GITHUB_STEP_SUMMARY: summary, BODY: lines.join('\n'), RESULT: String(sshStatus) }
  const r = spawnSync('/bin/bash', ['-e', '-c', script], { cwd: dir, env, encoding: 'utf8', timeout: 15_000 })
  assert.ifError(r.error)
  assert.equal(r.signal, null)
  const page = readFileSync(summary, 'utf8')
  assert.doesNotMatch(r.stdout + r.stderr + page, /STEP_(STDERR|STDOUT)_NOISE/)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, page }
}

test('工作流本身：仅把核验通过的完整五行回执写入日志和步骤摘要', (t) => {
  const r = invoke(t, proof)
  assert.equal(r.code, 0, r.stderr)
  for (const line of proof) {
    assert.ok(r.stdout.split('\n').includes(line), line)
    assert.ok(r.page.includes(line), line)
  }
})

for (const [name, lines, status] of [
  ['只收到提交', [proof[4]]],
  ['只有迁移与提交', [proof[0], proof[4]]],
  ['遗漏健康 JSON', proof.filter((_, i) => i !== 2)],
  ['迁移没有版本', ['迁移就绪：没有待应用的迁移，最新 （无）', ...proof.slice(1)]],
  ['健康状态不是 200', proof.with(1, '后台健康状态码：503')],
  ['数据库未就绪', proof.with(2, '后台健康：{"ok":true,"db":"failed"}')],
  ['反代未启用认证', proof.with(3, '经 nginx 访问（不带密码应为 401）：200')],
  ['重复状态', [proof[1], ...proof]],
  ['夹杂非回执输出', ['STEP_STDOUT_NOISE', ...proof]],
  ['提交不符', proof.with(4, '已部署提交：' + 'f'.repeat(40))],
  ['SSH 返回失败', proof, 1],
]) {
  test('工作流本身拒绝并且不发布成功回执：' + name, (t) => {
    const r = invoke(t, lines, status)
    assert.notEqual(r.code, 0)
    assert.doesNotMatch(r.stdout + r.stderr + r.page, /已部署提交：/)
  })
}
