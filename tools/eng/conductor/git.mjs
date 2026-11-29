// Git 工具（规格第 10 节）：每任务工作区与跨机器租约。
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const GIT_IDENT = {
  GIT_AUTHOR_NAME: 'conductor',
  GIT_AUTHOR_EMAIL: 'conductor@localhost',
  GIT_COMMITTER_NAME: 'conductor',
  GIT_COMMITTER_EMAIL: 'conductor@localhost',
}

function git(cwd, args, { input, env } = {}) {
  return execFileSync('git', args, {
    cwd,
    input,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(env ?? {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
  }).trim()
}

function gitTry(cwd, args, opts) {
  const r = spawnSync('git', args, {
    cwd,
    input: opts?.input,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts?.env ?? {}) },
    encoding: 'utf8',
  })
  return { ok: r.status === 0, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim() }
}

// ---------------------------------------------------------------- 工作区

export function ensureWorktree({ root, task, actor, base = 'HEAD', dir } = {}) {
  const branch = `agent/${actor}/${task}`
  const wtPath = path.join(dir ?? `${root}-wt`, task)
  const branchExists = gitTry(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok
  if (fs.existsSync(wtPath)) {
    const head = gitTry(wtPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (head.ok && head.stdout === branch) return { path: wtPath, branch, reused: true }
    throw new Error(`工作区目录已存在但不是分支 ${branch}：${wtPath}`)
  }
  fs.mkdirSync(path.dirname(wtPath), { recursive: true })
  if (branchExists) git(root, ['worktree', 'add', wtPath, branch])
  else git(root, ['worktree', 'add', '-b', branch, wtPath, base])
  // 新克隆没有不入库的运行目录，部分工程测试依赖它
  fs.mkdirSync(path.join(wtPath, '.eng', 'runtime'), { recursive: true })
  return { path: wtPath, branch, reused: branchExists }
}

export function removeWorktree({ root, path: wtPath } = {}) {
  gitTry(root, ['worktree', 'remove', '--force', wtPath])
  gitTry(root, ['worktree', 'prune'])
}

// ---------------------------------------------------------------- 租约

const leaseRef = (task) => `refs/eng/leases/${task}`
const cacheRef = (task) => `refs/eng/lease-cache/${task}`

function emptyTree(repoDir) {
  return git(repoDir, ['mktree'], { input: '' })
}

function makeLeaseCommit(repoDir, payload) {
  return git(repoDir, ['commit-tree', emptyTree(repoDir), '-m', JSON.stringify(payload)], { env: GIT_IDENT })
}

function remoteSha(repoDir, remote, task) {
  const r = gitTry(repoDir, ['ls-remote', remote, leaseRef(task)])
  if (!r.ok || !r.stdout) return null
  const line = r.stdout.split('\n').find((l) => l.endsWith(`\t${leaseRef(task)}`))
  return line ? line.split('\t')[0] : null
}

export function readLease({ repoDir, remote, task } = {}) {
  const sha = remoteSha(repoDir, remote, task)
  if (!sha) return null
  const f = gitTry(repoDir, ['fetch', '--no-tags', '--no-write-fetch-head', remote, `+${leaseRef(task)}:${cacheRef(task)}`])
  if (!f.ok) return null
  const body = gitTry(repoDir, ['cat-file', '-p', sha])
  if (!body.ok) return null
  const idx = body.stdout.indexOf('\n\n')
  const msg = idx >= 0 ? body.stdout.slice(idx + 2).trim() : ''
  try {
    const data = JSON.parse(msg)
    // 第 14 节的扩展字段（state、role、family、branch、result 等）原样带回
    return { ...data, sha, task: data.task, holder: data.holder, renewedAt: data.renewedAt, ttlMs: data.ttlMs }
  } catch {
    return { sha, task, holder: null, renewedAt: 0, ttlMs: 0 }
  }
}

function pushLease(repoDir, remote, task, newSha, expectSha) {
  const lease = `--force-with-lease=${leaseRef(task)}:${expectSha ?? ''}`
  const src = newSha ? `${newSha}:${leaseRef(task)}` : `:${leaseRef(task)}`
  return gitTry(repoDir, ['push', '--porcelain', lease, remote, src]).ok
}

export function acquireLease({ repoDir, remote, task, holder, nowMs, ttlMs, extra } = {}) {
  const cur = readLease({ repoDir, remote, task })
  if (cur && !(cur.renewedAt + cur.ttlMs < nowMs)) return { ok: false, holder: cur.holder }
  const sha = makeLeaseCommit(repoDir, { ...(extra ?? {}), task, holder, renewedAt: nowMs, ttlMs })
  if (pushLease(repoDir, remote, task, sha, cur ? cur.sha : null)) return { ok: true, sha }
  const now = readLease({ repoDir, remote, task })
  return { ok: false, holder: now?.holder ?? null }
}

export function renewLease({ repoDir, remote, task, holder, nowMs, ttlMs, extra } = {}) {
  const cur = readLease({ repoDir, remote, task })
  if (!cur || cur.holder !== holder) return { ok: false }
  const { sha: _old, ...prev } = cur
  const sha = makeLeaseCommit(repoDir, { ...prev, ...(extra ?? {}), task, holder, renewedAt: nowMs, ttlMs })
  return { ok: pushLease(repoDir, remote, task, sha, cur.sha) }
}

export function releaseLease({ repoDir, remote, task, holder } = {}) {
  const cur = readLease({ repoDir, remote, task })
  if (!cur || cur.holder !== holder) return { ok: false }
  return { ok: pushLease(repoDir, remote, task, null, cur.sha) }
}

// ---------------------------------------------------------------- 第 14 节：多工位

/** 列出远端全部租约（总控用） */
export function listLeases({ repoDir, remote } = {}) {
  const r = gitTry(repoDir, ['ls-remote', remote, 'refs/eng/leases/*'])
  if (!r.ok || !r.stdout) return []
  const out = []
  for (const line of r.stdout.split('\n')) {
    const ref = line.split('\t')[1]
    if (!ref?.startsWith('refs/eng/leases/')) continue
    const l = readLease({ repoDir, remote, task: ref.slice('refs/eng/leases/'.length) })
    if (l) out.push(l)
  }
  return out
}

/** 总控清理租约：不看持有者，只要求远端仍是读到的那个值（防止误删别人刚续上的） */
export function dropLease({ repoDir, remote, task, expectSha } = {}) {
  return { ok: pushLease(repoDir, remote, task, null, expectSha) }
}

/** 写一个 JSON 引用（看板、工位心跳）：空树提交 + 强推；只有一个写入方，不需要租约 */
export function publishJsonRef({ repoDir, remote, ref, payload } = {}) {
  const sha = makeLeaseCommit(repoDir, payload)
  return { ok: gitTry(repoDir, ['push', '--porcelain', '--force', remote, `${sha}:${ref}`]).ok, sha }
}

export function readJsonRef({ repoDir, remote, ref } = {}) {
  const r = gitTry(repoDir, ['ls-remote', remote, ref])
  const line = r.ok ? r.stdout.split('\n').find((l) => l.endsWith(`\t${ref}`)) : null
  if (!line) return null
  const sha = line.split('\t')[0]
  const local = `refs/eng/cache/${ref.replace(/^refs\//, '')}`
  if (!gitTry(repoDir, ['fetch', '--no-tags', '--no-write-fetch-head', remote, `+${ref}:${local}`]).ok) return null
  const body = gitTry(repoDir, ['cat-file', '-p', sha])
  const idx = body.ok ? body.stdout.indexOf('\n\n') : -1
  try {
    return { sha, ...JSON.parse(body.stdout.slice(idx + 2)) }
  } catch {
    return null
  }
}

export function listJsonRefs({ repoDir, remote, prefix } = {}) {
  const r = gitTry(repoDir, ['ls-remote', remote, `${prefix}*`])
  if (!r.ok || !r.stdout) return []
  return r.stdout
    .split('\n')
    .map((l) => l.split('\t')[1])
    .filter(Boolean)
    .map((ref) => readJsonRef({ repoDir, remote, ref }))
    .filter(Boolean)
}
