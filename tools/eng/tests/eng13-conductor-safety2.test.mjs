// tools/eng/tests/eng13-conductor-safety2.test.mjs
//
// ENG-13 调度器 · 第 15.8 节（v1.3）安全检查 safety.mjs：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 15.8 节前半部分的四个函数
//   manifestViolations、leaseShapeProblems、scrubModelText、verdictLineProblems，
// 以及它们引用的第 1 节（家族）、第 15.3 节 redact、第 15.4 节 parseVerdict 的定义。
// 15.8 编号 8–15 是 CLI 不变式，不单测。
// 约定：
// - 伪造凭据一律用明显的假值；带 sk-、ghp_ 等前缀的模式用例在运行时拼接，源码里不出现完整的形似密钥的串。
// - 规格没规定返回数组的顺序时，一律排序后比较；规格没规定问题文字时，只断言条数与行号。
// - 用命名空间导入：函数尚未导出时各用例单独失败，而不是整个文件加载失败。

import test from 'node:test';
import assert from 'node:assert/strict';

import { FAMILIES } from '../conductor/defaults.mjs';
import * as safety from '../conductor/safety.mjs';

const MASK = '[已遮盖]';
const TRUNC = '…（已截断）';

function fn(name) {
  const f = safety[name];
  assert.equal(typeof f, 'function', `safety.mjs 应导出函数 ${name}`);
  return f;
}
const byPathRule = (a, b) => (a.path + '\u0000' + a.rule).localeCompare(b.path + '\u0000' + b.rule);
const sorted = (v) => [...v].sort(byPathRule);
const isStringList = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s.length > 0);
/** 问题列表里是否有一条带指定行号（行号两侧不是数字）。 */
const mentionsLine = (problems, n) => problems.some((p) => new RegExp(`(^|\\D)${n}(\\D|$)`).test(p));

// ---------------------------------------------------------------------------
// manifestViolations
// ---------------------------------------------------------------------------

const PACKAGE_MANIFEST_PATHS = [
  'package.json',
  'packages/core/package.json',
  'apps/admin/sub/deep/package.json',
  'pnpm-lock.yaml',
  'packages/x/pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.npmrc',
  'packages/x/.npmrc',
  '.pnpmfile.cjs',
  'apps/web/.pnpmfile.cjs',
];

const TEST_CONFIG_PATHS = [
  'vitest.config.ts',
  'vitest.config.mjs',
  'packages/core/vitest.config.js',
  'packages/core/vitest.config.cjs',
  'packages/core/vitest.config.mts',
  'packages/core/vitest.config.cts',
  'vitest.workspace.ts',
  'packages/x/vitest.workspace.mjs',
  'vite.config.ts',
  'apps/web/vite.config.js',
  'jest.config.cjs',
  'packages/x/jest.config.ts',
  'playwright.config.ts',
  'apps/e2e/playwright.config.mts',
  'jest.workspace.js',
  'tsconfig.json',
  'tsconfig.base.json',
  'packages/x/tsconfig.build.json',
  'packages/x/tsconfig.json',
  'turbo.json',
  'biome.json',
  'biome.jsonc',
  '.mocharc.json',
  '.mocharc.yml',
  'packages/x/.mocharc.cjs',
  '.nvmrc',
  '.node-version',
  'tools/dev/stack.mjs',
  'tools/dev/autopush.sh',
  'tools/dev/sub/deep/x.json',
];

const NEITHER_PATHS = [
  'packages/core/src/index.ts',
  'apps/admin/src/main.tsx',
  'packages/core/tests/foo.test.mjs',
  'tools/eng/tests/eng13-conductor-safety2.test.mjs',
  'docs/engineering/package-json-guide.md',
  'docs/how-to-edit-package.json-and-tsconfig.json.md',
  'package.json.md',
  'packages/x/package.json.bak',
  'mytsconfig.json',
  'packages/x/mytsconfig.json',
  'tools/devx/a.mjs',
  'tools/development/a.mjs',
  'vitest.config.md',
  'vitest.config.json',
  'jest.setup.ts',
  'README.md',
];

