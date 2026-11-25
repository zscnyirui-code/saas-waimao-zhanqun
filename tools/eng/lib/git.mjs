// Git 读写的薄封装。一律传参数数组，不拼 shell 字符串。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export function git(root, args, { env, input, maxBuffer = 256 * 1024 * 1024 } = {}) {
  const r = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, input, maxBuffer,
  })
  return { status: r.status ?? 1, stdout: r.stdout || '', stderr: (r.stderr || '').trim(), error: r.error }
}
export const gitOk = (root, args, o) => git(root, args, o).status === 0

export function isRepo(root) {
  const r = git(root, ['rev-parse', '--is-inside-work-tree'])
  return r.status === 0 && r.stdout.trim() === 'true'
}

export function headOf(root) {
  const r = git(root, ['rev-parse', '--verify', '-q', 'HEAD'])
  return r.status === 0 ? r.stdout.trim() : null
}

export function resolveCommit(root, ref) {
  const r = git(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])
  return r.status === 0 ? r.stdout.trim() : null
}

function parsePorcelainZ(out) {
  const items = []
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (!entry) continue
    const status = entry.slice(0, 2)
    const file = entry.slice(3)
    // 改名与复制的条目后面还跟着一个原路径
    if (status[0] === 'R' || status[0] === 'C') i++
    items.push({ status: status.trim() || status, path: file })
  }
  return items
}

export function changedFiles(root) {
  const r = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  return r.status === 0 ? parsePorcelainZ(r.stdout) : []
}

export function worktrees(root) {
  const r = git(root, ['worktree', 'list', '--porcelain'])
  if (r.status !== 0) return []
  const list = []
  let cur = null
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice(9), branch: null, head: null }
      list.push(cur)
    } else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5)
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '')
    else if (cur && line === 'detached') cur.branch = null
  }
  return list
}

export function inProgressOp(root) {
  const r = git(root, ['rev-parse', '--absolute-git-dir'])
  if (r.status !== 0) return null
  const dir = r.stdout.trim()
  const has = (n) => fs.existsSync(path.join(dir, n))
  if (has('MERGE_HEAD')) return 'merge'
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase'
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick'
  if (has('REVERT_HEAD')) return 'revert'
  if (has('BISECT_LOG')) return 'bisect'
  return null
}

export function gitSummary(root, { maxFiles = 500 } = {}) {
  if (!isRepo(root)) return { available: false, head: null, branch: null, dirty: false, changed_count: 0, changed_files: [], worktrees: [], in_progress_op: null }
  const files = changedFiles(root)
  const br = git(root, ['symbolic-ref', '-q', '--short', 'HEAD'])
  return {
    available: true,
    head: headOf(root),
    branch: br.status === 0 ? br.stdout.trim() : null,
    dirty: files.length > 0,
    changed_count: files.length,
    changed_files: files.slice(0, maxFiles),
    worktrees: worktrees(root),
    in_progress_op: inProgressOp(root),
  }
}

/** 仓库没配身份时给一个兜底身份，避免提交因此失败 */
export function identityEnv(root) {
  const name = git(root, ['config', 'user.name']).stdout.trim()
  const email = git(root, ['config', 'user.email']).stdout.trim()
  const env = {}
  if (!name) { env.GIT_AUTHOR_NAME = 'eng'; env.GIT_COMMITTER_NAME = 'eng' }
  if (!email) { env.GIT_AUTHOR_EMAIL = 'eng@localhost'; env.GIT_COMMITTER_EMAIL = 'eng@localhost' }
  return env
}
