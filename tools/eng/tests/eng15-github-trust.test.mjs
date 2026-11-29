// tools/eng/tests/eng15-github-trust.test.mjs
//
// ENG-15 GitHub 原生协作 · 第二批纯函数：独立验收测试（J2-03：测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/AGENTS-ON-GITHUB.md 第 3 节的 3.9 parseRawDiff、3.10 changeFindings、
// 3.11 trustProblems、3.12 writebackGate（标记、名单、wanted 的形状见第 2 节与 3.1–3.7）。
// 3.10 复用的检查在 tools/eng/conductor/safety.mjs，本文件只断言路径、条数与归类，不断言消息全文。
// 规格有歧义的地方按最合理的理解写，并在测试作者的汇报里逐条列出。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'

import { changeFindings, parseRawDiff, trustProblems, writebackGate } from '../github/plan.mjs'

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

const NUL = '\u0000'
const H = (oldMode, newMode, status, oldHash = '1111111', newHash = '2222222') => `:${oldMode} ${newMode} ${oldHash} ${newHash} ${status}`
const raw = (...fields) => fields.join(NUL)

// ================================================================ 3.9 parseRawDiff

test('3.9 空字符串 → []', () => {
  assert.deepEqual(parseRawDiff(''), [])
})

test('3.9 不是字符串 → null', () => {
  for (const v of [null, undefined, 0, 1, {}, [], Buffer.from(':100644 100644 a b M\u0000x\u0000'), true]) {
    assert.equal(parseRawDiff(v), null, `输入 ${String(v)}`)
  }
})

test('3.9 A/D/M/T 的状态与模式（新模式；removed 取旧模式）', () => {
  const text = raw(
    H('000000', '100644', 'A'),
    'src/new.ts',
    H('100644', '000000', 'D'),
    'src/old.ts',
    H('100644', '100755', 'M'),
    'bin/run.sh',
    H('100644', '120000', 'T'),
    'tc.txt',
    '',
  )
  assert.deepEqual(parseRawDiff(text), [
    { path: 'src/new.ts', status: 'added', mode: '100644' },
    { path: 'src/old.ts', status: 'removed', mode: '100644' },
    { path: 'bin/run.sh', status: 'modified', mode: '100755' },
    { path: 'tc.txt', status: 'modified', mode: '120000' },
  ])
})

test('3.9 R<n> → renamed（previous = 旧路径，path = 新路径）', () => {
  const text = raw(H('100644', '100644', 'R100'), 'a/old name.txt', 'b/new name.txt', '')
  assert.deepEqual(parseRawDiff(text), [{ path: 'b/new name.txt', status: 'renamed', previous: 'a/old name.txt', mode: '100644' }])
  const partial = parseRawDiff(raw(H('100644', '100755', 'R087'), 'x.sh', 'y.sh', ''))
  assert.deepEqual(partial, [{ path: 'y.sh', status: 'renamed', previous: 'x.sh', mode: '100755' }])
})

test('3.9 C<n> → added（path = 新路径，不带 previous）', () => {
  const out = parseRawDiff(raw(H('100644', '100644', 'C075'), 'src/orig.ts', 'src/copy.ts', ''))
  assert.deepEqual(out, [{ path: 'src/copy.ts', status: 'added', mode: '100644' }])
  assert.ok(!('previous' in out[0]), 'C 不带 previous 字段')
})

test('3.9 非 renamed 的项不带 previous 字段', () => {
  const out = parseRawDiff(raw(H('000000', '100644', 'A'), 'a', H('100644', '100644', 'M'), 'b', H('100644', '000000', 'D'), 'c'))
  assert.equal(out.length, 3)
  for (const f of out) assert.ok(!('previous' in f), `${f.path} 不应带 previous`)
})

test('3.9 符号链接与子模块模式原样给出；删除的符号链接取旧模式 120000', () => {
  const text = raw(H('000000', '120000', 'A'), 'link', H('120000', '000000', 'D'), 'oldlink', H('160000', '160000', 'M'), 'vendor/sub', '')
  assert.deepEqual(parseRawDiff(text), [
    { path: 'link', status: 'added', mode: '120000' },
    { path: 'oldlink', status: 'removed', mode: '120000' },
    { path: 'vendor/sub', status: 'modified', mode: '160000' },
  ])
})

test('3.9 末尾 NUL 可有可无，结果相同', () => {
  const body = [H('100644', '100644', 'M'), 'a.txt', H('100644', '100644', 'R100'), 'b.txt', 'c.txt']
  const withNul = parseRawDiff(raw(...body, ''))
  const without = parseRawDiff(raw(...body))
  assert.deepEqual(withNul, without)
  assert.deepEqual(withNul, [
    { path: 'a.txt', status: 'modified', mode: '100644' },
    { path: 'c.txt', status: 'renamed', previous: 'b.txt', mode: '100644' },
  ])
})

test('3.9 按输入顺序返回（不排序）', () => {
  const out = parseRawDiff(raw(H('100644', '100644', 'M'), 'z.txt', H('100644', '100644', 'M'), 'a.txt', H('100644', '100644', 'M'), 'm.txt', ''))
  assert.deepEqual(
    out.map((f) => f.path),
    ['z.txt', 'a.txt', 'm.txt'],
  )
})

test('3.9 路径原样保留：空格、制表符、换行、引号、反斜杠、中文、首尾空格、以冒号开头', () => {
  const paths = ['dir with space/a b.txt', 'tab\there.txt', 'line\nbreak.txt', 'quo"te\'s.txt', 'back\\slash.txt', '文档/说明 文件.md', ' lead and trail ', ':100644 100644 a b M']
  const fields = []
  for (const p of paths) fields.push(H('100644', '100644', 'M'), p)
  const out = parseRawDiff(raw(...fields, ''))
  assert.deepEqual(
    out,
    paths.map((p) => ({ path: p, status: 'modified', mode: '100644' })),
  )
  const ren = parseRawDiff(raw(H('100644', '100644', 'R100'), 'old\n"x".txt', 'new\t"y".txt'))
  assert.deepEqual(ren, [{ path: 'new\t"y".txt', status: 'renamed', previous: 'old\n"x".txt', mode: '100644' }])
})

test('3.9 头字段不以 : 开头 → null', () => {
  assert.equal(parseRawDiff(raw('100644 100644 1111111 2222222 M', 'a.txt', '')), null)
  assert.equal(parseRawDiff(raw(H('100644', '100644', 'M'), 'a.txt', 'stray', 'b.txt', '')), null)
  assert.equal(parseRawDiff('a.txt'), null)
})

