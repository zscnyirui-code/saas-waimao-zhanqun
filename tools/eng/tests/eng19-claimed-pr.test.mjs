// tools/eng/tests/eng19-claimed-pr.test.mjs
//
// ENG-19 领取即授权的 PR：独立验收测试（J2-03：测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/AGENTS-ON-GITHUB.md 第 3 节 3.16 titleTaskIds / isProtectedPath / claimedPrProblems
// （2026-12-03 安全预审后的版本：isProtectedPath 7 条规则；claimedPrProblems 新增第 8 条评审报告规则，原 8–10 顺延为 9–11）
// （files、lockedPaths 的形状见 3.5；manualBy、owners 见 3.14；lockManifests 见 3.15）。
// 只断言条数、顺序、包含的路径、任务编号或分支名，不断言消息全文。
// 用命名空间导入：函数尚未导出时每个用例单独失败，而不是整个文件导入失败。

import assert from 'node:assert/strict'
import test from 'node:test'

import * as plan from '../github/plan.mjs'

const fn = (name) => {
  const f = plan[name]
  assert.equal(typeof f, 'function', `plan.mjs 应导出函数 ${name}`)
  return f
}
const titleTaskIds = (...a) => fn('titleTaskIds')(...a)
const isProtectedPath = (...a) => fn('isProtectedPath')(...a)
const claimedPrProblems = (...a) => fn('claimedPrProblems')(...a)

// ---------------------------------------------------------------- 公共工具

const clone = (o) => structuredClone(o)

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o)) deepFreeze(v)
  }
  return o
}

function assertStrings(list) {
  assert.ok(Array.isArray(list), '应返回数组')
  for (const s of list) assert.equal(typeof s, 'string', '每条问题都应是字符串')
  return list
}

/** 断言 list 里恰好一条包含 needle，返回其下标 */
function indexOfOnly(list, needle) {
  const hits = list.map((s, i) => (s.includes(needle) ? i : -1)).filter((i) => i >= 0)
  assert.equal(hits.length, 1, `应恰好一条包含 ${needle}：${JSON.stringify(list)}`)
  return hits[0]
}

const HEAD = 'claude/eng-19-claimed'
const OTHER = 'claude/other-session-x7q'
// 锁定测试放在不受保护的目录里，这样规则 9 的用例不会顺带触发规则 11（tools/ 现在整体受保护）
const LOCK_A = 'packages/core/test/locked-a.test.ts'
const LOCK_B = 'packages/core/test/locked-b.test.ts'
const MAN_A = '.eng/test-locks/locks-base-a-tests.json'
const MAN_B = '.eng/test-locks/locks-base-b-tests.json'

const claim = (branch, extra = {}) => ({ branch, agent: 'claude', heartbeat_at: '2026-12-03T00:00:00.000Z', ...extra })

const okInput = (over = {}) => ({
  headRef: HEAD,
  title: '[ENG-19] 领取即授权的 PR',
  prNumber: 42,
  author: 'member-login',
  sameRepo: true,
  permission: 'write',
  files: [{ path: 'packages/core/src/claims.ts', status: 'modified' }],
  lockedPaths: [LOCK_A, LOCK_B],
  lockManifests: [MAN_A, MAN_B],
  claims: { 'ENG-19': claim(HEAD) },
  pulls: [],
  manualBy: null,
  owners: ['owner-login'],
  ...over,
})

const run = (input) => assertStrings(claimedPrProblems(input))

// ================================================================ titleTaskIds

test('titleTaskIds：规格示例写法都认', () => {
  assert.deepEqual(titleTaskIds('[FRZ-09] 商户后台'), ['FRZ-09'])
  assert.deepEqual(titleTaskIds('[XR-ENG-18] 交叉评审'), ['XR-ENG-18'])
  assert.deepEqual(titleTaskIds('[XR-FOO-r2] 第二轮'), ['XR-FOO-r2'])
  assert.deepEqual(titleTaskIds('[FU-M-J4-BOOT] 启动'), ['FU-M-J4-BOOT'])
})

test('titleTaskIds：一个标题多个编号，按出现顺序', () => {
  assert.deepEqual(titleTaskIds('[A-1][B-2] 两个任务'), ['A-1', 'B-2'])
  assert.deepEqual(titleTaskIds('[B-2] 中间 [A-1] 结尾'), ['B-2', 'A-1'])
  assert.deepEqual(titleTaskIds('修复 [ENG-19] 并评审 [XR-ENG-18]'), ['ENG-19', 'XR-ENG-18'])
})

test('titleTaskIds：重复的编号去重，保留第一次出现的位置', () => {
  assert.deepEqual(titleTaskIds('[A-1] [B-2] [A-1] [C-3] [B-2]'), ['A-1', 'B-2', 'C-3'])
})

test('titleTaskIds：不合格的方括号内容不算，合格的照常读出', () => {
  assert.deepEqual(titleTaskIds('[WIP][ENG-19] 标题 [draft] [XR-ENG-18]'), ['ENG-19', 'XR-ENG-18'])
})

test('titleTaskIds：反例都返回 []', () => {
  for (const t of [
    '[WIP] 草稿',
    '[draft] 草稿',
    '[ ENG-1 ] 有空格',
    '[ENG-1 ] 尾空格',
    '[ ENG-1] 头空格',
    '[eng-1] 小写开头',
    '[Eng-1] 首字母后跟小写',
    '[ENG] 没有连字符',
    '[ENG-] 连字符后为空',
    '[ENG--1] 空段',
    '[-ENG-1] 连字符开头',
    '[1ENG-1] 数字开头',
    '[ENG_1-2] 下划线',
    '[ENG-1.2] 点',
    '[ENG-1/2] 斜杠',
    'ENG-19 没有方括号',
    '(ENG-19) 圆括号',
    '{ENG-19} 花括号',
    '[] 空',
    '',
  ]) {
    assert.deepEqual(titleTaskIds(t), [], t)
  }
})

