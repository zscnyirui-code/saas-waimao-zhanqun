// tools/eng/tests/eng17-auto-pr.test.mjs
//
// ENG-17 工位自驱 PR：独立验收测试（J2-03：测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/AGENTS-ON-GITHUB.md 第 3 节 3.15 parseAutoMarker / formatAutoMarker / autoProblems
// （2026-12-02 安全审查修订版：autoProblems 规则 1–8，入参含 lockManifests、author、sameRepo）
// （任务编号、工位名格式见第 3 节开头与工位名一节；files、lockedPaths 的形状见 3.5）。
// 只断言条数、顺序、包含的路径或工位名，不断言消息全文。
// 用命名空间导入：函数尚未导出时每个用例单独失败，而不是整个文件导入失败。

import assert from 'node:assert/strict'
import test from 'node:test'

import * as plan from '../github/plan.mjs'

const fn = (name) => {
  const f = plan[name]
  assert.equal(typeof f, 'function', `plan.mjs 应导出函数 ${name}`)
  return f
}
const parseAutoMarker = (...a) => fn('parseAutoMarker')(...a)
const formatAutoMarker = (...a) => fn('formatAutoMarker')(...a)
const autoProblems = (...a) => fn('autoProblems')(...a)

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

const marker = (body) => `<!-- agents-auto ${body} -->`
const GOOD_LINE = '<!-- agents-auto {"task":"FRZ-09","worker":"residential-agent"} -->'

const ROSTER = {
  version: 1,
  maxPerWorker: 1,
  owners: ['owner-login'],
  workers: [
    { name: 'residential-agent', kind: 'claude-routine', families: ['claude'], tiers: ['strong', 'build', 'light'] },
    { name: 'codex', kind: 'action', families: ['codex'] },
    { name: 'gemini', kind: 'action', families: ['gemini'] },
  ],
}

const M = { task: 'FRZ-09', worker: 'residential-agent' }
const MAN_A = '.eng/test-locks/locks-base-a-tests.json'
const MAN_B = '.eng/test-locks/locks-base-b-tests.json'
const okInput = (over = {}) => ({
  marker: M,
  headRef: 'claude/frz-09-admin',
  files: [{ path: 'apps/admin/src/index.ts', status: 'modified' }],
  lockedPaths: ['tools/eng/tests/locked-a.test.mjs', 'tools/eng/tests/locked-b.test.mjs'],
  lockManifests: [MAN_A, MAN_B],
  roster: ROSTER,
  author: 'residential-agent',
  sameRepo: true,
  ...over,
})
/** marker 的工位换成 worker，author 同步换成同名（只测规则 3 时不触发规则 4） */
const asWorker = (worker, over = {}) => okInput({ marker: { task: 'FRZ-09', worker }, author: worker, ...over })

// ================================================================ formatAutoMarker

test('format：一行 <!-- agents-auto <JSON> -->，JSON 只含 task、worker 且按此顺序', () => {
  const line = formatAutoMarker({ worker: 'residential-agent', task: 'FRZ-09', role: 'implement', issue: 3 })
  assert.equal(typeof line, 'string')
  assert.ok(!line.includes('\n'), '必须是一行')
  assert.ok(line.startsWith('<!-- agents-auto '), line)
  assert.ok(line.endsWith(' -->'), line)
  const json = line.slice('<!-- agents-auto '.length, -' -->'.length)
  const obj = JSON.parse(json)
  assert.deepEqual(Object.keys(obj), ['task', 'worker'])
  assert.deepEqual(obj, { task: 'FRZ-09', worker: 'residential-agent' })
})

test('format → parse 往返读回同样的 task、worker', () => {
  for (const m of [
    { task: 'FRZ-09', worker: 'residential-agent' },
    { task: 'ENG-17', worker: 'shaoyi-max-1' },
    { task: 'a', worker: '0' },
    { task: 'XR-ENG.15_b', worker: 'w' },
    { task: 'A' + 'b'.repeat(63), worker: 'a' + 'b'.repeat(38) },
  ]) {
    const back = parseAutoMarker(formatAutoMarker(m))
    assert.deepEqual(back, { task: m.task, worker: m.worker }, JSON.stringify(m))
  }
})