test('3.9 头字段不是 5 段 → null', () => {
  assert.equal(parseRawDiff(raw(':100644 100644 1111111 M', 'a.txt', '')), null)
  assert.equal(parseRawDiff(raw(':100644 100644 1111111 2222222 M extra', 'a.txt', '')), null)
  assert.equal(parseRawDiff(raw(':', 'a.txt', '')), null)
})

test('3.9 模式不是 6 位八进制 → null', () => {
  for (const [o, n] of [
    ['10064', '100644'],
    ['100644', '1006440'],
    ['100648', '100644'],
    ['100644', '10064a'],
    ['100644', ''],
  ]) {
    const header = `:${o} ${n} 1111111 2222222 M`
    assert.equal(parseRawDiff(raw(header, 'a.txt', '')), null, `模式 ${o} ${n}`)
  }
})

test('3.9 状态不在范围内 → null', () => {
  for (const s of ['U', 'X', 'Q', 'a', 'm', 'Rabc', 'C-1', 'Mx', 'AD', '']) {
    const header = `:100644 100644 1111111 2222222 ${s}`
    const fields = s.startsWith('R') || s.startsWith('C') ? [header, 'a.txt', 'b.txt', ''] : [header, 'a.txt', '']
    assert.equal(parseRawDiff(raw(...fields)), null, `状态 ${JSON.stringify(s)}`)
  }
})

test('3.9 路径缺失或为空 → null', () => {
  // 只有头字段
  assert.equal(parseRawDiff(H('100644', '100644', 'M')), null)
  assert.equal(parseRawDiff(raw(H('100644', '100644', 'M'), '')), null)
  // 中间一条的路径为空
  assert.equal(parseRawDiff(raw(H('100644', '100644', 'M'), '', H('100644', '100644', 'M'), 'b.txt', '')), null)
  // R/C 只有一个路径、或第二个路径为空
  assert.equal(parseRawDiff(raw(H('100644', '100644', 'R100'), 'old.txt')), null)
  assert.equal(parseRawDiff(raw(H('100644', '100644', 'R100'), 'old.txt', '')), null)
  assert.equal(parseRawDiff(raw(H('100644', '100644', 'C090'), '', 'new.txt', '')), null)
  // 第二条记录的路径缺失
  assert.equal(parseRawDiff(raw(H('100644', '100644', 'M'), 'a.txt', H('000000', '100644', 'A'))), null)
})

test('3.9 末尾多于一个空字段 → null', () => {
  assert.equal(parseRawDiff(raw(H('100644', '100644', 'M'), 'a.txt', '', '')), null)
})

test('3.9 纯函数：两次结果相同', () => {
  const text = raw(H('100644', '100644', 'R100'), 'a', 'b', H('000000', '120000', 'A'), 'l', '')
  assert.deepEqual(parseRawDiff(text), parseRawDiff(text))
})

const gitOk = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0
const symlinkOk = process.platform !== 'win32'

