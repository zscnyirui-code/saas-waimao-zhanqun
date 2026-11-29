// tools/eng/tests/eng15-github-paths.test.mjs
//
// ENG-15 GitHub 原生协作 · 第三批纯函数：独立验收测试（J2-03：测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/AGENTS-ON-GITHUB.md 第 3 节的 3.13 pathProblems、3.14 manualProblems
// （files、lockedPaths 的形状见 3.5）。只断言条数、包含的路径与顺序，不断言消息全文。
// 规格有歧义的地方按最合理的理解写，并在测试作者的汇报里逐条列出。

import assert from 'node:assert/strict'
import test from 'node:test'

import { manualProblems, pathProblems } from '../github/plan.mjs'

// ---------------------------------------------------------------- 公共工具

const clone = (o) => structuredClone(o)

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o)) deepFreeze(v)
  }
  return o
}

/** 纯函数：同样输入两次结果深相等；输入冻结（改输入会抛错）且调用后与副本深相等 */
function assertPure(fn, input) {
  const snapshot = clone(input)
  const frozen = deepFreeze(clone(input))
  const a = fn(frozen)
  const b = fn(frozen)
  assert.deepEqual(a, b)
  assert.deepEqual(frozen, snapshot)
  const c = fn(clone(input))
  assert.deepEqual(c, a)
  return a
}

function assertStrings(list) {
  assert.ok(Array.isArray(list), '应返回数组')
  for (const s of list) {
    assert.equal(typeof s, 'string')
    assert.ok(s.length > 0, '问题字符串不能为空')
  }
}

/** 条数等于 paths.length，且第 i 条包含 paths[i]（各用例里的路径互不为子串） */
function assertPaths(problems, paths) {
  assertStrings(problems)
  assert.equal(problems.length, paths.length, `条数应为 ${paths.length}，实际：${JSON.stringify(problems)}`)
  paths.forEach((p, i) => {
    assert.ok(problems[i].includes(p), `第 ${i + 1} 条应含路径 ${p}，实际：${problems[i]}`)
  })
}

const added = (path) => ({ path, status: 'added' })
const modified = (path) => ({ path, status: 'modified' })
const removed = (path) => ({ path, status: 'removed' })
const renamed = (previous, path) => ({ path, status: 'renamed', previous })

const BASE = [
  'tools/eng/cli.mjs',
  'tools/eng/github/plan.mjs',
  '.github/CODEOWNERS',
  '.github/workflows/agents-ci.yml',
  '.eng/state.json',
  'docs/engineering/AGENTS-ON-GITHUB.md',
  'README.md',
]

const pp = (files, basePaths = BASE) => pathProblems({ files, basePaths })

// ================================================================ 3.13 pathProblems

test('3.13 空输入 → []', () => {
  assert.deepEqual(pathProblems({ files: [], basePaths: [] }), [])
  assert.deepEqual(pathProblems({ files: [], basePaths: BASE }), [])
})

test('3.13 第一级目录只差大小写：Tools/、.GitHub/、TOOLS/、.ENG/ 各一条', () => {
  for (const p of ['Tools/eng/x.mjs', '.GitHub/CODEOWNERS', 'TOOLS/eng/github/plan.mjs', '.ENG/state.json']) {
    assertPaths(pp([added(p)]), [p])
  }
})

test('3.13 中间一级目录只差大小写（已有目录来自上级目录展开）', () => {
  assertPaths(pp([added('tools/Eng/new.mjs')]), ['tools/Eng/new.mjs'])
  assertPaths(pp([added('tools/eng/GitHub/evil.mjs')]), ['tools/eng/GitHub/evil.mjs'])
  assertPaths(pp([added('.github/Workflows/x.yml')]), ['.github/Workflows/x.yml'])
  // 基线里只有 a/b/c.txt，a/b 作为上级目录也算已有
  assertPaths(pp([added('a/B/d.txt')], ['a/b/c.txt']), ['a/B/d.txt'])
})

test('3.13 新增文件名与已有文件只差大小写', () => {
  assertPaths(pp([added('tools/eng/Cli.mjs')]), ['tools/eng/Cli.mjs'])
  assertPaths(pp([added('readme.md')]), ['readme.md'])
  assertPaths(pp([added('.github/codeowners')]), ['.github/codeowners'])
})

test('3.13 新文件名与已有目录只差大小写也算（前缀含 p 本身）', () => {
  assertPaths(pp([added('Tools')]), ['Tools'])
})

test('3.13 反例：完全新的目录、已有目录下的新文件、完全一致的路径都不算', () => {
  assert.deepEqual(pp([added('newpkg/index.mjs')]), [])
  assert.deepEqual(pp([added('tools/eng/new-tool.mjs')]), [])
  assert.deepEqual(pp([added('tools/eng/github/extra.mjs')]), [])
  assert.deepEqual(pp([added('docs/engineering/reviews/X-cross-review.md')]), [])
  // 与已有路径完全一致（大小写也一致）不是冲突
  assert.deepEqual(pp([added('tools/eng/cli.mjs')]), [])
})

