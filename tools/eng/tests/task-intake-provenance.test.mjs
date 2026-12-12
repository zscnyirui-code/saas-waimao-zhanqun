import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { inspectTaskIntakeProvenance } from '../lib/task-intake-provenance.mjs'

const h = (data, algo = 'sha256') => createHash(algo).update(data).digest('hex')
const digest = o => h(JSON.stringify(o))
const taskId = 'EXAMPLE-DESIGN-1'
const oid = i => i.toString(16).padStart(40, '0')
function fixture() {
  const bytes = Buffer.from(JSON.stringify({ id:taskId, title:'示例任务', kind:'feature', priority:'P1', deps:[], accept:'确认示例状态。' }))
  const intent = { type:'intake/intent/v2', repositoryId:'100', baseRepositoryId:'100', headRepositoryId:'100', baseRef:'refs/heads/main', ownerId:'101', validatorSha256:h('test-validator'), taskId, action:'add-task-manifest', path:'.eng/task-intake/' + taskId + '.json', mode:'100644', blob:h(Buffer.concat([Buffer.from('blob ' + bytes.length + '\0'),bytes]), 'sha1'), sha256:h(bytes), pr:'22', authorId:'102', base:oid(1), head:oid(2), headParents:[oid(1)], headTree:oid(12) }
  const bind = digest(intent)
  const observation = { type:'intake/main-observation/v2', intent:bind, repositoryId:intent.repositoryId, pr:intent.pr, base:intent.base, head:intent.head, merge:oid(3), mergeParents:[intent.base], mergeTree:intent.headTree, mergedById:'105', mergedAt:2000, finalHeadAt:1000, lastPolicyInputAt:1450, baseEntry:'absent', mergeChange:'single-regular-add', path:intent.path, mode:'100644', mergeBlob:intent.blob, main:oid(4), mainTree:oid(14), mainBlob:intent.blob, observedAt:2200, history:[[oid(4),oid(3),oid(14),'100644',intent.blob]] }
  const review = { type:'intake/review/v2', intent:bind, head:intent.head, actorId:'103', reviewId:'301', decision:'approved', at:1400 }
  const owner = { type:'intake/owner/v2', intent:bind, head:intent.head, actorId:'101', eventId:'302', decision:'authorized-exact-intent', at:1450 }
  const job = (policy) => ({ type:policy?'intake/policy/v2':'intake/ci/v2', intent:bind, repositoryId:intent.repositoryId, pr:intent.pr, base:intent.base, head:intent.head, appId:'104', workflowId:policy?'202':'201', workflowPath:'.github/workflows/agents-' + (policy?'policy':'ci') + '.yml', workflowRevision:policy?oid(8):oid(7), event:policy?'pull_request_target':'pull_request', runId:policy?'502':'501', attempt:1, jobId:policy?'602':'601', name:policy?'agents-policy':'agents-ci', conclusion:'success', startedAt:1500, completedAt:1900 })
  const records = { intent, 'main-observation':observation, review, owner, ci:job(false), policy:job(true) }
  const pins = { taskId, main:observation.main, mainTree:observation.mainTree, merge:observation.merge, repositoryId:'100', ownerId:'101', authorId:'102', mergedById:'105', validatorSha256:h('test-validator'), reviewerId:'103', appId:'104', ciWorkflowId:'201', policyWorkflowId:'202', ciWorkflowRevision:oid(7), policyWorkflowRevision:oid(8), digests:{} }
  for (const [k,v] of Object.entries(records)) pins.digests[k] = digest(v)
  return { records, pins, bytes }
}
const inspect = (f) => inspectTaskIntakeProvenance(f.pins, Object.fromEntries(Object.entries(f.records).map(([k,v]) => [k,JSON.stringify(v)])), f.bytes)
const unresolved = { status:'unresolved', authorizes:false }
const consistent = { status:'consistent-only', authorizes:false }
function rejected(change, refresh = true) {
  const f = fixture(); change(f)
  if (refresh) {
    // When mutating a intent, intentionally refresh cross-role hashes too: each
    // invalid intent must fail on its own semantics, not merely on a stale digest.
    const original = fixture().pins.digests.intent
    const updated = f.records.intent ? digest(f.records.intent) : null
    if (updated && updated !== original) for (const k of ['main-observation','review','owner','ci','policy']) {
      if (f.records[k]?.intent === original) f.records[k].intent = updated
    }
    for (const [k,v] of Object.entries(f.records)) f.pins.digests[k] = digest(v)
  }
  assert.deepEqual(inspect(f), unresolved)
}
test('consistent external observations remain NON-authoritative; output contains no receipt ID, lease, mutation or task text', () => {
  const f = fixture(), result = inspect(f)
  assert.deepEqual(result, consistent); assert.equal(Object.isFrozen(result),true)
  assert.deepEqual(inspect(f),result)
})
test('missing or cross-bound external anchors, manifest type/bytes or intent reject', () => {
  for (const key of ['intent','main-observation','review','owner','ci','policy']) {
    rejected(f => { delete f.records[key] })
    rejected(f => { delete f.pins.digests[key] },false)
    rejected(f => { f.pins.digests[key] = h('unexpected') },false)
  }
  for (const key of ['validatorSha256','reviewerId','repositoryId','ownerId','appId','ciWorkflowId','policyWorkflowRevision']) rejected(f => { delete f.pins[key] })
  rejected(f => { f.pins.taskId = 'ANOTHER' }); rejected(f => { f.pins.main = oid(99) })
  rejected(f => { f.bytes = Buffer.concat([f.bytes,Buffer.from(' ')]) }); rejected(f => { f.bytes = Buffer.alloc(8200,65) })
  for (const [key,value] of [['repositoryId',100],['baseRepositoryId','104'],['headRepositoryId','106'],['baseRef','refs/heads/v2'],['authorId','201'],['action','modify'],['headParents',[oid(9)]],['ownerId','0101'],['base',oid(0)],['mode','120000'],['path','.eng/task-intake/DIFFERENT.json'],['blob',oid(90)],['sha256',h('another')]]) rejected(f => { f.records.intent[key]=value })
  rejected(f => { f.records.intent.path = 'docs/nothing' })
})
test('independent review and explicitly scoped owner action on the final revision are separate, time-bound observations', () => {
  for (const [part,key,v] of [['review','actorId','102'],['review','head',oid(55)],['review','decision','dismissed'],['review','at',999],['review','at',2001],['review','intent',h('other')],['owner','actorId','103'],['owner','decision','merged'],['owner','head',oid(55)],['owner','at',1800],['owner','at',2001]]) rejected(f => { f.records[part][key]=v })
  rejected(f => { f.pins.reviewerId = f.records.review.actorId = '102' })
})
test('checks cannot move between repositories, events, revisions, attempts, jobs or PRs', () => {
  for (const role of ['ci','policy']) {
    for (const [key,v] of [['intent',h('else')],['repositoryId','105'],['pr','23'],['head',oid(33)],['base',oid(34)],['workflowRevision',oid(77)],['workflowPath','other'],['event','push'],['appId','999'],['workflowId','999'],['name','unrelated'],['runId','0'],['jobId','-1'],['attempt',0],['conclusion','skipped'],['startedAt',1901],['completedAt',2100]]) rejected(f => { f.records[role][key]=v })
  }
  rejected(f => { f.records.policy.runId = f.records.ci.runId })
  rejected(f => { f.records.policy.jobId = f.records.ci.jobId })
  rejected(f => { f.records.policy.type = f.records.ci.type })
  rejected(f => { f.records.policy.attempt = 2 },false)
})
test('strict bounded canonical JSON rejects duplicate fields, trailing values, unexpected structure and content, with no echo', () => {
  const f=fixture(), strings=Object.fromEntries(Object.entries(f.records).map(([k,v])=>[k,JSON.stringify(v)]))
  for(const x of [strings.review.replace('{','{"head":"duplicate",'), strings.review+'\n', '[]', '{"untrusted":"detail"}', strings.review + '0', ' '.repeat(5000)]) {
    const p={ ...f.pins,digests:{...f.pins.digests,review:h(x)} }
    assert.deepEqual(inspectTaskIntakeProvenance(p,{...strings,review:x},f.bytes),unresolved)
  }
  rejected(f=>{f.records.ci.extra='detail'}); rejected(f=>{f.records.extra='no additional role'})
})

