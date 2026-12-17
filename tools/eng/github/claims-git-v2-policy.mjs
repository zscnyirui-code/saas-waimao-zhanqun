// Read only exact Git refs asserted in the PR title, never list a ledger.
import { spawnSync } from 'node:child_process'
import { reviewedTaskOf } from '../conductor/safety.mjs'
import { sha256 } from '../lib/util.mjs'

const active = '/git/ref/heads/eng-claim-v2-active'
const legacy = '/git/ref/heads/eng-claims'
const objectId = /^[a-f0-9]{40}$/
const digest = /^[a-f0-9]{64}$/
const taskId = /^[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+$/
const allowedGitRefEndpoint = /^\/git\/ref\/heads\/(eng-claim-v2-active|eng-claims|eng-claim-v2\/[a-f0-9]{64})$/
const allowedLeaseEndpoint = /^\/contents\/lease\.json\?ref=([a-f0-9]{40})$/
const bad = (text) => ({ mode: 'git-v2', claims: null, problems: [text] })
const commitOf = (r) => (r?.object?.type === 'commit' && objectId.test(r.object.sha ?? '') ? r.object.sha : null)

function runGitSafe(cwd, args, { encoding = 'utf8', maxBuffer = 65536 } = {}) {
  const res = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding,
    maxBuffer,
  })
  if (res.status !== 0 || res.error) {
    throw new Error(
      `git ${args[0]} 失败：${
        res.error?.message ||
        String(res.stderr ?? '')
          .trim()
          .slice(0, 200)
      }`,
    )
  }
  return res.stdout
}