test('titleTaskIds：长度上限 64（恰好 64 认，65 不认）', () => {
  const id64 = `A-${'b'.repeat(62)}`
  const id65 = `A-${'b'.repeat(63)}`
  assert.equal(id64.length, 64)
  assert.deepEqual(titleTaskIds(`[${id64}] x`), [id64])
  assert.deepEqual(titleTaskIds(`[${id65}] x`), [])
  assert.deepEqual(titleTaskIds(`[${id65}][B-2] x`), ['B-2'])
})

test('titleTaskIds：title 不是字符串 → []', () => {
  for (const t of [undefined, null, 1, true, {}, ['[A-1]'], { title: '[A-1]' }, Buffer.from('[A-1]')]) {
    assert.deepEqual(titleTaskIds(t), [], String(t))
  }
})

test('titleTaskIds：toString、__proto__ 之类不是合格编号', () => {
  assert.deepEqual(titleTaskIds('[toString] [__proto__] [constructor] [hasOwnProperty]'), [])
})

test('titleTaskIds：纯函数，相同输入相同输出', () => {
  const t = '[B-2][A-1][B-2] x'
  assert.deepEqual(titleTaskIds(t), titleTaskIds(t))
  assert.deepEqual(titleTaskIds(t), ['B-2', 'A-1'])
})

// ================================================================ isProtectedPath

const PROTECTED = [
  // 1. .github/
  '.github/workflows/agents-policy.yml',
  '.github/CODEOWNERS',
  '.github/agents/workers.json',
  // 2. 整个 tools/
  'tools/eng/github/plan.mjs',
  'tools/eng/conductor/safety.mjs',
  'tools/eng/cli.mjs',
  'tools/eng/lib/claims.mjs',
  'tools/eng/tests/eng19-claimed-pr.test.mjs',
  'tools/accept/drill-stack.mjs',
  'tools/dev/setup.sh',
  'tools/x',
  // 3. infra/deploy/、infra/environments/
  'infra/deploy/deploy.sh',
  'infra/environments/prod.yaml',
  // 4. 任何一级目录名是 .claude、.agents、.gemini、.codex
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/agents/x.md',
  '.claude/agents/test-author.md',
  '.claude/skills/a/SKILL.md',
  '.claude/hooks/stop.sh',
  'apps/x/.claude/agents/a.md',
  'apps/x/.claude/settings.local.json',
  'deep/nested/dir/.claude/settings.json',
  '.agents/workflows/w.yaml',
  'packages/p/.agents/x.json',
  '.gemini/settings.json',
  'a/b/.gemini/c/d.txt',
  '.codex/config.toml',
  'x/.codex/y',
  // 5. 特定文件名，任何目录
  'CLAUDE.md',
  'apps/admin/CLAUDE.md',
  'AGENTS.md',
  'packages/core/AGENTS.md',
  'GEMINI.md',
  'docs/GEMINI.md',
  '.mcp.json',
  'apps/x/.mcp.json',
  '.gitattributes',
  'packages/db/.gitattributes',
  '.gitmodules',
  'vendor/.gitmodules',
  '.lfsconfig',
  'assets/.lfsconfig',
  // 6. .env、.env.*
  '.env',
  'apps/api/.env',
  '.env.local',
  '.env.example',
  'apps/x/.env.production',
  // 7. 仓库根的 package.json
  'package.json',
]

const PROTECTED_CASE = [
  '.GITHUB/workflows/x.yml',
  '.GitHub/CODEOWNERS',
  'Tools/Eng/cli.mjs',
  'TOOLS/accept/x.mjs',
  'Infra/Deploy/a.sh',
  'INFRA/ENVIRONMENTS/b.yaml',
  '.Claude/Settings.JSON',
  'a/.CLAUDE/agents/x.md',
  '.AGENTS/x',
  'p/.Gemini/x',
  '.CODEX/x',
  'claude.md',
  'apps/Claude.md',
  'agents.md',
  'Gemini.MD',
  '.MCP.JSON',
  '.GitAttributes',
  '.ENV',
  'x/.Env.Local',
  'Package.json',
  'PACKAGE.JSON',
]

const NOT_PROTECTED = [
  // 规格明列的不受保护
  '.eng/state.json',
  '.eng/events/2026-12.jsonl',
  '.eng/test-locks/locks-new-tests.json',
  'docs/engineering/AGENTS-ON-GITHUB.md',
  'apps/admin/src/index.ts',
  'packages/core/src/index.ts',
  'packages/a/package.json',
  'apps/admin/package.json',
  'pnpm-lock.yaml',
  'infra/selfhosted/x',
  'infra/selfhosted/compose.yaml',
  'README.md',
  'biome.json',
  'pnpm-workspace.yaml',
  // 前缀必须到目录边界、且在开头
  'tools',
  'toolsx/a.mjs',
  'tool/a.mjs',
  'x/tools/eng/cli.mjs',
  'packages/tools/a.mjs',
  'x/.github/workflows/a.yml',
  'github/workflows/a.yml',
  'infra/deployx/a.sh',
  'infra/other/a.yaml',
  'x/infra/deploy/a.sh',
  // 规则 4 只看目录段，不看文件名；目录名必须整段相等
  '.claude',
  'apps/x/.claude',
  '.agents',
  'docs/.gemini',
  'x/.codex',
  'claude/settings.json',
  'x.claude/settings.json',
  '.claudex/settings.json',
  'a/.claude-old/x.md',
  '.agent/x',
  'agents/x.md',
  'gemini/x',
  'codex/x',
  // 文件名必须整段相等
  'CLAUDE.md.bak',
  'NOTCLAUDE.md',
  'claude.md/x.ts',
  'docs/claude-md.txt',
  'x.mcp.json',
  'mcp.json',
  'gitattributes',
  // .env 规则
  'my.env',
  '.envrc',
  '.environment',
  'env',
  'config/env.ts',
  '.env/x.ts',
  // 根 package.json 规则：只认整个路径
  'package.json.bak',
  'x/package.json',
  'mypackage.json',
  'package-lock.json',
  'settings.json',
  // 空串
  '',
]