test('format 的结果放在多行 PR 说明中间也能读回', () => {
  const body = `修复后台首页。\n\n${formatAutoMarker(M)}\n\nRefs ENG-17\n`
  assert.deepEqual(parseAutoMarker(body), M)
})

// ================================================================ parseAutoMarker

test('parse：规格示例行读出 { task, worker }', () => {
  assert.deepEqual(parseAutoMarker(GOOD_LINE), { task: 'FRZ-09', worker: 'residential-agent' })
})

test('parse：多余字段忽略，结果只有 task、worker', () => {
  const r = parseAutoMarker(marker('{"task":"FRZ-09","worker":"residential-agent","role":"implement","issue":12,"x":{"y":1}}'))
  assert.deepEqual(r, { task: 'FRZ-09', worker: 'residential-agent' })
})

test('parse：body 不是字符串 → null', () => {
  for (const b of [undefined, null, 42, true, {}, [], { body: GOOD_LINE }, [GOOD_LINE], Buffer.from(GOOD_LINE)]) {
    assert.equal(parseAutoMarker(b), null, String(b))
  }
})

test('parse：长度超过 65536 → null；恰好 65536 仍可解析', () => {
  const pad = (n) => GOOD_LINE + '\n' + 'x'.repeat(n - GOOD_LINE.length - 1)
  const exact = pad(65536)
  assert.equal(exact.length, 65536)
  assert.deepEqual(parseAutoMarker(exact), M)
  const over = pad(65537)
  assert.equal(over.length, 65537)
  assert.equal(parseAutoMarker(over), null)
  assert.equal(parseAutoMarker('y'.repeat(70000) + '\n' + GOOD_LINE), null)
})

test('parse：没有标记 → null', () => {
  assert.equal(parseAutoMarker(''), null)
  assert.equal(parseAutoMarker('普通 PR 说明\n没有标记'), null)
  // 别的前缀的标记不算自驱标记
  assert.equal(parseAutoMarker('<!-- agents-pr {"task":"FRZ-09","worker":"residential-agent"} -->'), null)
  assert.equal(parseAutoMarker('<!-- agents-task {"task":"FRZ-09","worker":"residential-agent"} -->'), null)
})

test('parse：标记出现 2 次 → null（相同或不同内容都一样）', () => {
  assert.equal(parseAutoMarker(`${GOOD_LINE}\n${GOOD_LINE}`), null)
  assert.equal(
    parseAutoMarker(`${GOOD_LINE}\n说明\n${marker('{"task":"ENG-17","worker":"other-worker"}')}`),
    null,
  )
  // 第二个是坏的也不行：出现次数不是恰好 1
  assert.equal(parseAutoMarker(`${GOOD_LINE}\n${marker('{bad json')}`), null)
})

test('parse：JSON 解析失败 → null', () => {
  for (const j of ['{bad json', '{"task":"FRZ-09","worker":"residential-agent"', "{'task':'FRZ-09','worker':'w'}", '', 'task=FRZ-09']) {
    assert.equal(parseAutoMarker(marker(j)), null, j)
  }
})

test('parse：JSON 不是普通对象（数组、null、数字、字符串、布尔）→ null', () => {
  for (const j of ['[]', '["FRZ-09","residential-agent"]', '[{"task":"FRZ-09","worker":"residential-agent"}]', 'null', '1', '"FRZ-09"', 'true']) {
    assert.equal(parseAutoMarker(marker(j)), null, j)
  }
})

test('parse：task 缺失或不合任务编号格式 → null', () => {
  const bad = [
    undefined,
    null,
    9,
    '',
    '-FRZ',
    '.x',
    '_x',
    'FRZ 09',
    'FRZ/09',
    'FRZ-09\n',
    '任务-1',
    'A' + 'b'.repeat(64), // 65 个字符
  ]
  for (const task of bad) {
    const obj = { worker: 'residential-agent' }
    if (task !== undefined) obj.task = task
    assert.equal(parseAutoMarker(marker(JSON.stringify(obj))), null, JSON.stringify(task))
  }
})