export function readGitClaimLeaseFromGit(endpoint, { cwd = process.cwd(), refByCommit } = {}) {
  const rawEndpoint = String(endpoint ?? '')
  const refMatch = allowedGitRefEndpoint.exec(rawEndpoint)
  if (refMatch) {
    const fullRef = `refs/heads/${refMatch[1]}`
    const lsOut = String(runGitSafe(cwd, ['ls-remote', '--refs', 'origin', fullRef])).trim()
    if (!lsOut) return null
    const lines = lsOut.split(/\r?\n/).filter(Boolean)
    if (lines.length !== 1) throw new Error(`Git 引用解析异常：${fullRef}`)
    const parsed = /^([a-f0-9]{40})\t(.+)$/.exec(lines[0])
    if (!parsed || parsed[2] !== fullRef) throw new Error(`Git 引用不匹配：${fullRef}`)
    const sha = parsed[1]
    let objType = ''
    try {
      objType = String(runGitSafe(cwd, ['cat-file', '-t', sha])).trim()
    } catch {}
    if (objType !== 'commit') {
      runGitSafe(cwd, ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', fullRef])
      objType = String(runGitSafe(cwd, ['cat-file', '-t', sha])).trim()
    }
    if (objType !== 'commit') throw new Error(`Git 引用非 commit 对象：${sha}`)
    if (refByCommit instanceof Map) refByCommit.set(sha, fullRef)
    return { object: { type: 'commit', sha } }
  }

  const leaseMatch = allowedLeaseEndpoint.exec(rawEndpoint)
  if (leaseMatch) {
    const commit = leaseMatch[1]
    let objType = ''
    try {
      objType = String(runGitSafe(cwd, ['cat-file', '-t', commit])).trim()
    } catch {}
    if (objType !== 'commit') {
      const target = refByCommit instanceof Map && refByCommit.has(commit) ? refByCommit.get(commit) : commit
      runGitSafe(cwd, ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', target])
      objType = String(runGitSafe(cwd, ['cat-file', '-t', commit])).trim()
    }
    if (objType !== 'commit') throw new Error(`租约提交无效：${commit}`)
    const treeOut = String(runGitSafe(cwd, ['ls-tree', '-z', commit]))
    const entries = treeOut.split('\0').filter(Boolean)
    const leaseEntry = entries.find((e) => e.endsWith('\tlease.json'))
    if (!leaseEntry || !/^100644 blob [a-f0-9]{40}\tlease\.json$/.test(leaseEntry)) {
      throw new Error('lease.json 不是常规文件 blob')
    }
    const contentBuf = runGitSafe(cwd, ['cat-file', 'blob', `${commit}:lease.json`], { encoding: null, maxBuffer: 65536 })
    if (!Buffer.isBuffer(contentBuf) || contentBuf.length > 2048) {
      throw new Error('lease.json 体积超过限制')
    }
    return { encoding: 'base64', content: contentBuf.toString('base64') }
  }

  throw new Error(`不允许的 Git-v2 只读核对端点：${rawEndpoint}`)
}

export function createPolicyClaimGetter({ restGet, gitFallback, onError } = {}) {
  const refByCommit = new Map()
  const isNotFound = (err) => /失败：404\b/.test(String(err?.message ?? '')) || err?.status === 404

  return async (endpoint) => {
    try {
      const data = await restGet(endpoint)
      const refMatch = allowedGitRefEndpoint.exec(String(endpoint ?? ''))
      if (refMatch && data) {
        const sha = commitOf(data)
        if (sha) refByCommit.set(sha, `refs/heads/${refMatch[1]}`)
      }
      return data
    } catch (error) {
      if (isNotFound(error)) return null
      onError?.({ endpoint, stage: 'rest', error })
      if (typeof gitFallback !== 'function') throw error
      try {
        return await gitFallback(endpoint, { refByCommit })
      } catch (fallbackError) {
        onError?.({ endpoint, stage: 'git-fallback', error: fallbackError })
        throw fallbackError
      }
    }
  }
}

async function readLeaseRecord(get, id) {
  const ref = await get(`/git/ref/heads/eng-claim-v2/${sha256(id)}`)
  if (ref === null) return { status: 'missing', lease: null }
  const commit = commitOf(ref)
  if (!commit) return { status: 'invalid', error: 'Git 单任务领取引用无效' }
  const payload = await get(`/contents/lease.json?ref=${commit}`)
  if (payload?.encoding !== 'base64' || typeof payload.content !== 'string' || payload.content.length > 2048) {
    return { status: 'invalid', error: 'Git 单任务领取内容无法核对' }
  }
  const d = JSON.parse(Buffer.from(payload.content, 'base64').toString('utf8'))
  if (
    d.schema !== 1 ||
    Object.keys(d).sort().join() !== 'branch,expiry,owner,schema' ||
    !digest.test(d.owner) ||
    !digest.test(d.branch) ||
    !Number.isSafeInteger(d.expiry) ||
    d.expiry < 0
  ) {
    return { status: 'invalid', error: 'Git 单任务领取记录格式无效' }
  }
  return { status: 'ok', lease: d }
}

export async function readGitClaimPolicy(ids, branch, get, now = Date.now()) {
  try {
    const marker = await get(active)
    if (marker === null) return { mode: 'legacy', claims: null, problems: [] }
    if (!commitOf(marker) || (await get(legacy)) !== null) return bad('无法确认 Git 单任务领取是唯一写端')
    if (!Array.isArray(ids) || ids.length > 20 || ids.some((id) => typeof id !== 'string' || id.length > 64 || !taskId.test(id)))
      return bad('声明的领取任务编号无法按项核对')
    if (ids.some((id) => id.startsWith('XR-'))) return bad('Git 单任务记录暂不能核对交叉评审者的独立身份，未放行')
    const branchHash = sha256(`eng-claim-branch-v2:${branch}`)
    const claims = Object.create(null)
    for (const id of new Set(ids)) {
      const rec = await readLeaseRecord(get, id)
      if (rec.status === 'invalid') return bad(rec.error)
      if (rec.status === 'ok' && rec.lease.expiry > now && rec.lease.branch === branchHash) claims[id] = { branch }
    }
    return { mode: 'git-v2', claims, problems: [] }
  } catch {
    return bad('Git 单任务领取或切换状态无法核对')
  }
}

/**
 * ENG-26：在保留 readGitClaimPolicy 原有契约不变的前提下，补齐 Git-v2 下 XR-* 交叉评审独立身份核验：
 * 1) XR-* 须由本分支在有效期内持有单任务租约；
 * 2) 若被评审原任务在 eng-claim-v2/ 存在租约（即使已过期），必须同时满足 branch 与 owner 均与评审分支不同；
 * 3) 上层 cli.mjs 同步传入全仓 PR 历史（pulls）核对同分支实现排除（7c）与评审文件白名单（M2）。
 */
export async function readGitClaimPolicyWithXr(ids, branch, get, now = Date.now(), options = {}) {
  try {
    const allowExpiredSameBranch = Boolean(options?.allowExpiredSameBranch)
    const allowUnclaimedNonXr = Boolean(options?.allowUnclaimedNonXr)
    const marker = await get(active)
    if (marker === null) return { mode: 'legacy', claims: null, problems: [] }
    if (!commitOf(marker) || (await get(legacy)) !== null) return bad('无法确认 Git 单任务领取是唯一写端')
    if (!Array.isArray(ids) || ids.length > 20 || ids.some((id) => typeof id !== 'string' || id.length > 64 || !taskId.test(id))) {
      return bad('声明的领取任务编号无法按项核对')
    }
    if (typeof branch !== 'string' || !branch) return bad('PR 分支名无效')
    const uniqueIds = [...new Set(ids)]
    if (!allowExpiredSameBranch && !allowUnclaimedNonXr && !uniqueIds.some((id) => id.startsWith('XR-'))) {
      return readGitClaimPolicy(ids, branch, get, now)
    }

    const branchHash = sha256(`eng-claim-branch-v2:${branch}`)
    const claims = Object.create(null)
    const problems = []

    for (const id of uniqueIds) {
      if (!id.startsWith('XR-')) {
        const rec = await readLeaseRecord(get, id)
        if (rec.status === 'invalid') return bad(rec.error)
        if (rec.status === 'ok' && rec.lease.branch === branchHash && (rec.lease.expiry > now || allowExpiredSameBranch)) {
          claims[id] = { branch }
        } else if (allowUnclaimedNonXr && (rec.status === 'missing' || (rec.status === 'ok' && rec.lease.expiry <= now))) {
          claims[id] = { branch }
        }
        continue
      }

      const origId = reviewedTaskOf(id)
      if (!origId || origId === id || origId.startsWith('XR-') || !taskId.test(origId)) {
        return bad(`交叉评审任务编号无效：${id}`)
      }
      const xrRec = await readLeaseRecord(get, id)
      if (xrRec.status === 'invalid') return bad(xrRec.error)
      if (xrRec.status !== 'ok') continue
      const dXr = xrRec.lease
      if (dXr.expiry <= now && !(allowExpiredSameBranch && dXr.branch === branchHash)) continue
      if (dXr.branch !== branchHash) {
        claims[id] = { branch: '__git_v2_other_branch__', agent: dXr.owner }
        continue
      }

      const origRec = await readLeaseRecord(get, origId)
      if (origRec.status === 'invalid') return bad(origRec.error)
      if (origRec.status === 'ok') {
        const dOrig = origRec.lease
        if (dOrig.branch === branchHash) {
          claims[origId] = { branch, agent: dOrig.owner }
          problems.push(`交叉评审 ${id} 不能由原任务 ${origId} 的实现分支 ${branch} 提交`)
          continue
        }
        if (dOrig.owner === dXr.owner) {
          claims[origId] = { branch: '__git_v2_other_branch__', agent: dOrig.owner }
          claims[id] = { branch, agent: dXr.owner }
          problems.push(`交叉评审 ${id} 的持有身份与原任务 ${origId} 相同，违反独立性`)
          continue
        }
        if (!Object.hasOwn(claims, origId)) {
          claims[origId] = { branch: '__git_v2_other_branch__', agent: dOrig.owner }
        }
      }
      claims[id] = { branch, agent: dXr.owner }
    }

    return { mode: 'git-v2', claims, problems }
  } catch {
    return bad('Git 单任务领取或切换状态无法核对')
  }
}