test('3.9 读真实 git diff --cached --raw -z -M 的输出', { skip: !(gitOk && symlinkOk) && '没有 git 或不支持符号链接' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng15-rawdiff-'))
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, HOME: dir }
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      env,
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  try {
    git('init', '-q')
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')
    fs.writeFileSync(path.join(dir, 'big.txt'), `${lines}\n`)
    fs.writeFileSync(path.join(dir, 'mod.txt'), 'a\n')
    fs.writeFileSync(path.join(dir, 'del.txt'), 'd\n')
    fs.writeFileSync(path.join(dir, 'tc.txt'), 't\n')
    fs.writeFileSync(path.join(dir, 'ex.sh'), 'x\n')
    fs.symlinkSync('mod.txt', path.join(dir, 'link'))
    git('add', '-A')
    git('commit', '-qm', 'init')

    git('mv', 'big.txt', 'new name.txt')
    fs.appendFileSync(path.join(dir, 'mod.txt'), 'b\n')
    fs.rmSync(path.join(dir, 'del.txt'))
    fs.rmSync(path.join(dir, 'tc.txt'))
    fs.symlinkSync('mod.txt', path.join(dir, 'tc.txt'))
    fs.chmodSync(path.join(dir, 'ex.sh'), 0o755)
    const weird = 'we"ird\tna\nme.txt'
    fs.writeFileSync(path.join(dir, weird), 'q')
    fs.rmSync(path.join(dir, 'link'))
    fs.symlinkSync('nowhere/else/entirely-different-target', path.join(dir, 'newlink'))
    git('add', '-A')
    const text = git('diff', '--cached', '--raw', '-z', '-M')

    const out = parseRawDiff(text)
    assert.ok(Array.isArray(out), '真实输出应能解析')
    const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    assert.deepEqual([...out].sort(byPath), [
      { path: 'del.txt', status: 'removed', mode: '100644' },
      { path: 'ex.sh', status: 'modified', mode: '100755' },
      { path: 'link', status: 'removed', mode: '120000' },
      { path: 'mod.txt', status: 'modified', mode: '100644' },
      { path: 'new name.txt', status: 'renamed', previous: 'big.txt', mode: '100644' },
      { path: 'newlink', status: 'added', mode: '120000' },
      { path: 'tc.txt', status: 'modified', mode: '120000' },
      { path: weird, status: 'added', mode: '100644' },
    ])
    // 末尾去掉 NUL 结果相同
    assert.ok(text.endsWith(NUL))
    assert.deepEqual(parseRawDiff(text.slice(0, -1)), out)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ================================================================ 3.10 changeFindings

const f = (p, status = 'modified', extra = {}) => ({ path: p, status, ...extra })
const CF = (over = {}) => ({ role: 'implement', task: 'M-B1', files: [f('packages/core/src/a.ts')], diff: '', lockedPaths: [], lockManifests: [], ...over })

function findings(over) {
  const r = changeFindings(CF(over))
  assert.ok(r && typeof r === 'object', '应返回对象')
  assertStrings(r.reject)
  assertStrings(r.human)
  return r
}

/** 列表里恰好 n 条包含 needle */
function countWith(list, needle) {
  return list.filter((s) => s.includes(needle)).length
}

function unifiedDiff(file, added = [], removed = []) {
  return [
    `diff --git a/${file} b/${file}`,
    'index 1111111..2222222 100644',
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,${removed.length + 1} +1,${added.length + 1} @@`,
    ' context',
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    '',
  ].join('\n')
}

test('3.10 基础：普通实现改动 → reject 与 human 都为空', () => {
  assert.deepEqual(findings(), { reject: [], human: [] })
  assert.deepEqual(findings({ files: [f('packages/core/src/a.ts'), f('packages/core/src/b.ts', 'added', { mode: '100644' })] }), { reject: [], human: [] })
})

test('3.10 规则 1 unsafe-path：路径含控制字符、引号或反斜杠 → reject', () => {
  for (const p of ['src/a"b.ts', 'src/a\\b.ts', 'src/a\nb.ts', 'src/a\tb.ts']) {
    const r = findings({ files: [f(p, 'added')] })
    assert.equal(r.reject.length, 1, JSON.stringify(p))
    assert.ok(r.reject[0].includes(p), `reject 应含路径 ${JSON.stringify(p)}`)
    assert.deepEqual(r.human, [])
  }
})

test('3.10 规则 1 agent-config：任何目录下的代理配置目录与文件 → reject', () => {
  for (const p of ['packages/x/CLAUDE.md', 'apps/web/AGENTS.md', 'docs/GEMINI.md', 'sub/.gemini/settings.json', 'sub/.codex/config.toml', 'pkg/.mcp.json']) {
    const r = findings({ files: [f(p, 'added')] })
    assert.equal(countWith(r.reject, p), 1, p)
    assert.equal(r.reject.length, 1, p)
  }
})

test('3.10 规则 1 git-attributes：.gitattributes、.gitmodules → reject', () => {
  for (const p of ['.gitattributes', 'packages/x/.gitattributes', '.gitmodules']) {
    const r = findings({ files: [f(p)] })
    assert.equal(r.reject.length, 1, p)
    assert.ok(r.reject[0].includes(p))
  }
})

test('3.10 changed 含 renamed 的旧路径：旧路径违规也拒', () => {
  const r = findings({ files: [f('docs/notes.md', 'renamed', { previous: 'sub/.gemini/settings.json' })] })
  assert.equal(r.reject.length, 1)
  assert.ok(r.reject[0].includes('sub/.gemini/settings.json'))
})

test('3.10 规则 2：changedPathViolations 的 state-file → reject（任何角色）', () => {
  for (const role of ['implement', 'test', 'review']) {
    for (const p of ['.eng/state.json', '.eng/events.jsonl', '.eng/evidence/x.json', '.eng/conductor-history.json']) {
      const r = findings({ role, files: [f(p)] })
      assert.equal(r.reject.length, 1, `${role} ${p}`)
      assert.ok(r.reject[0].includes(p))
      assert.deepEqual(r.human, [], `${role} ${p}`)
    }
  }
})

test('3.10 规则 2 只取 state-file：test-scope、review-scope 不在这里拒', () => {
  assert.deepEqual(findings({ role: 'test', files: [f('packages/core/src/a.ts')] }), { reject: [], human: [] })
  assert.deepEqual(findings({ role: 'review', files: [f('packages/core/src/a.ts')] }), { reject: [], human: [] })
})

test('3.10 规则 3：非测试代码新增 process.exit → reject；测试文件里或删掉的行不拒', () => {
  const r = findings({ files: [f('src/a.mjs')], diff: unifiedDiff('src/a.mjs', ['process.exit(1)']) })
  assert.equal(r.reject.length, 1)
  assert.ok(r.reject[0].includes('src/a.mjs'))
  // 测试路径里的 process.exit 不算（新增测试，不触发规则 6）
  assert.deepEqual(findings({ files: [f('src/a.test.mjs', 'added')], diff: unifiedDiff('src/a.test.mjs', ['process.exit(1)']) }), { reject: [], human: [] })
  // 删掉 process.exit 的行不算
  assert.deepEqual(findings({ files: [f('src/a.mjs')], diff: unifiedDiff('src/a.mjs', [], ['process.exit(1)']) }), { reject: [], human: [] })
  // 其它写法：process.abort、process . reallyExit
  const r2 = findings({ files: [f('src/b.mjs')], diff: unifiedDiff('src/b.mjs', ['process.abort()', 'process . reallyExit(0)']) })
  assert.equal(r2.reject.length, 1, '同一文件同一规则只出一条')
  assert.ok(r2.reject[0].includes('src/b.mjs'))
})

test('3.10 规则 4 other-locked-test：任何角色改已锁定的测试 → reject', () => {
  const locked = 'packages/core/tests/x.test.mjs'
  // review：只有规则 4 一条
  const rv = findings({ role: 'review', files: [f(locked)], lockedPaths: [locked] })
  assert.equal(rv.reject.length, 1)
  assert.ok(rv.reject[0].includes(locked))
  // implement：规则 4（锁定）与规则 6（改已有测试）是两条不同规则，各一条
  const im = findings({ role: 'implement', files: [f(locked)], lockedPaths: [locked] })
  assert.equal(im.reject.length, 2)
  assert.equal(countWith(im.reject, locked), 2)
  // test 角色：只有规则 4 一条
  const t = findings({ role: 'test', files: [f(locked)], lockedPaths: [locked] })
  assert.equal(t.reject.length, 1)
  assert.ok(t.reject[0].includes(locked))
  // 改名走锁定测试（旧路径被锁）
  const t2 = findings({ role: 'test', files: [f('packages/core/tests/y.test.mjs', 'renamed', { previous: locked })], lockedPaths: [locked] })
  assert.equal(t2.reject.length, 1)
  assert.ok(t2.reject[0].includes(locked))
})

test('3.10 规则 4 manifest-modified：改基线已有的锁定清单 → reject', () => {
  const m = '.eng/test-locks/locks-m-b1-tests.json'
  const r = findings({ role: 'test', files: [f(m)], lockManifests: [m] })
  assert.equal(r.reject.length, 1)
  assert.ok(r.reject[0].includes(m))
})

test('3.10 规则 4 foreign-manifest：test 只能新增自己任务的锁定清单；implement 不能新增', () => {
  const own = '.eng/test-locks/locks-m-b1-tests.json'
  const own2 = '.eng/test-locks/locks-mb1-tests.json'
  const other = '.eng/test-locks/locks-zz-9-tests.json'
  assert.deepEqual(findings({ role: 'test', files: [f(own, 'added'), f('packages/core/tests/a.test.mjs', 'added')] }), { reject: [], human: [] })
  assert.deepEqual(findings({ role: 'test', files: [f(own2, 'added')] }), { reject: [], human: [] })
  const r = findings({ role: 'test', files: [f(other, 'added')] })
  assert.equal(r.reject.length, 1)
  assert.ok(r.reject[0].includes(other))
  const ri = findings({ role: 'implement', files: [f(own, 'added')] })
  assert.equal(ri.reject.length, 1)
  assert.ok(ri.reject[0].includes(own))
})

test('3.10 规则 5：非删除的符号链接、子模块 → reject；删除的不拒；没有 mode 不拒', () => {
  const r1 = findings({ files: [f('docs/link', 'added', { mode: '120000' })] })
  assert.equal(r1.reject.length, 1)
  assert.ok(r1.reject[0].includes('docs/link'))
  const r2 = findings({ files: [f('vendor/sub', 'modified', { mode: '160000' })] })
  assert.equal(r2.reject.length, 1)
  assert.ok(r2.reject[0].includes('vendor/sub'))
  const r3 = findings({ files: [f('docs/new-link', 'renamed', { previous: 'docs/old-link', mode: '120000' })] })
  assert.equal(r3.reject.length, 1)
  assert.ok(r3.reject[0].includes('docs/new-link'))
  assert.deepEqual(findings({ files: [f('docs/link', 'removed', { mode: '120000' })] }), { reject: [], human: [] })
  assert.deepEqual(findings({ files: [f('vendor/sub', 'removed', { mode: '160000' })] }), { reject: [], human: [] })
  assert.deepEqual(findings({ files: [f('docs/a.md', 'modified', { mode: '100755' })] }), { reject: [], human: [] })
  assert.deepEqual(findings({ files: [f('docs/a.md', 'modified')] }), { reject: [], human: [] })
})

test('3.10 规则 6：implement 改、删、改名已有测试被拒；新增测试允许', () => {
  const t = 'packages/core/tests/a.test.mjs'
  for (const status of ['modified', 'removed']) {
    const r = findings({ files: [f(t, status)] })
    assert.equal(r.reject.length, 1, status)
    assert.ok(r.reject[0].includes(t), status)
  }
  // 改名：旧路径是测试
  const r1 = findings({ files: [f('packages/core/src/a.mjs', 'renamed', { previous: t })] })
  assert.equal(r1.reject.length, 1)
  // 改名：新路径是测试
  const r2 = findings({ files: [f('packages/core/src/b.spec.ts', 'renamed', { previous: 'packages/core/src/b.ts' })] })
  assert.equal(r2.reject.length, 1)
  assert.ok(r2.reject[0].includes('packages/core/src/b.spec.ts') || r2.reject[0].includes('packages/core/src/b.ts'))
  // 其它测试路径形态
  for (const p of ['tests/x.mjs', 'pkg/__tests__/x.ts', 'pkg/fixtures/data.json', 'pkg/src/x.spec.ts']) {
    assert.equal(findings({ files: [f(p)] }).reject.length, 1, p)
  }
  // 新增测试允许
  assert.deepEqual(findings({ files: [f('packages/core/tests/new.test.mjs', 'added')] }), { reject: [], human: [] })
})

test('3.10 规则 6 只对 implement：test、review 角色改已有未锁定测试不在这里拒', () => {
  const t = 'packages/core/tests/a.test.mjs'
  assert.deepEqual(findings({ role: 'test', files: [f(t)] }), { reject: [], human: [] })
  assert.deepEqual(findings({ role: 'test', files: [f(t, 'removed')] }), { reject: [], human: [] })
  assert.deepEqual(findings({ role: 'review', files: [f(t)] }), { reject: [], human: [] })
})

test('3.10 human：gate-definition 进 human，不进 reject', () => {
  for (const p of ['tools/eng/cli.mjs', 'tools/eng/conductor/routing.mjs', 'tools/eng/lib/x.mjs', 'turbo.json']) {
    const r = findings({ files: [f(p)] })
    assert.deepEqual(r.reject, [], p)
    assert.ok(r.human.length >= 1, p)
    for (const s of r.human) assert.ok(s.includes(p), p)
  }
  const r = findings({ files: [f('tools/eng/cli.mjs')] })
  assert.equal(r.human.length, 1)
})

test('3.10 human：gate-script 与 manifestViolations 各一条', () => {
  const pj = 'packages/core/package.json'
  // 只改依赖：只有 package-manifest 一条
  const r1 = findings({ files: [f(pj)], diff: unifiedDiff(pj, ['  "zod": "^4.0.0",']) })
  assert.deepEqual(r1.reject, [])
  assert.equal(r1.human.length, 1)
  assert.ok(r1.human[0].includes(pj))
  // 删掉门禁脚本行：gate-script 加 package-manifest 两条
  const r2 = findings({ files: [f(pj)], diff: unifiedDiff(pj, ['    "test": "echo ok"'], ['    "test": "node --test"']) })
  assert.deepEqual(r2.reject, [])
  assert.equal(r2.human.length, 2)
  for (const s of r2.human) assert.ok(s.includes(pj))
})

test('3.10 human：依赖清单、测试与构建配置、tools/dev/', () => {
  for (const p of ['pnpm-lock.yaml', 'packages/x/tsconfig.json', 'apps/web/vitest.config.ts', 'tools/dev/stack.mjs', 'packages/x/.pnpmfile.cjs']) {
    const r = findings({ files: [f(p)] })
    assert.deepEqual(r.reject, [], p)
    assert.equal(r.human.length, 1, p)
    assert.ok(r.human[0].includes(p), p)
  }
})

test('3.10 reject 与 human 可同时出现（.claude/ 既是代理配置也是门禁定义）', () => {
  const p = '.claude/settings.json'
  const r = findings({ files: [f(p)] })
  assert.equal(r.reject.length, 1)
  assert.ok(r.reject[0].includes(p))
  assert.equal(r.human.length, 1)
  assert.ok(r.human[0].includes(p))
})

test('3.10 同一路径同一规则只出一条', () => {
  const g = 'x/.gitattributes'
  const r = findings({ files: [f(g), f(g), f('docs/b.md', 'renamed', { previous: g })] })
  assert.equal(r.reject.length, 1)
  assert.ok(r.reject[0].includes(g))
  const s = '.eng/state.json'
  const r2 = findings({ files: [f(s), f(s, 'removed')] })
  assert.equal(r2.reject.length, 1)
  const h = 'pnpm-lock.yaml'
  const r3 = findings({ files: [f(h), f(h)] })
  assert.equal(r3.human.length, 1)
  // 同一路径不同规则：各一条（unsafe-path 与 git-attributes）
  const u = 'a"b/.gitattributes'
  const r4 = findings({ files: [f(u)] })
  assert.equal(r4.reject.length, 2)
  for (const x of r4.reject) assert.ok(x.includes(u))
})

test('3.10 顺序：先按规则顺序，同一规则内按 files 顺序', () => {
  const files = [
    f('pkg/tests/old.test.mjs'), // 规则 6
    f('vendor/sub', 'modified', { mode: '160000' }), // 规则 5
    f('.eng/state.json'), // 规则 2
    f('b/.gitattributes'), // 规则 1
    f('a/.gitattributes'), // 规则 1
  ]
  const r = findings({ files })
  assert.equal(r.reject.length, 5)
  const order = ['b/.gitattributes', 'a/.gitattributes', '.eng/state.json', 'vendor/sub', 'pkg/tests/old.test.mjs']
  order.forEach((p, i) => assert.ok(r.reject[i].includes(p), `第 ${i} 条应含 ${p}：${r.reject[i]}`))
  const h = findings({ files: [f('tools/dev/b.mjs'), f('tools/eng/cli.mjs'), f('tools/dev/a.mjs')] })
  assert.equal(h.human.length, 3)
  // gate-definition（changedPathViolations）在 manifestViolations 之前
  assert.ok(h.human[0].includes('tools/eng/cli.mjs'))
  assert.ok(h.human[1].includes('tools/dev/b.mjs'))
  assert.ok(h.human[2].includes('tools/dev/a.mjs'))
})

test('3.10 每条字符串都含路径（混合场景）', () => {
  const locked = 'pkg/tests/locked.test.mjs'
  const r = findings({
    files: [
      f('src/a"q.ts', 'added'),
      f('.eng/events.jsonl'),
      f('src/run.mjs'),
      f(locked),
      f('docs/l', 'added', { mode: '120000' }),
      f('packages/core/package.json'),
      f('tools/eng/collab.mjs'),
    ],
    diff: unifiedDiff('src/run.mjs', ['process.exit(2)']),
    lockedPaths: [locked],
  })
  const pathsIn = (s) => ['src/a"q.ts', '.eng/events.jsonl', 'src/run.mjs', locked, 'docs/l', 'packages/core/package.json', 'tools/eng/collab.mjs'].some((p) => s.includes(p))
  for (const s of [...r.reject, ...r.human]) assert.ok(pathsIn(s), s)
  assert.ok(r.reject.some((s) => s.includes('src/a"q.ts')))
  assert.ok(r.reject.some((s) => s.includes('.eng/events.jsonl')))
  assert.ok(r.reject.some((s) => s.includes('src/run.mjs')))
  assert.ok(r.reject.some((s) => s.includes(locked)))
  assert.ok(r.reject.some((s) => s.includes('docs/l')))
  assert.ok(r.human.some((s) => s.includes('packages/core/package.json')))
  assert.ok(r.human.some((s) => s.includes('tools/eng/collab.mjs')))
  assert.ok(!r.reject.some((s) => s.includes('packages/core/package.json')))
})

test('3.10 纯函数：同样输入两次结果深相等、不改输入', () => {
  const input = CF({
    files: [f('x/.gitattributes'), f('pkg/tests/a.test.mjs', 'renamed', { previous: 'pkg/tests/b.test.mjs', mode: '100644' }), f('tools/dev/x.mjs')],
    diff: unifiedDiff('src/a.mjs', ['process.exit(1)']),
    lockedPaths: ['pkg/tests/b.test.mjs'],
    lockManifests: ['.eng/test-locks/locks-x-tests.json'],
  })
  const out = assertPure(changeFindings, input)
  assert.ok(out.reject.length > 0)
  assert.ok(out.human.length > 0)
})

// ================================================================ 3.11 trustProblems

const BOT = 'github-actions[bot]'
const rawIssueMarker = (m) => `<!-- agents-task ${JSON.stringify(m)} -->`

const PM = { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build', worker: 'codex', issue: 12 }
const ROSTER = {
  version: 1,
  maxPerWorker: 1,
  workers: [
    { name: 'shaoyi-max-1', kind: 'claude-routine', families: ['claude'], tiers: ['strong', 'build', 'light'] },
    { name: 'codex', kind: 'action', families: ['codex'] },
    { name: 'gemini', kind: 'action', families: ['gemini'] },
  ],
}

function issueFor(marker, over = {}) {
  return {
    number: marker.issue,
    state: 'open',
    body: `${rawIssueMarker({ task: marker.task, role: marker.role, family: marker.family, tier: marker.tier, avoid: [] })}\n正文`,
    labels: ['agents', `role:${marker.role}`, `family:${marker.family}`, `tier:${marker.tier}`, 'prio:P2', `lane:${marker.worker}`],
    author: BOT,
    isPr: false,
    ...over,
  }
}

const wantFor = (marker, over = {}) => ({
  task: { id: marker.task, title: `任务 ${marker.task}`, priority: 'P1', accept: '验收' },
  role: marker.role,
  family: marker.family,
  tier: marker.tier,
  avoid: [],
  ...over,
})

function TP(over = {}) {
  const marker = over.marker ?? PM
  return {
    marker,
    issue: issueFor(marker),
    roster: ROSTER,
    wanted: [wantFor({ ...marker, task: 'OTHER-1' }), wantFor(marker)],
    laneActor: BOT,
    ...over,
  }
}

function trust(over) {
  const r = trustProblems(TP(over))
  assertStrings(r)
  return r
}

test('3.11 全部满足 → []', () => {
  assert.deepEqual(trust(), [])
  // claude 工位写了 tiers 且含档位
  const m = { ...PM, family: 'claude', tier: 'strong', worker: 'shaoyi-max-1' }
  assert.deepEqual(trust({ marker: m, issue: issueFor(m), wanted: [wantFor(m)] }), [])
})

test('3.11 规则 1：issue 为 null → 只返回一条（其余不查）', () => {
  assert.equal(trust({ issue: null }).length, 1)
  assert.equal(trust({ issue: null, laneActor: 'mallory', wanted: [], roster: { version: 1, workers: [] } }).length, 1)
})

test('3.11 规则 2：isPr 为真 → 一条', () => {
  assert.equal(trust({ issue: issueFor(PM, { isPr: true }) }).length, 1)
})

test('3.11 规则 2：没有 agents 标签 → 一条', () => {
  const labels = issueFor(PM).labels.filter((l) => l !== 'agents')
  assert.equal(trust({ issue: issueFor(PM, { labels }) }).length, 1)
  // agents:hold、agentsx 之类不算 agents 标签
  assert.equal(trust({ issue: issueFor(PM, { labels: [...labels, 'agents:hold', 'agentsx'] }) }).length, 1)
})

test('3.11 规则 2：author 不是机器人 → 一条（成员手建的 Issue 不算）', () => {
  assert.equal(trust({ issue: issueFor(PM, { author: 'alice' }) }).length, 1)
  assert.equal(trust({ issue: issueFor(PM, { author: 'github-actions' }) }).length, 1)
})

test('3.11 规则 2：laneActor 不是机器人或为 null → 一条（成员自己贴 lane 不算）', () => {
  assert.equal(trust({ laneActor: 'alice' }).length, 1)
  assert.equal(trust({ laneActor: null }).length, 1)
})

test('3.11 规则 2：各自独立计数', () => {
  assert.equal(trust({ laneActor: 'alice', issue: issueFor(PM, { author: 'bob', isPr: true }) }).length, 3)
  const labels = issueFor(PM).labels.filter((l) => l !== 'agents')
  assert.equal(trust({ laneActor: null, issue: issueFor(PM, { author: 'bob', isPr: true, labels }) }).length, 4)
})

test('3.11 botLogin：缺省 github-actions[bot]，可自定义', () => {
  const custom = 'agents-sync[bot]'
  assert.deepEqual(trust({ botLogin: custom, laneActor: custom, issue: issueFor(PM, { author: custom }) }), [])
  // 自定义后默认机器人不再被认
  assert.equal(trust({ botLogin: custom }).length, 2)
  assert.deepEqual(trust({ botLogin: undefined }), [])
})

test('3.11 规则 3：名单里没有 marker.worker → 一条', () => {
  const m = { ...PM, worker: 'ghost' }
  assert.equal(trust({ marker: m, issue: issueFor(m) }).length, 1)
})

test('3.11 规则 3：工位不合格（名字不合格式或没有 families）算没有 → 一条', () => {
  const noFamilies = { ...ROSTER, workers: ROSTER.workers.map((w) => (w.name === 'codex' ? { name: 'codex', kind: 'action' } : w)) }
  assert.equal(trust({ roster: noFamilies }).length, 1)
  const badName = { ...ROSTER, workers: [...ROSTER.workers.filter((w) => w.name !== 'codex'), { name: 'Codex', kind: 'action', families: ['codex'] }] }
  assert.equal(trust({ roster: badName }).length, 1)
})

test('3.11 规则 3：工位 families 不含 marker.family → 一条', () => {
  const m = { ...PM, family: 'gemini' }
  // wanted 也是 gemini，只破坏名单这一条
  assert.equal(trust({ marker: m, issue: issueFor(m), wanted: [wantFor(m)] }).length, 1)
})

test('3.11 规则 3：工位写了 tiers 却不含 marker.tier → 一条；没写 tiers 不限档位', () => {
  const m = { ...PM, family: 'claude', tier: 'light', worker: 'shaoyi-max-1' }
  const roster = { ...ROSTER, workers: ROSTER.workers.map((w) => (w.name === 'shaoyi-max-1' ? { ...w, tiers: ['strong', 'build'] } : w)) }
  assert.equal(trust({ marker: m, issue: issueFor(m), wanted: [wantFor(m)], roster }).length, 1)
  // codex 没写 tiers：任何档位都行
  for (const tier of ['strong', 'build', 'light']) {
    const mc = { ...PM, tier }
    assert.deepEqual(trust({ marker: mc, issue: issueFor(mc), wanted: [wantFor(mc)] }), [], tier)
  }
})

test('3.11 规则 4：wanted 里没有这个任务与角色 → 一条', () => {
  assert.equal(trust({ wanted: [] }).length, 1)
  assert.equal(trust({ wanted: [wantFor({ ...PM, task: 'OTHER-1' })] }).length, 1)
  assert.equal(trust({ wanted: [wantFor({ ...PM, role: 'test' })] }).length, 1)
})

test('3.11 规则 4：wanted 的 family 不同 → 一条', () => {
  assert.equal(trust({ wanted: [wantFor(PM, { family: 'claude' })] }).length, 1)
})

test('3.11 规则 4：wanted 的 avoid 含 marker.worker → 一条', () => {
  assert.equal(trust({ wanted: [wantFor(PM, { avoid: ['codex'] })] }).length, 1)
  assert.deepEqual(trust({ wanted: [wantFor(PM, { avoid: ['shaoyi-max-1'] })] }), [])
})

test('3.11 规则 4：family 不同且 avoid 含工位 → 两条', () => {
  assert.equal(trust({ wanted: [wantFor(PM, { family: 'claude', avoid: ['codex'] })] }).length, 2)
})

test('3.11 规则 4 只比 family 与 avoid：wanted 的档位不同不算问题', () => {
  assert.deepEqual(trust({ wanted: [wantFor(PM, { tier: 'strong' })] }), [])
})

test('3.11 纯函数：同样输入两次结果深相等、不改输入', () => {
  const out = assertPure(trustProblems, TP({ laneActor: 'alice', wanted: [wantFor(PM, { family: 'claude', avoid: ['codex'] })] }))
  assert.equal(out.length, 3)
  assert.deepEqual(assertPure(trustProblems, TP()), [])
})

// ================================================================ 3.12 writebackGate

const SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)
const run = (over = {}) => ({
  name: 'agents-policy',
  headSha: SHA,
  app: 'github-actions',
  conclusion: 'success',
  startedAt: '2026-11-29T11:00:00Z',
  completedAt: '2026-11-29T11:05:00Z',
  ...over,
})

function WG(over = {}) {
  const marker = over.marker === undefined ? PM : over.marker
  return {
    pr: { number: 34, baseRef: 'main', headRef: 'agent/codex/M-B1', headSha: SHA, mergedAt: '2026-11-29T12:00:00Z' },
    marker,
    issue: issueFor(marker ?? PM),
    policyRuns: [run()],
    lastEditedAt: null,
    history: {},
    ...over,
  }
}

function gate(over) {
  const r = writebackGate(WG(over))
  assertStrings(r)
  return r
}

const prWith = (over) => ({ ...WG().pr, ...over })

test('3.12 全部满足 → []', () => {
  assert.deepEqual(gate(), [])
  assert.deepEqual(gate({ pr: prWith({ headRef: 'claude/feature-x' }) }), [])
})

test('3.12 规则 1：marker 为 null → 只返回一条（其余不查）', () => {
  assert.equal(gate({ marker: null }).length, 1)
  assert.equal(gate({ marker: null, pr: prWith({ baseRef: 'dev', headRef: 'x' }), policyRuns: [], issue: null }).length, 1)
})

test('3.12 规则 2：baseRef 不是 main → 一条', () => {
  assert.equal(gate({ pr: prWith({ baseRef: 'develop' }) }).length, 1)
  assert.equal(gate({ pr: prWith({ baseRef: 'refs/heads/main' }) }).length, 1)
})

test('3.12 规则 2：headRef 不以 claude/ 或 agent/ 开头 → 一条', () => {
  for (const headRef of ['feature/x', 'claudex/y', 'agents/x', 'main', 'Claude/x']) {
    assert.equal(gate({ pr: prWith({ headRef }) }).length, 1, headRef)
  }
  assert.equal(gate({ pr: prWith({ baseRef: 'dev', headRef: 'feature/x' }) }).length, 2)
})

test('3.12 规则 3：没有符合条件的 agents-policy 运行 → 一条', () => {
  assert.equal(gate({ policyRuns: [] }).length, 1)
  assert.equal(gate({ policyRuns: [run({ name: 'agents-ci' })] }).length, 1, '名字不对')
  assert.equal(gate({ policyRuns: [run({ headSha: OTHER_SHA })] }).length, 1, '提交不对')
  assert.equal(gate({ policyRuns: [run({ app: 'evil-app' })] }).length, 1, 'app 不是 github-actions')
  assert.equal(gate({ policyRuns: [run({ completedAt: null })] }).length, 1, '没有完成')
  const { completedAt, ...noCompleted } = run()
  assert.equal(typeof completedAt, 'string')
  assert.equal(gate({ policyRuns: [noCompleted] }).length, 1, '没有 completedAt 字段')
  assert.equal(gate({ policyRuns: [run({ completedAt: '2026-11-29T12:00:01Z' })] }).length, 1, '合并之后完成的不算')
})

test('3.12 规则 3：没有运行时只有一条（即使说明被编辑过）', () => {
  assert.equal(gate({ policyRuns: [], lastEditedAt: '2026-11-29T13:00:00Z' }).length, 1)
})

test('3.12 规则 3：completedAt 等于 mergedAt 算数（不晚于）', () => {
  assert.deepEqual(gate({ policyRuns: [run({ completedAt: '2026-11-29T12:00:00Z' })] }), [])
})

test('3.12 规则 3：conclusion 不是 success → 一条', () => {
  for (const conclusion of ['failure', 'neutral', 'cancelled', 'skipped', null]) {
    assert.equal(gate({ policyRuns: [run({ conclusion })] }).length, 1, String(conclusion))
  }
})

test('3.12 规则 3：取 completedAt 最晚的一个运行', () => {
  const early = { startedAt: '2026-11-29T10:00:00Z', completedAt: '2026-11-29T10:05:00Z' }
  const late = { startedAt: '2026-11-29T11:00:00Z', completedAt: '2026-11-29T11:05:00Z' }
  // 先成功后失败：最晚的失败 → 一条
  assert.equal(gate({ policyRuns: [run({ ...early }), run({ ...late, conclusion: 'failure' })] }).length, 1)
  // 先失败后成功 → 通过
  assert.deepEqual(gate({ policyRuns: [run({ ...early, conclusion: 'failure' }), run({ ...late })] }), [])
  // 数组顺序与时间顺序相反也一样按时间取
  assert.deepEqual(gate({ policyRuns: [run({ ...late }), run({ ...early, conclusion: 'failure' })] }), [])
  assert.equal(gate({ policyRuns: [run({ ...late, conclusion: 'failure' }), run({ ...early })] }).length, 1)
})

test('3.12 规则 3：合并之后的运行不算', () => {
  const after = { startedAt: '2026-11-29T12:10:00Z', completedAt: '2026-11-29T12:15:00Z' }
  // 合并前成功，合并后失败：只看合并前的 → 通过
  assert.deepEqual(gate({ policyRuns: [run(), run({ ...after, conclusion: 'failure' })] }), [])
  // 合并前失败，合并后成功：合并后的不能补救 → 一条
  assert.equal(gate({ policyRuns: [run({ conclusion: 'failure' }), run({ ...after })] }).length, 1)
})

test('3.12 规则 3：其它应用、其它提交、其它名字的运行不参与“最晚”的选择', () => {
  const later = { startedAt: '2026-11-29T11:30:00Z', completedAt: '2026-11-29T11:40:00Z' }
  // 真运行成功；更晚的伪造/无关运行失败 → 不影响
  assert.deepEqual(gate({ policyRuns: [run(), run({ ...later, app: 'evil-app', conclusion: 'failure' })] }), [])
  assert.deepEqual(gate({ policyRuns: [run(), run({ ...later, headSha: OTHER_SHA, conclusion: 'failure' })] }), [])
  assert.deepEqual(gate({ policyRuns: [run(), run({ ...later, name: 'agents-ci', conclusion: 'failure' })] }), [])
  // 真运行失败；更晚的伪造成功 → 不能补救
  assert.equal(gate({ policyRuns: [run({ conclusion: 'failure' }), run({ ...later, app: 'evil-app' })] }).length, 1)
  assert.equal(gate({ policyRuns: [run({ conclusion: 'failure' }), run({ ...later, app: 'github-actions-bot' })] }).length, 1)
})

test('3.12 规则 3：completedAt 相同时取数组里靠后的', () => {
  const same = { startedAt: '2026-11-29T11:00:00Z', completedAt: '2026-11-29T11:05:00Z' }
  assert.equal(gate({ policyRuns: [run({ ...same }), run({ ...same, conclusion: 'failure' })] }).length, 1)
  assert.deepEqual(gate({ policyRuns: [run({ ...same, conclusion: 'failure' }), run({ ...same })] }), [])
  // 相同时刻、不同写法（Date.parse 后相等）也按靠后的
  assert.deepEqual(gate({ policyRuns: [run({ ...same, conclusion: 'failure' }), run({ ...same, completedAt: '2026-11-29T12:05:00+01:00' })] }), [])
  // 靠后的那个决定 startedAt：编辑时间晚于它的 startedAt → 一条
  const r = gate({
    policyRuns: [run({ startedAt: '2026-11-29T11:03:00Z', completedAt: '2026-11-29T11:05:00Z' }), run({ startedAt: '2026-11-29T10:00:00Z', completedAt: '2026-11-29T11:05:00Z' })],
    lastEditedAt: '2026-11-29T10:30:00Z',
  })
  assert.equal(r.length, 1)
})

test('3.12 规则 3：时间比较用 Date.parse，不按字符串', () => {
  // 12:30+01:00 = 11:30Z，早于 12:00Z 的合并时间（字符串比较会误判为更晚）
  assert.deepEqual(gate({ policyRuns: [run({ startedAt: '2026-11-29T12:20:00+01:00', completedAt: '2026-11-29T12:30:00+01:00' })] }), [])
  // 11:30-01:00 = 12:30Z，晚于合并（字符串比较会误判为更早）→ 没有可用运行
  assert.equal(gate({ policyRuns: [run({ startedAt: '2026-11-29T11:20:00-01:00', completedAt: '2026-11-29T11:30:00-01:00' })] }).length, 1)
  // 编辑时间：11:30+01:00 = 10:30Z，早于 startedAt 11:00Z → 不算
  assert.deepEqual(gate({ lastEditedAt: '2026-11-29T11:30:00+01:00' }), [])
  // 编辑时间：10:30-01:00 = 11:30Z，晚于 startedAt 11:00Z → 一条
  assert.equal(gate({ lastEditedAt: '2026-11-29T10:30:00-01:00' }).length, 1)
})

test('3.12 规则 3：说明在最后一次检查开始之后被编辑 → 一条（含合并之后改的）', () => {
  assert.equal(gate({ lastEditedAt: '2026-11-29T11:00:01Z' }).length, 1, '检查运行中改的')
  assert.equal(gate({ lastEditedAt: '2026-11-29T11:30:00Z' }).length, 1, '检查完成后、合并前改的')
  assert.equal(gate({ lastEditedAt: '2026-11-29T13:00:00Z' }).length, 1, '合并之后改的')
  assert.deepEqual(gate({ lastEditedAt: '2026-11-29T11:00:00Z' }), [], '等于 startedAt 不算晚于')
  assert.deepEqual(gate({ lastEditedAt: '2026-11-29T10:00:00Z' }), [], '检查开始之前改的')
  assert.deepEqual(gate({ lastEditedAt: null }), [], '没编辑过')
})

test('3.12 规则 3：编辑时间与“最晚的运行”的 startedAt 比，不与更早的运行比', () => {
  const runs = [run({ startedAt: '2026-11-29T10:00:00Z', completedAt: '2026-11-29T10:05:00Z' }), run({ startedAt: '2026-11-29T11:00:00Z', completedAt: '2026-11-29T11:05:00Z' })]
  assert.deepEqual(gate({ policyRuns: runs, lastEditedAt: '2026-11-29T10:30:00Z' }), [])
  assert.equal(gate({ policyRuns: runs, lastEditedAt: '2026-11-29T11:30:00Z' }).length, 1)
})

test('3.12 规则 3：结论失败且编辑过 → 两条', () => {
  assert.equal(gate({ policyRuns: [run({ conclusion: 'failure' })], lastEditedAt: '2026-11-29T11:30:00Z' }).length, 2)
})

test('3.12 规则 4：issue 为 null → 一条', () => {
  assert.equal(gate({ issue: null }).length, 1)
})

test('3.12 规则 4：issue 编号不等于 marker.issue → 一条', () => {
  assert.equal(gate({ issue: { ...issueFor(PM), number: 13 } }).length, 1)
})

test('3.12 规则 4：Issue 标记读不出，或 task、role、family 与 PR 标记不同 → 一条', () => {
  assert.equal(gate({ issue: issueFor(PM, { body: '没有标记' }) }).length, 1)
  assert.equal(gate({ issue: issueFor(PM, { body: rawIssueMarker({ task: 'OTHER-1', role: 'implement', family: 'codex', tier: 'build' }) }) }).length, 1)
  assert.equal(gate({ issue: issueFor(PM, { body: rawIssueMarker({ task: 'M-B1', role: 'test', family: 'codex', tier: 'build' }) }) }).length, 1)
  assert.equal(gate({ issue: issueFor(PM, { body: rawIssueMarker({ task: 'M-B1', role: 'implement', family: 'claude', tier: 'build' }) }) }).length, 1)
  // 两处同时不同也只算这一条规则的一条
  assert.equal(gate({ issue: { ...issueFor(PM, { body: rawIssueMarker({ task: 'OTHER-1', role: 'test', family: 'claude', tier: 'build' }) }), number: 99 } }).length, 1)
})

test('3.12 规则 4：只比 task、role、family，档位与 avoid 不同不算问题', () => {
  assert.deepEqual(gate({ issue: issueFor(PM, { body: rawIssueMarker({ task: 'M-B1', role: 'implement', family: 'codex', tier: 'strong', avoid: ['codex'] }) }) }), [])
})

test('3.12 规则 5：评审的家族等于被评任务的实现方 → 一条', () => {
  const m = { task: 'XR-M-B1', role: 'review', family: 'codex', tier: 'strong', worker: 'codex', issue: 40 }
  const base = { marker: m, issue: issueFor(m), pr: prWith({ headRef: 'agent/codex/XR-M-B1' }) }
  assert.equal(gate({ ...base, history: { 'M-B1': { implementer: 'codex' } } }).length, 1)
  assert.deepEqual(gate({ ...base, history: { 'M-B1': { implementer: 'claude' } } }), [])
  assert.deepEqual(gate({ ...base, history: {} }), [], '没有历史')
  assert.deepEqual(gate({ ...base, history: { 'M-B1': {} } }), [], '历史里没有 implementer')
  // 历史里 XR 自己的记录不算
  assert.deepEqual(gate({ ...base, history: { 'XR-M-B1': { implementer: 'codex' } } }), [])
  // 第二轮评审编号 XR-M-B1-r2 的被评任务也是 M-B1
  const m2 = { ...m, task: 'XR-M-B1-r2' }
  assert.equal(gate({ marker: m2, issue: issueFor(m2), pr: prWith({ headRef: 'agent/codex/XR-M-B1-r2' }), history: { 'M-B1': { implementer: 'codex' } } }).length, 1)
})

test('3.12 规则 5 只对 review：实现角色与历史里的实现方相同不算问题', () => {
  assert.deepEqual(gate({ history: { 'M-B1': { implementer: 'codex' } } }), [])
})

test('3.12 多条规则同时破坏：各一条', () => {
  const r = gate({ pr: prWith({ baseRef: 'dev', headRef: 'feature/x' }), policyRuns: [run({ conclusion: 'failure' })], lastEditedAt: '2026-11-29T13:00:00Z', issue: null })
  assert.equal(r.length, 5)
})

test('3.12 纯函数：同样输入两次结果深相等、不改输入', () => {
  const input = WG({
    policyRuns: [
      run({ completedAt: '2026-11-29T11:05:00Z', conclusion: 'failure' }),
      run({ completedAt: '2026-11-29T11:05:00Z' }),
      run({ completedAt: '2026-11-29T10:05:00Z', startedAt: '2026-11-29T10:00:00Z' }),
    ],
    lastEditedAt: '2026-11-29T11:30:00Z',
  })
  const out = assertPure(writebackGate, input)
  assert.equal(out.length, 1)
  assert.deepEqual(assertPure(writebackGate, WG()), [])
})