test('isProtectedPath：正例表（规则 1–7）', () => {
  for (const p of PROTECTED) assert.equal(isProtectedPath(p), true, p)
})

test('isProtectedPath：先整体转小写再比（大小写变体同样受保护）', () => {
  for (const p of PROTECTED_CASE) assert.equal(isProtectedPath(p), true, p)
})

test('isProtectedPath：反例表', () => {
  for (const p of NOT_PROTECTED) assert.equal(isProtectedPath(p), false, p)
})

test('isProtectedPath：path 不是字符串 → false', () => {
  for (const p of [undefined, null, 1, true, {}, ['.github/x'], { path: '.github/x' }, Buffer.from('.github/x')]) {
    assert.equal(isProtectedPath(p), false, String(p))
  }
})

test('isProtectedPath：返回严格布尔', () => {
  assert.equal(isProtectedPath('.github/x'), true)
  assert.equal(isProtectedPath('docs/x.md'), false)
})

// ================================================================ claimedPrProblems：通过

test('合格输入 → []', () => {
  assert.deepEqual(run(okInput()), [])
})

test('不受保护的路径都通过：.eng/、docs/、apps/、packages/（含子包 package.json）、pnpm-lock.yaml、infra/selfhosted/、新增锁定清单', () => {
  const files = [
    { path: '.eng/state.json', status: 'modified' },
    { path: '.eng/test-locks/locks-eng19-tests.json', status: 'added' },
    { path: 'packages/core/src/x.ts', status: 'modified' },
    { path: 'packages/a/package.json', status: 'modified' },
    { path: 'apps/admin/package.json', status: 'modified' },
    { path: 'pnpm-lock.yaml', status: 'modified' },
    { path: 'infra/selfhosted/compose.yaml', status: 'modified' },
    { path: 'apps/admin/src/y.ts', status: 'removed' },
    { path: 'docs/new.md', status: 'renamed', previous: 'docs/old.md' },
    { path: 'packages/core/test/new.test.ts', status: 'added' },
  ]
  assert.deepEqual(run(okInput({ files })), [])
})

test('lockManifests、pulls 省略时按 [] 处理', () => {
  const input = okInput()
  delete input.lockManifests
  delete input.pulls
  assert.deepEqual(run(input), [])
})

test('领取记录的其他字段不影响（agent、heartbeat 任意）', () => {
  assert.deepEqual(run(okInput({ claims: { 'ENG-19': { branch: HEAD } } })), [])
  assert.deepEqual(run(okInput({ claims: { 'ENG-19': claim(HEAD, { agent: 'gemini', extra: 1 }) } })), [])
})

// ================================================================ 规则 0：owner 认领

test('规则 0：manualBy 在 owners 里 → []，其余都不查', () => {
  const bad = okInput({
    headRef: 'feature/x',
    sameRepo: false,
    permission: 'none',
    title: '[WIP]',
    files: [
      { path: LOCK_A, status: 'modified' },
      { path: MAN_A, status: 'removed' },
      { path: '.github/workflows/x.yml', status: 'modified' },
    ],
    claims: null,
    manualBy: 'owner-login',
  })
  assert.deepEqual(run(bad), [])
  assert.deepEqual(run(okInput({ files: [], claims: null, manualBy: 'owner-login', owners: ['x', 'owner-login'] })), [])
})

test('规则 0：manualBy 不在 owners 里、为 null、或不是字符串 → 照常检查', () => {
  const base = { headRef: 'feature/x', claims: { 'ENG-19': claim('feature/x') } }
  assert.equal(run(okInput({ ...base, manualBy: 'someone-else' })).length, 1)
  assert.equal(run(okInput({ ...base, manualBy: null })).length, 1)
  assert.equal(run(okInput({ ...base, manualBy: null, owners: [null] })).length, 1)
  assert.equal(run(okInput({ ...base, manualBy: 1, owners: [1] })).length, 1)
  assert.equal(run(okInput({ ...base, manualBy: ['owner-login'], owners: ['owner-login'] })).length, 1)
})

test('规则 0：owners 省略时按 [] 处理，不短路也不抛错', () => {
  const input = okInput({ headRef: 'feature/x', claims: { 'ENG-19': claim('feature/x') }, manualBy: 'owner-login' })
  delete input.owners
  assert.equal(run(input).length, 1)
})

// ================================================================ 规则 1–5

test('规则 1：headRef 以 claude/ 或 agent/ 开头 → 通过', () => {
  for (const h of ['claude/a', 'agent/b-c']) {
    assert.deepEqual(run(okInput({ headRef: h, claims: { 'ENG-19': claim(h) } })), [], h)
  }
})

test('规则 1：headRef 不以 claude/ 或 agent/ 开头 → 一条问题', () => {
  for (const h of ['feature/x', 'main', 'Claude/x', 'xclaude/x', 'claude-x', 'agents/x', 'refs/heads/claude/x']) {
    const r = run(okInput({ headRef: h, claims: { 'ENG-19': claim(h) } }))
    assert.equal(r.length, 1, `${h}：${JSON.stringify(r)}`)
  }
})