test('parse：worker 缺失或不合工位名格式 → null', () => {
  const bad = [
    undefined,
    null,
    7,
    '',
    'Residential-Agent',
    '-agent',
    'agent_1',
    'agent.1',
    'agent 1',
    'a' + 'b'.repeat(39), // 40 个字符
    ['residential-agent'],
  ]
  for (const worker of bad) {
    const obj = { task: 'FRZ-09' }
    if (worker !== undefined) obj.worker = worker
    assert.equal(parseAutoMarker(marker(JSON.stringify(obj))), null, JSON.stringify(worker))
  }
})

test('parse：纯函数，相同输入相同输出', () => {
  const body = `x\n${GOOD_LINE}\ny`
  assert.deepEqual(parseAutoMarker(body), parseAutoMarker(body))
})

// ================================================================ autoProblems：通过

test('autoProblems：合格输入 → []', () => {
  assert.deepEqual(assertStrings(autoProblems(okInput())), [])
  assert.deepEqual(assertStrings(autoProblems(okInput({ headRef: 'agent/frz-09' }))), [])
})

test('autoProblems：除锁定测试外不限制路径（.eng/、.github/、tools/eng/github/、CLAUDE.md 等都通过）', () => {
  const files = [
    { path: '.eng/events.jsonl', status: 'modified' },
    { path: '.eng/state.json', status: 'modified' },
    { path: '.eng/test-locks/locks-new-tests.json', status: 'added' },
    { path: '.eng/test-locks/locks-old-tests.json', status: 'removed' },
    { path: '.github/workflows/agents-policy.yml', status: 'modified' },
    { path: '.github/CODEOWNERS', status: 'modified' },
    { path: '.github/agents/workers.json', status: 'modified' },
    { path: '.claude/settings.json', status: 'modified' },
    { path: 'tools/eng/github/plan.mjs', status: 'modified' },
    { path: 'tools/eng/collab.mjs', status: 'modified' },
    { path: 'tools/accept/run.mjs', status: 'added' },
    { path: 'CLAUDE.md', status: 'modified' },
    { path: 'AGENTS.md', status: 'modified' },
    { path: 'apps/admin/GEMINI.md', status: 'removed' },
    { path: '.gitattributes', status: 'modified' },
    { path: 'claude/方案/notes.md', status: 'modified' },
    { path: 'tools/eng/tests/new-unlocked.test.mjs', status: 'added' },
    { path: 'docs/new-name.md', status: 'renamed', previous: 'docs/old-name.md' },
  ]
  assert.deepEqual(assertStrings(autoProblems(okInput({ files }))), [])
  // 同样的改动，若删掉的清单是基线已有的（在 lockManifests 里）→ 恰好一条（规则 8），含该路径
  const r = assertStrings(
    autoProblems(okInput({ files, lockManifests: [MAN_A, '.eng/test-locks/locks-old-tests.json'] })),
  )
  assert.equal(r.length, 1)
  assert.ok(r[0].includes('.eng/test-locks/locks-old-tests.json'))
})

// ================================================================ 规则 1

test('规则 1：marker 为 null → 只返回一条问题，其余不查', () => {
  const r = assertStrings(
    autoProblems(
      okInput({
        marker: null,
        headRef: 'main',
        roster: undefined,
        author: 'someone-else',
        sameRepo: false,
        files: [
          { path: 'tools/eng/tests/locked-a.test.mjs', status: 'modified' },
          { path: MAN_A, status: 'removed' },
        ],
      }),
    ),
  )
  assert.equal(r.length, 1)
  assert.ok(!r[0].includes('tools/eng/tests/locked-a.test.mjs'), '不应查锁定路径')
  assert.ok(!r[0].includes(MAN_A), '不应查锁定清单')
  // 文件为空时也只一条
  assert.equal(autoProblems(okInput({ marker: null, files: [] })).length, 1)
  // 其余都合格时也有这一条
  assert.equal(autoProblems(okInput({ marker: null })).length, 1)
})

