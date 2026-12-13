#!/usr/bin/env node
// 只证明离线材料相符，不证明服务器身份、采集时点或实际部署。不得按目标提交检出或执行代码。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { verifyServerReceipt } from '../../infra/deploy/check-deploy-run.mjs'

const repo = 'zscnyirui-code/saas-waimao-zhanqun'
const maxBytes = 8 * 1024 * 1024
const decode = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes)
const sqlName = /^\d{4}_[a-z0-9_]+\.sql$/
const positive = (n) => Number.isSafeInteger(n) && n > 0
const succeeded = (item) => item.status === 'completed' && item.conclusion === 'success'

function requireProof(condition) {
  if (!condition) throw new Error('invalid_proof')
}

function options(args) {
  const opts = new Map()
  requireProof(args.length === 6)
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]
    const value = args[i + 1]
    requireProof(['--sha', '--evidence', '--history'].includes(key) && !opts.has(key) && value.trim() && !value.startsWith('-'))
    opts.set(key, value)
  }
  const sha = opts.get('--sha')
  requireProof(/^[a-f0-9]{40}$/.test(sha))
  return { sha, evidence: opts.get('--evidence'), history: opts.get('--history') }
}

function readJson(path) {
  requireProof(lstatSync(path).isFile())
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let text
  try {
    const info = fstatSync(fd)
    requireProof(info.isFile() && info.size > 0 && info.size <= maxBytes)
    const data = Buffer.alloc(info.size + 1)
    let offset = 0
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset)
      if (!n) break
      offset += n
    }
    requireProof(offset === info.size)
    text = decode(data.subarray(0, offset))
  } finally {
    closeSync(fd)
  }
  // 每个对象成员对应一个字符串外的冒号。reviver 只看到去重后的成员，另有一次根调用。
  let remaining = 1
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++
    else if (text[i] === '"') quoted = !quoted
    else if (!quoted && text[i] === ':') remaining++
  }
  const value = JSON.parse(text, function (key, item, context) {
    if (!Array.isArray(this)) remaining--
    // 不能让小数转浮点时的舍入把两次不同的运行、作业或尝试混为一谈。
    if (typeof item === 'number' && ['id', 'run_id', 'job_id', 'run_attempt', 'number', 'total_count', 'schema'].includes(key))
      requireProof(Number.isSafeInteger(item) && context.source === String(item))
    return item
  })
  requireProof(remaining === 0)
  return value
}

function git(args, input) {
  // 禁止 Git 自动补取缺失对象，忽略替换引用和调用者的 GIT_DIR、GIT_CONFIG_* 等覆盖。
  return execFileSync('git', ['--no-replace-objects', ...args], {
    env: {
      PATH: process.env.PATH,
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_LAZY_FETCH: '1',
      GIT_ALLOW_PROTOCOL: '',
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
    },
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 8000,
    maxBuffer: input ? 64 * 1024 * 1024 : maxBytes,
  })
}

function targetMigrations(sha) {
  const origin = decode(git(['config', '--local', '--no-includes', '--get-all', 'remote.origin.url'])).trimEnd()
  requireProof([`https://github.com/${repo}.git`, `https://github.com/${repo}`, `git@github.com:${repo}.git`].includes(origin))
  requireProof(decode(git(['cat-file', '-t', sha])) === 'commit\n')
  const tree = decode(git(['ls-tree', '-z', '--full-tree', `${sha}:packages/db/migrations`]))
  const files = []
  for (const line of tree.split('\0')) {
    if (!line.endsWith('.sql')) continue
    const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/.exec(line)
    requireProof(match && sqlName.test(match[2]))
    const [, oid, name] = match
    requireProof(!files.length || name.slice(0, 4) > files.at(-1).name.slice(0, 4))
    files.push({ oid, name })
  }
  requireProof(files.length > 0 && files.length <= 10000)
  // --batch 返回原始 blob，不应用检出过滤器。按声明字节数取内容，保留 CRLF 等原始字节。
  const bytes = git(['cat-file', '--batch'], files.map(({ oid }) => oid + '\n').join(''))
  let cursor = 0
  for (const file of files) {
    const end = bytes.indexOf(10, cursor)
    requireProof(end >= cursor && end - cursor <= 64)
    const [oid, type, length] = decode(bytes.subarray(cursor, end)).split(' ')
    const size = Number(length)
    requireProof(oid === file.oid && type === 'blob' && Number.isSafeInteger(size) && size >= 0 && size <= maxBytes)
    const sql = bytes.subarray(end + 1, end + 1 + size)
    cursor = end + 1 + size
    requireProof(sql.length === size && bytes[cursor++] === 10)
    decode(sql)
    file.sha256 = createHash('sha256').update(sql).digest('hex')
  }
  requireProof(cursor === bytes.length)
  return files
}

