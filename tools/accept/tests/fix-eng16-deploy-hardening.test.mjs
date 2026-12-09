// tools/accept/tests/fix-eng16-deploy-hardening.test.mjs
//
// FIX-ENG-16 独立验收测试：覆盖 ENG-16 交叉评审报告中的全部修复项
// （H1、H2、M1、M2、L1、L2、L3）与 Shell 脚本语法校验。
// 纯静态核验 + bash -n 语法检查，不连服务器、不调用远端 API、不修改任何文件。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

const readText = (relPath) => readFileSync(resolve(ROOT, relPath), 'utf8')

/** 过滤掉纯注释行（保留行号便于诊断） */
const nonCommentLines = (content) =>
  content
    .split('\n')
    .map((line, idx) => ({ line, num: idx + 1 }))
    .filter(({ line }) => !/^\s*#/.test(line))

/** 提取 GitHub Actions 工作流中 jobs.<jobName> 对应的文本块 */
const extractJobBlock = (yaml, jobName) => {
  const lines = yaml.split('\n')
  const jobsIdx = lines.findIndex((l) => /^jobs:\s*$/.test(l))
  if (jobsIdx < 0) return ''
  const startRe = new RegExp(`^  ${jobName}:\\s*$`)
  const startIdx = lines.findIndex((l, i) => i > jobsIdx && startRe.test(l))
  if (startIdx < 0) return ''
  let endIdx = lines.length
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i]) || /^\S/.test(lines[i])) {
      endIdx = i
      break
    }
  }
  return lines.slice(startIdx, endIdx).join('\n')
}

test('H1(a)：deploy.yml 的 deploy job 必须声明 environment 隔离且受 refs/heads/main 约束', () => {
  const yaml = readText('.github/workflows/deploy.yml')
  const job = extractJobBlock(yaml, 'deploy')
  assert.ok(job.length > 0, '未找到 jobs.deploy 定义')
  assert.match(
    job,
    /^ {4}environment:\s*(?:\S+|\n\s+name:\s*\S+)/m,
    'deploy job 必须声明 environment（例如 environment: test-server）以隔离部署密钥',
  )
  assert.match(
    job,
    /^ {4}if:.*github\.ref\s*==\s*'refs\/heads\/main'/m,
    'deploy job 必须保留 github.ref == \'refs/heads/main\' 约束',
  )
})

test('H1(b)：deploy-init.yml 的 init job 必须声明独立 environment 且使用独立密钥 DEPLOY_INIT_SSH_KEY', () => {
  const yaml = readText('.github/workflows/deploy-init.yml')
  const job = extractJobBlock(yaml, 'init')
  assert.ok(job.length > 0, '未找到 jobs.init 定义')
  assert.match(
    job,
    /^ {4}environment:\s*(?:\S+|\n\s+name:\s*\S+)/m,
    'init job 必须声明 environment 以隔离初始化密钥',
  )
  const active = nonCommentLines(yaml)
    .map((x) => x.line)
    .join('\n')
  assert.match(
    active,
    /secrets\.DEPLOY_INIT_SSH_KEY\b/,
    'deploy-init.yml 必须使用与日常部署分离的 secrets.DEPLOY_INIT_SSH_KEY',
  )
  assert.doesNotMatch(
    active,
    /secrets\.DEPLOY_SSH_KEY\b/,
    'deploy-init.yml 不得再引用日常部署密钥 secrets.DEPLOY_SSH_KEY',
  )
})

test('H1(c) / H2：deploy.sh 严禁 sudo npm/pnpm/bash/sh，所有 sudo 调用仅限最小白名单', () => {
  const script = readText('infra/deploy/deploy.sh')
  const sudoLines = nonCommentLines(script).filter(({ line }) => /\bsudo\b/.test(line))
  assert.ok(sudoLines.length > 0, 'deploy.sh 应保留白名单内的 systemctl/journalctl sudo 调用')

  const forbiddenRe = /\bsudo\b[^\n]*\b(?:npm|pnpm|bash|sh)\b/
  const allowedPatterns = [
    /\bsudo\s+(?:-n\s+)?\/usr\/bin\/systemctl\s+restart\s+waimao-stack\.service\b/,
    /\bsudo\s+(?:-n\s+)?\/usr\/bin\/systemctl\s+restart\s+waimao-admin\.service\b/,
    /\bsudo\s+(?:-n\s+)?\/usr\/bin\/journalctl\b/,
  ]

  for (const { line, num } of sudoLines) {
    assert.doesNotMatch(line, forbiddenRe, `deploy.sh:${num} 严禁使用 sudo 调用 npm/pnpm/bash/sh：${line.trim()}`)
    const matched = allowedPatterns.some((re) => re.test(line))
    assert.ok(
      matched,
      `deploy.sh:${num} 存在白名单之外的 sudo 调用（仅允许 systemctl restart waimao-stack/admin.service 与 journalctl）：${line.trim()}`,
    )
  }
})