// ================================================================ 规则 2

test('规则 2：headRef 不以 claude/ 或 agent/ 开头 → 一条问题', () => {
  for (const headRef of ['main', 'feature/x', 'claude', 'agent', 'claudex/y', 'agents/y', 'x/claude/y', 'Claude-x', '']) {
    const r = assertStrings(autoProblems(okInput({ headRef })))
    assert.equal(r.length, 1, headRef)
  }
})

// ================================================================ 规则 3

test('规则 3：worker 在名单里但 kind 不是 claude-routine → 一条问题（含工位名）', () => {
  const r = assertStrings(autoProblems(asWorker('codex')))
  assert.equal(r.length, 1)
  assert.ok(r[0].includes('codex'))
})

test('规则 3：worker 不在名单里 → 一条问题（含工位名）', () => {
  const r = assertStrings(autoProblems(asWorker('ghost-worker')))
  assert.equal(r.length, 1)
  assert.ok(r[0].includes('ghost-worker'))
})

test('规则 3：roster 缺失或 workers 不是数组 → 一条问题（含工位名）', () => {
  for (const roster of [
    undefined,
    null,
    {},
    { workers: null },
    { workers: {} },
    { workers: { 'residential-agent': { kind: 'claude-routine', families: ['claude'] } } },
    { workers: 'residential-agent' },
  ]) {
    const r = assertStrings(autoProblems(okInput({ roster })))
    assert.equal(r.length, 1, JSON.stringify(roster))
    assert.ok(r[0].includes('residential-agent'), JSON.stringify(roster))
  }
})

test('规则 3：名单条目 kind 缺失或写成别的 → 不算 claude-routine', () => {
  for (const kind of [undefined, 'action', 'Claude-Routine', 'claude', 'claude-routine ']) {
    const w = { name: 'residential-agent', families: ['claude'] }
    if (kind !== undefined) w.kind = kind
    const r = assertStrings(autoProblems(okInput({ roster: { workers: [w] } })))
    assert.equal(r.length, 1, String(kind))
    assert.ok(r[0].includes('residential-agent'))
  }
})

test('规则 3：名单里名字不合格式的工位算不在名单里', () => {
  for (const name of ['Bad_Name', 'UPPER', '-lead', 'a' + 'b'.repeat(39)]) {
    const roster = { workers: [{ name, kind: 'claude-routine', families: ['claude'] }] }
    const r = assertStrings(autoProblems(asWorker(name, { roster })))
    // 含大写的名字转小写后与 marker.worker 不等，还会多一条规则 4 的问题（排在规则 3 之后）
    assert.equal(r.length, name === name.toLowerCase() ? 1 : 2, name)
    assert.ok(r[0].includes(name), name)
  }
})

test('规则 3：families 缺失、为空数组或不是数组的工位算不在名单里', () => {
  for (const families of [undefined, [], 'claude', null, { 0: 'claude' }]) {
    const w = { name: 'residential-agent', kind: 'claude-routine' }
    if (families !== undefined) w.families = families
    const r = assertStrings(autoProblems(okInput({ roster: { workers: [w] } })))
    assert.equal(r.length, 1, JSON.stringify(families))
    assert.ok(r[0].includes('residential-agent'))
  }
})

test('规则 3：合格的 claude-routine 工位，families 是任何家族都通过（自驱不按家族、档位筛）', () => {
  const roster = { workers: [{ name: 'residential-agent', kind: 'claude-routine', families: ['gemini'] }] }
  assert.deepEqual(autoProblems(okInput({ roster })), [])
})

test('规则 3：同名的另一个条目合格即可（不合格条目不影响）', () => {
  const roster = {
    workers: [
      'not-an-object',
      null,
      { name: 'residential-agent', kind: 'action', families: ['claude'] },
      { name: 'residential-agent', kind: 'claude-routine', families: ['claude'] },
    ],
  }
  assert.deepEqual(autoProblems(okInput({ roster })), [])
})

// ================================================================ 规则 4：author