test('规则 1：headRef 不是字符串 → 一条问题（领取记录对不上另算规则 6）', () => {
  for (const h of [undefined, null, 1]) {
    const r = run(okInput({ headRef: h }))
    // 规则 1 一条 + 规则 6 分支不符一条（含持有分支名）
    assert.equal(r.length, 2, `${String(h)}：${JSON.stringify(r)}`)
    assert.ok(r[1].includes('ENG-19') && r[1].includes(HEAD), JSON.stringify(r))
  }
})

test('规则 2：sameRepo 不是 true → 一条问题', () => {
  for (const s of [false, undefined, null, 'true', 1]) {
    const r = run(okInput({ sameRepo: s }))
    assert.equal(r.length, 1, `${String(s)}：${JSON.stringify(r)}`)
  }
})

test('规则 3：permission 为 admin、maintain、write → 通过', () => {
  for (const p of ['admin', 'maintain', 'write']) assert.deepEqual(run(okInput({ permission: p })), [], p)
})

test('规则 3：permission 为 triage、read、none、null、缺失或其他 → 一条问题', () => {
  for (const p of ['triage', 'read', 'none', null, undefined, '', 'owner', 'push', 1, ['write'], { permission: 'write' }]) {
    const r = run(okInput({ permission: p }))
    assert.equal(r.length, 1, `${JSON.stringify(p)}：${JSON.stringify(r)}`)
  }
})

test('规则 4：文件数为 0 → 一条问题', () => {
  const r = run(okInput({ files: [] }))
  assert.equal(r.length, 1, JSON.stringify(r))
})

test('规则 5：标题里没有合格编号 → 一条问题，规则 6、7 不再出问题', () => {
  for (const t of ['没有编号', '[WIP] 草稿', '[eng-19] 小写', undefined, null]) {
    const r = run(okInput({ title: t, claims: null }))
    assert.equal(r.length, 1, `${String(t)}：${JSON.stringify(r)}`)
  }
})

test('规则 1–5 同时违反：各一条，共五条', () => {
  const r = run(okInput({ headRef: 'feature/x', sameRepo: false, permission: 'read', files: [], title: '[draft]' }))
  assert.equal(r.length, 5, JSON.stringify(r))
})

// ================================================================ 规则 6：领取记录

test('规则 6：claims 为 null 或不是普通对象 → 每个编号一条（含编号）', () => {
  for (const c of [null, undefined, 'ENG-19', 1, [], [claim(HEAD)], new Map([['ENG-19', claim(HEAD)]])]) {
    const r = run(okInput({ claims: c }))
    assert.equal(r.length, 1, `${String(c)}：${JSON.stringify(r)}`)
    assert.ok(r[0].includes('ENG-19'), r[0])
  }
  const r2 = run(okInput({ title: '[A-1][B-2] x', claims: null }))
  assert.equal(r2.length, 2, JSON.stringify(r2))
  assert.ok(r2[0].includes('A-1') && r2[1].includes('B-2'), JSON.stringify(r2))
})

