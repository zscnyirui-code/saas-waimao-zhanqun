// New Git-only protocol. Never reads, copies, or publishes an existing claims.json.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bridgeConfig, bridgeConfigured, bridgeWrite } from './claims-git-v2-bridge.mjs'
import { assertId, conflict, fail, sha256 } from './util.mjs'

export const activeRef = 'refs/heads/eng-claim-v2-active'
export const DEFAULT_GIT_TIMEOUT_MS = 30_000
const legacyRef = 'refs/heads/eng-claims'
const scope = 'refs/heads/eng-claim-v2/'
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const digest = /^[a-f0-9]{64}$/
const token = /^[A-Za-z0-9_-]{43}$/
const TTL = 6 * 3600
const DEFAULT_RETRY_DELAYS_MS = [300, 900]
const DEFAULT_READBACK_DELAYS_MS = [0, 400, 1000, 2000]
const ident = {
  GIT_AUTHOR_NAME: 'ENG Claims',
  GIT_AUTHOR_EMAIL: 'claims@users.noreply.invalid',
  GIT_COMMITTER_NAME: 'ENG Claims',
  GIT_COMMITTER_EMAIL: 'claims@users.noreply.invalid',
}
export const enabled = () => process.env.ENG_CLAIMS_MODE === 'git-v2'

function sleepMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.floor(ms))
}

function gitTimeoutMs() {
  const raw = Number(process.env.ENG_CLAIMS_GIT_TIMEOUT_MS)
  if (Number.isFinite(raw) && raw >= 1000 && raw <= 120_000) return Math.floor(raw)
  return DEFAULT_GIT_TIMEOUT_MS
}

function parseDelays(envName, fallback) {
  const raw = process.env[envName]
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  const vals = raw
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 10_000)
    .slice(0, 6)
  return vals.length > 0 ? vals : fallback
}

/**
 * 所有者 2026-12-12：云端会话领取不再要人工配环境变量。没设 ENG_CLAIMS_MODE（也没 ENG_CLAIMS=off）时，
 * 远端已有生效标记就切到 git-v2；没有 ENG_CLAIMS_GIT_TOKEN 时按分支生成一个随机身份存在 .eng/runtime/（不入库），
 * 同一容器里续期、释放用同一个。远端读不到、没有标记都不改任何东西（照旧走原逻辑）。返回是否切换。
 */
export function autoConfigure(root) {
  if (process.env.ENG_CLAIMS_MODE || process.env.ENG_CLAIMS === 'off') return false
  const remote = process.env.ENG_CLAIMS_REMOTE ?? 'origin'
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(remote)) return false
  let ls = git({ root }, ['ls-remote', '--exit-code', '--refs', remote, activeRef])
  // exit 2 表示远端明确不存在该引用；仅对超时/瞬时网络错误重试一次
  if (ls.status !== 0 && ls.status !== 2 && (ls.signal || ls.error?.code === 'ETIMEDOUT')) {
    sleepMs(300)
    ls = git({ root }, ['ls-remote', '--exit-code', '--refs', remote, activeRef])
  }
  if (ls.status !== 0) return false
  process.env.ENG_CLAIMS_MODE = 'git-v2'
  if (!token.test(process.env.ENG_CLAIMS_GIT_TOKEN ?? '')) {
    const br = git({ root }, ['symbolic-ref', '--quiet', '--short', 'HEAD']).stdout?.trim()
    if (br) {
      const dir = join(root, '.eng', 'runtime')
      const file = join(dir, `claims-git-token-${sha256(br).slice(0, 16)}`)
      let key = existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
      if (!token.test(key)) {
        key = randomBytes(32).toString('base64url')
        mkdirSync(dir, { recursive: true })
        writeFileSync(file, `${key}\n`, { mode: 0o600 })
        chmodSync(file, 0o600)
      }
      process.env.ENG_CLAIMS_GIT_TOKEN = key
    }
  }
  return true
}
const down = () => fail('claims_unreachable', '无法核对或更新 Git 单任务领取；不会回退到其他写端')
const taken = () => conflict('claimed_elsewhere', '任务已有其他会话的有效领取')
const refOf = (id) => `${scope}${sha256(assertId(id, '任务 ID'))}`

function git(ctx, args, input, env) {
  return spawnSync('git', args, {
    cwd: ctx.root,
    input,
    encoding: 'utf8',
    timeout: gitTimeoutMs(),
    maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C' },
  })
}