function checkHistory(history, files) {
  requireProof(Array.isArray(history) && history.length === files.length)
  const expected = new Map(files.map(({ name, sha256 }) => [name, sha256]))
  for (const row of history) {
    requireProof(Object.keys(row).length === 2 && expected.has(row.name) && expected.get(row.name) === row.sha256)
    expected.delete(row.name)
  }
  requireProof(expected.size === 0)
}

function checkDeployment(sha, evidence, files) {
  const { schema, run, jobs, receipt } = evidence
  requireProof(schema === 1 && Object.keys(evidence).length === 4 && Object.keys(receipt).length === 4)
  requireProof(positive(run.id) && positive(run.run_attempt) && run.repository.full_name === repo && succeeded(run))
  requireProof(run.head_sha === sha && run.head_branch === 'main' && ['push', 'workflow_dispatch'].includes(run.event))
  requireProof(run.path === '.github/workflows/deploy.yml' && run.name === 'deploy')
  requireProof(Array.isArray(jobs.jobs) && jobs.jobs.length === jobs.total_count)
  // 整页都须来自同一次尝试。其他作业可因条件跳过，不能用它们的成功替代 deploy。
  const ids = new Set()
  for (const entry of jobs.jobs) {
    requireProof(positive(entry.id) && !ids.has(entry.id))
    ids.add(entry.id)
    requireProof(entry.run_id === run.id && entry.run_attempt === run.run_attempt)
    requireProof(entry.head_sha === sha && entry.head_branch === run.head_branch && entry.workflow_name === run.name)
  }
  const deploy = jobs.jobs.filter((job) => job.name === 'deploy')
  requireProof(deploy.length === 1)
  const [job] = deploy
  requireProof(succeeded(job) && Array.isArray(job.steps))
  let previous = 0
  for (const step of job.steps) {
    requireProof(positive(step.number) && step.number > previous)
    if (step.name === '部署前提不满足') requireProof(step.conclusion === 'skipped')
    previous = step.number
  }
  previous = 0
  for (const name of ['准备 SSH（核对服务器指纹）', '同步代码到服务器', '装依赖、迁移数据库、构建、重启、健康检查']) {
    const steps = job.steps.filter((step) => step.name === name)
    requireProof(steps.length === 1 && succeeded(steps[0]) && steps[0].number > previous)
    previous = steps[0].number
  }
  requireProof(receipt.run_id === run.id && receipt.run_attempt === run.run_attempt && receipt.job_id === job.id)
  const first = verifyServerReceipt(receipt.text, sha).split('\n')[0]
  const latest = files.at(-1).name
  requireProof(first.endsWith('，最新 ' + latest))
  const count = /本次应用 (\d+) 个迁移/.exec(first)
  requireProof(!count || Number(count[1]) <= files.length)
  return { ok: true, sha, count: files.length, latest, runId: run.id, runAttempt: run.run_attempt, jobId: job.id }
}

try {
  const { sha, evidence, history } = options(process.argv.slice(2))
  const run = readJson(evidence)
  const applied = readJson(history)
  const files = targetMigrations(sha)
  checkHistory(applied, files)
  console.log(JSON.stringify(checkDeployment(sha, run, files)))
} catch {
  // 失败不回显材料、目录、部署日志或 Git 原始错误。
  console.log('{"ok":false}')
  process.exitCode = 1
}