test('规则 6：没有这个编号的领取记录 → 一条问题（含编号）', () => {
  const r = run(okInput({ claims: { 'ENG-18': claim(HEAD) } }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('ENG-19'), r[0])
})

test('规则 6：claims[编号] 不是普通对象 → 一条问题（含编号）', () => {
  for (const v of [null, HEAD, 1, true, [HEAD], [{ branch: HEAD }]]) {
    const r = run(okInput({ claims: { 'ENG-19': v } }))
    assert.equal(r.length, 1, `${JSON.stringify(v)}：${JSON.stringify(r)}`)
    assert.ok(r[0].includes('ENG-19'), r[0])
  }
})

test('规则 6：branch 不是非空字符串 → 一条问题（含编号）', () => {
  for (const b of [undefined, null, '', 1, [HEAD], { name: HEAD }]) {
    const r = run(okInput({ claims: { 'ENG-19': { branch: b, agent: 'claude' } } }))
    assert.equal(r.length, 1, `${JSON.stringify(b)}：${JSON.stringify(r)}`)
    assert.ok(r[0].includes('ENG-19'), r[0])
  }
})

test('规则 6：branch 不等于 headRef → 一条问题（含编号和持有它的分支名）', () => {
  const r = run(okInput({ claims: { 'ENG-19': claim(OTHER) } }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('ENG-19'), r[0])
  assert.ok(r[0].includes(OTHER), r[0])
})

test('规则 6：分支名大小写不同也算不符', () => {
  const r = run(okInput({ claims: { 'ENG-19': claim('claude/ENG-19-claimed') } }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('claude/ENG-19-claimed'), r[0])
})

test('规则 6：不看过期——心跳很旧、带过期字段的领取记录仍然算数', () => {
  const stale = claim(HEAD, { heartbeat_at: '2020-01-01T00:00:00.000Z', expires_at: '2020-01-01T01:00:00.000Z', expired: true, status: 'expired' })
  assert.deepEqual(run(okInput({ claims: { 'ENG-19': stale } })), [])
})

test('规则 6：多个编号按标题出现顺序各查一遍', () => {
  const r = run(
    okInput({
      title: '[C-3][A-1][B-2] x',
      claims: { 'A-1': claim(OTHER), 'B-2': claim(HEAD) },
    }),
  )
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.ok(r[0].includes('C-3'), r[0])
  assert.ok(r[1].includes('A-1') && r[1].includes(OTHER), r[1])
})

test('规则 6：标题里重复写同一编号只查一次', () => {
  const r = run(okInput({ title: '[A-1] x [A-1]', claims: {} }))
  assert.equal(r.length, 1, JSON.stringify(r))
})

test('规则 6：只读 claims 自己的属性——原型上的记录不算', () => {
  const claims = Object.create({ 'ENG-19': claim(HEAD) })
  const r = run(okInput({ claims }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('ENG-19'), r[0])
})

test('规则 6：Object.prototype 被污染时也不算领取', () => {
  const key = 'POLLUTED-19'
  try {
    Object.defineProperty(Object.prototype, key, { value: claim(HEAD), configurable: true, enumerable: false, writable: true })
    const r = run(okInput({ title: `[${key}] x`, claims: {} }))
    assert.equal(r.length, 1, JSON.stringify(r))
    assert.ok(r[0].includes(key), r[0])
  } finally {
    delete Object.prototype[key]
  }
})

test('规则 6：claims 里有 __proto__、toString 自有键也不影响别的编号', () => {
  const claims = JSON.parse(`{"__proto__":{"ENG-19":{"branch":"${HEAD}"}},"toString":{"branch":"${HEAD}"}}`)
  const r = run(okInput({ claims }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('ENG-19'), r[0])
})

test('规则 6：XR-constructor 这类编号不能靠原型上的 constructor 蒙混', () => {
  // 标题编号 XR-constructor 合格；claims 里没有它的自有记录 → 规则 6 一条
  const r = run(okInput({ title: '[XR-constructor] x', claims: {} }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('XR-constructor'), r[0])
})

// ================================================================ 规则 7：交叉评审独立性

const xrInput = (over = {}) =>
  okInput({
    title: '[XR-FIX-A] 交叉评审',
    claims: { 'XR-FIX-A': claim(HEAD), 'FIX-A': claim(OTHER) },
    pulls: [
      { number: 7, title: '[FIX-A] 实现', headRef: OTHER },
      { number: 42, title: '[XR-FIX-A] 交叉评审', headRef: HEAD },
    ],
    ...over,
  })

test('规则 7：不同分支的 Claude 会话评审 → 通过（同一作者也行）', () => {
  assert.deepEqual(run(xrInput()), [])
  assert.deepEqual(run(xrInput({ author: 'member-login' })), [])
})

test('规则 7：被评审任务没有领取记录 → 规则 7 不因此出问题', () => {
  assert.deepEqual(run(xrInput({ claims: { 'XR-FIX-A': claim(HEAD) } })), [])
})

test('规则 7a：标题同时包含被评审的任务 → 一条问题（含 XR 编号）', () => {
  const r = run(xrInput({ title: '[FIX-A][XR-FIX-A] 实现加评审', claims: { 'XR-FIX-A': claim(HEAD), 'FIX-A': claim(OTHER) } }))
  // 规则 6：FIX-A 分支不符（一条）；规则 7a：一条
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.ok(r[0].includes('FIX-A') && r[0].includes(OTHER), r[0])
  assert.ok(r[1].includes('XR-FIX-A'), r[1])
})

test('规则 7a：-r<数字> 后缀去掉后比较（XR-FOO-r2 评审 FOO-1）', () => {
  const r = run(
    okInput({
      title: '[XR-FOO-1-r2][FOO-1] x',
      claims: { 'XR-FOO-1-r2': claim(HEAD), 'FOO-1': claim(OTHER) },
    }),
  )
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.ok(r[1].includes('XR-FOO-1-r2'), r[1])
})

test('规则 7b：被评审任务的领取分支等于 headRef → 一条问题（含 XR 编号）', () => {
  const r = run(xrInput({ claims: { 'XR-FIX-A': claim(HEAD), 'FIX-A': claim(HEAD) } }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('XR-FIX-A'), r[0])
})

test('规则 7b：带 -r<数字> 后缀的 XR 编号同样查被评审任务的领取', () => {
  const r = run(okInput({ title: '[XR-FIX-A-r3] x', claims: { 'XR-FIX-A-r3': claim(HEAD), 'FIX-A': claim(HEAD) } }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('XR-FIX-A-r3'), r[0])
})

test('规则 7c：同分支另一个 PR 的标题提到被评审任务 → 一条问题（含 XR 编号）', () => {
  for (const t of ['[FIX-A] 实现', 'FIX-A：实现', 'FIX-A', 'fixes FIX-A', '实现 FIX-A。', '(FIX-A)', '[XR-B-1][FIX-A] x']) {
    const r = run(xrInput({ pulls: [{ number: 7, title: t, headRef: HEAD }] }))
    assert.equal(r.length, 1, `${t}：${JSON.stringify(r)}`)
    assert.ok(r[0].includes('XR-FIX-A'), r[0])
  }
})

test('规则 7c：“提到”的边界——前后紧挨字母、数字或连字符的不算', () => {
  for (const t of ['[XR-FIX-A] 评审', '[FIX-A-2] 另一个', 'FIX-AB', 'FIX-A1', '1FIX-A', 'XFIX-A', 'PREFIX-A', '-FIX-A', 'FIX-A-']) {
    const r = run(xrInput({ pulls: [{ number: 7, title: t, headRef: HEAD }] }))
    assert.deepEqual(r, [], t)
  }
})

test('规则 7c：编号等于 prNumber 的（本 PR 自己）不算', () => {
  const r = run(xrInput({ title: '[XR-FIX-A] 评审 FIX-A', pulls: [{ number: 42, title: '[XR-FIX-A] 评审 FIX-A', headRef: HEAD }] }))
  assert.deepEqual(r, [])
})

test('规则 7c：别的分支的 PR 提到被评审任务不算', () => {
  const r = run(xrInput({ pulls: [{ number: 7, title: '[FIX-A] 实现', headRef: OTHER }] }))
  assert.deepEqual(r, [])
})

test('规则 7c：已关闭、已合并的 PR 也算（pulls 里的项不看状态）', () => {
  const r = run(xrInput({ pulls: [{ number: 7, title: '[FIX-A] 实现', headRef: HEAD, state: 'closed', merged: true }] }))
  assert.equal(r.length, 1, JSON.stringify(r))
})

test('规则 7c：title 不是字符串的项跳过', () => {
  const pulls = [
    { number: 7, title: null, headRef: HEAD },
    { number: 8, headRef: HEAD },
    { number: 9, title: ['FIX-A'], headRef: HEAD },
  ]
  assert.deepEqual(run(xrInput({ pulls })), [])
})

test('规则 7：a、b、c 同时成立 → 这个 XR 编号只有一条', () => {
  const r = run(
    okInput({
      title: '[XR-FIX-A][FIX-A] x',
      claims: { 'XR-FIX-A': claim(HEAD), 'FIX-A': claim(HEAD) },
      pulls: [
        { number: 7, title: '[FIX-A] 实现', headRef: HEAD },
        { number: 8, title: 'FIX-A 再修', headRef: HEAD },
      ],
    }),
  )
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('XR-FIX-A'), r[0])
})

test('规则 7：多个 XR 编号按出现顺序各至多一条', () => {
  const r = run(
    okInput({
      title: '[XR-B-2][XR-A-1][XR-C-3] x',
      claims: { 'XR-A-1': claim(HEAD), 'XR-B-2': claim(HEAD), 'XR-C-3': claim(HEAD), 'A-1': claim(HEAD), 'B-2': claim(HEAD), 'C-3': claim(OTHER) },
    }),
  )
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.ok(r[0].includes('XR-B-2'), r[0])
  assert.ok(r[1].includes('XR-A-1'), r[1])
})

test('规则 7：不以 XR- 开头的编号不做独立性检查', () => {
  const r = run(
    okInput({
      title: '[FIX-A] 实现',
      claims: { 'FIX-A': claim(HEAD) },
      pulls: [{ number: 7, title: '[FIX-A] 早先的 PR', headRef: HEAD }],
    }),
  )
  assert.deepEqual(r, [])
})

// ================================================================ 规则 8：评审报告只能出现在评审 PR 里

const REPORT_A = 'docs/engineering/reviews/FIX-A-cross-review.md'
const REPORT_B = 'docs/engineering/reviews/FIX-B-cross-review.md'

test('规则 8：实现 PR 带上自己任务的评审报告 → 一条问题（含路径）', () => {
  const r = run(okInput({ files: [{ path: 'docs/engineering/reviews/ENG-19-cross-review.md', status: 'added' }] }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('docs/engineering/reviews/ENG-19-cross-review.md'), r[0])
})

test('规则 8：改、删已有的评审报告同样要评审 PR', () => {
  for (const status of ['modified', 'removed']) {
    const r = run(okInput({ files: [{ path: REPORT_A, status }] }))
    assert.equal(r.length, 1, `${status}：${JSON.stringify(r)}`)
    assert.ok(r[0].includes(REPORT_A), r[0])
  }
})

test('规则 8：标题有匹配的 XR 编号 → 放行（含 -r<数字> 后缀）', () => {
  assert.deepEqual(run(xrInput({ files: [{ path: REPORT_A, status: 'added' }] })), [])
  assert.deepEqual(run(xrInput({ files: [{ path: REPORT_A, status: 'modified' }] })), [])
  const r2 = okInput({
    title: '[XR-FIX-A-r2] 第二轮',
    claims: { 'XR-FIX-A-r2': claim(HEAD), 'FIX-A': claim(OTHER) },
    files: [{ path: REPORT_A, status: 'modified' }],
  })
  assert.deepEqual(run(r2), [])
})

test('规则 8：同一个标题里多个编号，只要有一个 XR 编号对应 T 就放行', () => {
  const input = okInput({
    title: '[ENG-19][XR-FIX-A] 顺手评审',
    claims: { 'ENG-19': claim(HEAD), 'XR-FIX-A': claim(HEAD), 'FIX-A': claim(OTHER) },
    files: [
      { path: 'packages/core/src/x.ts', status: 'modified' },
      { path: REPORT_A, status: 'added' },
    ],
  })
  assert.deepEqual(run(input), [])
})

test('规则 8：XR 编号对应别的任务 → 不放行（含路径）', () => {
  const r = run(xrInput({ files: [{ path: REPORT_B, status: 'added' }] }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes(REPORT_B), r[0])
})

test('规则 8：评审 PR 同时带两份报告，只有不匹配的那份出问题', () => {
  const r = run(
    xrInput({
      files: [
        { path: REPORT_A, status: 'added' },
        { path: REPORT_B, status: 'added' },
      ],
    }),
  )
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes(REPORT_B), r[0])
  assert.ok(!r[0].includes(REPORT_A), r[0])
})

test('规则 8：被评审任务 T 是“XR- 编号去前缀去 -r 后缀”后整体相等，不是包含或前缀', () => {
  // 标题 [XR-FIX-A]：T=FIX-A；报告 FIX-AB、FIX-A-2、XR-FIX-A 的都不匹配
  for (const p of [
    'docs/engineering/reviews/FIX-AB-cross-review.md',
    'docs/engineering/reviews/FIX-A-2-cross-review.md',
    'docs/engineering/reviews/XR-FIX-A-cross-review.md',
    'docs/engineering/reviews/fix-a-cross-review.md',
  ]) {
    const r = run(xrInput({ files: [{ path: p, status: 'added' }] }))
    assert.equal(r.length, 1, `${p}：${JSON.stringify(r)}`)
    assert.ok(r[0].includes(p), r[0])
  }
})

test('规则 8：不以 XR- 开头的编号不算评审编号（标题写 [FIX-A] 也不能带 FIX-A 的报告）', () => {
  const r = run(okInput({ title: '[FIX-A] 实现', claims: { 'FIX-A': claim(HEAD) }, files: [{ path: REPORT_A, status: 'added' }] }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes(REPORT_A), r[0])
})

test('规则 8：只认完全匹配的路径（区分大小写、必须在 docs/engineering/reviews/ 下、文件名以 -cross-review.md 结尾）', () => {
  const files = [
    { path: 'docs/engineering/reviews/README.md', status: 'modified' },
    { path: 'docs/engineering/reviews/FIX-A-cross-review.md.bak', status: 'added' },
    { path: 'docs/engineering/reviews/FIX-A-Cross-Review.md', status: 'added' },
    { path: 'Docs/engineering/reviews/FIX-A-cross-review.md', status: 'added' },
    { path: 'x/docs/engineering/reviews/FIX-A-cross-review.md', status: 'added' },
    { path: 'docs/engineering/reviews/-cross-review.md', status: 'added' },
    { path: 'docs/engineering/templates/cross-review.md', status: 'modified' },
  ]
  assert.deepEqual(run(okInput({ files })), [])
})

test('规则 8：renamed 的 previous 是评审报告也要匹配（含旧路径）', () => {
  const r = run(okInput({ files: [{ path: 'docs/archive/old-review.md', status: 'renamed', previous: REPORT_A }] }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes(REPORT_A), r[0])
  // 改名成评审报告：新路径同样要匹配
  const r2 = run(okInput({ files: [{ path: REPORT_B, status: 'renamed', previous: 'docs/draft.md' }] }))
  assert.equal(r2.length, 1, JSON.stringify(r2))
  assert.ok(r2[0].includes(REPORT_B), r2[0])
})

test('规则 8：去重、先 path 后 previous、按 files 顺序', () => {
  const r = run(
    okInput({
      files: [
        { path: REPORT_B, status: 'renamed', previous: REPORT_A },
        { path: 'docs/a.md', status: 'modified' },
        { path: REPORT_A, status: 'modified' },
        { path: REPORT_B, status: 'modified' },
      ],
    }),
  )
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.ok(r[0].includes(REPORT_B), r[0])
  assert.ok(r[1].includes(REPORT_A), r[1])
})

test('规则 8 的问题排在规则 9（锁定测试）之前，与 files 顺序无关', () => {
  const r = run(
    okInput({
      files: [
        { path: LOCK_A, status: 'modified' },
        { path: REPORT_A, status: 'added' },
      ],
    }),
  )
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.equal(indexOfOnly(r, REPORT_A), 0)
  assert.equal(indexOfOnly(r, LOCK_A), 1)
})

test('规则 8：评审报告同时被锁定 → 规则 8、9 各一条，规则 8 在前', () => {
  const r = run(okInput({ files: [{ path: REPORT_A, status: 'modified' }], lockedPaths: [REPORT_A] }))
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.ok(r[0].includes(REPORT_A) && r[1].includes(REPORT_A), JSON.stringify(r))
})

test('规则 8：所有者认领（规则 0）时不查', () => {
  assert.deepEqual(run(okInput({ files: [{ path: REPORT_A, status: 'added' }], manualBy: 'owner-login' })), [])
})

// ================================================================ 规则 9–11：路径

test('规则 9：改、删、改名、新增 lockedPaths 里的文件 → 每个一条（含路径）', () => {
  for (const status of ['modified', 'removed', 'added']) {
    const r = run(okInput({ files: [{ path: LOCK_A, status }] }))
    assert.equal(r.length, 1, `${status}：${JSON.stringify(r)}`)
    assert.ok(r[0].includes(LOCK_A), r[0])
  }
})

test('规则 9：renamed 的 previous 在 lockedPaths 里 → 一条（含旧路径）', () => {
  const r = run(okInput({ files: [{ path: 'packages/core/test/renamed.test.ts', status: 'renamed', previous: LOCK_B }] }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes(LOCK_B), r[0])
})

test('规则 9：同一文件先 path 后 previous；同一路径只出一条；按 files 顺序', () => {
  const r = run(
    okInput({
      files: [
        { path: LOCK_B, status: 'renamed', previous: LOCK_A },
        { path: LOCK_A, status: 'modified' },
        { path: LOCK_B, status: 'modified' },
      ],
    }),
  )
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.ok(r[0].includes(LOCK_B), r[0])
  assert.ok(r[1].includes(LOCK_A), r[1])
})

test('规则 10：改、删、改名基线已有的锁定清单 → 一条（含路径）；新增清单通过', () => {
  for (const f of [
    { path: MAN_A, status: 'modified' },
    { path: MAN_A, status: 'removed' },
    { path: '.eng/test-locks/renamed.json', status: 'renamed', previous: MAN_A },
  ]) {
    const r = run(okInput({ files: [f] }))
    assert.equal(r.length, 1, `${JSON.stringify(f)}：${JSON.stringify(r)}`)
    assert.ok(r[0].includes(MAN_A), r[0])
  }
  assert.deepEqual(run(okInput({ files: [{ path: '.eng/test-locks/locks-eng19-tests.json', status: 'added' }] })), [])
})

test('规则 10：去重与顺序同规则 8', () => {
  const r = run(
    okInput({
      files: [
        { path: MAN_B, status: 'modified' },
        { path: MAN_A, status: 'renamed', previous: MAN_B },
        { path: MAN_A, status: 'modified' },
      ],
    }),
  )
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.ok(r[0].includes(MAN_B), r[0])
  assert.ok(r[1].includes(MAN_A), r[1])
})

test('规则 11：受保护路径 → 每个一条（含路径）', () => {
  for (const p of [
    '.github/workflows/agents-policy.yml',
    'tools/eng/github/plan.mjs',
    'tools/eng/cli.mjs',
    'tools/accept/drill-stack.mjs',
    'CLAUDE.md',
    'apps/x/.env.local',
    '.claude/settings.json',
    '.claude/agents/x.md',
    '.claude/skills/a/SKILL.md',
    '.codex/config.toml',
    'package.json',
    'infra/environments/prod.yaml',
  ]) {
    const r = run(okInput({ files: [{ path: p, status: 'modified' }] }))
    assert.equal(r.length, 1, `${p}：${JSON.stringify(r)}`)
    assert.ok(r[0].includes(p), r[0])
  }
})

test('规则 11：renamed 的 previous 受保护 → 一条（含旧路径）', () => {
  const r = run(okInput({ files: [{ path: 'docs/workflows-backup.yml', status: 'renamed', previous: '.github/workflows/x.yml' }] }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes('.github/workflows/x.yml'), r[0])
})

test('规则 11：大小写变体同样受保护，问题里含原样路径', () => {
  const p = '.GitHub/Workflows/X.yml'
  const r = run(okInput({ files: [{ path: p, status: 'added' }] }))
  assert.equal(r.length, 1, JSON.stringify(r))
  assert.ok(r[0].includes(p), r[0])
})

test('规则 11：去重、先 path 后 previous、按 files 顺序', () => {
  const r = run(
    okInput({
      files: [
        { path: 'AGENTS.md', status: 'renamed', previous: 'CLAUDE.md' },
        { path: 'docs/a.md', status: 'modified' },
        { path: 'CLAUDE.md', status: 'added' },
        { path: 'AGENTS.md', status: 'modified' },
        { path: '.mcp.json', status: 'removed' },
      ],
    }),
  )
  assert.equal(r.length, 3, JSON.stringify(r))
  assert.ok(r[0].includes('AGENTS.md'), r[0])
  assert.ok(r[1].includes('CLAUDE.md'), r[1])
  assert.ok(r[2].includes('.mcp.json'), r[2])
})

test('规则 9、10、11 的顺序：全部规则 9 → 全部规则 10 → 全部规则 11（与 files 顺序无关）', () => {
  const r = run(
    okInput({
      files: [
        { path: '.github/CODEOWNERS', status: 'modified' },
        { path: MAN_A, status: 'modified' },
        { path: LOCK_A, status: 'modified' },
        { path: 'infra/deploy/x.sh', status: 'added' },
        { path: MAN_B, status: 'removed' },
        { path: LOCK_B, status: 'removed' },
      ],
    }),
  )
  assert.equal(r.length, 6, JSON.stringify(r))
  assert.deepEqual(
    [LOCK_A, LOCK_B, MAN_A, MAN_B, '.github/CODEOWNERS', 'infra/deploy/x.sh'].map((p) => indexOfOnly(r, p)),
    [0, 1, 2, 3, 4, 5],
  )
})

test('同一路径既锁定又受保护 → 规则 9、11 各一条', () => {
  const p = '.github/tests/locked.test.mjs'
  const r = run(okInput({ files: [{ path: p, status: 'modified' }], lockedPaths: [p] }))
  assert.equal(r.length, 2, JSON.stringify(r))
  assert.ok(r[0].includes(p) && r[1].includes(p), JSON.stringify(r))
})

// ================================================================ 总顺序与纯函数

test('规则 6 → 7 → 8 → 9 → 10 → 11 依次排列', () => {
  const r = run(
    okInput({
      title: '[XR-QQ-1][ZZ-9] x',
      claims: { 'XR-QQ-1': claim(HEAD), 'QQ-1': claim(HEAD) },
      files: [
        { path: '.github/CODEOWNERS', status: 'modified' },
        { path: MAN_A, status: 'modified' },
        { path: LOCK_A, status: 'modified' },
        { path: REPORT_A, status: 'added' },
        // QQ-1 的报告由 [XR-QQ-1] 覆盖，规则 8 不出问题
        { path: 'docs/engineering/reviews/QQ-1-cross-review.md', status: 'added' },
      ],
    }),
  )
  assert.equal(r.length, 6, JSON.stringify(r))
  assert.deepEqual(
    ['ZZ-9', 'XR-QQ-1', REPORT_A, LOCK_A, MAN_A, '.github/CODEOWNERS'].map((n) => indexOfOnly(r, n)),
    [0, 1, 2, 3, 4, 5],
  )
})

test('规则 1–5 的问题排在规则 6 之后的问题前面', () => {
  const r = run(
    okInput({
      headRef: 'feature/x',
      sameRepo: false,
      permission: 'read',
      claims: {},
      files: [{ path: LOCK_A, status: 'modified' }],
    }),
  )
  // 规则 1、2、3 各一条，规则 6 一条（ENG-19），规则 9 一条
  assert.equal(r.length, 5, JSON.stringify(r))
  assert.equal(indexOfOnly(r, 'ENG-19'), 3)
  assert.equal(indexOfOnly(r, LOCK_A), 4)
})

test('不修改入参（冻结后调用不抛错，内容不变）', () => {
  const input = okInput({
    title: '[XR-FIX-A][FIX-A][A-1] x',
    claims: { 'XR-FIX-A': claim(HEAD), 'FIX-A': claim(HEAD) },
    pulls: [{ number: 7, title: '[FIX-A] 实现', headRef: HEAD }],
    files: [
      { path: LOCK_A, status: 'renamed', previous: MAN_A },
      { path: '.github/x', status: 'modified' },
      { path: 'docs/a.md', status: 'modified' },
      { path: REPORT_B, status: 'renamed', previous: REPORT_A },
    ],
  })
  const before = clone(input)
  deepFreeze(input)
  const r1 = run(input)
  assert.deepEqual(input, before)
  const r2 = run(input)
  assert.deepEqual(r1, r2)
  assert.ok(r1.length > 0)
})

test('纯函数：相同输入相同输出（含顺序）', () => {
  const mk = () =>
    okInput({
      title: '[B-2][A-1] x',
      claims: { 'A-1': claim(OTHER) },
      files: [
        { path: '.env', status: 'modified' },
        { path: LOCK_B, status: 'modified' },
      ],
    })
  assert.deepEqual(run(mk()), run(mk()))
})