test('3.13 基线里本身已有两种大小写：两种写法都在 E 里，不算', () => {
  const base = ['Docs/a.md', 'docs/b.md']
  assert.deepEqual(pp([added('docs/c.md')], base), [])
  assert.deepEqual(pp([added('Docs/d.md')], base), [])
  // 第三种写法不在 E 里 → 一条
  assertPaths(pp([added('DOCS/e.md')], base), ['DOCS/e.md'])
})

test('3.13 modified、removed 不查大小写', () => {
  assert.deepEqual(pp([modified('Tools/eng/x.mjs')]), [])
  assert.deepEqual(pp([removed('Tools/eng/y.mjs')]), [])
  assert.deepEqual(pp([modified('tools/eng/Cli.mjs'), removed('.GitHub/CODEOWNERS')]), [])
})

test('3.13 renamed 查新路径', () => {
  assertPaths(pp([renamed('docs/old.md', 'Tools/eng/moved.mjs')]), ['Tools/eng/moved.mjs'])
  // 只改大小写的改名：新路径与基线里的旧文件只差大小写
  assertPaths(pp([renamed('tools/eng/cli.mjs', 'tools/eng/CLI.mjs')]), ['tools/eng/CLI.mjs'])
  // 新路径正常 → 不算
  assert.deepEqual(pp([renamed('README.md', 'docs/README-old.md')]), [])
})

test('3.13 同一次改动里两个新路径只差大小写：两个都各出一条，按 files 顺序', () => {
  assertPaths(pp([added('newdir/A.md'), added('newdir/a.md')]), ['newdir/A.md', 'newdir/a.md'])
  assertPaths(pp([added('Foo/x.md'), added('foo/y.md')]), ['Foo/x.md', 'foo/y.md'])
  // 改名的新路径也参与比较
  assertPaths(pp([renamed('README.md', 'Pkg/readme.md'), added('pkg/other.md')]), ['Pkg/readme.md', 'pkg/other.md'])
})

test('3.13 多个新路径的前缀完全一致不算冲突', () => {
  assert.deepEqual(pp([added('pkg/a.mjs'), added('pkg/b.mjs'), added('pkg/sub/c.mjs')]), [])
  assert.deepEqual(pp([added('Pkg/a.mjs'), added('Pkg/b.mjs')], []), [])
})

test('3.13 modified、removed 的路径不算“别的新路径”', () => {
  // 基线为空、modified 与 added 只差大小写：modified 不是新路径，不构成第 2 条冲突
  assert.deepEqual(pp([added('Gen/a.md'), modified('gen/b.md'), removed('GEN/c.md')], []), [])
})

test('3.13 每个新路径最多一条', () => {
  // 多级都只差大小写
  assertPaths(pp([added('Tools/Eng/Cli.mjs')]), ['Tools/Eng/Cli.mjs'])
  assertPaths(pp([added('TOOLS/ENG/GITHUB/PLAN.MJS')]), ['TOOLS/ENG/GITHUB/PLAN.MJS'])
  // 同时与已有路径和别的新路径冲突
  assertPaths(pp([added('Tools/a.mjs'), added('TOOLS/b.mjs')]), ['Tools/a.mjs', 'TOOLS/b.mjs'])
})

test('3.13 顺序按 files：中间无问题的文件不占位', () => {
  const r = pp([added('Tools/one.mjs'), added('newpkg/ok.mjs'), modified('README.md'), added('.GitHub/two.yml')])
  assertPaths(r, ['Tools/one.mjs', '.GitHub/two.yml'])
})

test('3.13 .lfsconfig：任何目录、任何大小写、任何状态各一条', () => {
  assertPaths(pp([added('.lfsconfig')]), ['.lfsconfig'])
  assertPaths(pp([added('newpkg/.lfsconfig')]), ['newpkg/.lfsconfig'])
  assertPaths(pp([added('tools/eng/.LFSConfig')]), ['tools/eng/.LFSConfig'])
  assertPaths(pp([modified('.lfsconfig')], ['.lfsconfig']), ['.lfsconfig'])
  assertPaths(pp([removed('docs/.LFSCONFIG')], ['docs/.LFSCONFIG']), ['docs/.LFSCONFIG'])
  assertPaths(pp([renamed('README.md', 'docs/.lfsconfig')]), ['docs/.lfsconfig'])
})

test('3.13 .lfsconfig：改名的旧路径也查，问题里含旧路径', () => {
  const r = pp([renamed('sub/.lfsconfig', 'sub/notes.txt')], ['sub/.lfsconfig'])
  assertPaths(r, ['sub/.lfsconfig'])
})