test('规则 4：author 缺失或不是字符串 → 一条问题', () => {
  for (const author of [undefined, null, 1, true, ['residential-agent'], { login: 'residential-agent' }]) {
    const r = assertStrings(autoProblems(okInput({ author })))
    assert.equal(r.length, 1, JSON.stringify(author))
  }
})

test('规则 4：author 与 marker.worker 不同名 → 一条问题', () => {
  for (const author of ['codex', 'residential-agent2', 'residential', '', ' residential-agent', 'residential-agent ']) {
    const r = assertStrings(autoProblems(okInput({ author })))
    assert.equal(r.length, 1, JSON.stringify(author))
  }
})

test('规则 4：author 大小写不同但转小写后相同 → 通过', () => {
  for (const author of ['Residential-Agent', 'RESIDENTIAL-AGENT', 'residential-AGENT']) {
    assert.deepEqual(autoProblems(okInput({ author })), [], author)
  }
})

test('规则 4：author 冒用名单里另一个合格 claude-routine 工位也不行', () => {
  const roster = {
    workers: [
      { name: 'residential-agent', kind: 'claude-routine', families: ['claude'] },
      { name: 'shaoyi-max-1', kind: 'claude-routine', families: ['claude'] },
    ],
  }
  const r = assertStrings(autoProblems(okInput({ roster, author: 'shaoyi-max-1' })))
  assert.equal(r.length, 1)
})

// ================================================================ 规则 5：sameRepo

test('规则 5：sameRepo 不是 true（false、undefined、字符串 true、1、null）→ 一条问题', () => {
  for (const sameRepo of [false, undefined, 'true', 1, null, 'yes', {}]) {
    const r = assertStrings(autoProblems(okInput({ sameRepo })))
    assert.equal(r.length, 1, JSON.stringify(sameRepo))
  }
})

// ================================================================ 规则 6

test('规则 6：文件数为 0 → 一条问题', () => {
  const r = assertStrings(autoProblems(okInput({ files: [] })))
  assert.equal(r.length, 1)
})

// ================================================================ 规则 7：锁定测试

test('规则 7：改、删、新增锁定路径 → 每个一条（含路径）', () => {
  for (const status of ['modified', 'removed', 'added']) {
    const r = assertStrings(
      autoProblems(okInput({ files: [{ path: 'tools/eng/tests/locked-a.test.mjs', status }] })),
    )
    assert.equal(r.length, 1, status)
    assert.ok(r[0].includes('tools/eng/tests/locked-a.test.mjs'), status)
  }
})

test('规则 7：renamed 的 previous 是锁定路径 → 一条（含旧路径）', () => {
  const r = assertStrings(
    autoProblems(
      okInput({
        files: [{ path: 'tools/eng/tests/moved.test.mjs', status: 'renamed', previous: 'tools/eng/tests/locked-a.test.mjs' }],
      }),
    ),
  )
  assert.equal(r.length, 1)
  assert.ok(r[0].includes('tools/eng/tests/locked-a.test.mjs'))
})

test('规则 7：renamed 的新旧路径都锁定 → 两条，先 path 后 previous', () => {
  const r = assertStrings(
    autoProblems(
      okInput({
        files: [
          {
            path: 'tools/eng/tests/locked-b.test.mjs',
            status: 'renamed',
            previous: 'tools/eng/tests/locked-a.test.mjs',
          },
        ],
      }),
    ),
  )
  assert.equal(r.length, 2)
  assert.ok(r[0].includes('tools/eng/tests/locked-b.test.mjs'))
  assert.ok(r[1].includes('tools/eng/tests/locked-a.test.mjs'))
})

test('规则 7：同一路径只出一条，按 files 顺序', () => {
  const r = assertStrings(
    autoProblems(
      okInput({
        files: [
          { path: 'apps/x.ts', status: 'modified' },
          { path: 'tools/eng/tests/locked-b.test.mjs', status: 'modified' },
          { path: 'tools/eng/tests/new.test.mjs', status: 'renamed', previous: 'tools/eng/tests/locked-a.test.mjs' },
          { path: 'tools/eng/tests/locked-b.test.mjs', status: 'modified' },
          { path: 'tools/eng/tests/locked-a.test.mjs', status: 'added' },
        ],
      }),
    ),
  )
  assert.equal(r.length, 2)
  assert.ok(r[0].includes('tools/eng/tests/locked-b.test.mjs'))
  assert.ok(r[1].includes('tools/eng/tests/locked-a.test.mjs'))
})

