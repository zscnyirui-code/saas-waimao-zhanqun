// 跨分支的任务领取锁（eng-claims）。规格：docs/engineering/ENG-STATE-SPEC.md §5.1
//
// 问题：任务状态记在各自工作分支的 .eng/ 里，别的分支合进 main 之前，各个 Agent 互相看不到对方领了什么。
// 做法：远端仓库里单独一个 eng-claims 分支，只放一个 claims.json，记“任务 → 哪个分支、哪个 Agent 领了、心跳到几时”。
// 领取 = 在最新的 eng-claims 上做一个新提交并普通推送（不 force）。Git 的推送要求快进，两个 Agent 同时推，
// 只有一个能成功；失败的一方重新拉取，看到任务已被领走就换别的。整个过程用底层命令完成，不碰工作区和当前分支。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { activeRef as gitV2ActiveRef } from './claims-git-v2.mjs'
import { actorId, nowIso, nowMs, sessionId } from './util.mjs'

// 联网的 git 命令：英文输出（错误判定靠文本）、不弹凭据提示、限时，避免卡死钩子与会话
const NET_ENV = { LC_ALL: 'C', LANG: 'C', LANGUAGE: '', GIT_TERMINAL_PROMPT: '0' }
const NET_TIMEOUT_MS = Number(process.env.ENG_CLAIMS_TIMEOUT_MS) || 30_000
function git(root, args, o = {}) {
  const r = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...NET_ENV, ...o.env },
    input: o.input,
    timeout: NET_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  })
  const timedOut = r.error?.code === 'ETIMEDOUT'
  return { status: r.status ?? 1, stdout: r.stdout || '', stderr: timedOut ? `git ${args[0]} 超过 ${NET_TIMEOUT_MS / 1000} 秒没有完成` : (r.stderr || '').trim(), error: r.error }
}

export const CLAIMS_BRANCH = 'eng-claims'
export const CLAIMS_FILE = 'claims.json'
export const LOCAL_REF = 'refs/eng/claims'
/** 领取记录默认 6 小时没有心跳就算放弃 */
export const DEFAULT_CLAIM_TTL_SEC = 6 * 3600
/** 自动续期的节流：心跳比这个新就不推送 */
export const RENEW_AFTER_SEC = 30 * 60
const MAX_ATTEMPTS = 6

const README = `# eng-claims

这个分支只由 \`node tools/eng/cli.mjs\` 自动写入，记录各工作分支领取了哪些任务（跨分支的领取锁）。
不要手工改、不要合并进 main、不要 force push。规则见 docs/engineering/ENG-STATE-SPEC.md §5.1。
`

/** 是否启用：有远端（默认 origin，可用 ENG_CLAIMS_REMOTE 指定）且没有 ENG_CLAIMS=off */
export function claimsConfig(ctx) {
  const remote = process.env.ENG_CLAIMS_REMOTE || 'origin'
  if (['off', '0', 'false', 'no'].includes(String(process.env.ENG_CLAIMS || '').toLowerCase())) return { enabled: false, remote, reason: 'ENG_CLAIMS=off' }
  const r = git(ctx.root, ['remote', 'get-url', remote])
  if (r.status !== 0) return { enabled: false, remote, reason: `没有远端 ${remote}` }
  return { enabled: true, remote, url: r.stdout.trim(), branch: process.env.ENG_CLAIMS_BRANCH || CLAIMS_BRANCH }
}

