// Read only exact Git refs asserted in the PR title, never list a ledger.
import { sha256 } from '../lib/util.mjs'

const active = '/git/ref/heads/eng-claim-v2-active'
const legacy = '/git/ref/heads/eng-claims'
const objectId = /^[a-f0-9]{40}$/
const digest = /^[a-f0-9]{64}$/
const taskId = /^[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+$/
const bad = (text) => ({ mode: 'git-v2', claims: null, problems: [text] })
const commitOf = (r) => r?.object?.type === 'commit' && objectId.test(r.object.sha ?? '') ? r.object.sha : null

export async function readGitClaimPolicy(ids, branch, get, now = Date.now()) {
  try {
    const marker = await get(active)
    if (marker === null) return { mode: 'legacy', claims: null, problems: [] }
    if (!commitOf(marker) || (await get(legacy)) !== null) return bad('无法确认 Git 单任务领取是唯一写端')
    if (!Array.isArray(ids) || ids.length > 20 || ids.some(id => typeof id !== 'string' || id.length > 64 || !taskId.test(id)))
      return bad('声明的领取任务编号无法按项核对')
    if (ids.some(id => id.startsWith('XR-'))) return bad('Git 单任务记录暂不能核对交叉评审者的独立身份，未放行')
    const branchHash = sha256(`eng-claim-branch-v2:${branch}`)
    const claims = Object.create(null)
    for (const id of new Set(ids)) {
      const ref = await get(`/git/ref/heads/eng-claim-v2/${sha256(id)}`)
      if (ref === null) continue
      const commit = commitOf(ref)
      if (!commit) return bad('Git 单任务领取引用无效')
      const payload = await get(`/contents/lease.json?ref=${commit}`)
      if (payload?.encoding !== 'base64' || typeof payload.content !== 'string' || payload.content.length > 2048)
        return bad('Git 单任务领取内容无法核对')
      const d = JSON.parse(Buffer.from(payload.content, 'base64').toString('utf8'))
      if (d.schema !== 1 || Object.keys(d).sort().join() !== 'branch,expiry,owner,schema' ||
        !digest.test(d.owner) || !digest.test(d.branch) || !Number.isSafeInteger(d.expiry) || d.expiry < 0)
        return bad('Git 单任务领取记录格式无效')
      if (d.expiry > now && d.branch === branchHash) claims[id] = { branch }
    }
    return { mode: 'git-v2', claims, problems: [] }
  } catch {
    return bad('Git 单任务领取或切换状态无法核对')
  }
}
