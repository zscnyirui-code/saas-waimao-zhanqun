// 会话注入的文件级动态（ENG-12）：未提交改动（文件、状态、最后修改时间）、任务锁持有者、最近提交（谁改了哪些文件）。
// Claude、Gemini、Codex 共用这一个工作区和一个 main 分支：动手改文件前先看有没有别的 Agent 正在改同一处。
// 只读、不抛异常：不是 git 仓库、git 不可用或任何异常时返回空串。每条用户消息都会运行，所以 git 调用共用一个总时间预算。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { bootId, sameBoot } from './util.mjs'

const MAX_CHARS = 800
const MAX_FILES = 8
const MAX_COMMITS = 5
const LINE_MAX = { changed: 380, locks: 160 }
const MAX_PATH = 120
const MAX_COMMIT_PATH = 60
// 钩子整体超时只有 3 秒（.claude/settings.json），git 三次调用合计不超过这个预算，用完就跳过剩下的
const GIT_BUDGET_MS = 1400
// 与 tools/eng/lib/tasks.mjs 的 DEFAULT_TTL 一致
const DEFAULT_TTL_SEC = 1800
// .eng/ 由工程 CLI 维护，这几份视图由 eng render 生成：每回合都会变，列出来只是噪声
const NOISE = /^(\.eng\/|TASKS\.md$|PROGRESS\.md$|BLOCKERS\.md$|HANDOVER\.md$|docs\/TRACEABILITY\.md$)/
const CONFLICT = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
const hhmm = (ms) => `${new Date(ms).toISOString().slice(11, 16)}Z`
// 换行、回车等控制字符一律换成 ?：文件名、Agent 名、署名都不能在注入里伪造出新的一行。
// 行分隔符 U+2028、U+2029 用 fromCharCode 构造：写成转义会在某些编辑链路里被换成真字符，正则字面量就断了
const CONTROL_CHARS = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f${String.fromCharCode(0x2028, 0x2029)}]`, 'g')
const clean = (s) => String(s).replace(CONTROL_CHARS, '?')
const shorten = (s, max) => (s.length > max ? `…${s.slice(-(max - 1))}` : s)

function makeGit(deadline) {
  // --no-optional-locks：git status 不顺手刷新并写回索引，免得和别的 Agent 同时进行的 git 操作抢 index.lock；
  // git 经 PATH 查找，找不到或一运行就报错（例如缺命令行工具）时返回 null
  return (cwd, args) => {
    const left = deadline - Date.now()
    if (left < 50) return null
    const r = spawnSync('git', ['--no-optional-locks', '-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      timeout: left,
      maxBuffer: 16 << 20,
    })
    return r.error || r.status !== 0 ? null : r.stdout
  }
}

function uncommitted(git, top) {
  const out = git(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (out === null) return []
  const parts = out.split('\0')
  const items = []
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]
    if (rec.length < 4) continue
    const x = rec[0]
    const y = rec[1]
    const file = rec.slice(3)
    // -z 格式里改名、复制后面跟着原路径；两列都可能是 R/C（git add -N 之后的改名显示为「 R」）
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++
    if (NOISE.test(file)) continue
    const conflict = CONFLICT.has(`${x}${y}`)
    const deleted = !conflict && (x === 'D' || y === 'D')
    const added = (x === '?' && y === '?') || x === 'A'
    let mtime = null
    if (!deleted) {
      try {
        mtime = fs.statSync(path.join(top, file)).mtimeMs
      } catch {
        mtime = null
      }
    }
    items.push({ file, mark: conflict ? '冲突' : deleted ? '删' : added ? '新' : '改', mtime })
  }
  items.sort((a, b) => (b.mtime ?? -1) - (a.mtime ?? -1) || a.file.localeCompare(b.file))
  return items
}

function changedLine(items) {
  const fmt = (it) => {
    const f = shorten(clean(it.file), MAX_PATH)
    return it.mtime === null ? `${f}（${it.mark}）` : `${f}（${it.mark} ${hhmm(it.mtime)}）`
  }
  const build = (k) => `未提交改动：${items.slice(0, k).map(fmt).join('、')}${items.length > k ? ` 等 ${items.length - k} 个` : ''}`
  let k = Math.min(items.length, MAX_FILES)
  let line = build(k)
  while (line.length > LINE_MAX.changed && k > 1) {
    k--
    line = build(k)
  }
  return line.length > LINE_MAX.changed ? `${line.slice(0, LINE_MAX.changed - 1)}…` : line
}

function taskLocks(top, now) {
  const dir = path.join(top, '.eng', 'locks')
  let names = []
  try {
    names = fs.readdirSync(dir).filter((n) => /^task-.+\.lock$/.test(n))
  } catch {
    return []
  }
  const out = []
  for (const n of names) {
    try {
      const l = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'))
      if (!l || typeof l.task !== 'string' || typeof l.agent !== 'string') continue
      // 与工程 CLI 的 lockIsLive（tools/eng/lib/tasks.mjs）同一口径，只是“当前时间”用传进来的 now
      const hb = Date.parse(l.heartbeat_at)
      const age = (now - hb) / 1000
      const live = Number.isFinite(age) && age <= (l.ttl_sec ?? DEFAULT_TTL_SEC) && sameBoot(l.boot, bootId())
      out.push({
        task: l.task,
        text: `${clean(l.task)} ←${clean(l.agent)}（心跳 ${Number.isFinite(hb) ? hhmm(hb) : '未知'}，${live ? '有效' : '已过期'}）`,
      })
    } catch {
      // 损坏的锁文件跳过
    }
  }
  return out.sort((a, b) => a.task.localeCompare(b.task)).map((x) => x.text)
}

function locksLine(locks) {
  const build = (k) => `任务锁：${locks.slice(0, k).join('；')}${locks.length > k ? ` 等 ${locks.length - k} 个` : ''}`
  let k = locks.length
  let line = build(k)
  while (line.length > LINE_MAX.locks && k > 1) {
    k--
    line = build(k)
  }
  return line.length > LINE_MAX.locks ? `${line.slice(0, LINE_MAX.locks - 1)}…` : line
}

function recentCommits(git, top) {
  const RS = '\x1e'
  const US = '\x1f'
  // unfold：折行的尾注展开成一行，续行不会被当成文件名
  const fmt = `--format=${RS}%h${US}%ct${US}%p${US}%(trailers:key=Eng-Actor,valueonly,unfold,separator=%x2C)`
  // -z：文件名原样输出（不带 -z 时，即使 core.quotepath=false，含控制字符的路径也会被加引号转义）。
  // 每条提交的格式是「\x1e头部\0\n文件1\0文件2\0…」
  const out = git(top, ['log', `-${MAX_COMMITS}`, '-z', '--name-only', fmt])
  if (out === null) return []
  const items = []
  for (const block of out.split(RS).slice(1)) {
    const nul = block.indexOf('\0')
    const head = nul >= 0 ? block.slice(0, nul) : block
    const rest = nul >= 0 ? block.slice(nul + 1).replace(/^\n/, '').split('\0') : []
    const [hash, ct, parents, actorRaw] = head.split(US)
    const actor = clean(String(actorRaw ?? '').split(',')[0].trim()) || '未署名'
    const t = hhmm(Number(ct) * 1000)
    const who = `${clean(hash)} ${t} ${actor}`
    if (String(parents ?? '').trim().split(/\s+/).filter(Boolean).length > 1) {
      items.push(`${who}：合并提交`)
      continue
    }
    const files = rest.filter((f) => f && !NOISE.test(f))
    const shown = files.slice(0, 3).map((f) => shorten(clean(f), MAX_COMMIT_PATH))
    items.push(files.length ? `${who}：${files.length} 个文件（${shown.join('、')}${files.length > 3 ? ' 等' : ''}）` : `${who}：只改了工程状态`)
  }
  return items
}

export function fileActivitySummary(root, { now = Date.now() } = {}) {
  try {
    const git = makeGit(Date.now() + GIT_BUDGET_MS)
    const top = git(root, ['rev-parse', '--show-toplevel'])?.trim()
    if (!top) return ''
    const lines = []
    const changed = uncommitted(git, top)
    if (changed.length) lines.push(changedLine(changed))
    const locks = taskLocks(top, now)
    if (locks.length) lines.push(locksLine(locks))
    const commits = recentCommits(git, top)
    // 超长时整条去掉最旧的提交，让留下的每一项都完整；还超才截断
    const render = (cs) => [...lines, ...(cs.length ? [`最近提交：${cs.join('；')}`] : [])].join('\n')
    let out = render(commits)
    while (out.length > MAX_CHARS && commits.length > 1) {
      commits.pop()
      out = render(commits)
    }
    return out.length > MAX_CHARS ? `${out.slice(0, MAX_CHARS - 1)}…` : out
  } catch {
    return ''
  }
}