/** 当前工作分支名；游离 HEAD 时为 null */
export function currentBranch(ctx) {
  const r = git(ctx.root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  return r.status === 0 ? r.stdout.trim() || null : null
}

const ttlOf = (c) => (c.ttl_sec !== null && c.ttl_sec !== '' && Number.isFinite(Number(c.ttl_sec)) ? Number(c.ttl_sec) : DEFAULT_CLAIM_TTL_SEC)
export const isExpired = (c, now = nowMs()) => !c || !(Date.parse(c.heartbeat_at) + ttlOf(c) * 1000 >= now)
export const expiresAt = (c) => new Date(Date.parse(c.heartbeat_at) + ttlOf(c) * 1000).toISOString()
/**
 * “自己的”领取只按工作分支判定：不同会话常复用同一个 Agent 名（claude、gemini），按 Agent 判定会让别的分支
 * 悄悄改写、撤掉原持有者的领取。只有游离 HEAD（没有分支）时才退而按 Agent 判定，且只认同样没有分支的记录。
 */
export const isMine = (c, { branch, agent }) => !!c && (branch ? c.branch === branch : !!agent && !c.branch && c.agent === agent)

const emptyDoc = () => ({ version: 1, claims: {} })

/** 合法的领取记录：对象，且有字符串的 task 与 heartbeat_at。别的值（null、数字、字符串、缺字段）一律跳过 */
export const isRecord = (c) => !!c && typeof c === 'object' && !Array.isArray(c) && typeof c.task === 'string' && typeof c.heartbeat_at === 'string'
/** 只认对象自己的属性，避免 constructor、toString 等内置属性被当成领取记录 */
const own = (claims, id) => (Object.hasOwn(claims, id) ? claims[id] : undefined)

/** 解析失败或结构不对返回 null（调用方区分“损坏”与“分支不存在”） */
function parseDoc(text) {
  try {
    const d = JSON.parse(text)
    if (d && typeof d === 'object' && !Array.isArray(d) && d.claims && typeof d.claims === 'object' && !Array.isArray(d.claims)) return { version: 1, claims: d.claims }
  } catch {}
  return null
}

/** 读本地缓存的 eng-claims（上次拉取的结果），不联网 */
export function readCached(ctx) {
  const head = git(ctx.root, ['rev-parse', '--verify', '-q', `${LOCAL_REF}^{commit}`])
  if (head.status !== 0) return { head: null, doc: emptyDoc() }
  const sha = head.stdout.trim()
  const blob = git(ctx.root, ['show', `${sha}:${CLAIMS_FILE}`])
  const doc = blob.status === 0 ? parseDoc(blob.stdout) : null
  // 损坏的文档：读路径按无占用处理，写路径（update）见 corrupt 就拒绝
  return doc ? { head: sha, doc } : { head: sha, doc: emptyDoc(), corrupt: true }
}

/** 拉取远端 eng-claims 到本地私有引用。分支不存在时 head 为 null（第一次领取会创建它） */
export function fetchClaims(ctx, cfg) {
  const r = git(ctx.root, ['fetch', '--no-tags', '--quiet', cfg.remote, `+refs/heads/${cfg.branch}:${LOCAL_REF}`])
  if (r.status !== 0) {
    if (/couldn't find remote ref|could not find remote ref/i.test(r.stderr)) {
      git(ctx.root, ['update-ref', '-d', LOCAL_REF])
      return { ok: true, head: null, doc: emptyDoc() }
    }
    return { ok: false, error: r.stderr || r.error?.message || `git fetch 退出码 ${r.status}` }
  }
  return { ok: true, ...readCached(ctx) }
}

const IDENT = {
  GIT_AUTHOR_NAME: 'eng-claims',
  GIT_AUTHOR_EMAIL: 'eng-claims@localhost',
  GIT_COMMITTER_NAME: 'eng-claims',
  GIT_COMMITTER_EMAIL: 'eng-claims@localhost',
}

function writeCommit(ctx, parent, doc, message) {
  const blob = (content) => {
    const r = git(ctx.root, ['hash-object', '-w', '--stdin'], { input: content })
    if (r.status !== 0) throw new Error(`hash-object 失败：${r.stderr}`)
    return r.stdout.trim()
  }
  const tree = git(ctx.root, ['mktree'], {
    input: `100644 blob ${blob(README)}\tREADME.md\n100644 blob ${blob(`${JSON.stringify(doc, null, 2)}\n`)}\t${CLAIMS_FILE}\n`,
  })
  if (tree.status !== 0) throw new Error(`mktree 失败：${tree.stderr}`)
  const c = git(ctx.root, ['commit-tree', tree.stdout.trim(), ...(parent ? ['-p', parent] : []), '-m', message], { env: IDENT })
  if (c.status !== 0) throw new Error(`commit-tree 失败：${c.stderr}`)
  return c.stdout.trim()
}

/**
 * 乐观并发：拉取 → change(doc) → 提交 → 普通推送。推送被拒（远端已前进）就重来。
 * change 返回 { doc, result } 写入；返回 { result, skip: true } 不写（例如任务已被别人领走）。
 */
function update(ctx, cfg, message, change) {
  const mode = git(ctx.root, ['ls-remote', '--exit-code', '--refs', cfg.remote, gitV2ActiveRef])
  if (mode.status === 0) return { ok: false, code: 'claims_cutover_required', error: 'Git 新写端已启用；旧台账禁止更新' }
  if (mode.status !== 2) return { ok: false, code: 'claims_unreachable', error: '无法核对仓库领取模式，旧台账未写入' }
  let lastErr = null
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const f = fetchClaims(ctx, cfg)
    if (!f.ok) return { ok: false, code: 'claims_unreachable', error: f.error }
    if (f.corrupt) return { ok: false, code: 'claims_corrupt', error: `${cfg.branch} 上的 ${CLAIMS_FILE} 损坏，拒绝写入，请人工修复` }
    const out = change(structuredClone(f.doc))
    if (out.skip) return { ok: true, written: false, ...out.result }
    let commit
    try {
      commit = writeCommit(ctx, f.head, out.doc, message)
    } catch (e) {
      return { ok: false, code: 'claims_write_failed', error: e.message }
    }
    const p = git(ctx.root, ['push', '--quiet', '--no-verify', cfg.remote, `${commit}:refs/heads/${cfg.branch}`])
    if (p.status === 0) {
      git(ctx.root, ['update-ref', LOCAL_REF, commit])
      return { ok: true, written: true, attempts: attempt, ...out.result }
    }
    lastErr = p.stderr || p.error?.message || `git push 退出码 ${p.status}`
    // 被拒是别人抢先写了：重新拉取再判断；别的失败（网络、权限）直接报
    // 远端钩子、受保护分支、规则集拒绝（“remote rejected”）属于权限问题，不是争用，不重试
    // 远端同时更新同一引用时报 cannot lock ref / failed to update ref / reference already exists，那仍是争用
    const raced = /non-fast-forward|fetch first|stale info|cannot lock ref|failed to update ref|reference already exists|but expected/i.test(lastErr)
    const contended = raced || (/\[rejected\]/.test(lastErr) && !/declined|protected branch|permission|denied/i.test(lastErr))
    if (!contended) return { ok: false, code: 'claims_unreachable', error: lastErr }
  }
  return { ok: false, code: 'claims_contended', error: `连续 ${MAX_ATTEMPTS} 次推送被拒：${lastErr}` }
}