function gitWithRetry(ctx, args, input, env) {
  const delays = parseDelays('ENG_CLAIMS_GIT_RETRY_MS', DEFAULT_RETRY_DELAYS_MS)
  let res = git(ctx, args, input, env)
  for (let i = 0; res.status !== 0 && i < delays.length; i++) {
    sleepMs(delays[i])
    res = git(ctx, args, input, env)
  }
  return res
}

function object(ctx, args, input, env) {
  const r = git(ctx, args, input, env)
  const value = r.stdout?.trim()
  if (r.status !== 0 || !sha.test(value ?? '')) throw down()
  return value
}

function remoteRefs(ctx, remote, refs) {
  const raw = gitWithRetry(ctx, ['ls-remote', '--refs', remote, ...refs])
  if (raw.status !== 0 || typeof raw.stdout !== 'string') throw down()
  const allowed = new Set(refs)
  const map = new Map()
  for (const line of raw.stdout.split('\n').filter(Boolean)) {
    const [objectId, ref] = line.split('\t')
    if (!sha.test(objectId) || !allowed.has(ref) || map.has(ref)) throw down()
    map.set(ref, objectId)
  }
  return map
}

function hasLocalCommit(ctx, commit) {
  if (!commit || !sha.test(commit)) return false
  return git(ctx, ['cat-file', '-e', `${commit}^{commit}`]).status === 0
}

function fetchRefs(ctx, remote, refs) {
  const unique = [...new Set(refs.filter(Boolean))]
  if (unique.length === 0) return
  const f = gitWithRetry(ctx, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', remote, ...unique])
  if (f.status !== 0) throw down()
}

/**
 * 连接器经 GitHub REST API 写入租约后，Git HTTPS 前端可能存在亚秒级至数秒的复制延迟；
 * 按有界退避轮询回读，看到目标提交立即返回 matched，看到并发写者的新提交立即返回 changed，
 * 全部尝试后仍停在旧 parent 则返回 stale（上层严格失败关闭）。
 */
export function verifyBridgeReadback({ readActual, expectedCommit, parent, delaysMs } = {}) {
  const delays = Array.isArray(delaysMs) && delaysMs.length > 0 ? delaysMs : parseDelays('ENG_CLAIMS_READBACK_DELAYS_MS', DEFAULT_READBACK_DELAYS_MS)
  for (const delay of delays) {
    sleepMs(delay)
    const actual = readActual()
    if (actual === expectedCommit) return 'matched'
    if (actual !== parent) return 'changed'
  }
  return 'stale'
}

export function config(ctx) {
  const remote = process.env.ENG_CLAIMS_REMOTE ?? 'origin'
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(remote)) throw down()
  const refs = remoteRefs(ctx, remote, [activeRef, legacyRef])
  if (!refs.has(activeRef) || refs.has(legacyRef)) throw fail('claims_cutover_required', '仓库尚未切换到 Git 单任务领取；旧写端必须先由维护者冻结')
  const key = process.env.ENG_CLAIMS_GIT_TOKEN ?? ''
  if (!token.test(key)) throw fail('claims_identity_required', '缺少本工位的 Git 领取身份')
  const br = git(ctx, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  const branch = br.stdout?.trim()
  if (br.status !== 0 || !branch) throw fail('claims_identity_required', 'Git 单任务领取需要当前工作分支')
  const url = bridgeConfigured() ? git(ctx, ['remote', 'get-url', remote]) : null
  const bridge = bridgeConfig(url?.status === 0 ? url.stdout?.trim() : null)
  return { remote, bridge, anchor: refs.get(activeRef), owner: sha256(`eng-claim-owner-v2:${key}:${branch}`), branch: sha256(`eng-claim-branch-v2:${branch}`) }
}

function read(ctx, cfg, ref, commit) {
  if (!commit) return null
  // Immutable commit object already present locally needs no redundant network roundtrip.
  if (!hasLocalCommit(ctx, commit)) {
    fetchRefs(ctx, cfg.remote, [ref])
  }
  const tree = git(ctx, ['ls-tree', commit])
  const entry = /^100644 blob [a-f0-9]+\tlease\.json$/.exec(tree.stdout?.trim() ?? '')
  if (tree.status !== 0 || !entry) throw fail('claims_corrupt', '单任务领取引用不是限定的单记录对象；未写入')
  const r = git(ctx, ['show', `${commit}:lease.json`])
  if (r.status !== 0 || Buffer.byteLength(r.stdout ?? '') > 1024) throw down()
  try {
    const d = JSON.parse(r.stdout)
    if (
      d.schema !== 1 ||
      Object.keys(d).sort().join() !== 'branch,expiry,owner,schema' ||
      !digest.test(d.owner) ||
      !digest.test(d.branch) ||
      !Number.isSafeInteger(d.expiry) ||
      d.expiry < 0
    )
      throw new Error('invalid')
    return d
  } catch {
    throw fail('claims_corrupt', '单任务领取记录不可验证；未写入')
  }
}

function write(ctx, cfg, ref, parent, expiry) {
  if (cfg.bridge) {
    const out = bridgeWrite(ctx, cfg, ref, parent, expiry)
    if (!out) return null
    const state = verifyBridgeReadback({
      readActual: () => remoteRefs(ctx, cfg.remote, [ref]).get(ref),
      expectedCommit: out.commit,
      parent,
    })
    if (state === 'matched') return out
    if (state === 'changed') return null
    throw down()
  }
  const body = JSON.stringify({ schema: 1, owner: cfg.owner, branch: cfg.branch, expiry })
  const blob = object(ctx, ['hash-object', '-w', '--stdin'], body)
  const tree = object(ctx, ['mktree'], `100644 blob ${blob}\tlease.json\n`)
  const time = new Date().toISOString()
  const commit = object(ctx, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Update task lease'], undefined, {
    ...ident,
    GIT_AUTHOR_DATE: time,
    GIT_COMMITTER_DATE: time,
  })
  // Ordinary fast-forward update: neither a force push nor a multi-record update.
  const p = git(ctx, ['push', '--quiet', cfg.remote, `${commit}:${ref}`])
  if (p.status === 0) return { commit, expiry }
  const actual = remoteRefs(ctx, cfg.remote, [ref]).get(ref)
  if (actual === commit) return { commit, expiry } // response lost after commit
  if (actual !== parent) return null
  throw down()
}