test('H1(d)：server-init.sh 必须写入 0440 权限且经 visudo -cf 校验的最小权限 sudoers', () => {
  const script = readText('infra/deploy/server-init.sh')
  assert.match(script, /\/etc\/sudoers\.d\/waimao-deploy\b/, 'server-init.sh 必须写入 /etc/sudoers.d/waimao-deploy')
  assert.match(
    script,
    /(?:chmod\s+0?440|install\s+[^\n]*-m\s+0?440)[^\n]*waimao-deploy|waimao-deploy[^\n]*0?440/,
    'server-init.sh 必须将 /etc/sudoers.d/waimao-deploy 权限设为 0440',
  )
  assert.match(script, /\bvisudo\s+-cf\b/, 'server-init.sh 必须使用 visudo -cf 校验 sudoers 语法')
  assert.match(
    script,
    /\/usr\/bin\/systemctl\s+restart\s+waimao-(?:stack\.service|admin\.service|\*)/,
    'sudoers 放行列表必须包含 /usr/bin/systemctl restart waimao-*',
  )
  assert.match(script, /\/usr\/bin\/journalctl\b/, 'sudoers 放行列表必须包含 /usr/bin/journalctl')

  assert.doesNotMatch(script, /NOPASSWD:\s*ALL\b/i, 'server-init.sh 不得出现 NOPASSWD: ALL')
  assert.doesNotMatch(script, /NOPASSWD:[^\n]*\bbash\b/i, 'server-init.sh 不得放行 NOPASSWD bash')

  const sudoersRules = nonCommentLines(script).filter(({ line }) => /NOPASSWD:/i.test(line))
  assert.ok(sudoersRules.length > 0, 'server-init.sh 必须包含 NOPASSWD 最小权限规则')
  for (const { line, num } of sudoersRules) {
    const match = /NOPASSWD:(.*)/i.exec(line)
    const rhs = match ? match[1] : ''
    const cmds = rhs
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    assert.ok(cmds.length > 0, `server-init.sh:${num} NOPASSWD 规则为空`)
    for (const cmd of cmds) {
      const ok =
        /^\/usr\/bin\/systemctl\s+restart\s+waimao-(?:stack\.service|admin\.service|\*)(?:\s|$)/.test(cmd) ||
        /^\/usr\/bin\/journalctl(?:\s|$)/.test(cmd)
      assert.ok(ok, `server-init.sh:${num} sudoers 放行了白名单以外的命令：${cmd}`)
    }
  }
})

test('M2：deploy.sh 遇到 /api/health 503 必须失败关闭，且 200 必须强校验 ok === true 与 db === "ok"', () => {
  const script = readText('infra/deploy/deploy.sh')

  // 不得把 503 当成仅警告放行
  assert.doesNotMatch(
    script,
    /::warning::[^\n]*503|503[^\n]*::warning::/,
    'deploy.sh 不得以 ::warning:: 放行 503 响应',
  )

  // 若显式写了 503) 分支，分支内必须以 exit 1 终止
  const branch503 = script.match(/^\s*503\)([\s\S]*?)^\s*;;/m)
  if (branch503) {
    assert.match(branch503[1], /\bexit\s+1\b/, 'deploy.sh 的 503) 分支必须执行 exit 1')
  }

  // 非 200 兜底分支必须 exit 1
  const branchDefault = script.match(/^\s*\*\)([\s\S]*?)^\s*;;/m)
  assert.ok(branchDefault, 'deploy.sh 必须包含处理非 200 状态码的 *) 兜底分支')
  assert.match(branchDefault[1], /\bexit\s+1\b/, 'deploy.sh 非 200 兜底分支必须执行 exit 1')

  // 200 响应必须校验 JSON 字段 ok === true 与 db === 'ok'
  assert.match(script, /\bok\s*===\s*true\b/, 'deploy.sh 必须校验 /api/health JSON 的 ok === true')
  assert.match(script, /\bdb\s*===\s*['"]ok['"]/, 'deploy.sh 必须校验 /api/health JSON 的 db === "ok"')
})

