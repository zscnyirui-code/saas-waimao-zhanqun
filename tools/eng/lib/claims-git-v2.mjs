// New Git-only protocol. Never reads, copies, or publishes an existing claims.json.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { bridgeConfig, bridgeConfigured, bridgeWrite } from './claims-git-v2-bridge.mjs'
import { assertId, conflict, fail, sha256 } from './util.mjs'

export const activeRef = 'refs/heads/eng-claim-v2-active'
const legacyRef = 'refs/heads/eng-claims'
const scope = 'refs/heads/eng-claim-v2/'
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const digest = /^[a-f0-9]{64}$/
const token = /^[A-Za-z0-9_-]{43}$/
const TTL = 6 * 3600
const ident = {
  GIT_AUTHOR_NAME: 'ENG Claims', GIT_AUTHOR_EMAIL: 'claims@users.noreply.invalid',
  GIT_COMMITTER_NAME: 'ENG Claims', GIT_COMMITTER_EMAIL: 'claims@users.noreply.invalid',
}
export const enabled = () => process.env.ENG_CLAIMS_MODE === 'git-v2'

/**
 * 所有者 2026-12-12：云端会话领取不再要人工配环境变量。没设 ENG_CLAIMS_MODE（也没 ENG_CLAIMS=off）时，
 * 远端已有生效标记就切到 git-v2；没有 ENG_CLAIMS_GIT_TOKEN 时按分支生成一个随机身份存在 .eng/runtime/（不入库），
 * 同一容器里续期、释放用同一个。远端读不到、没有标记都不改任何东西（照旧走原逻辑）。返回是否切换。
 */
export function autoConfigure(root) {
  if (process.env.ENG_CLAIMS_MODE || process.env.ENG_CLAIMS === 'off') return false
  const remote = process.env.ENG_CLAIMS_REMOTE ?? 'origin'
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(remote)) return false
  const ls = git({ root }, ['ls-remote', '--exit-code', '--refs', remote, activeRef])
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
    cwd: ctx.root, input, encoding: 'utf8', timeout: 12_000, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C' },
  })
}
function object(ctx, args, input, env) {
  const r = git(ctx, args, input, env)
  const value = r.stdout?.trim()
  if (r.status !== 0 || !sha.test(value ?? '')) throw down()
  return value
}
function remoteRefs(ctx, remote, refs) {
  const raw = git(ctx, ['ls-remote', '--refs', remote, ...refs])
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
  // Fetch precisely this task's ref; do not enumerate/refetch the old ledger.
  const f = git(ctx, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', cfg.remote, ref])
  if (f.status !== 0) throw down()
  const tree = git(ctx, ['ls-tree', commit])
  const entry = /^100644 blob [a-f0-9]+\tlease\.json$/.exec(tree.stdout?.trim() ?? '')
  if (tree.status !== 0 || !entry) throw fail('claims_corrupt', '单任务领取引用不是限定的单记录对象；未写入')
  const r = git(ctx, ['show', `${commit}:lease.json`])
  if (r.status !== 0 || Buffer.byteLength(r.stdout ?? '') > 1024) throw down()
  try {
    const d = JSON.parse(r.stdout)
    if (d.schema !== 1 || Object.keys(d).sort().join() !== 'branch,expiry,owner,schema' ||
      !digest.test(d.owner) || !digest.test(d.branch) || !Number.isSafeInteger(d.expiry) || d.expiry < 0) throw new Error('invalid')
    return d
  } catch {
    throw fail('claims_corrupt', '单任务领取记录不可验证；未写入')
  }
}

function write(ctx, cfg, ref, parent, expiry) {
  if (cfg.bridge) {
    const out = bridgeWrite(ctx, cfg, ref, parent, expiry)
    if (!out) return null
    const actual = remoteRefs(ctx, cfg.remote, [ref]).get(ref)
    if (actual === out.commit) return out
    if (actual !== parent) return null
    throw down()
  }
  const body = JSON.stringify({ schema: 1, owner: cfg.owner, branch: cfg.branch, expiry })
  const blob = object(ctx, ['hash-object', '-w', '--stdin'], body)
  const tree = object(ctx, ['mktree'], `100644 blob ${blob}\tlease.json\n`)
  const time = new Date().toISOString()
  const commit = object(ctx, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Update task lease'], undefined,
    { ...ident, GIT_AUTHOR_DATE: time, GIT_COMMITTER_DATE: time })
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
    const targets = ids.slice(i, i + 64).map(id => [id, refOf(id)])
    const refs = remoteRefs(ctx, cfg.remote, targets.map(([, ref]) => ref))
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
  try { return fn() } finally { rmSync(path, { force: true, recursive: true }) }
}