test('pre-merge intent and its original approvals/checks survive two successive main observations unchanged', () => {
  const f = fixture()
  assert.deepEqual(inspect(f),consistent)
  const before = ['intent','review','owner','ci','policy'].map(k => f.pins.digests[k])
  const o = f.records['main-observation']
  const initialObservation = f.pins.digests['main-observation']
  o.history.push([oid(5),o.main,oid(15),'100644',f.records.intent.blob])
  o.main = f.pins.main = oid(5); o.mainTree = f.pins.mainTree = oid(15); o.observedAt = 2300
  f.pins.digests['main-observation'] = digest(o)
  assert.notEqual(f.pins.digests['main-observation'],initialObservation)
  assert.deepEqual(['intent','review','owner','ci','policy'].map(k => digest(f.records[k])),before)
  assert.deepEqual(inspect(f),consistent)
  // First observation may be made at the merge itself; no invented post-merge hop is required.
  o.main = f.pins.main = o.merge; o.mainTree = f.pins.mainTree = o.mergeTree; o.history = []
  f.pins.digests['main-observation'] = digest(o)
  assert.deepEqual(inspect(f),consistent)
})
test('post-merge observer rejects an unrelated snapshot, basis, path, tree, parent chain or historical readback', () => {
  for (const [key,value] of [['intent',h('foreign intent')],['repositoryId','999'],['pr','99'],['head',oid(55)],['base',oid(99)],['merge',oid(18)],
    ['mergeParents',[oid(6)]],['mergeParents',[oid(1),oid(2)]],['mergeTree',oid(15)],['mergedById','999'],['main',oid(5)],['mainTree',oid(17)],
    ['finalHeadAt',1700],['lastPolicyInputAt',1750],['mergedAt',1800],['observedAt',1900],['baseEntry','present'],['mergeChange','modified'],
    ['path','other'],['mode','120000'],['mergeBlob',oid(18)],['mainBlob',oid(19)],['history',[]],['history','invalid']]) {
    rejected(f=>{ f.records['main-observation'][key]=value })
  }
  for (const [slot,value] of [[0,oid(7)],[1,oid(7)],[2,oid(15)],[3,'120000'],[4,oid(77)]]) {
    rejected(f=>{f.records['main-observation'].history[0][slot]=value})
  }
  rejected(f=>{const o=f.records['main-observation']; o.history.unshift([oid(9),o.merge,oid(50),'100644',oid(99)])
    o.history[1][1]=oid(9)})
  rejected(f=>{const o=f.records['main-observation']; o.history.push([o.main,o.main,o.mainTree,'100644',o.mainBlob])})
  rejected(f=>{f.records.intent.mergedAt=2000})
  rejected(f=>{f.records.review.intent=f.pins.digests['main-observation']})
})

