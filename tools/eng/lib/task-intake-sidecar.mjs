// Experimental local journal. Not a lease, readiness source, test receipt, or dispatcher.
// Install the two readers only in a trusted host adapter; never accept them or their
// answers from task manifests, CLI JSON/flags, PRs, caches, or environment variables.
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'

const C = fs.constants
const repository = 'github.com/zscnyirui-code/saas-waimao-zhanqun'
const endpoint = 'https://' + repository + '.git'
const repoId = x => typeof x === 'string' && /^[1-9][0-9]{0,19}$/.test(x)
const key = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x) && !/^0+$/.test(x)
const stages = ['claimed', 'working', 'awaiting-verification']
const digest = x => createHash('sha256').update(x).digest('hex')
const oid = x => typeof x === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x) && !/^0+$/.test(x)
const own = (o, k) => o && Object.hasOwn(o, k) ? o[k] : undefined
const safeId = id => typeof id === 'string' && id.length <= 96 && /^FRZ09-UI-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(id)
function deny(code) { throw Object.assign(new Error('Task intake sidecar: ' + code), { code }) }

function position(root, id) {
  // No environment-selected GIT_DIR/WORK_TREE/INDEX, optional locks, network or hooks.
  const args = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 5000, env: { PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' } }
  const git = (...a) => execFileSync('git', ['--no-optional-locks', ...a], args).trim()
  let top, dir, common, branch
  try {
    top = fs.realpathSync(git('rev-parse', '--show-toplevel'))
    dir = fs.realpathSync(git('rev-parse', '--absolute-git-dir'))
    common = fs.realpathSync(git('rev-parse', '--path-format=absolute', '--git-common-dir'))
    branch = git('symbolic-ref', '--quiet', '--short', 'HEAD')
  } catch { deny('worktree_required') }
  // Linked worktrees only. Never fall back to the shared gitdir, .eng, cwd or /tmp.
  if (top !== root || dirname(dir) !== join(common, 'worktrees') ||
      !/^agent\/[A-Za-z0-9][A-Za-z0-9_./-]{0,150}$/.test(branch)) deny('worktree_required')
  let mainSha, manifestOid
  try {
    // Restrict this pilot to one canonical HTTPS read/write endpoint. Never
    // resolve credentials, follow URL redirects, or infer a proxy-to-repo mapping.
    if (git('remote', 'get-url', '--all', 'origin') !== endpoint ||
        git('remote', 'get-url', '--push', '--all', 'origin') !== endpoint) throw Error()
  } catch { deny('wrong_remote') }
  try {
    mainSha = git('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}')
    if (!oid(mainSha)) throw Error()
    git('merge-base', '--is-ancestor', mainSha, 'HEAD')
    if (id) {
      const path = '.eng/task-intake/' + id + '.json'
      const entry = git('ls-tree', mainSha, '--', path)
      const [metadata, name] = entry.split('\t')
      const [mode, type, object] = metadata.split(' ')
      if (name !== path || mode !== '100644' || type !== 'blob' || !oid(object)) throw Error()
      manifestOid = object
    }
  } catch { deny('checkout_baseline') }
  // Station-local binding: no paths or workstation identity leave the journal.
  // Replacing or moving a worktree requires a new independent local handoff.
  const st = fs.statSync(dir, { bigint: true })
  const checkoutId = digest(JSON.stringify([repository, top, dir, String(st.dev), String(st.ino)]))
  return { dir, branch, mainSha, manifestOid, checkoutId }
}

// A host reader bound to a fixed root can use this harmless local identifier.
// Do not echo an identity supplied by the task or another adapter.
export function taskIntakeCheckoutId(root) { return position(fs.realpathSync(root)).checkoutId }

function privateDir(path, create) {
  if (create) {
    try { fs.mkdirSync(path, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
  }
  let st
  try { st = fs.lstatSync(path) } catch (e) { if (e.code === 'ENOENT') return false; throw e }
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o700) deny('unsafe_dir')
  return true
}

function location(pos, id, create) {
  const base = join(pos.dir, 'eng-intake-private-v1')
  const task = join(base, id)
  return privateDir(base, create) && privateDir(task, create) ? task : null
}

function readEntry(path) {
  let fd
  try { fd = fs.openSync(path, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK) }
  catch (e) { if (e.code === 'ENOENT') return null; deny('unsafe_entry') }
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o600 || st.size > 2048) deny('unsafe_entry')
    let doc
    try { doc = JSON.parse(fs.readFileSync(fd, 'utf8')) } catch { deny('invalid_entry') }
    if (!doc || Object.keys(doc).sort().join() !== 'event,hash') deny('invalid_entry')
    return doc
  } finally { fs.closeSync(fd) }
}

function replay(dir, id, pos, repositoryId) {
  const events = []
  let gap = false
  for (const [i, stage] of stages.entries()) {
    const doc = dir ? readEntry(join(dir, String(i + 1) + '.json')) : null
    if (doc === null) { gap = true; continue }
    const e = doc?.event
    if (gap || !e || Object.keys(e).sort().join() !== 'admissionProofId,at,branch,checkoutId,generation,id,leaseCommit,mainSha,manifestOid,prev,repository,repositoryId,stage' ||
        e.id !== id || e.branch !== pos.branch || e.repository !== repository || e.repositoryId !== repositoryId ||
        e.checkoutId !== pos.checkoutId || !key(e.admissionProofId) || !key(e.generation) ||
        (i && e.generation !== events[0].event.generation) || e.stage !== stage || !oid(e.mainSha) ||
        !oid(e.manifestOid) || !oid(e.leaseCommit) || !Number.isSafeInteger(e.at) || e.at < 0 ||
        e.prev !== (events.at(-1)?.hash ?? null) || (i && e.manifestOid !== events[0].event.manifestOid) ||
        doc.hash !== digest(JSON.stringify(e))) deny('invalid_entry')
    events.push(doc)
  }
  return events
}

