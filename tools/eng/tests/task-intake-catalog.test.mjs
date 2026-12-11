import test from 'node:test'
import assert from 'node:assert/strict'
import { projectTaskIntakeCatalog as catalog } from '../lib/task-intake-catalog.mjs'

const mainSha = 'a'.repeat(40)
const id = 'FRZ09-UI-MOBILE-AUTOSAVE'
function sample() {
  const definition = { id, title: '手机自动保存', kind: 'feature', priority: 'P1', deps: ['FRZ-09'], accept: '复用原按钮并验证同页返回' }
  const row = { mainSha, type: 'blob', mode: '100644', path: '.eng/task-intake/' + id + '.json', source: JSON.stringify(definition) }
  const legacy = { mainSha, tasks: { 'FRZ-09': { id: 'FRZ-09', status: 'completed', notes: ['private historical metadata'], claimed_by: 'never exported' } } }
  const proof = { mainSha, freshOriginMain: true, immutableDefinitionsVerified: true, policyRequiredAndEnforced: true, independentReviewRequiredAndEnforced: true, receiptsCompleteAndVerified: true }
  return { mainSha, legacy, manifests: [row], receipts: [], proof }
}
test('a proven catalog row is scoped, immutable and independent of private legacy rows', () => {
  const x = sample(); const before = JSON.stringify(x)
  const rows = catalog(x)
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'ready')
  assert.deepEqual(Object.keys(rows[0]).sort(), ['id','title','kind','priority','deps','accept','status'].sort())
  assert.equal(JSON.stringify(x), before); assert.ok(Object.isFrozen(rows) && Object.isFrozen(rows[0]) && Object.isFrozen(rows[0].deps))
  assert.doesNotMatch(JSON.stringify(rows), /private historical metadata|never exported/)
})
test('without matched review+policy enforcement nothing is admitted', () => {
  const x = sample()
  assert.equal(catalog({ ...x, proof: undefined })[0].status, 'candidate')
  assert.equal(catalog({ ...x, proof: Object.create(x.proof) })[0].status, 'candidate')
  for (const key of Object.keys(x.proof)) {
    for (const bad of [false, undefined, 'true']) assert.equal(catalog({ ...x, proof: { ...x.proof, [key]:bad } })[0].status, 'candidate')
  }
})
test('one corroborated receipt means delivered, never completed or ready; malformed receipt fails closed', () => {
  const x = sample(); const item = { id, status:'delivered', mainSha }
  assert.equal(catalog({ ...x, receipts:[item] })[0].status, 'delivered')
  assert.equal(catalog({ ...x, receipts:[item], proof:undefined })[0].status, 'candidate')
  for (const receipts of [[item,item], [{...item,id:'OTHER'}], [{...item,status:'completed'}], [{...item, mainSha:'b'.repeat(40)}]]) {
    assert.throws(() => catalog({...x, receipts}), {code:'intake_receipt'})
  }
})
test('path, pin, blob mode and whole-batch integrity cannot be substituted', () => {
  const x=sample(), row=x.manifests[0]
  for (const kwargs of [{ type:'tree' }, { mode:'120000' }, { mode:'100755' }, { mainSha:'b'.repeat(40) }]) {
    assert.throws(() => catalog({...x, manifests:[row,{...row,...kwargs}]}), {code:'intake_tree_entry'})
  }
  assert.throws(() => catalog({...x, legacy:{...x.legacy, mainSha:'b'.repeat(40)}}), {code:'intake_baseline'})
  assert.throws(() => catalog({...x, manifests:[{...row,path:'../other.json'}]}))
  assert.throws(() => catalog({...x, manifests:[row,row]}), {code:'intake_collision'})
})
test('only the finished FRZ-09 anchor and approved pilot namespace can supply candidates', () => {
  for (const p of [undefined,{id:'FRZ-09',status:'ready'},{id:'OTHER',status:'completed'}]) {
    const x=sample(); x.legacy.tasks['FRZ-09']=p
    assert.throws(() => catalog(x), {code:'intake_parent'})
  }
  const x=sample(), row=x.manifests[0], d=JSON.parse(row.source)
  for(const deps of [[],['UNKNOWN'],['FRZ-09','OTHER']]) {
    assert.throws(() => catalog({...x,manifests:[{...row,source:JSON.stringify({...d,deps})}]}), {code:'intake_pilot_scope'})
  }
  const outside='OTHER-UI-PILOT'
  assert.throws(() => catalog({...x,manifests:[{...row,path:'.eng/task-intake/'+outside+'.json',source:JSON.stringify({...d,id:outside})}]}), {code:'intake_pilot_scope'})
  x.legacy.tasks[id.toLowerCase()]={id:id.toLowerCase(),status:'ready'}
  assert.throws(() => catalog(x), {code:'intake_collision'})
})