export function change(ctx, cfg, task, operation, { ttl = TTL, expected } = {}) {
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 86400) throw fail('invalid_claim_ttl', '领取有效期须在 1–86400 秒之间')
  const ref = refOf(task)
  for (let i = 0; i < 4; i++) {
    const parent = remoteRefs(ctx, cfg.remote, [ref]).get(ref)
    const d = read(ctx, cfg, ref, parent)
    const active = !!d && d.expiry > Date.now()
    if (expected !== undefined && parent !== expected) return { released: false }
    if (active && d.owner !== cfg.owner) throw taken()
    if (operation === 'release' && !active) return { released: false }
    if (operation === 'renew' && !active) throw fail('claim_not_current', '没有可续期的有效领取')
    if (operation === 'acquire' && active) return { commit: parent, expiry: d.expiry, created: false }
    const out = write(ctx, cfg, ref, parent, operation === 'release' ? 0 : Date.now() + ttl * 1000)
    if (out) return { ...out, created: operation === 'acquire', released: operation === 'release' }
  }
  throw fail('claims_contended', '任务领取有并发变更；请重新核对')
}

export function checkMany(ctx, cfg, ids) {
  const out = new Map()
  for (let i = 0; i < ids.length; i += 64) {
    const targets = ids.slice(i, i + 64).map((id) => [id, refOf(id)])
    const refs = remoteRefs(
      ctx,
      cfg.remote,
      targets.map(([, ref]) => ref),
    )
    const missingRefs = []
    for (const [, ref] of targets) {
      const commit = refs.get(ref)
      if (commit && !hasLocalCommit(ctx, commit)) missingRefs.push(ref)
    }
    if (missingRefs.length > 0) {
      fetchRefs(ctx, cfg.remote, missingRefs)
    }
    for (const [id, ref] of targets) {
      const d = read(ctx, cfg, ref, refs.get(ref))
      out.set(id, d && d.expiry > Date.now() ? { mine: d.owner === cfg.owner, expiry: d.expiry } : null)
    }
  }
  return out
}

export function withTaskGuard(ctx, id, fn) {
  const path = join(ctx.p.runtime, `git-claim-${sha256(assertId(id))}.lock`)
  try {
    mkdirSync(ctx.p.runtime, { recursive: true, mode: 0o700 })
    mkdirSync(path, { mode: 0o700 })
  } catch {
    throw conflict('claims_contended', '本工作区正在处理该任务领取或有未确认结束的操作')
  }
  try {
    return fn()
  } finally {
    rmSync(path, { force: true, recursive: true })
  }
}