test('M1 manifestViolations：根与子目录的 package.json、pnpm-lock.yaml、pnpm-workspace.yaml、.npmrc、.pnpmfile.cjs 都报 package-manifest', () => {
  const f = fn('manifestViolations');
  for (const p of PACKAGE_MANIFEST_PATHS) {
    assert.deepEqual(f({ changed: [p] }), [{ path: p, rule: 'package-manifest' }], `${p} 应报 package-manifest`);
  }
});

test('M2 manifestViolations：各种测试配置（含扩展名变体、tsconfig*.json、turbo/biome/mocharc/nvmrc/node-version、tools/dev/ 下文件）都报 test-config', () => {
  const f = fn('manifestViolations');
  for (const p of TEST_CONFIG_PATHS) {
    assert.deepEqual(f({ changed: [p] }), [{ path: p, rule: 'test-config' }], `${p} 应报 test-config`);
  }
});

test('M3 manifestViolations：普通源码、测试文件、docs 里的 md、package.json.md、mytsconfig.json、tools/devx/、vitest.config.md 都不报', () => {
  const f = fn('manifestViolations');
  for (const p of NEITHER_PATHS) {
    assert.deepEqual(f({ changed: [p] }), [], `${p} 不应报任何规则`);
  }
});

test('M4 manifestViolations：混合列表一次给出，结果恰好是命中的那些（顺序不限）', () => {
  const f = fn('manifestViolations');
  const changed = [...NEITHER_PATHS, ...PACKAGE_MANIFEST_PATHS, ...TEST_CONFIG_PATHS];
  const expected = [
    ...PACKAGE_MANIFEST_PATHS.map((path) => ({ path, rule: 'package-manifest' })),
    ...TEST_CONFIG_PATHS.map((path) => ({ path, rule: 'test-config' })),
  ];
  assert.deepEqual(sorted(f({ changed })), sorted(expected));
});

test('M5 manifestViolations：同一路径重复出现只报一次', () => {
  const f = fn('manifestViolations');
  const out = f({ changed: ['package.json', 'package.json', 'tsconfig.json', 'tsconfig.json', 'tsconfig.json', 'src/a.ts', 'src/a.ts'] });
  assert.deepEqual(sorted(out), sorted([
    { path: 'package.json', rule: 'package-manifest' },
    { path: 'tsconfig.json', rule: 'test-config' },
  ]));
});

test('M6 manifestViolations：空输入（空列表、缺省 changed）返回空列表', () => {
  const f = fn('manifestViolations');
  assert.deepEqual(f({ changed: [] }), []);
  assert.deepEqual(f({}), []);
});

// ---------------------------------------------------------------------------
// leaseShapeProblems
// ---------------------------------------------------------------------------

const SHA = '0123456789abcdef0123456789abcdef01234567';
function doneLease(over = {}) {
  return {
    task: 'ENG-13',
    holder: 'shaoyi-mac-claude1',
    renewedAt: 1_700_000_000_000,
    ttlMs: 900_000,
    state: 'done',
    role: 'implement',
    family: 'claude',
    tier: 'strong',
    model: 'claude-opus-5-5',
    branch: 'agent/shaoyi-mac-claude1/ENG-13',
    headSha: SHA,
    result: { summary: '完成', tests: 'pass' },
    ...over,
  };
}
function runningLease(over = {}) {
  const l = doneLease({ state: 'running', ...over });
  delete l.headSha;
  delete l.result;
  return l;
}
function assertProblems(lease, refTask, msg) {
  const out = fn('leaseShapeProblems')(lease, refTask);
  assert.ok(isStringList(out), `${msg}：应返回字符串列表，实际 ${JSON.stringify(out)}`);
  assert.ok(out.length >= 1, `${msg}：应至少有一条问题`);
}

test('L1 leaseShapeProblems：完全合法的 done 租约返回 []', () => {
  const f = fn('leaseShapeProblems');
  assert.deepEqual(f(doneLease(), 'ENG-13'), []);
});

