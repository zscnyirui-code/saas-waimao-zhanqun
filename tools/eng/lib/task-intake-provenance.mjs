// Offline format and binding check only. No IO, keys, signatures, Git/GitHub requests or writes.
// "pins" are already-authenticated, independently obtained host inputs, NOT a PR file or
// environment/CLI choices. Each role digest is SHA-256 over its exact bounded JSON text.
// A candidate can manufacture a consistent packet AND matching digests. Therefore even a
// fully consistent packet is NOT evidence of authorization, readiness, or an admissionProofId.
// A real verifier must independently authenticate the issuer/actual executable validator,
// owner approval, final effective independent review, full latest eligible workflow attempts,
// exact Git trees/history, same-repo PR association, fresh main, and applicable policy/receipts.
// An intent is available before review/CI: nothing in its bytes names the merger, merge
// commit, effective final label/edit time, latest main, or observation. Current-main evidence
// can rotate without invalidating a pre-merge signature. No v1 fallback is accepted.
// This module must not be used as a substitute for that verifier or the existing gates.
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { parseTaskIntakeManifest } from './task-intake-manifest.mjs'

const unresolved = Object.freeze({ status:'unresolved', authorizes:false })
const consistent = Object.freeze({ status:'consistent-only', authorizes:false })
const roles = ['intent','main-observation','review','owner','ci','policy']
const fields = {
  intent:'type repositoryId baseRepositoryId headRepositoryId baseRef ownerId validatorSha256 taskId action path mode blob sha256 pr authorId base head headParents headTree',
  'main-observation':'type intent repositoryId pr base head merge mergeParents mergeTree mergedById mergedAt finalHeadAt lastPolicyInputAt baseEntry mergeChange path mode mergeBlob main mainTree mainBlob observedAt history',
  review:'type intent head actorId reviewId decision at',
  owner:'type intent head actorId eventId decision at',
  job:'type intent repositoryId pr base head appId workflowId workflowPath workflowRevision event runId attempt jobId name conclusion startedAt completedAt',
}
const config = 'taskId main mainTree merge repositoryId ownerId authorId mergedById validatorSha256 reviewerId appId ciWorkflowId policyWorkflowId ciWorkflowRevision policyWorkflowRevision digests'
const plain = o => o !== null && typeof o === 'object' && [null,Object.prototype].includes(Object.getPrototypeOf(o))
const exact = (o,keys) => plain(o) && Reflect.ownKeys(o).length === keys.length &&
  keys.every(k => {const d = Object.getOwnPropertyDescriptor(o,k); return d && d.enumerable && Object.hasOwn(d,'value')})
