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

/**
 * 未提交改动的全部条目 [{x, y, path}]：x 是索引相对 HEAD 的状态，y 是工作区相对索引的状态（porcelain v1 的两个字符，
 * 未跟踪为 '??'）。不截断、不配对改名（改名的两端各算一条），含未跟踪且未被忽略的文件；同一路径可能出现两条
 * （例如 git rm --cached 之后的 'D ' 与 '??'）。env 可带 GIT_INDEX_FILE，按那个索引比较。
 * 检查点用它找出要从 Git 写入里排除的密钥类路径；拿不到结果时抛错（宁可不写 Git，也不能不加过滤地 add -A）。
 */
export function statusEntries(root, { env } = {}) {
  const r = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], { env })
  if (r.status !== 0) throw new Error(`git status 失败：${r.stderr || r.error?.message || `退出码 ${r.status}`}`)
  const out = []
  for (const entry of r.stdout.split('\0')) if (entry.length > 3) out.push({ x: entry[0], y: entry[1], path: entry.slice(3) })
  return out
}

/** statusEntries 涉及的路径（去重） */
export function statusPaths(root, { env } = {}) {
  return [...new Set(statusEntries(root, { env }).map((e) => e.path))]
}

/**
 * 索引里与 HEAD 不同的路径（没有 HEAD 时是索引里的全部路径）。env 可带 GIT_INDEX_FILE 指向临时索引。
 * deletions:false 时不列删除（--diff-filter=d），只列新增、修改、类型变化这些会往 Git 里写内容的条目。
 */
export function stagedPaths(root, { env, deletions = true } = {}) {
  const r = git(root, ['diff', '--cached', '--name-only', '-z', '--no-renames', ...(deletions ? [] : ['--diff-filter=d'])], { env })
  if (r.status !== 0) throw new Error(`git diff --cached 失败：${r.stderr || r.error?.message || `退出码 ${r.status}`}`)
  return r.stdout.split('\0').filter(Boolean)
}

/** 索引里是否有未解决的冲突条目（stage 1–3） */
export function hasUnmerged(root) {
  const r = git(root, ['ls-files', '--unmerged', '-z'])
  return r.status === 0 && r.stdout.length > 0
}

const realOr = (p) => {
  try { return fs.realpathSync(p) } catch { return path.resolve(p) }
}

/**
 * dir 所在的 Git 工作树：{top, gitDir, commonDir, linked}，路径都解析过符号链接。
 * linked=true 表示 linked worktree（git-dir 与 git-common-dir 不同）。不在任何工作树里时返回 null。
 */
export function worktreeOf(dir) {
  const r = git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'])
  if (r.status !== 0) return null
  const [top, gitDir, commonDir] = r.stdout.split('\n').map((s) => s.trim())
  if (!top || !gitDir || !commonDir) return null
  const wt = { top: realOr(top), gitDir: realOr(gitDir), commonDir: realOr(commonDir) }
  return { ...wt, linked: wt.gitDir !== wt.commonDir }
}

/** 引用里已经用过的最大编号：在 patterns 指定的命名空间里找名字以 <prefix>-<数字> 结尾的引用 */
export function maxRefNumber(root, patterns, prefix) {
  const r = git(root, ['for-each-ref', '--format=%(refname)', ...patterns])
  if (r.status !== 0) return 0
  const re = new RegExp(`/${prefix}-(\\d+)$`)
  let max = 0
  for (const line of r.stdout.split('\n')) {
    const m = re.exec(line.trim())
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max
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
