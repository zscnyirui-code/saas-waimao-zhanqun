// 各自分支传输（规格第 16 节，v2）：工位状态写在自己分支的提交说明里，看板是目标分支上的 .eng/board.json。
// 全部是纯函数：不读文件、不读时钟、不起进程。

import { FAMILIES } from './defaults.mjs'

export const STATE_PREFIX = 'Conductor-State: '

const MAX_MESSAGE = 65536
const WORKER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const BRANCH_CHARS = /^[A-Za-z0-9._/-]+$/
const SHA40 = /^[0-9a-f]{40}$/
const DEFAULT_PREFIXES = ['claude/', 'worker/']
const STATES = ['claim', 'running', 'done', 'failed', 'quota']
const TIERS = ['strong', 'build', 'light']
const ROLES = ['test', 'implement', 'review']

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function dropControl(s) {
  let out = ''
  for (const ch of s) {
    const c = ch.codePointAt(0)
    if (c < 0x20 || c === 0x7f) continue
    out += ch
  }
  return out
}

/** 工位状态 → 提交说明 */
export function formatSessionState(state) {
  if (!isPlainObject(state)) throw new TypeError('工位状态必须是对象')
  const lease = state.lease
  const summary = lease ? `${state.worker} ${lease.state} ${lease.task}` : `${state.worker} 空闲`
  const short = [...dropControl(String(summary))].slice(0, 100).join('')
  return `conductor: ${short}\n\n${STATE_PREFIX}${JSON.stringify(state)}\n`
}

/** 提交说明 → 工位状态；不合格返回 null */
export function parseSessionState(message) {
  if (typeof message !== 'string' || message.length > MAX_MESSAGE) return null
  const lines = message.split('\n').filter((l) => l.startsWith(STATE_PREFIX))
  if (lines.length !== 1) return null
  let v
  try {
    v = JSON.parse(lines[0].slice(STATE_PREFIX.length).trimEnd())
  } catch {
    return null
  }
  return isPlainObject(v) ? v : null
}

function workerProblem(v) {
  if (typeof v !== 'string' || !WORKER_ID.test(v)) return `工位名不合法：${JSON.stringify(v)}`
  if (v.includes('..')) return `工位名含 ..：${v}`
  if (v.endsWith('.lock')) return `工位名以 .lock 结尾：${v}`
  return null
}

function branchProblem(branch, { target, prefixes = DEFAULT_PREFIXES } = {}) {
  if (typeof branch !== 'string' || !branch) return `分支名不合法：${JSON.stringify(branch)}`
  if (!(prefixes ?? []).some((p) => typeof p === 'string' && p && branch.startsWith(p))) return `分支 ${branch} 不在工位分支前缀下`
  if (target !== undefined && branch === target) return `分支 ${branch} 是目标分支`
  if (!BRANCH_CHARS.test(branch)) return `分支名含不允许的字符：${JSON.stringify(branch)}`
  if (branch.length > 200) return `分支名太长：${branch.length} 个字符`
  if (branch.includes('..') || branch.includes('//')) return `分支名含 .. 或 //：${branch}`
  if (branch.endsWith('/') || branch.endsWith('.lock')) return `分支名以 / 或 .lock 结尾：${branch}`
  return null
}

/** git ls-remote 的输出 → 工位分支列表 */
export function sessionBranches(lsRemoteOut, { prefixes = DEFAULT_PREFIXES, target, max = 50 } = {}) {
  const out = []
  const seen = new Set()
  for (const line of String(lsRemoteOut ?? '').split('\n')) {
    const [sha, ref] = line.trim().split('\t')
    if (!sha || !ref || !SHA40.test(sha) || !ref.startsWith('refs/heads/')) continue
    const branch = ref.slice('refs/heads/'.length)
    if (seen.has(branch) || branchProblem(branch, { target, prefixes })) continue
    seen.add(branch)
    out.push({ branch, sha })
  }
  out.sort((a, b) => (a.branch < b.branch ? -1 : a.branch > b.branch ? 1 : 0))
  return out.slice(0, Math.max(0, max))
}