function append(dir, n, event) {
  const tmp = join(dir, 'pending-' + randomUUID())
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify({ event, hash: digest(JSON.stringify(event)) }) + '\n')
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    try { fs.linkSync(tmp, join(dir, String(n) + '.json')) }
    catch (e) { if (e.code === 'EEXIST') deny('concurrent_change'); throw e }
    const dfd = fs.openSync(dir, C.O_RDONLY | C.O_DIRECTORY)
    try { fs.fsyncSync(dfd) } finally { fs.closeSync(dfd) }
  } finally { fs.unlinkSync(tmp) }
}

function view(id, events) {
  return Object.freeze({ id, localStage: events.at(-1)?.event.stage ?? 'unrecorded', sequence: events.length })
}

// readAdmission must independently verify fresh enforced main+immutable manifest,
// complete receipts and nonoverlap. readOwnLease must independently read the
// authoritative remote v2 ref AFTER acquisition and check cutover + holder using
// this station's existing identity. Existing checkMany().mine alone is insufficient:
// compare the record's branch digest too. Return only the test-documented fields,
// never a token. Both readers independently attest the configured immutable GitHub
// repository ID, slug, checkout binding and the same current main/admission proof.
// The host checks remote ownership by immutable ID; a local URL is not itself proof.
// Generation is an authenticated acquisition identifier: unchanged throughout renewals,
// distinct on every release/expiry and reacquisition, even by the same holder.
// If authoritative generation/proof data is not available, do NOT adapt the
// current v2 checkMany/read timestamp/expiry/renewal SHA into an approximation.
// No production generation reader is provided here. inspect() is historical only.
export function createTaskIntakeSidecar({ root, repositoryId, readAdmission, readOwnLease, now = Date.now }) {
  if (!repoId(repositoryId)) deny('repository_identity_required') // pinned trusted host configuration, never a CLI input
  if (typeof readAdmission !== 'function' || typeof readOwnLease !== 'function' || typeof now !== 'function') deny('authority_required')
  root = fs.realpathSync(root)
  return Object.freeze({
    inspect(id) {
      if (!safeId(id)) deny('invalid_task')
      const pos = position(root)
      return view(id, replay(location(pos, id, false), id, pos, repositoryId))
    },
    async record(id, stage) {
      if (!safeId(id) || !stages.includes(stage)) deny('invalid_transition')
      const pos = position(root, id)
      const start = now()
      const request = Object.freeze({ id, branch: pos.branch })
      let a, l
      try { a = await readAdmission(request); l = await readOwnLease(request) }
      catch { deny('authority_unavailable') }
      const end = now()
      const fresh = t => Number.isSafeInteger(start) && Number.isSafeInteger(end) && Number.isSafeInteger(t) &&
        start >= 0 && start <= t && t <= end && end - start <= 30_000
      const mainSha = own(a, 'mainSha'), manifestOid = own(a, 'manifestOid'), leaseCommit = own(l, 'commit')
      const admissionProofId = own(a, 'admissionProofId'), generation = own(l, 'generation')
      const bound = k => own(k, 'repository') === repository && own(k, 'repositoryId') === repositoryId &&
        own(k, 'checkoutId') === pos.checkoutId && own(k, 'mainSha') === pos.mainSha
      if (!bound(a) || !key(admissionProofId) || manifestOid !== pos.manifestOid || own(a, 'id') !== id || own(a, 'status') !== 'ready' || !oid(mainSha) || !oid(manifestOid) ||
          !fresh(own(a, 'checkedAt'))) deny('admission_not_verified')
      if (!bound(l) || own(l, 'admissionProofId') !== admissionProofId || !key(generation) || own(l, 'id') !== id || own(l, 'mode') !== 'git-v2' || own(l, 'cutoverVerified') !== true ||
          own(l, 'ownerVerified') !== true || own(l, 'ref') !== 'refs/heads/eng-claim-v2/' + digest(id) ||
          own(l, 'branchDigest') !== digest('eng-claim-branch-v2:' + pos.branch) ||
          !oid(leaseCommit) || !fresh(own(l, 'checkedAt')) || !Number.isSafeInteger(own(l, 'expiry')) ||
          own(l, 'expiry') <= end) deny('lease_not_verified')
      const finalPos = position(root, id)
      if (finalPos.checkoutId !== pos.checkoutId || finalPos.branch !== pos.branch ||
          finalPos.mainSha !== mainSha || finalPos.manifestOid !== manifestOid) deny('worktree_changed')
      let dir = location(pos, id, false)
      const events = replay(dir, id, pos, repositoryId)
      if (events.length && events[0].event.generation !== generation) deny('lease_generation_changed')
      if (events.length && events[0].event.manifestOid !== manifestOid) deny('definition_changed')
      const index = stages.indexOf(stage)
      if (events.length > 0 && index === events.length - 1) return view(id, events)
      if (index !== events.length) deny('invalid_transition')
      const at = now()
      if (!Number.isSafeInteger(at) || at < end || at - start > 30_000 || at >= own(l, 'expiry')) deny('proof_expired')
      dir ??= location(pos, id, true)
      append(dir, index + 1, { id, branch: pos.branch, stage, repository, repositoryId, checkoutId: pos.checkoutId,
        mainSha, manifestOid, admissionProofId, leaseCommit, generation, at, prev: events.at(-1)?.hash ?? null })
      return view(id, replay(dir, id, pos, repositoryId))
    },
  })
}
