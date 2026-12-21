#!/usr/bin/env node
// 只读验收一次 main 部署，不查询服务器当前状态。
// node infra/deploy/check-deploy-run.mjs --sha <完整提交> [--run <运行编号>] [--repo owner/name] [--migrations-dir <目录>]
import { execFileSync } from 'node:child_process'
import { readdirSync, realpathSync } from 'node:fs'

class ReceiptError extends Error {}
function requireEvidence(condition, message) {
  if (!condition) throw new ReceiptError(message)
}

const MIGRATION_FILE_RE = /^\d{4}_[a-z0-9_]+\.sql$/
const RECEIPT_MIGRATION_RE = /^(?:本次应用 ([1-9]\d*) 个迁移|没有待应用的迁移)，最新 (\d{4}_[a-z0-9_]+\.sql)$/
const stripBom = (text) => text.replace(/^\uFEFF/, '')

export function isValidAdminHealthJson(raw) {
  if (typeof raw !== 'string') return false
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return false
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || Object.getPrototypeOf(parsed) !== Object.prototype) {
    return false
  }
  return parsed.ok === true && parsed.db === 'ok'
}

export function readExpectedMigrationsFromDir(dir) {
  requireEvidence(typeof dir === 'string' && dir.length > 0, '迁移目录路径无效')
  const entries = readdirSync(dir, { withFileTypes: true })
  const sqlFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.sql')).map((entry) => entry.name)
  requireEvidence(sqlFiles.length > 0, `迁移目录为空：${dir}`)

  const prefixes = new Map()
  for (const name of sqlFiles) {
    requireEvidence(MIGRATION_FILE_RE.test(name), `迁移文件命名不合法：${name}`)
    const prefix = name.slice(0, 4)
    requireEvidence(!prefixes.has(prefix), `发现重复编号迁移：${prefixes.get(prefix)} 与 ${name}`)
    prefixes.set(prefix, name)
  }

  sqlFiles.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return {
    count: sqlFiles.length,
    latest: sqlFiles[sqlFiles.length - 1],
    files: sqlFiles,
  }
}

function options(args) {
  const opts = new Map()
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]
    requireEvidence(['--sha', '--run', '--repo', '--migrations-dir'].includes(key) && !opts.has(key) && args[i + 1], '参数不完整、重复或未知')
    opts.set(key, args[i + 1])
  }
  const sha = opts.get('--sha')
  const runId = opts.get('--run')
  const repo = opts.get('--repo') ?? 'zscnyirui-code/saas-waimao-zhanqun'
  const migrationsDir = opts.get('--migrations-dir')
  requireEvidence(/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(repo) && !/\/\.{1,2}$/.test(repo), '--repo 必须是 owner/name')
  requireEvidence(/^[0-9a-f]{40}$/.test(sha), '必须用 --sha 指定 40 位小写提交 SHA')
  requireEvidence(runId === undefined || /^[1-9]\d*$/.test(runId), '--run 必须是正整数')
  const expectedMigrations = migrationsDir !== undefined ? readExpectedMigrationsFromDir(migrationsDir) : undefined
  return { sha, runId, repo, expectedMigrations }
}

