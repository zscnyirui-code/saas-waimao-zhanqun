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
