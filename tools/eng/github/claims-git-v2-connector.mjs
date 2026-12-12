// GitHub tool-side writer for the Git v2 protocol. No credentials cross this interface.
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const sha = /^[a-f0-9]{40}$/
const digest = /^[a-f0-9]{64}$/
const taskRef = /^refs\/heads\/eng-claim-v2\/[a-f0-9]{64}$/
const marker = 'refs/heads/eng-claim-v2-active'
const legacy = 'refs/heads/eng-claims'
const unavailable = () => new Error('GitHub 单任务写入未能确认')

/** makeConnectorWriter binds an authenticated tool host and exact Git ref reader to one repo.
 * readRefs(repo, names) returns Map<string,string>; absence must be authoritative, not an API error.
 */
export function makeConnectorWriter({ repository, tools, readRefs }) {
  if (!repoPattern.test(repository)) throw unavailable()

  async function call(action, args) {
    const fn = tools[`mcp__codex_apps__github_${action}`]
    if (typeof fn !== 'function') throw unavailable()
    const response = await fn({ ...args, repository_full_name: repository })
    if (response?.isError) throw unavailable()
    const result = response?.structuredContent?.structuredContent ?? response?.structuredContent
    if (!result || result.error) throw unavailable()
    return result
  }

  function objectSha(result, key) {
    const value = result?.[key]?.sha ?? result?.sha
    if (!sha.test(value ?? '')) throw unavailable()
    return value
  }

  return async function write(request) {
    if (request?.version !== 1 || request.repository !== repository || !taskRef.test(request.ref ?? '') ||
        !sha.test(request.anchor ?? '') || !(request.parent === null || sha.test(request.parent ?? ''))) throw unavailable()
    const lease = request.lease
    if (!lease || Object.keys(lease).sort().join() !== 'branch,expiry,owner,schema' || lease.schema !== 1 ||
        !digest.test(lease.owner ?? '') || !digest.test(lease.branch ?? '') ||
        !Number.isSafeInteger(lease.expiry) || lease.expiry < 0 || lease.expiry > Date.now() + 86_400_000) throw unavailable()
    const { ref, anchor, parent } = request
    const authorities = [marker, legacy, ref]
    async function current() {
      const refs = await readRefs(repository, authorities)
      if (refs.get(marker) !== anchor || refs.has(legacy)) throw unavailable()
      return refs.get(ref) ?? null
    }
    if (await current() !== parent) return { status: 'changed' }
    const blob = objectSha(await call('create_blob', {
      content: JSON.stringify({ schema: 1, owner: lease.owner, branch: lease.branch, expiry: lease.expiry }),
      encoding: 'utf-8',
    }), 'blob')
    const tree = objectSha(await call('create_tree', {
      tree_elements: [{ path: 'lease.json', mode: '100644', type: 'blob', sha: blob }],
    }), 'tree')
    // The GitHub connector needs a parent for the initial commit. The trusted activation
    // marker is already public and supplies it; neither its tree nor old claims are copied.
    const commit = objectSha(await call('create_commit', {
      tree_sha: tree, parent_sha: parent ?? anchor, message: 'Update task lease',
    }), 'commit')
    if (await current() !== parent) return { status: 'changed' }
    try {
      const branch_name = ref.slice('refs/heads/'.length)
      if (parent === null) await call('create_branch', { branch_name, sha: commit })
      else await call('update_ref', { branch_name, sha: commit, force: false, expected_sha: parent })
    } catch {
      // Remote may have accepted the write before the response went missing.
      // Always check the exact tip, also after apparent success.
    }
    const actual = await current()
    if (actual === commit) return { status: 'written', commit }
    if (actual !== parent) return { status: 'changed' }
    throw unavailable()
  }
}