test('L2 leaseShapeProblems：合法的 running 租约（带或不带 branch，无 headSha）返回 []；四个家族、三个档位、三种角色都可通过', () => {
  const f = fn('leaseShapeProblems');
  assert.deepEqual(f(runningLease(), 'ENG-13'), []);
  const noBranch = runningLease();
  delete noBranch.branch;
  assert.deepEqual(f(noBranch, 'ENG-13'), []);
  assert.equal(FAMILIES.length, 4);
  for (const family of FAMILIES) assert.deepEqual(f(doneLease({ family }), 'ENG-13'), [], `family=${family}`);
  for (const tier of ['strong', 'build', 'light']) assert.deepEqual(f(doneLease({ tier }), 'ENG-13'), [], `tier=${tier}`);
  for (const role of ['test', 'implement', 'review']) assert.deepEqual(f(doneLease({ role }), 'ENG-13'), [], `role=${role}`);
});

test('L3 leaseShapeProblems：state 缺省按 running 处理，通过', () => {
  const f = fn('leaseShapeProblems');
  const l = runningLease();
  delete l.state;
  assert.deepEqual(f(l, 'ENG-13'), []);
  const l2 = runningLease();
  delete l2.state;
  delete l2.branch;
  assert.deepEqual(f(l2, 'ENG-13'), []);
});

test('L4 leaseShapeProblems：failed、quota 状态（branch 正确或不给）通过', () => {
  const f = fn('leaseShapeProblems');
  for (const state of ['failed', 'quota']) {
    assert.deepEqual(f(runningLease({ state }), 'ENG-13'), [], `state=${state} 带正确 branch`);
    const l = runningLease({ state });
    delete l.branch;
    assert.deepEqual(f(l, 'ENG-13'), [], `state=${state} 不带 branch`);
  }
});

test('L5 leaseShapeProblems：合法编号的边界（单字符、恰好 64 字符、含 . _ -）通过', () => {
  const f = fn('leaseShapeProblems');
  const h64 = 'h' + 'x'.repeat(63);
  assert.deepEqual(f(doneLease({ holder: h64, branch: `agent/${h64}/ENG-13` }), 'ENG-13'), []);
  assert.deepEqual(f(doneLease({ task: 'A', branch: 'agent/shaoyi-mac-claude1/A' }), 'A'), []);
  const t = 'XR-M_A2.r-2';
  assert.deepEqual(f(doneLease({ task: t, branch: `agent/shaoyi-mac-claude1/${t}` }), t), []);
});

test('L6 leaseShapeProblems：lease.task 与引用名后缀 refTask 不等时有问题', () => {
  assertProblems(doneLease(), 'ENG-12', 'task 与 refTask 不等');
  assertProblems(doneLease({ task: 'ENG-12', branch: 'agent/shaoyi-mac-claude1/ENG-12' }), 'ENG-13', 'task 被改成别的任务');
  const noTask = doneLease();
  delete noTask.task;
  assertProblems(noTask, 'ENG-13', '缺 task');
});

const BAD_IDS = [
  ['含空格', 'bad id'],
  ['以 - 开头', '-ENG-13'],
  ['以 . 开头', '.ENG-13'],
  ['含 ..', 'ENG..13'],
  ['以 .lock 结尾', 'ENG-13.lock'],
  ['含斜杠', 'ENG/13'],
  ['超过 64 字符', 'a'.repeat(65)],
  ['空串', ''],
  ['含换行', 'ENG-13\nx'],
];

test('L7 leaseShapeProblems：非法 holder（含空格、以 - 开头、含 ..、以 .lock 结尾、过长等）各有问题，即使 branch 与之一致', () => {
  for (const [why, holder] of BAD_IDS) {
    assertProblems(doneLease({ holder, branch: `agent/${holder}/ENG-13` }), 'ENG-13', `holder ${why}`);
    assertProblems(runningLease({ holder, branch: undefined }), 'ENG-13', `running 租约 holder ${why}`);
  }
  const noHolder = runningLease();
  delete noHolder.holder;
  delete noHolder.branch;
  assertProblems(noHolder, 'ENG-13', '缺 holder');
});