const u64 = x => typeof x === 'string' && /^[1-9][0-9]{0,19}$/.test(x) && (x.length < 20 || x <= '18446744073709551615')
const digest = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x) && !/^0+$/.test(x)
const gitOid = x => typeof x === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x) && !/^0+$/.test(x)
const positive = x => Number.isSafeInteger(x) && x > 0
const hash = (b,alg = 'sha256') => createHash(alg).update(b).digest('hex')
function read(role, raw, anchor) {
  if (typeof raw !== 'string' || raw.length > 4096 || Buffer.byteLength(raw,'utf8') > 4096 || !digest(anchor) || hash(raw) !== anchor) return null
  const data = JSON.parse(raw)
  const keys = (fields[role] || fields.job).split(' ')
  // Complete deterministic encoding (including key order), not a JSON equivalence test.
  // Escaped/duplicate keys, ignored metadata, non-canonical integers and extra bytes are refused.
  if (!exact(data,keys) || JSON.stringify(Object.fromEntries(keys.map(k => [k,data[k]]))) !== raw ||
      data.type !== 'intake/' + role + '/v2') return null
  return data
}
function inspect(pins,records,manifestBytes) {
  if (!exact(pins,config.split(' ')) || !exact(records,roles) || !exact(pins.digests,roles)) return unresolved
  if (![pins.repositoryId,pins.ownerId,pins.authorId,pins.mergedById,pins.reviewerId,pins.appId,pins.ciWorkflowId,pins.policyWorkflowId].every(u64) ||
      pins.ciWorkflowId === pins.policyWorkflowId || ![pins.main,pins.mainTree,pins.merge,pins.ciWorkflowRevision,pins.policyWorkflowRevision].every(gitOid) ||
      !digest(pins.validatorSha256) || typeof pins.taskId !== 'string' || pins.taskId.length > 64 ||
      !(manifestBytes instanceof Uint8Array) || manifestBytes.byteLength > 8192) return unresolved
  const parsed = roles.map(k => read(k,records[k],pins.digests[k]))
  if (parsed.some(r => r === null)) return unresolved
  const [s,o,review,owner,ci,policy] = parsed
  if (s.repositoryId !== pins.repositoryId || s.baseRepositoryId !== s.repositoryId || s.headRepositoryId !== s.repositoryId ||
      s.baseRef !== 'refs/heads/main' || s.authorId !== pins.authorId || s.ownerId !== pins.ownerId || s.validatorSha256 !== pins.validatorSha256 ||
      s.taskId !== pins.taskId || s.action !== 'add-task-manifest' || s.mode !== '100644' ||
      s.path !== '.eng/task-intake/' + s.taskId + '.json' || ![s.pr,s.authorId].every(u64) ||
      ![s.base,s.head,s.headTree,s.blob].every(x => gitOid(x) && x.length === pins.main.length) ||
      !Array.isArray(s.headParents) || s.headParents.length !== 1 || s.headParents[0] !== s.base ||
      s.base === s.head || !digest(s.sha256)) return unresolved
  const bytes = Buffer.from(manifestBytes)
  if (parseTaskIntakeManifest(s.path,bytes).id !== s.taskId || hash(bytes) !== s.sha256 ||
      hash(Buffer.concat([Buffer.from('blob ' + bytes.length + '\0'),bytes]),s.blob.length === 40 ? 'sha1' : 'sha256') !== s.blob) return unresolved
  const bound = r => r.intent === pins.digests.intent && r.head === s.head
  // Future facts exist ONLY in the separately pinned observation. This narrow v2 format
  // represents a single-parent squash of a one-parent candidate, with identical head
  // and merge result trees. ARBITRARY merge/rebase topologies are not inferred.
  if (!bound(o) || o.repositoryId !== s.repositoryId || o.pr !== s.pr || o.base !== s.base ||
      o.merge !== pins.merge || o.main !== pins.main || o.mainTree !== pins.mainTree || o.mergedById !== pins.mergedById ||
      ![o.merge,o.main,o.mainTree].every(x => gitOid(x) && x.length === s.head.length) ||
      [s.base,s.head].includes(o.merge) || [s.base,s.head].includes(o.main) || o.mergeTree !== s.headTree ||
      !Array.isArray(o.mergeParents) || o.mergeParents.length !== 1 || o.mergeParents[0] !== s.base ||
      o.baseEntry !== 'absent' || o.mergeChange !== 'single-regular-add' || o.path !== s.path ||
      o.mode !== s.mode || o.mergeBlob !== s.blob || o.mainBlob !== s.blob ||
      ![o.finalHeadAt,o.lastPolicyInputAt,o.mergedAt,o.observedAt].every(positive) ||
      o.finalHeadAt > o.lastPolicyInputAt || o.lastPolicyInputAt >= o.mergedAt || o.observedAt < o.mergedAt) return unresolved
  // Each normalized intermediate witness is [commit, first-parent, tree, mode, path blob].
  // The source adapter, not this bounded consistency parser, verifies real commit/tree
  // objects and a complete first-parent walk. Gaps, changes, loops, and oversized
  // observations are unresolved; no fallback from unverified history to a current blob.
  if (!Array.isArray(o.history) || o.history.length > 16) return unresolved
  const seen = new Set([s.base,s.head,o.merge])
  const trees = new Set([s.headTree,o.mainTree])
  let last = o.merge, tree = o.mergeTree
  for (const step of o.history) {
    if (!Array.isArray(step) || step.length !== 5) return unresolved
    const [commit,parent,nextTree,mode,blob] = step
    if (![commit,nextTree].every(x => gitOid(x) && x.length === s.head.length) ||
        seen.has(commit) || parent !== last || mode !== s.mode || blob !== s.blob) return unresolved
    seen.add(commit); trees.add(nextTree); last = commit; tree = nextTree
  }
  if (last !== o.main || tree !== o.mainTree) return unresolved
  // A Git OID determines its object kind. Matching committed trees (or a
  // workflow revision that is also a PR commit) may recur WITHIN their kind.
  // Validate all roles after walking to catch collisions with later witnesses.
  const commits = new Set([...seen,pins.ciWorkflowRevision,pins.policyWorkflowRevision])
  if (commits.has(s.blob) || trees.has(s.blob) || [...trees].some(id => commits.has(id))) return unresolved
  const prior = t => positive(t) && t >= o.finalHeadAt && t < o.mergedAt
  if (!bound(review) || review.actorId !== pins.reviewerId || review.actorId === s.authorId ||
      !u64(review.reviewId) || review.decision !== 'approved' || !prior(review.at) ||
      !bound(owner) || owner.actorId !== pins.ownerId || !u64(owner.eventId) ||
      owner.decision !== 'authorized-exact-intent' || !prior(owner.at)) return unresolved
  for (const [name,j] of [['ci',ci],['policy',policy]]) {
    if (!bound(j) || j.repositoryId !== s.repositoryId || j.pr !== s.pr || j.base !== s.base || j.appId !== pins.appId ||
        j.workflowId !== pins[name+'WorkflowId'] || j.workflowRevision !== pins[name+'WorkflowRevision'] ||
        j.workflowRevision.length !== s.head.length || j.workflowPath !== '.github/workflows/agents-' + name + '.yml' ||
        j.event !== (name === 'ci' ? 'pull_request' : 'pull_request_target') || j.name !== 'agents-' + name ||
        !u64(j.runId) || !u64(j.jobId) || !positive(j.attempt) || j.conclusion !== 'success' ||
        !prior(j.startedAt) || !prior(j.completedAt) || j.completedAt < j.startedAt) return unresolved
  }
  if (policy.startedAt < o.lastPolicyInputAt || policy.startedAt < owner.at || ci.runId === policy.runId || ci.jobId === policy.jobId) return unresolved
  return consistent
}

/** Compare already-normalized, host-pinned observations. Neither result permits work. */
export function inspectTaskIntakeProvenance(pins,records,manifestBytes) {
  try { return inspect(pins,records,manifestBytes) } catch { return unresolved }
}