// 不回显 GitHub 的原始输出、错误或服务日志。
function api(path) {
  return execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

const succeeded = (item) => item.status === 'completed' && item.conclusion === 'success'
const validId = (value) => Number.isSafeInteger(value) && value > 0

function getDeployment({ sha, runId, repo, expectedMigrations }) {
  const root = `repos/${repo}/actions`
  if (runId === undefined) {
    // 只看指定提交的最新一次运行。不能因还在排队或失败，就退回到旧的绿灯。
    const runs = JSON.parse(api(`${root}/workflows/deploy.yml/runs?branch=main&head_sha=${sha}&per_page=1`)).workflow_runs
    requireEvidence(validId(runs?.[0]?.id), '这个提交没有 deploy 运行')
    runId = String(runs[0].id)
  }

  const run = JSON.parse(api(`${root}/runs/${runId}`))
  requireEvidence(
    validId(run.id) &&
      String(run.id) === runId &&
      validId(run.run_attempt) &&
      run.repository?.full_name?.toLowerCase() === repo.toLowerCase() &&
      run.path === '.github/workflows/deploy.yml' &&
      run.name === 'deploy' &&
      run.head_branch === 'main' &&
      run.head_sha === sha &&
      ['push', 'workflow_dispatch'].includes(run.event),
    '运行与指定仓库、部署工作流、main、提交或事件不符',
  )
  requireEvidence(succeeded(run), '部署运行尚未成功完成')

  const page = JSON.parse(api(`${root}/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`))
  requireEvidence(Array.isArray(page.jobs) && page.total_count === page.jobs.length, '部署作业清单不完整')
  const jobs = page.jobs.filter((job) => job.name === 'deploy')
  requireEvidence(jobs.length === 1, '找不到唯一的 deploy 作业')
  const [job] = jobs
  requireEvidence(
    validId(job.id) &&
      job.run_id === run.id &&
      job.run_attempt === run.run_attempt &&
      job.head_sha === run.head_sha &&
      job.head_branch === 'main' &&
      job.workflow_name === run.name &&
      succeeded(job),
    '部署作业与运行、尝试次数、分支、提交不符或未成功',
  )
  for (const name of ['准备 SSH（核对服务器指纹）', '同步代码到服务器', '装依赖、迁移数据库、构建、重启、健康检查']) {
    const steps = job.steps.filter((step) => step.name === name)
    requireEvidence(steps.length === 1 && succeeded(steps[0]), `必要步骤缺失、重复、被跳过或失败：${name}`)
  }
  return { run, log: api(`${root}/jobs/${job.id}/logs`), expectedMigrations }
}

// 工作流现场和事后核验用相同的判据；同一结果不能出现两遍。
export function parseReceipt(lines, sha, expectedMigrations) {
  requireEvidence(/^[0-9a-f]{40}$/.test(sha), '缺少有效的目标提交')
  function field(prefix) {
    const matches = lines.filter((line) => line.startsWith(prefix))
    requireEvidence(matches.length === 1, `回执缺失或重复：${prefix}`)
    return matches[0].slice(prefix.length)
  }

  const detail = field('迁移就绪：')
  const migration = RECEIPT_MIGRATION_RE.exec(detail)
  requireEvidence(migration, '未确认迁移版本')
  const appliedCount = migration[1] !== undefined ? Number(migration[1]) : 0
  const version = migration[2]
  requireEvidence(Number.isSafeInteger(appliedCount) && appliedCount >= 0, '迁移应用计数无效')
  if (expectedMigrations !== undefined) {
    requireEvidence(
      expectedMigrations !== null &&
        typeof expectedMigrations === 'object' &&
        typeof expectedMigrations.latest === 'string' &&
        MIGRATION_FILE_RE.test(expectedMigrations.latest) &&
        Number.isSafeInteger(expectedMigrations.count) &&
        expectedMigrations.count > 0,
      '目标提交期望迁移清单无效',
    )
    requireEvidence(version === expectedMigrations.latest, `迁移最新版本不符：期望 ${expectedMigrations.latest}，实际 ${version}`)
    requireEvidence(appliedCount <= expectedMigrations.count, `迁移应用计数超界：共 ${expectedMigrations.count}，报告应用 ${appliedCount}`)
  }

  requireEvidence(field('后台健康状态码：') === '200', '/api/health 未返回 200')
  const rawHealth = field('后台健康：')
  requireEvidence(isValidAdminHealthJson(rawHealth), '后台健康未满足 ok:true 且 db:ok')
  requireEvidence(field('经 nginx 访问（不带密码应为 401）：') === '401', 'nginx 匿名访问未返回 401')
  requireEvidence(field('已部署提交：') === sha, '服务器标记与工作流提交不符')
  return { detail, version, appliedCount }
}

// SSH 的标准输出必须恰好是服务端约定的五行。只发布白名单结果，不透传额外字段或日志。
export function verifyServerReceipt(text, sha, expectedMigrations) {
  requireEvidence(typeof text === 'string', '回执必须是字符串')
  const cleanText = stripBom(text)
  const lines = cleanText.replace(/\r?\n$/, '').split(/\r?\n/)
  const { detail } = parseReceipt(lines, sha, expectedMigrations)
  const healthField = lines[2]?.startsWith('后台健康：') ? lines[2].slice('后台健康：'.length) : ''
  requireEvidence(isValidAdminHealthJson(healthField), '后台健康未满足 ok:true 且 db:ok')
  const verified = [
    `迁移就绪：${detail}`,
    '后台健康状态码：200',
    '后台健康：{"ok":true,"db":"ok"}',
    '经 nginx 访问（不带密码应为 401）：401',
    `已部署提交：${sha}`,
  ]
  requireEvidence(lines.length === verified.length && verified.every((line, i) => lines[i] === line), '远端回执格式不符')
  return verified.join('\n')
}

function checkReceipt({ run, log, expectedMigrations }) {
  // 只接受当前 deploy 作业的标准结果行，不采纳命令回显、章节标题或无关请求的 401。
  const lines = stripBom(log)
    .split(/\r?\n/)
    .map((line) => stripBom(line).replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\s+/, ''))
    .map((line) => stripBom(line))
  const { version } = parseReceipt(lines, run.head_sha, expectedMigrations)
  console.log(`已核验 deploy 运行 ${run.id}（第 ${run.run_attempt} 次），已部署提交：${run.head_sha}`)
  console.log(`迁移版本：${version}；/api/health 200，ok:true，db:ok；nginx 匿名访问 401。`)
}

// 旧版 Node 22 没有 import.meta.main；也要识别经符号链接启动的核验命令。
if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url)))) {
  try {
    checkReceipt(getDeployment(options(process.argv.slice(2))))
  } catch (error) {
    console.error(`未能核实部署：${error instanceof ReceiptError ? error.message : '无法读取 GitHub 运行、作业或有效的回执'}`)
    process.exitCode = 1
  }
}