test('L2：deploy.sh 禁止硬编码 /tmp/waimao-health.json，必须用 mktemp 创建临时文件并带 trap 清理', () => {
  const script = readText('infra/deploy/deploy.sh')
  assert.doesNotMatch(script, /\/tmp\/waimao-health\.json/, 'deploy.sh 不得硬编码 /tmp/waimao-health.json 路径')

  const active = nonCommentLines(script)
    .map((x) => x.line)
    .join('\n')
  assert.match(active, /\bmktemp\b/, 'deploy.sh 必须使用 mktemp 创建健康检查临时文件')
  assert.match(active, /\btrap\b[^\n]*\bEXIT\b/, 'deploy.sh 必须通过 trap ... EXIT 清理临时文件')
})

test('M1 / L1：infra/deploy/README.md 必须明确禁放真实商户数据且移除不实的“保留上一次的构建产物”描述', () => {
  const readme = readText('infra/deploy/README.md')
  assert.match(
    readme,
    /禁止存放真实商户数据|严禁存放真实|禁放真实/,
    'infra/deploy/README.md 必须明确提示禁止存放真实商户数据',
  )
  assert.doesNotMatch(
    readme,
    /保留上一次的构建产物/,
    'infra/deploy/README.md 不得保留与事实不符的“保留上一次的构建产物”描述',
  )
})

test('L3(a)：deploy.sh 必须输出明确前缀的“迁移就绪：”与“已部署提交：”日志行', () => {
  const script = readText('infra/deploy/deploy.sh')
  const active = nonCommentLines(script)
    .map((x) => x.line)
    .join('\n')
  assert.match(active, /迁移就绪：/, 'deploy.sh 必须输出带“迁移就绪：”前缀的迁移结果行')
  assert.match(active, /已部署提交：/, 'deploy.sh 必须输出带“已部署提交：”前缀的提交 SHA 行')
})

test('L3(b)：check-deploy-run.mjs 必须精确抽取“迁移就绪：”并核对“已部署提交：”与 run.head_sha 一致', () => {
  const script = readText('infra/deploy/check-deploy-run.mjs')
  assert.doesNotMatch(
    script,
    /\.includes\(\s*['"]迁移['"]\s*\)/,
    'check-deploy-run.mjs 不得用泛化的 includes("迁移")（会误匹配章节标题）',
  )
  assert.match(script, /迁移就绪：/, 'check-deploy-run.mjs 必须匹配明确的“迁移就绪：”前缀')
  assert.match(script, /已部署提交：/, 'check-deploy-run.mjs 必须从日志抽取“已部署提交：”')
  assert.match(
    script,
    /run\.head_sha/,
    'check-deploy-run.mjs 必须将日志记录的已部署提交与 run.head_sha 核对一致',
  )
  // 确认 run.head_sha 不只是打印摘要，而是参与了比对（=== / !== / startsWith / includes）
  assert.match(
    script,
    /(?:===|!==|\.startsWith\(|\.includes\()[^\n]*run\.head_sha|run\.head_sha[^\n]*(?:===|!==|\.startsWith\(|\.includes\()/,
    'check-deploy-run.mjs 必须对 run.head_sha 执行等值或前缀一致性校验',
  )
})

test('Shell 语法校验：deploy.sh 与 server-init.sh 均通过 bash -n', () => {
  for (const relPath of ['infra/deploy/deploy.sh', 'infra/deploy/server-init.sh']) {
    const res = spawnSync('bash', ['-n', resolve(ROOT, relPath)], { encoding: 'utf8' })
    assert.equal(res.error, undefined, `执行 bash -n ${relPath} 失败：${res.error?.message}`)
    assert.equal(res.status, 0, `bash -n ${relPath} 返回非零退出码 ${res.status}：\n${res.stderr}`)
  }
})