/** 工位状态能不能信：返回问题列表 */
export function sessionStateProblems(state, { branch, target, prefixes = DEFAULT_PREFIXES, bindings = {}, allow = null } = {}) {
  if (!isPlainObject(state)) return ['状态不是对象']
  const out = []
  const worker = state.worker
  const wp = workerProblem(worker)
  if (wp) out.push(wp)
  const bp = branchProblem(branch, { target, prefixes })
  if (bp) out.push(bp)
  if (isPlainObject(allow)) {
    if (allow[worker] !== branch) out.push(`工位 ${worker} 没有登记在分支 ${branch}`)
  } else {
    const b = isPlainObject(bindings) ? bindings : {}
    if (Object.hasOwn(b, worker) && b[worker] !== branch) out.push(`工位 ${worker} 已绑定在分支 ${b[worker]}`)
    const other = Object.keys(b).find((w) => w !== worker && b[w] === branch)
    if (other !== undefined) out.push(`分支 ${branch} 已归工位 ${other}`)
  }
  const lease = state.lease
  if (lease === undefined || lease === null) return out
  if (!isPlainObject(lease)) {
    out.push('lease 不是对象')
    return out
  }
  const tp = workerProblem(lease.task)
  if (tp) out.push(tp.replace('工位名', '任务编号'))
  if (!STATES.includes(lease.state)) out.push(`未知 state：${JSON.stringify(lease.state)}`)
  if (!FAMILIES.includes(lease.family)) out.push(`未知 family：${JSON.stringify(lease.family)}`)
  if (!TIERS.includes(lease.tier)) out.push(`未知 tier：${JSON.stringify(lease.tier)}`)
  if (!ROLES.includes(lease.role)) out.push(`未知 role：${JSON.stringify(lease.role)}`)
  if (lease.state === 'done' && !(typeof lease.headSha === 'string' && SHA40.test(lease.headSha)))
    out.push(`done 的 headSha 不合法：${JSON.stringify(lease.headSha)}`)
  return out
}

const sortIds = (ids) => [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

/** 总控对一个工位分支当前提交该做什么 */
export function sessionAction({ board, worker, tipSha, state } = {}) {
  const claims = isPlainObject(board?.claims) ? board.claims : {}
  const acks = isPlainObject(board?.acks) ? board.acks : {}
  const mine = sortIds(Object.keys(claims).filter((t) => claims[t]?.worker === worker))
  if (tipSha && acks[worker]?.sha === tipSha) return { action: 'skip' }
  const lease = state?.lease ?? null
  if (!lease) return mine.length ? { action: 'drop-claim', task: mine[0], reason: `工位 ${worker} 已空闲` } : { action: 'idle' }
  const task = lease.task
  const stale = mine.find((t) => t !== task)
  if (stale !== undefined) return { action: 'drop-claim', task: stale, reason: `工位 ${worker} 换了任务（现在报的是 ${task}）` }
  const c = claims[task]
  if (lease.state === 'claim') {
    if (c && c.worker !== worker) return { action: 'reject', task, reason: `${task} 已由 ${c.worker} 认领` }
    if (c) return { action: 'track', task }
    return { action: 'claim', task }
  }
  if (lease.state === 'running') {
    if (c?.worker === worker) return { action: 'track', task }
    return { action: 'reject', task, reason: `${task} 没有被接受的认领` }
  }
  if (c?.worker === worker) return { action: 'settle', task }
  return { action: 'reject', task, reason: `${task} 没有被接受的认领` }
}

/** 工位每轮该做什么 */
export function workerStep({ board, worker, tipSha, state, localRunning = [], nowMs, renewMs } = {}) {
  const lease = state?.lease ?? null
  if (!lease) return { action: 'plan' }
  const task = lease.task
  const ack = board?.acks?.[worker]
  const acked = !!tipSha && ack?.sha === tipSha
  if (lease.state === 'claim') {
    if (!acked) return { action: 'wait', task }
    if (ack.verdict === 'accepted' && board?.claims?.[task]?.worker === worker) return { action: 'start', task }
    return { action: 'clear', task }
  }
  if (lease.state === 'running') {
    if (!(localRunning ?? []).includes(task)) return { action: 'abandon', task }
    if (acked && (ack.verdict === 'expired' || ack.verdict === 'rejected')) return { action: 'abandon', task }
    if (nowMs - (state.renewedAt ?? 0) >= renewMs) return { action: 'renew', task }
    return { action: 'wait', task }
  }
  return acked ? { action: 'clear', task } : { action: 'wait', task }
}

/** 这个总控现在是做主、待命还是该接手 */
export function integratorRole({ board, me, unackedForMs = null, takeoverAfterMs = 1_800_000 } = {}) {
  if (!board?.integrator) return 'takeover'
  if (board.integrator.id === me) return 'active'
  if (typeof unackedForMs === 'number' && unackedForMs >= takeoverAfterMs) return 'takeover'
  return 'standby'
}

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical)
  if (isPlainObject(v)) {
    const out = {}
    for (const k of Object.keys(v).sort()) out[k] = canonical(v[k])
    return out
  }
  return v
}

/** 看板内容（不看顶层 generatedAt）变了没有 */
export function boardChanged(prev, next) {
  if (!prev) return true
  const strip = (b) => {
    if (!isPlainObject(b)) return b
    const { generatedAt: _g, ...rest } = b
    return rest
  }
  return JSON.stringify(canonical(strip(prev))) !== JSON.stringify(canonical(strip(next)))
}
