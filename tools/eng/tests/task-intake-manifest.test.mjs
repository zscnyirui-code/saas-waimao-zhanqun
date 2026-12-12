import test from 'node:test'
import assert from 'node:assert/strict'
import { isTaskIntakePath, parseTaskIntakeManifest } from '../lib/task-intake-manifest.mjs'

const id = 'FRZ09-UI-STATIC'
const path = '.eng/task-intake/' + id + '.json'
const base = { id, title: '390px 静态浏览', kind: 'feature', priority: 'P1', deps: ['FRZ-09'], accept: '三张示例图按原顺序展示。' }
const src = (updates = {}) => JSON.stringify({ ...base, ...updates })
const parse = (updates = {}) => parseTaskIntakeManifest(path, src(updates))
const rejects = (fn, code) => assert.throws(fn, e => e instanceof TypeError && e.code === code)

test('accepts deterministic plain JSON; output and dependencies are immutable', () => {
  assert.deepEqual(parse(), base)
  assert.deepEqual(parseTaskIntakeManifest(path, Buffer.from(JSON.stringify(base, null, 2) + '\n')), base)
  const result = parse({ deps: [] })
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.deps))
  assert.throws(() => result.deps.push('A'), TypeError)
  assert.throws(() => { result.title = 'replacement' }, TypeError)
})

test('uses an exact portable path, without normalization', () => {
  assert.equal(isTaskIntakePath(path), true)
  for (const invalid of [null, '../' + path, './' + path, '/' + path, path + '\n', path + '/x', path + '.json',
    path.replaceAll('/', '\\'), path.replace(id, id.toLowerCase()), path.replace('.json','.JSON'),
    path.replace(id, 'ONE/TWO'), path.replace(id, 'ONE%2FTWO'), path.replace(id, 'A..B'),
    path.replace(id, 'NUL.A'), path.replace(id, 'ＡBC')]) {
    assert.equal(isTaskIntakePath(invalid), false)
    rejects(() => parseTaskIntakeManifest(invalid, src()), 'intake_path')
  }
  rejects(() => parse({ id:'FRZ09-OTHER' }), 'intake_id')
})

test('rejects object shape, unknown metadata, execution hooks and missing keys', () => {
  for (const name of Object.keys(base)) {
    const item = { ...base }; delete item[name]
    rejects(() => parseTaskIntakeManifest(path, JSON.stringify(item)), 'intake_fields')
  }
  for (const text of ['null','[]','false',JSON.stringify({...base, script:'placeholder'}),JSON.stringify({...base, status:'completed'}),
    JSON.stringify({...base, assignee:'placeholder'}),src().replace('{','{"__proto__":{},')]) {
    rejects(() => parseTaskIntakeManifest(path, text), 'intake_fields')
  }
})

test('strict JSON, original and escaped duplicate keys are rejected without leaking input', () => {
  for (const text of ['','//comment\n'+src(),src()+'{}',src().replace('}',',}'),'\uFEFF'+src()]) {
    rejects(() => parseTaskIntakeManifest(path, text), 'intake_json')
  }
  for (const extra of ['"id":"OTHER",', '"\\u0069d":"OTHER",']) {
    rejects(() => parseTaskIntakeManifest(path, '{'+extra+src().slice(1)), 'intake_duplicate_key')
  }
  assert.equal(parse({ title:'原文含有 "id":、方括号 [] 和冒号：仍然是文本' }).id, id)
  rejects(() => parseTaskIntakeManifest(path, Buffer.from([0xc3,0x28])), 'intake_encoding')
  rejects(() => parseTaskIntakeManifest(path, { ...base }), 'intake_source')
  rejects(() => parseTaskIntakeManifest(path, ' '.repeat(8193)), 'intake_size')
})

test('keeps task type and priority in repository enums', () => {
  for (const kind of ['infra','freeze','module','chain','feature','fix','review','ops']) assert.equal(parse({kind}).kind,kind)
  for (const priority of ['P0','P1','P2','P3']) assert.equal(parse({priority}).priority, priority)
  for (const kind of [null,'Feature','shell']) rejects(() => parse({kind}), 'intake_kind')
  for (const priority of [1, 'P4', 'p2']) rejects(() => parse({priority}), 'intake_priority')
})

test('deps require at most 32 unique canonical IDs, never itself', () => {
  for (const deps of [null, 'A', ['B','B'], [id], ['bad'], ['A/B'], ['PRN'], Array.from({length:33},(_,i)=>'D-'+i)]) {
    rejects(() => parse({deps}), 'intake_deps')
  }
  const deps = Array.from({length:32},(_,i)=>'D-'+i)
  assert.deepEqual(parse({deps}).deps, deps)
})

test('bounds plain visible single-line metadata, rejecting controls and unpaired surrogates', () => {
  for (const title of [true,'','  ',' title','title ', 'two\nlines','x\u202ey', 'x\u0000y','x\uD800y','A'.repeat(161)]) {
    rejects(() => parse({title}), 'intake_text')
  }
  for (const accept of [[], '', 'a\tb', 'a\u2029b', '字'.repeat(1201)]) rejects(() => parse({accept}), 'intake_text')
  assert.equal(parse({title:'字'.repeat(160), accept:'字'.repeat(1200)}).title.length,160)
})

test('rejects obvious private data or executable formats without echoing it; not a universal PII detector', () => {
  const secret = 'gh'+'p_'+'x'.repeat(28)
  for (const value of [secret,'contact qa@example.invalid', '+1 (202) 555-0109', 'US example: 000-00-0000',
    'ENG_CLAIMS_GIT_TOKEN=example', '-----BEGIN '+'PRIVATE KEY-----', 'Bearer '+ 'a'.repeat(20)]) {
    assert.throws(() => parse({accept:value}), e => e.code === 'intake_sensitive' && !e.message.includes(value))
  }
  for (const accept of ['<script>demo</script>', '<b>value</b>', '`demo`', '${placeholder}', '$(placeholder)', 'javascript:example']) {
    rejects(() => parse({accept}), 'intake_text')
  }
})