test('L8 leaseShapeProblems：非法任务编号即使与 refTask 相等、branch 一致也有问题', () => {
  for (const [why, task] of BAD_IDS) {
    assertProblems(doneLease({ task, branch: `agent/shaoyi-mac-claude1/${task}` }), task, `任务编号 ${why}`);
  }
});

test('L9 leaseShapeProblems：未知 family、tier、role、state 各有问题；缺 family/tier/role 也有问题', () => {
  assertProblems(doneLease({ family: 'openai' }), 'ENG-13', '未知 family');
  assertProblems(doneLease({ family: 'Claude' }), 'ENG-13', 'family 大小写不符');
  assertProblems(doneLease({ tier: 'heavy' }), 'ENG-13', '未知 tier');
  assertProblems(doneLease({ role: 'author' }), 'ENG-13', '未知 role');
  assertProblems(doneLease({ state: 'pending' }), 'ENG-13', '未知 state');
  assertProblems(runningLease({ state: 'interrupted' }), 'ENG-13', '未知 state interrupted');
  for (const k of ['family', 'tier', 'role']) {
    const l = doneLease();
    delete l[k];
    assertProblems(l, 'ENG-13', `缺 ${k}`);
  }
});

test('L10 leaseShapeProblems：done 缺 branch 或 branch 与 agent/<holder>/<task> 不符时有问题', () => {
  const noBranch = doneLease();
  delete noBranch.branch;
  assertProblems(noBranch, 'ENG-13', 'done 缺 branch');
  for (const branch of [
    'main',
    'agent/other-worker/ENG-13',
    'agent/shaoyi-mac-claude1/ENG-12',
    'agent/shaoyi-mac-claude1/ENG-13/x',
    'refs/heads/agent/shaoyi-mac-claude1/ENG-13',
    'agent/shaoyi-mac-claude1/ENG-13 ',
    '',
  ]) {
    assertProblems(doneLease({ branch }), 'ENG-13', `done 的 branch=${JSON.stringify(branch)}`);
  }
});

test('L11 leaseShapeProblems：done 的 headSha 缺失、不足或超过 40 位、含大写或非十六进制字符时有问题', () => {
  const noSha = doneLease();
  delete noSha.headSha;
  assertProblems(noSha, 'ENG-13', 'done 缺 headSha');
  for (const headSha of [
    SHA.slice(0, 39),
    SHA + '0',
    SHA.toUpperCase(),
    SHA.slice(0, 39) + 'g',
    ' ' + SHA.slice(1),
    '',
    1234,
  ]) {
    assertProblems(doneLease({ headSha }), 'ENG-13', `headSha=${JSON.stringify(headSha)}`);
  }
});

test('L12 leaseShapeProblems：非 done 状态给了错的 branch 也有问题', () => {
  for (const state of ['running', 'failed', 'quota']) {
    assertProblems(runningLease({ state, branch: 'agent/other-worker/ENG-13' }), 'ENG-13', `${state} 给了别人的 branch`);
    assertProblems(runningLease({ state, branch: 'main' }), 'ENG-13', `${state} 给了 main`);
  }
  const noState = runningLease({ branch: 'main' });
  delete noState.state;
  assertProblems(noState, 'ENG-13', 'state 缺省时给了错的 branch');
});

test('L13 leaseShapeProblems：lease 不是对象（null、undefined、字符串、数字）时恰好返回一条问题；数组也不算合法对象', () => {
  const f = fn('leaseShapeProblems');
  for (const v of [null, undefined, 'lease', 42]) {
    const out = f(v, 'ENG-13');
    assert.ok(isStringList(out), `${String(v)}：应返回字符串列表`);
    assert.equal(out.length, 1, `${String(v)}：应恰好一条问题，实际 ${JSON.stringify(out)}`);
  }
  const arr = f([doneLease()], 'ENG-13');
  assert.ok(isStringList(arr) && arr.length >= 1, `数组：应至少一条问题，实际 ${JSON.stringify(arr)}`);
});