test('3.13 .lfsconfig 反例：只看文件名，近似名不算', () => {
  assert.deepEqual(pp([added('.lfsconfig.bak')]), [])
  assert.deepEqual(pp([added('lfsconfig')]), [])
  assert.deepEqual(pp([added('docs/my.lfsconfig')]), [])
  assert.deepEqual(pp([added('.lfsconfig-dir/file.txt')]), [])
  assert.deepEqual(pp([added('.gitattributes')]), [])
})

test('3.13 同一个文件既有大小写又是 .lfsconfig：两条，先大小写', () => {
  const p = 'Sub/.lfsconfig'
  // 基线为空时只有 .lfsconfig 这一条，记下它的文字
  const lfsOnly = pp([added(p)], [])
  assertPaths(lfsOnly, [p])
  const both = pp([added(p)], ['sub/a.txt'])
  assertPaths(both, [p, p])
  assert.equal(both[1], lfsOnly[0], '第二条应是 .lfsconfig 那条')
  assert.notEqual(both[0], lfsOnly[0], '第一条应是大小写那条')
})

test('3.13 跨文件顺序：.lfsconfig 与大小写问题按 files 顺序交错', () => {
  const r = pp([modified('x/.lfsconfig'), added('Tools/y.mjs'), added('ok/z.mjs')], [...BASE, 'x/.lfsconfig'])
  assertPaths(r, ['x/.lfsconfig', 'Tools/y.mjs'])
})

test('3.13 纯函数：输入冻结、两次调用深相等', () => {
  const input = {
    files: [added('Tools/a.mjs'), added('newdir/A.md'), added('newdir/a.md'), renamed('x/.lfsconfig', 'x/y.txt'), modified('README.md')],
    basePaths: [...BASE, 'x/.lfsconfig'],
  }
  const r = assertPure(pathProblems, input)
  assertPaths(r, ['Tools/a.mjs', 'newdir/A.md', 'newdir/a.md', 'x/.lfsconfig'])
})

// ================================================================ 3.14 manualProblems

const LOCKED = ['tools/eng/tests/locked-one.test.mjs', 'packages/core/test/locked-two.test.ts']

const mp = (over = {}) =>
  manualProblems({
    headRef: 'feature/docs',
    files: [],
    lockedPaths: LOCKED,
    manualBy: null,
    owners: ['owner-a'],
    ...over,
  })

const BAD_FILES = [modified('.eng/state.json'), modified('tools/eng/tests/locked-one.test.mjs')]

test('3.14 普通分支、不碰 .eng 与锁定测试 → []', () => {
  assert.deepEqual(mp(), [])
  assert.deepEqual(mp({ files: [modified('docs/a.md'), added('tools/eng/new.mjs'), removed('README.md')] }), [])
  assert.deepEqual(mp({ headRef: 'main', files: [modified('docs/a.md')] }), [])
})

test('3.14 manualBy 在 owners 里 → []，即使是流水线分支、碰了 .eng 与锁定测试', () => {
  assert.deepEqual(mp({ headRef: 'claude/x', files: BAD_FILES, manualBy: 'owner-a' }), [])
  assert.deepEqual(mp({ headRef: 'agent/y', files: BAD_FILES, manualBy: 'owner-b', owners: ['owner-a', 'owner-b'] }), [])
})

test('3.14 manualBy 不在 owners 里、为 null、owners 缺省 → 照查', () => {
  const expected = ['.eng/state.json', 'tools/eng/tests/locked-one.test.mjs']
  // 流水线分支一条 + .eng 一条 + 锁定一条
  for (const over of [{ manualBy: 'someone-else' }, { manualBy: null }, { manualBy: 'owner-a', owners: undefined }, { manualBy: 'owner-a', owners: [] }]) {
    const r = mp({ headRef: 'claude/x', files: BAD_FILES, ...over })
    assertStrings(r)
    assert.equal(r.length, 3, JSON.stringify({ over, r }))
    assert.ok(r[1].includes(expected[0]))
    assert.ok(r[2].includes(expected[1]))
  }
  // owners 键整个不传
  const r = manualProblems({ headRef: 'agent/z', files: BAD_FILES, lockedPaths: LOCKED, manualBy: 'owner-a' })
  assert.equal(r.length, 3)
})

test('3.14 流水线分支：claude/ 或 agent/ 开头 → 一条（与文件无关）', () => {
  for (const headRef of ['claude/eng-15', 'agent/codex/ENG-15', 'agent/x']) {
    const r = mp({ headRef })
    assertStrings(r)
    assert.equal(r.length, 1, headRef)
  }
  assert.equal(mp({ headRef: 'claude/a', files: [modified('docs/a.md'), modified('docs/b.md')] }).length, 1)
})