test('规则 7：未锁定的路径、只是前缀相似的路径不算', () => {
  const r = autoProblems(
    okInput({
      files: [
        { path: 'tools/eng/tests/locked-a.test.mjs.bak', status: 'added' },
        { path: 'x/tools/eng/tests/locked-a.test.mjs', status: 'added' },
        { path: 'tools/eng/tests/locked-c.test.mjs', status: 'modified' },
      ],
    }),
  )
  assert.deepEqual(r, [])
})

test('规则 7：lockedPaths 为空时锁定规则不触发', () => {
  const r = autoProblems(
    okInput({ lockedPaths: [], files: [{ path: 'tools/eng/tests/locked-a.test.mjs', status: 'modified' }] }),
  )
  assert.deepEqual(r, [])
})

// ================================================================ 规则 8：基线锁定清单

test('规则 8：基线清单被 modified、removed → 每个一条（含路径）', () => {
  for (const status of ['modified', 'removed']) {
    const r = assertStrings(autoProblems(okInput({ files: [{ path: MAN_A, status }] })))
    assert.equal(r.length, 1, status)
    assert.ok(r[0].includes(MAN_A), status)
  }
})

test('规则 8：基线清单作为 renamed 的 previous → 一条（含旧路径）', () => {
  const r = assertStrings(
    autoProblems(okInput({ files: [{ path: '.eng/test-locks/renamed-tests.json', status: 'renamed', previous: MAN_A }] })),
  )
  assert.equal(r.length, 1)
  assert.ok(r[0].includes(MAN_A))
})

test('规则 8：新增清单（不在 lockManifests 里）不报', () => {
  const r = autoProblems(
    okInput({
      files: [
        { path: '.eng/test-locks/locks-eng99-tests.json', status: 'added' },
        { path: 'tools/eng/tests/eng99.test.mjs', status: 'added' },
      ],
    }),
  )
  assert.deepEqual(r, [])
})

test('规则 8：lockManifests 缺省按 [] 处理', () => {
  const input = okInput({ files: [{ path: MAN_A, status: 'removed' }] })
  delete input.lockManifests
  assert.deepEqual(autoProblems(input), [])
})

test('规则 8：同一路径只出一条，按 files 顺序，同一文件先 path 后 previous', () => {
  const r = assertStrings(
    autoProblems(
      okInput({
        files: [
          { path: MAN_B, status: 'modified' },
          { path: 'x.ts', status: 'modified' },
          { path: MAN_B, status: 'modified' },
          { path: MAN_A, status: 'removed' },
        ],
      }),
    ),
  )
  assert.equal(r.length, 2)
  assert.ok(r[0].includes(MAN_B))
  assert.ok(r[1].includes(MAN_A))
  const r2 = assertStrings(
    autoProblems(okInput({ files: [{ path: MAN_B, status: 'renamed', previous: MAN_A }] })),
  )
  assert.equal(r2.length, 2)
  assert.ok(r2[0].includes(MAN_B))
  assert.ok(r2[1].includes(MAN_A))
})

test('规则 7 的问题全部排在规则 8 之前（即使清单文件在 files 里更靠前）', () => {
  const r = assertStrings(
    autoProblems(
      okInput({
        files: [
          { path: MAN_A, status: 'removed' },
          { path: 'tools/eng/tests/locked-b.test.mjs', status: 'modified' },
          { path: MAN_B, status: 'modified' },
          { path: 'tools/eng/tests/locked-a.test.mjs', status: 'removed' },
        ],
      }),
    ),
  )
  assert.equal(r.length, 4)
  assert.ok(r[0].includes('tools/eng/tests/locked-b.test.mjs'))
  assert.ok(r[1].includes('tools/eng/tests/locked-a.test.mjs'))
  assert.ok(r[2].includes(MAN_A))
  assert.ok(r[3].includes(MAN_B))
})