test('L14 leaseShapeProblems：多处同时破坏时问题不少于破坏处数', () => {
  const f = fn('leaseShapeProblems');
  const out = f(doneLease({ family: 'openai', tier: 'heavy', role: 'author', headSha: 'nope' }), 'ENG-13');
  assert.ok(isStringList(out));
  assert.ok(out.length >= 4, `应至少四条问题，实际 ${JSON.stringify(out)}`);
});

test('L15 leaseShapeProblems：不修改入参', () => {
  const f = fn('leaseShapeProblems');
  const l = Object.freeze(doneLease({ result: Object.freeze({ summary: 'x' }) }));
  const snap = JSON.stringify(l);
  f(l, 'ENG-13');
  assert.equal(JSON.stringify(l), snap);
});

// ---------------------------------------------------------------------------
// scrubModelText
// ---------------------------------------------------------------------------

test('T1 scrubModelText：secrets 里的原值替换成 [已遮盖]', () => {
  const f = fn('scrubModelText');
  const s1 = 'FAKE-SECRET-VALUE-0001';
  const s2 = 'FAKE-SECRET-VALUE-0001-LONGER';
  const out = f(`a ${s1} b ${s2} c`, { secrets: [s1, s2] });
  assert.equal(out.includes(s1), false);
  assert.equal(out.includes('LONGER'), false, '长的先替换，不应留下长 secret 的尾巴');
  assert.equal(out, `a ${MASK} b ${MASK} c`);
});

test('T2 scrubModelText：不给 secrets 也按 redact 的模式遮盖（sk-、ghp_、github_pat_、AIza、authorization 头的值）', () => {
  const f = fn('scrubModelText');
  const sk = 'sk' + '-' + 'fakefakefakefake0001';
  const ghp = 'gh' + 'p_' + 'fakefakefakefakefake0001';
  const pat = 'github' + '_pat_' + 'fakefakefakefakefake0001';
  const aiza = 'AI' + 'za' + 'fakefakefakefakefakefakefake000001';
  const bearerVal = 'fake' + 'bearervalue0001';
  const text = `k1=${sk}\nk2=${ghp}\nk3=${pat}\nk4=${aiza}\nAuthorization: Bearer ${bearerVal}`;
  const out = f(text);
  for (const v of [sk, ghp, pat, aiza, bearerVal]) assert.equal(out.includes(v), false, `${v.slice(0, 4)}… 应被遮盖`);
  assert.ok(out.includes(MASK));
  assert.match(out, /Authorization: Bearer /i, 'authorization 头只遮盖值、保留前缀');
  assert.ok(out.startsWith('k1='));
});

test('T3 scrubModelText：结果与 redact 一致（不含控制字符、不超长的文本）', () => {
  const f = fn('scrubModelText');
  const redact = safety.redact;
  assert.equal(typeof redact, 'function');
  const secret = 'FAKE-SECRET-VALUE-0002';
  const text = `摘要：用了 ${secret}，以及 ${'sk' + '-' + 'fakefakefakefake0002'}\n\t完成`;
  assert.equal(f(text, { secrets: [secret] }), redact(text, [secret]));
});

test('T4 scrubModelText：保留 \\n 与 \\t；\\r\\n 变 \\n；单独的 \\r 去掉', () => {
  const f = fn('scrubModelText');
  assert.equal(f('a\nb\tc'), 'a\nb\tc');
  assert.equal(f('第一行\r\n第二行\r\n'), '第一行\n第二行\n');
  assert.equal(f('ab\rcd'), 'abcd');
  assert.equal(f('a\r\r\nb'), 'a\nb');
});

test('T5 scrubModelText：去掉 \\x00、\\x1b（ANSI 转义）、\\x07、\\x08、\\x0b、\\x0c、\\x1f 等控制字符', () => {
  const f = fn('scrubModelText');
  assert.equal(f('a\x00b'), 'ab');
  assert.equal(f('\x1b[31m红\x1b[0m'), '[31m红[0m');
  assert.equal(f('x\x07\x08\x0b\x0c\x01\x1fy'), 'xy');
  assert.equal(f('中文与 emoji 不受影响'), '中文与 emoji 不受影响');
});