test('3.14 流水线分支反例：只看前缀 claude/、agent/', () => {
  for (const headRef of ['feature/claude/x', 'claudex/y', 'agents/x', 'claude', 'agent', 'my-agent/x']) {
    assert.deepEqual(mp({ headRef }), [], headRef)
  }
})

test('3.14 .eng/ 下每个路径一条（任何状态，含改名旧路径）', () => {
  assertPaths(mp({ files: [modified('.eng/state.json')] }), ['.eng/state.json'])
  assertPaths(mp({ files: [added('.eng/events/new.jsonl')] }), ['.eng/events/new.jsonl'])
  assertPaths(mp({ files: [removed('.eng/test-locks/old.json')] }), ['.eng/test-locks/old.json'])
  assertPaths(mp({ files: [renamed('.eng/moved-out.json', 'docs/moved-out.json')] }), ['.eng/moved-out.json'])
  assertPaths(mp({ files: [renamed('docs/in.json', '.eng/moved-in.json')] }), ['.eng/moved-in.json'])
  // 改名两端都在 .eng/：先 path 后 previous
  assertPaths(mp({ files: [renamed('.eng/before.json', '.eng/after.json')] }), ['.eng/after.json', '.eng/before.json'])
  // 多个文件各一条
  assertPaths(mp({ files: [modified('.eng/one.json'), modified('docs/x.md'), added('.eng/two.json')] }), ['.eng/one.json', '.eng/two.json'])
})

test('3.14 .eng 反例：只看以 .eng/ 开头', () => {
  assert.deepEqual(mp({ files: [modified('.engine/x.json'), modified('docs/.eng/y.json'), modified('tools/eng/cli.mjs'), modified('.eng')] }), [])
})

test('3.14 锁定测试每个路径一条（任何状态，含改名旧路径与新路径）', () => {
  const [l1, l2] = LOCKED
  assertPaths(mp({ files: [modified(l1)] }), [l1])
  assertPaths(mp({ files: [removed(l2)] }), [l2])
  assertPaths(mp({ files: [renamed(l1, 'tools/eng/tests/renamed-away.test.mjs')] }), [l1])
  assertPaths(mp({ files: [renamed('tools/eng/tests/some-new.test.mjs', l2)] }), [l2])
  assertPaths(mp({ files: [modified(l2), modified('docs/x.md'), modified(l1)] }), [l2, l1])
  // 不在 lockedPaths 里的测试不算
  assert.deepEqual(mp({ files: [modified('tools/eng/tests/not-locked.test.mjs')] }), [])
  // lockedPaths 为空 → 不查
  assert.deepEqual(mp({ files: [modified(l1)], lockedPaths: [] }), [])
})

test('3.14 去重：同一个路径同一条规则只出一条', () => {
  assertPaths(mp({ files: [modified('.eng/dup.json'), renamed('.eng/dup.json', '.eng/other.json')] }), ['.eng/dup.json', '.eng/other.json'])
  const [l1] = LOCKED
  assertPaths(mp({ files: [modified(l1), renamed(l1, 'tools/eng/tests/elsewhere.test.mjs')] }), [l1])
})

test('3.14 同一路径命中两条规则：各出一条', () => {
  const lockedInEng = '.eng/test-locks/locked-manifest.json'
  const r = mp({ files: [modified(lockedInEng)], lockedPaths: [lockedInEng] })
  assertPaths(r, [lockedInEng, lockedInEng])
})

test('3.14 顺序：分支 → .eng（按 files）→ 锁定测试（按 files）', () => {
  const [l1, l2] = LOCKED
  const r = mp({
    headRef: 'agent/codex/x',
    files: [modified(l1), modified('.eng/first.json'), renamed('.eng/second-old.json', l2), modified('docs/ok.md'), added('.eng/third.json')],
  })
  assertStrings(r)
  assert.equal(r.length, 1 + 3 + 2)
  // 第一条是分支那条，不含任何文件路径
  for (const p of [l1, l2, '.eng/']) assert.ok(!r[0].includes(p), r[0])
  assertPaths(r.slice(1), ['.eng/first.json', '.eng/second-old.json', '.eng/third.json', l1, l2])
})

test('3.14 纯函数：输入冻结、两次调用深相等', () => {
  const [l1] = LOCKED
  const input = {
    headRef: 'claude/a',
    files: [renamed('.eng/x.json', l1), modified('.eng/y.json'), modified('docs/z.md')],
    lockedPaths: LOCKED,
    manualBy: 'stranger',
    owners: ['owner-a'],
  }
  const r = assertPure(manualProblems, input)
  assert.equal(r.length, 4)
  assertPaths(r.slice(1), ['.eng/x.json', '.eng/y.json', l1])
  // 所有者认领时同样是纯函数
  assert.deepEqual(assertPure(manualProblems, { ...input, manualBy: 'owner-a' }), [])
})