/** 领取：任务已被别的分支领取且没过期时返回 { ok:false, code:'claimed_elsewhere', holder } */
export function acquire(ctx, cfg, task, { agent, branch, ttl = DEFAULT_CLAIM_TTL_SEC, actor }) {
  const now = nowIso()
  return update(ctx, cfg, `claim ${task} by ${agent} (${branch ?? '游离'})`, (doc) => {
    const cur = own(doc.claims, task)
    if (cur && !isExpired(cur) && !isMine(cur, { branch, agent })) return { skip: true, result: { taken: true, holder: cur } }
    const renewed = !!cur && !isExpired(cur) && isMine(cur, { branch, agent })
    doc.claims[task] = {
      task,
      agent,
      branch,
      session: sessionId(),
      actor: actor ?? actorId(),
      claimed_at: renewed ? cur.claimed_at : now,
      heartbeat_at: now,
      ttl_sec: ttl,
      ...(cur && !renewed ? { prev: { agent: cur.agent, branch: cur.branch, heartbeat_at: cur.heartbeat_at } } : {}),
    }
    return { doc, result: { claim: doc.claims[task], renewed, took_over: cur && !renewed ? cur : null } }
  })
}

/** 续期：本分支（或本 Agent）名下全部未过期的领取，心跳记为现在 */
export function renew(ctx, cfg, { branch, agent }) {
  const now = nowIso()
  return update(ctx, cfg, `renew ${branch ?? agent}`, (doc) => {
    const ids = Object.values(doc.claims)
      .filter((c) => isRecord(c) && isMine(c, { branch, agent }) && !isExpired(c))
      .map((c) => c.task)
    if (!ids.length) return { skip: true, result: { renewed: [] } }
    for (const id of ids) doc.claims[id] = { ...doc.claims[id], heartbeat_at: now }
    return { doc, result: { renewed: ids } }
  })
}

/** 释放：只删自己的领取；别人的或已不存在时不写 */
export function release(ctx, cfg, task, { branch, agent }) {
  return update(ctx, cfg, `release ${task} by ${agent ?? branch}`, (doc) => {
    const cur = own(doc.claims, task)
    if (!cur) return { skip: true, result: { released: false } }
    if (!isMine(cur, { branch, agent }) && !isExpired(cur)) return { skip: true, result: { released: false, holder: cur } }
    delete doc.claims[task]
    // 顺手清掉过期超过一天的旧记录，文件不无限增长
    for (const [id, c] of Object.entries(doc.claims))
      if (isRecord(c) && Date.parse(c.heartbeat_at) + ttlOf(c) * 1000 + 86400_000 < nowMs()) delete doc.claims[id]
    return { doc, result: { released: true } }
  })
}

/** 自动续期的便宜路径：只看本地缓存，本分支名下有领取且心跳超过 30 分钟才联网 */
export function renewIfDue(ctx, cfg) {
  const branch = currentBranch(ctx)
  if (!branch) return { skipped: 'no_branch' }
  const { doc } = readCached(ctx)
  const mine = Object.values(doc.claims).filter((c) => isRecord(c) && c.branch === branch && !isExpired(c))
  if (!mine.length) return { skipped: 'none' }
  if (mine.every((c) => nowMs() - Date.parse(c.heartbeat_at) < RENEW_AFTER_SEC * 1000)) return { skipped: 'fresh' }
  return renew(ctx, cfg, { branch })
}