test('T6 scrubModelText：默认 max 为 1500，恰好 1500 不截，1501 截到 1500 并加后缀', () => {
  const f = fn('scrubModelText');
  const a1500 = 'a'.repeat(1500);
  assert.equal(f(a1500), a1500);
  assert.equal(f('a'.repeat(1501)), a1500 + TRUNC);
  assert.equal(f('b'.repeat(5000)), 'b'.repeat(1500) + TRUNC);
});

test('T7 scrubModelText：自定义 max 的边界：恰好 max 不截，max+1 截到 max 并带后缀', () => {
  const f = fn('scrubModelText');
  assert.equal(f('0123456789', { max: 10 }), '0123456789');
  assert.equal(f('0123456789X', { max: 10 }), '0123456789' + TRUNC);
  assert.equal(f('short', { max: 10 }), 'short');
});

test('T8 scrubModelText：先去控制字符再判断长度（控制字符不计入长度）', () => {
  const f = fn('scrubModelText');
  assert.equal(f('0123456789\x00\x00', { max: 10 }), '0123456789');
  assert.equal(f('01234\r\n56789', { max: 11 }), '01234\n56789');
});

test('T9 scrubModelText：先遮盖再截断，截断位置附近的 secret 不会漏出前缀', () => {
  const f = fn('scrubModelText');
  const secret = 'FAKE-SECRET-VALUE-0003';
  // 遮盖后为 'xxxxx[已遮盖]'，共 10 个字符，不超过 12，不截断
  assert.equal(f('xxxxx' + secret, { max: 12, secrets: [secret] }), 'xxxxx' + MASK);
  const out = f('yyyyy' + secret + 'z'.repeat(50), { max: 12, secrets: [secret] });
  assert.equal(out.includes('FAKE'), false);
  assert.ok(out.endsWith(TRUNC));
  assert.equal(out, ('yyyyy' + MASK + 'z'.repeat(50)).slice(0, 12) + TRUNC);
});

test('T10 scrubModelText：null/undefined 返回空串；数字、布尔按 String() 处理', () => {
  const f = fn('scrubModelText');
  assert.equal(f(null), '');
  assert.equal(f(undefined), '');
  assert.equal(f(12345), '12345');
  assert.equal(f(0), '0');
  assert.equal(f(false), 'false');
  assert.equal(f(''), '');
});

// ---------------------------------------------------------------------------
// verdictLineProblems
// ---------------------------------------------------------------------------

const TEMPLATE_LINE = '- 评审结论：`APPROVED` / `CHANGES_REQUESTED`';

function report(lines) {
  return lines.join('\n');
}

test('V1 verdictLineProblems：只有一行严格结论（各种合法写法）时返回 []', () => {
  const f = fn('verdictLineProblems');
  for (const line of [
    '- 评审结论：APPROVED',
    '- 评审结论：`APPROVED`',
    '* 评审结论: CHANGES_REQUESTED',
    '评审结论：`CHANGES_REQUESTED`   ',
    '评审结论:APPROVED',
  ]) {
    assert.deepEqual(f(line), [], `单行 ${JSON.stringify(line)}`);
    assert.deepEqual(f(report(['# XR-ENG-13 交叉评审', '', '- 评审作者：codex', '- 实现作者：claude', line, '', '## 发现', '无'])), [], `报告里的 ${JSON.stringify(line)}`);
  }
});

test('V2 verdictLineProblems：模板原行单独存在时有问题（该行不严格一条 + 无结论一条），并带行号', () => {
  const f = fn('verdictLineProblems');
  const one = f(TEMPLATE_LINE);
  assert.ok(isStringList(one));
  assert.equal(one.length, 2, `应恰好两条，实际 ${JSON.stringify(one)}`);
  const out = f(report(['# 评审', '', '- 评审作者：codex', TEMPLATE_LINE]));
  assert.equal(out.length, 2, `应恰好两条，实际 ${JSON.stringify(out)}`);
  assert.ok(mentionsLine(out, 4), `应能看出第 4 行，实际 ${JSON.stringify(out)}`);
});