test('known Git object kinds must be disjoint even when every matching external pin is refreshed', () => {
  const mainTree = (f,id) => {
    const o = f.records['main-observation']
    f.pins.mainTree = o.mainTree = o.history[0][2] = id
  }
  rejected(f => { mainTree(f,f.pins.main) })
  rejected(f => { mainTree(f,f.records.intent.blob) })
  // A root tree also cannot equal a pinned workflow revision (another known commit).
  rejected(f => { mainTree(f,f.pins.ciWorkflowRevision) })
  // Reject an intermediate tree re-used as a later commit, not just endpoint collisions.
  rejected(f => {
    const o = f.records['main-observation']
    o.history.unshift([oid(66),o.merge,o.main,'100644',o.mainBlob]); o.history[1][1]=oid(66)
  })
  // A valid manifest blob cannot be a PR commit, even if both roles carry matching pins.
  rejected(f => { f.records.ci.workflowRevision=f.pins.ciWorkflowRevision=f.records.intent.blob })
  // Trees may recur without changing kind (e.g. identical root content), and a
  // workflow revision may equal the candidate head when both are commits.
  const f=fixture(); mainTree(f,f.records.intent.headTree)
  f.pins.ciWorkflowRevision=f.records.ci.workflowRevision=f.records.intent.head
  f.pins.digests.ci=digest(f.records.ci)
  f.pins.digests['main-observation']=digest(f.records['main-observation'])
  assert.deepEqual(inspect(f),consistent)
})
test('the exact head parent list has one member equal to base, never a second parent or a scalar', () => {
  for (const value of [[oid(1),oid(23)],[oid(1),oid(1)],[],[oid(23)],oid(1)]) {
    rejected(f => { f.records.intent.headParents=value })
  }
})
