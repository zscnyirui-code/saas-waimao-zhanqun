// A configured executable connects an existing host connector to a single lease mutation.
// GitHub login credentials and the raw worker identity are never passed to it.
import { spawnSync } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { fail } from './util.mjs'

const githubOrigin = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/
const sha = /^[a-f0-9]{40}$/
const down = () => fail('claims_unreachable', '无法核对 GitHub 连接写入；不会改用其他写端')

export const bridgeConfigured = () => process.env.ENG_CLAIMS_GITHUB_BRIDGE !== undefined
export function bridgeConfig(url) {
  if (!bridgeConfigured()) return null
  const executable = process.env.ENG_CLAIMS_GITHUB_BRIDGE
  const repository = githubOrigin.exec(url ?? '')?.[1]
  if (!executable || !isAbsolute(executable) || !repository) throw down()
  return { executable, repository }
}

export const DEFAULT_BRIDGE_WRITE_TIMEOUT_MS = 120_000

export function bridgeWrite(ctx, cfg, ref, parent, expiry) {
  const input = JSON.stringify({
    version: 1,
    repository: cfg.bridge.repository,
    anchor: cfg.anchor,
    ref,
    parent: parent ?? null,
    lease: { schema: 1, owner: cfg.owner, branch: cfg.branch, expiry },
  })
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !['ENG_CLAIMS_GIT_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'].includes(key),
    ),
  )
  const response = spawnSync(cfg.bridge.executable, [], {
    cwd: ctx.root,
    env,
    input,
    encoding: 'utf8',
    timeout: DEFAULT_BRIDGE_WRITE_TIMEOUT_MS,
    maxBuffer: 4096,
    shell: false,
  })
  if (response.status !== 0 || typeof response.stdout !== 'string') throw down()
  try {
    const data = JSON.parse(response.stdout)
    if (data.status === 'changed') return null
    if (data.status === 'written' && sha.test(data.commit ?? '')) return { commit: data.commit, expiry }
  } catch {}
  throw down()
}

const TRANSIENT_CURL_CODES = new Set([6, 7, 28, 35, 52, 56])

function sleepMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.floor(ms))
}

/** Paginate the exact public repository. No stale search result or truncated list authorizes a claim. */
export function bridgeOpenPrs(ctx, cfg) {
  const prs = []
  for (let page = 1; page <= 5; page++) {
    const url = `https://api.github.com/repos/${cfg.bridge.repository}/pulls?state=open&per_page=100&page=${page}`
    let result = null
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) sleepMs(attempt * 400)
      result = spawnSync('curl', ['--disable', '--silent', '--fail', '--max-time', '25', url], {
        cwd: ctx.root,
        encoding: 'utf8',
        timeout: 28_000,
        maxBuffer: 6 * 1024 * 1024,
      })
      if (result.status === 0) break
      const transient = result.signal || result.error?.code === 'ETIMEDOUT' || TRANSIENT_CURL_CODES.has(result.status)
      if (!transient) break
    }
    try {
      if (result?.status !== 0) return { ok: false }
      const items = JSON.parse(result.stdout)
      if (!Array.isArray(items) || items.length > 100) return { ok: false }
      for (const p of items) {
        if (!Number.isSafeInteger(p?.number) || typeof p?.title !== 'string' || typeof p?.head?.ref !== 'string') return { ok: false }
        // A fork can have the same branch name. It must not masquerade as this work branch.
        prs.push({ number: p.number, title: p.title, head: p.head.repo?.full_name === cfg.bridge.repository ? p.head.ref : null })
      }
      if (items.length < 100) return { ok: true, prs }
    } catch {
      return { ok: false }
    }
  }
  return { ok: false }
}