test('V3 verdictLineProblems：严格 APPROVED 加一行 **评审结论**：CHANGES_REQUESTED 时有问题，且问题里能看出那一行的行号', () => {
  const f = fn('verdictLineProblems');
  const text = report([
    '# XR-ENG-13 交叉评审', // 1
    '', // 2
    '- 评审结论：APPROVED', // 3
    '', // 4
    '## 发现', // 5
    '- 高：调度器可以绕过门禁', // 6
    '**评审结论**：CHANGES_REQUESTED', // 7
  ]);
  const out = f(text);
  assert.ok(isStringList(out));
  assert.equal(out.length, 1, `只有第 7 行不严格，parseVerdict 仍为 APPROVED，应恰好一条，实际 ${JSON.stringify(out)}`);
  assert.ok(mentionsLine(out, 7), `问题里应能看出第 7 行，实际 ${JSON.stringify(out)}`);
});

test('V4 verdictLineProblems：两行严格结论互相冲突时有问题（parseVerdict 为 null 的那一条）', () => {
  const f = fn('verdictLineProblems');
  const out = f(report(['- 评审结论：APPROVED', '正文', '- 评审结论：CHANGES_REQUESTED']));
  assert.ok(isStringList(out));
  assert.equal(out.length, 1, `两行都严格，只报 parseVerdict 为 null 的一条，实际 ${JSON.stringify(out)}`);
});

test('V5 verdictLineProblems：没有任何结论行时恰好一条问题（空串也一样）', () => {
  const f = fn('verdictLineProblems');
  for (const text of [report(['# 评审', '', '看起来没问题，同意合并。', 'APPROVED']), '']) {
    const out = f(text);
    assert.ok(isStringList(out));
    assert.equal(out.length, 1, `${JSON.stringify(text)}：应恰好一条，实际 ${JSON.stringify(out)}`);
  }
});

test('V6 verdictLineProblems：不含“评审结论”的行（含 APPROVED、CHANGES_REQUESTED 字样的正文）不影响结果', () => {
  const f = fn('verdictLineProblems');
  const text = report([
    '# 评审',
    '上一轮是 CHANGES_REQUESTED，这一轮改好了。',
    '- 结论：CHANGES_REQUESTED',
    'APPROVED',
    '- 评审结论：APPROVED',
    '审查范围：safety.mjs',
  ]);
  assert.deepEqual(f(text), []);
});

test('V7 verdictLineProblems：含“评审结论”但不严格的各种行，每行各报一条且带各自行号', () => {
  const f = fn('verdictLineProblems');
  const text = report([
    '- 评审结论：APPROVED', // 1（严格）
    '本报告的评审结论见下文', // 2
    '- 评审结论：APPROVED（有条件）', // 3
    '> 评审结论：CHANGES_REQUESTED', // 4
    '## 评审结论', // 5
    '评审结论：`APPROVED`，见下文', // 6
  ]);
  const out = f(text);
  assert.ok(isStringList(out));
  assert.equal(out.length, 5, `第 2–6 行各一条，第 1 行严格不报，parseVerdict 为 APPROVED 不另报，实际 ${JSON.stringify(out)}`);
  for (const n of [2, 3, 4, 5, 6]) assert.ok(mentionsLine(out, n), `应能看出第 ${n} 行，实际 ${JSON.stringify(out)}`);
});

test('V8 verdictLineProblems：严格结论行加模板原行也不可信', () => {
  const f = fn('verdictLineProblems');
  const out = f(report([TEMPLATE_LINE, '- 评审结论：APPROVED']));
  assert.equal(out.length, 1, `模板行一条，实际 ${JSON.stringify(out)}`);
  assert.ok(mentionsLine(out, 1));
});