// ---------- 已开 PR ----------

/** 从远端 URL 取 owner/repo；ENG_GITHUB_REPO 可覆盖 */
export function repoSlug(cfg) {
  if (process.env.ENG_GITHUB_REPO) return process.env.ENG_GITHUB_REPO
  const m = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(cfg.url || '') || /\/git\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(cfg.url || '')
  return m ? `${m[1]}/${m[2]}` : null
}

/**
 * 仓库里开着的 PR：[{number,title,head}]。依次尝试 ENG_OPEN_PRS_FILE（离线与测试用的 JSON）、gh api、
 * 带 GH_TOKEN / GITHUB_TOKEN 的 REST 请求。都不行时 ok:false，调用方只提示、不拦。
 */
export async function openPrs(cfg) {
  const norm = (list) => list.map((p) => ({ number: p.number, title: String(p.title ?? ''), head: p.head?.ref ?? p.head ?? null, draft: !!p.draft }))
  if (process.env.ENG_OPEN_PRS_FILE) {
    try {
      return { ok: true, prs: norm(JSON.parse(fs.readFileSync(process.env.ENG_OPEN_PRS_FILE, 'utf8'))) }
    } catch (e) {
      return { ok: false, error: `读 ENG_OPEN_PRS_FILE 失败：${e.message}` }
    }
  }
  const slug = repoSlug(cfg)
  if (!slug) return { ok: false, error: `认不出远端 ${cfg.remote} 对应的 GitHub 仓库（可设 ENG_GITHUB_REPO=owner/repo）` }
  const all = []
  let ghErr = null
  for (let page = 1; page <= 5; page++) {
    const r = spawnSync('gh', ['api', `repos/${slug}/pulls?state=open&per_page=100&page=${page}`], { encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024 * 1024 })
    if (r.status !== 0) {
      ghErr = (r.stderr || r.error?.message || `gh 退出码 ${r.status}`).trim()
      break
    }
    let list
    try {
      list = JSON.parse(r.stdout || '[]')
    } catch {
      list = null
    }
    if (!Array.isArray(list)) {
      ghErr = 'gh api 的输出不是 JSON 数组'
      break
    }
    all.push(...list)
    if (list.length < 100) return { ok: true, prs: norm(all) }
  }
  if (!ghErr) return { ok: true, prs: norm(all) }
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (!token) return { ok: false, error: ghErr }
  try {
    const res = await fetch(`https://api.github.com/repos/${slug}/pulls?state=open&per_page=100`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) return { ok: false, error: `GitHub API ${res.status}` }
    return { ok: true, prs: norm(await res.json()) }
  } catch (e) {
    return { ok: false, error: e.message }
  }
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** PR 标题里是否写了这个任务编号（前后不能紧挨字母、数字或连字符：XR-FIX-A 不算 FIX-A） */
export const titleMentions = (title, id) => new RegExp(`(^|[^A-Za-z0-9-])${escRe(id)}($|[^A-Za-z0-9-])`).test(title)

/**
 * 哪些任务已被别处占着：eng-claims 上未过期、不属于本分支的领取，以及标题里带任务编号、不是本分支的已开 PR。
 * 返回 { taken: Map<id, {via, ...}>, info }；联网失败只记进 info.warnings，不拦。
 */
export async function takenElsewhere(ctx, cfg, ids, { agent } = {}) {
  const branch = currentBranch(ctx)
  const taken = new Map()
  const info = { branch, claims_checked: false, prs_checked: false, warnings: [] }
  const f = fetchClaims(ctx, cfg)
  if (f.ok) {
    info.claims_checked = true
    if (f.corrupt) info.warnings.push(`${cfg.branch} 上的 ${CLAIMS_FILE} 损坏，已按无占用处理，请人工修复`)
    for (const c of Object.values(f.doc.claims)) {
      if (isRecord(c) && ids.includes(c.task) && !isExpired(c) && !isMine(c, { branch, agent }))
        taken.set(c.task, { via: 'claim', agent: c.agent, branch: c.branch, expires_at: expiresAt(c) })
    }
  } else info.warnings.push(`没能读取 ${cfg.branch}：${f.error}`)
  const p = await openPrs(cfg)
  if (p.ok) {
    info.prs_checked = true
    for (const pr of p.prs) {
      if (branch && pr.head === branch) continue
      for (const id of ids) if (!taken.has(id) && titleMentions(pr.title, id)) taken.set(id, { via: 'pr', pr: pr.number, branch: pr.head, title: pr.title })
    }
  } else info.warnings.push(`没能查询已开 PR：${p.error}`)
  return { taken, info }
}