// ================================================================ 顺序与组合

const pathLike = (s) => s.includes('locked-') || s.includes('.eng/test-locks/')

test('顺序：规则 2 → 3 → 4 → 5 → 7 → 8', () => {
  const r = assertStrings(
    autoProblems(
      okInput({
        marker: { task: 'FRZ-09', worker: 'ghost-worker' },
        headRef: 'feature/x',
        author: 'intruder-login',
        sameRepo: false,
        files: [
          { path: MAN_A, status: 'modified' },
          { path: 'tools/eng/tests/locked-a.test.mjs', status: 'removed' },
        ],
      }),
    ),
  )
  assert.equal(r.length, 6)
  assert.ok(!r[0].includes('ghost-worker') && !pathLike(r[0]), '第一条应是 headRef 问题')
  assert.ok(r[1].includes('ghost-worker'), '第二条应是工位问题')
  assert.ok(!pathLike(r[2]) && !pathLike(r[3]), '第三、四条是 author、sameRepo 问题')
  assert.notEqual(r[2], r[3])
  assert.ok(r[4].includes('tools/eng/tests/locked-a.test.mjs'))
  assert.ok(r[5].includes(MAN_A))
})

test('顺序：规则 2 → 3 → 4 → 5 → 6（文件数为 0 排在 sameRepo 之后）', () => {
  const r = assertStrings(
    autoProblems(
      okInput({
        marker: { task: 'FRZ-09', worker: 'ghost-worker' },
        headRef: 'main',
        author: 'intruder-login',
        sameRepo: false,
        files: [],
      }),
    ),
  )
  assert.equal(r.length, 5)
  assert.ok(!r[0].includes('ghost-worker'))
  assert.ok(r[1].includes('ghost-worker'))
  // 只有规则 6 时那一条的文字，应正好是这里的最后一条
  const only6 = autoProblems(okInput({ files: [] }))
  assert.equal(only6.length, 1)
  assert.equal(r[4], only6[0])
  // 只有规则 5 时那一条，应正好是倒数第二条
  const only5 = autoProblems(okInput({ sameRepo: false }))
  assert.equal(only5.length, 1)
  assert.equal(r[3], only5[0])
  // 第三条是 author 问题（其文字可能含工位名，不与单独触发时比全文），至少不是 sameRepo 那条
  const only4 = autoProblems(okInput({ author: 'intruder-login' }))
  assert.equal(only4.length, 1)
  assert.notEqual(r[2], only5[0])
})

test('同一工位的问题只出一条（规则 3 不随文件数重复）', () => {
  const r = autoProblems(
    asWorker('codex', {
      files: [
        { path: 'a.ts', status: 'modified' },
        { path: 'b.ts', status: 'modified' },
        { path: 'c.ts', status: 'added' },
      ],
    }),
  )
  assert.equal(r.length, 1)
})

// ================================================================ 纯函数

test('autoProblems：纯函数，不改输入，同样输入同样输出', () => {
  const input = okInput({
    marker: { task: 'FRZ-09', worker: 'ghost-worker' },
    headRef: 'main',
    sameRepo: false,
    files: [
      { path: 'tools/eng/tests/x.test.mjs', status: 'renamed', previous: 'tools/eng/tests/locked-a.test.mjs' },
      { path: 'tools/eng/tests/locked-b.test.mjs', status: 'modified' },
      { path: MAN_B, status: 'removed' },
    ],
  })
  const snapshot = clone(input)
  const frozen = deepFreeze(clone(input))
  const a = autoProblems(frozen)
  const b = autoProblems(frozen)
  assert.deepEqual(a, b)
  assert.deepEqual(frozen, snapshot)
  assert.deepEqual(autoProblems(clone(input)), a)
  // headRef、工位、author、sameRepo、两个锁定测试、一个清单
  assert.equal(a.length, 7)
})
