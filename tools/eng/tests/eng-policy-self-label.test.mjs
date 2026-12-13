// 3.17（所有者 2026-12-12）：会话可以自己贴 agents:manual；锁定的测试与锁定清单贴了也不放行；labelers 名单。
import test from 'node:test'
import assert from 'node:assert/strict'
import { lockedChangeProblems, manualLabelers } from '../github/plan.mjs'

const LOCK = 'packages/x/test/a.test.ts'
const MAN = '.eng/test-locks/a.json'

test('3.17 锁定测试、锁定清单（含改名前路径）各出一条，其它路径不管', () => {
  const r = lockedChangeProblems({
    files: [
      { path: 'docs/a.md', status: 'added' },
      { path: 'packages/x/test/b.test.ts', status: 'renamed', previous: LOCK },
      { path: MAN, status: 'modified' },
      { path: MAN, status: 'modified' },
    ],
    lockedPaths: [LOCK],
    lockManifests: [MAN],
  })
  assert.equal(r.length, 2)
  assert.ok(r[0].includes(LOCK))
  assert.ok(r[1].includes(MAN))
})

test('3.17 没有锁定改动、入参缺省或形状不对 → []，不抛错', () => {
  assert.deepEqual(lockedChangeProblems({ files: [{ path: 'tools/x.mjs' }], lockedPaths: [LOCK], lockManifests: [MAN] }), [])
  assert.deepEqual(lockedChangeProblems(), [])
  assert.deepEqual(lockedChangeProblems({ files: null, lockedPaths: 'x', lockManifests: 1 }), [])
})

test('3.17 manualLabelers：owners 在前、labelers 在后，只收非空字符串、去重', () => {
  assert.deepEqual(manualLabelers({ owners: ['o', '', 1], labelers: ['bot', 'o', null] }), ['o', 'bot'])
  assert.deepEqual(manualLabelers({ owners: ['o'] }), ['o'])
  assert.deepEqual(manualLabelers(null), [])
})

test('3.17 仓库名单里所有者仍然在 owners 里，labelers 是数组', async () => {
  const fs = await import('node:fs')
  const r = JSON.parse(fs.readFileSync(new URL('../../../.github/agents/workers.json', import.meta.url), 'utf8'))
  assert.ok(r.owners.includes('zscnyirui-code'))
  assert.ok(Array.isArray(r.labelers))
})

// 3.18：同一个 PR 里登记的新任务
import { effectiveStateTasks, hardenedClaimedPrProblems } from '../github/plan.mjs'

test('3.18 合并树新增的任务并入台账，基线已有的以基线为准', () => {
  const base = { 'A-1': { status: 'completed' } }
  const merged = { 'A-1': { status: 'ready' }, 'NEW-1': { status: 'in_progress' }, BAD: 'x' }
  const r = effectiveStateTasks(base, merged)
  assert.equal(r['A-1'].status, 'completed')
  assert.equal(r['NEW-1'].status, 'in_progress')
  assert.equal(r['NEW-1'].addedInPr, true)
  assert.ok(!Object.hasOwn(r, 'BAD'))
  assert.deepEqual(base, { 'A-1': { status: 'completed' } })
})

test('3.18 基线读不到 → null；合并树读不到 → 只用基线', () => {
  assert.equal(effectiveStateTasks(null, { X: {} }), null)
  assert.deepEqual(effectiveStateTasks({ A: { status: 'ready' } }, undefined), { A: { status: 'ready' } })
})

test('3.18 接进加固校验：新登记的任务不再报“不存在”，已完成的照样拦', () => {
  const pick = (tasks, title) =>
    hardenedClaimedPrProblems({ title, files: [{ path: 'docs/a.md', status: 'modified' }], stateTasks: tasks }).filter((m) => m.includes('.eng/state.json') || m.includes('completed'))
  const base = { 'OLD-1': { status: 'completed' } }
  assert.equal(pick(base, '[NEW-1] x').length, 1)
  assert.equal(pick(effectiveStateTasks(base, { 'NEW-1': { status: 'in_progress' } }), '[NEW-1] x').length, 0)
  assert.equal(pick(effectiveStateTasks(base, { 'OLD-1': { status: 'ready' } }), '[OLD-1] x').length, 1)
})

test('3.18 autoConfigure：已设 ENG_CLAIMS_MODE 或 ENG_CLAIMS=off 时不动环境', async () => {
  const { autoConfigure } = await import('../lib/claims-git-v2.mjs')
  const saved = { m: process.env.ENG_CLAIMS_MODE, c: process.env.ENG_CLAIMS }
  try {
    process.env.ENG_CLAIMS_MODE = 'legacy'
    assert.equal(autoConfigure('/nonexistent'), false)
    assert.equal(process.env.ENG_CLAIMS_MODE, 'legacy')
    delete process.env.ENG_CLAIMS_MODE
    process.env.ENG_CLAIMS = 'off'
    assert.equal(autoConfigure('/nonexistent'), false)
    assert.equal(process.env.ENG_CLAIMS_MODE, undefined)
  } finally {
    if (saved.m === undefined) delete process.env.ENG_CLAIMS_MODE; else process.env.ENG_CLAIMS_MODE = saved.m
    if (saved.c === undefined) delete process.env.ENG_CLAIMS; else process.env.ENG_CLAIMS = saved.c
  }
})
