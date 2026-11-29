// tools/eng/tests/eng14-session.test.mjs
//
// ENG-14 调度器 · 第 16 节（v2 各自分支传输）session.mjs：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 16.5 节的纯函数
//   STATE_PREFIX、formatSessionState、parseSessionState、sessionBranches、sessionStateProblems、
//   sessionAction、workerStep、integratorRole、boardChanged，
// 以及 16.5 引用的第 15.8 节工位名规则与第 1 节的 FAMILIES（defaults.mjs 导出）。
// 16.6 编号 22–27 是 CLI 不变式，不单测。
// 约定：
// - 用命名空间导入：函数尚未导出时各用例单独失败，而不是整个文件加载失败。
// - 问题列表（sessionStateProblems）的中文措辞不测死，只测是否为空、条数（规格写明“各报一个”的地方）；
//   唯一测死的措辞是规格原文给出的 ['状态不是对象']。
// - reason 字段只测是非空字符串；规格写明“理由里有对方工位名”的地方测包含工位名。
// - 规格有歧义的地方（见文件末尾注释）不测死。

import test from 'node:test';
import assert from 'node:assert/strict';

import * as session from '../conductor/session.mjs';
import { FAMILIES } from '../conductor/defaults.mjs';

function fn(name) {
  const f = session[name];
  assert.equal(typeof f, 'function', `session.mjs 应导出函数 ${name}`);
  return f;
}

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = '0123456789abcdef0123456789abcdef01234567';
const PREFIX = 'Conductor-State: ';

// ---------------------------------------------------------------------------
// STATE_PREFIX
// ---------------------------------------------------------------------------

test('STATE_PREFIX 等于 "Conductor-State: "', () => {
  assert.equal(session.STATE_PREFIX, 'Conductor-State: ');
});

// ---------------------------------------------------------------------------
// formatSessionState
// ---------------------------------------------------------------------------

test('formatSessionState：非普通对象（null、数组、非对象）抛 TypeError', () => {
  const f = fn('formatSessionState');
  for (const bad of [null, undefined, [], [1, 2], 'x', 42, true]) {
    assert.throws(() => f(bad), TypeError, `应抛 TypeError：${JSON.stringify(bad)}`);
  }
});

test('formatSessionState：空闲工位的完整输出', () => {
  const f = fn('formatSessionState');
  const s = { worker: 'w1', plan: 'pro', families: ['claude'], caps: ['cloud'], renewedAt: 1, pools: {}, lease: null };
  assert.equal(f(s), `conductor: w1 空闲\n\nConductor-State: ${JSON.stringify(s)}\n`);
});

test('formatSessionState：lease 缺失也算空闲', () => {
  const f = fn('formatSessionState');
  const s = { worker: 'w2' };
  assert.equal(f(s), `conductor: w2 空闲\n\nConductor-State: ${JSON.stringify(s)}\n`);
});

test('formatSessionState：有 lease 时摘要是 <worker> <lease.state> <lease.task>', () => {
  const f = fn('formatSessionState');
  for (const st of ['claim', 'running', 'done', 'failed', 'quota']) {
    const s = { worker: 'w1', lease: { task: 'ENG-14', state: st, role: 'test', family: 'claude', tier: 'strong', model: 'm' } };
    assert.equal(f(s), `conductor: w1 ${st} ENG-14\n\nConductor-State: ${JSON.stringify(s)}\n`);
  }
});

test('formatSessionState：摘要去掉控制字符', () => {
  const f = fn('formatSessionState');
  const s = { worker: 'a\nb\rc\u0000d\u001be', lease: null };
  const out = f(s);
  const first = out.split('\n')[0];
  assert.equal(first, 'conductor: abcde 空闲');
  // JSON 行仍是原样序列化
  assert.ok(out.endsWith(`\n\nConductor-State: ${JSON.stringify(s)}\n`));
});

test('formatSessionState：摘要截到 100 个字符；不超过时不截', () => {
  const f = fn('formatSessionState');
  const long = { worker: 'a'.repeat(150), lease: null };
  const first = f(long).split('\n')[0];
  assert.equal(first, 'conductor: ' + 'a'.repeat(100));

  const exact = { worker: 'b'.repeat(97), lease: null }; // "bbb… 空闲" 正好 100 个字符
  assert.equal(f(exact).split('\n')[0], 'conductor: ' + 'b'.repeat(97) + ' 空闲');

  const short = { worker: 'w', lease: { task: 'T-1', state: 'running' } };
  assert.equal(f(short).split('\n')[0], 'conductor: w running T-1');
});

test('formatSessionState：输出里恰好一行以 STATE_PREFIX 开头', () => {
  const f = fn('formatSessionState');
  const s = { worker: 'x\nConductor-State: {"evil":1}', note: 'line1\nConductor-State: {}', lease: null };
  const lines = f(s).split('\n');
  assert.equal(lines.filter((l) => l.startsWith(PREFIX)).length, 1);
});

// ---------------------------------------------------------------------------
// parseSessionState
// ---------------------------------------------------------------------------

test('parseSessionState：非字符串返回 null', () => {
  const f = fn('parseSessionState');
  for (const bad of [undefined, null, 42, {}, [], true, Buffer.from(`${PREFIX}{}`)]) {
    assert.equal(f(bad), null);
  }
});

test('parseSessionState：基本解析，状态行在提交说明中间或末尾都可以', () => {
  const f = fn('parseSessionState');
  assert.deepEqual(f(`conductor: w1 空闲\n\n${PREFIX}{"worker":"w1","lease":null}\n`), { worker: 'w1', lease: null });
  assert.deepEqual(f(`${PREFIX}{"a":1}`), { a: 1 });
  assert.deepEqual(
    f(`conductor: x\n\nbody line\n${PREFIX}{"a":{"b":[1,2]}}\nSigned-off-by: someone\n`),
    { a: { b: [1, 2] } },
  );
});

test('parseSessionState：没有状态行返回 null', () => {
  const f = fn('parseSessionState');
  assert.equal(f(''), null);
  assert.equal(f('conductor: w1 空闲\n\nnothing here\n'), null);
  // 不在行首的不算
  assert.equal(f('foo Conductor-State: {"a":1}'), null);
  assert.equal(f(' Conductor-State: {"a":1}'), null);
  // 前缀必须完全一致（大小写、冒号后的空格）
  assert.equal(f('conductor-state: {"a":1}'), null);
  assert.equal(f('Conductor-State:{"a":1}'), null);
});

test('parseSessionState：多行状态行返回 null（即使内容相同）', () => {
  const f = fn('parseSessionState');
  assert.equal(f(`${PREFIX}{"a":1}\n${PREFIX}{"a":2}`), null);
  assert.equal(f(`conductor: x\n\n${PREFIX}{"a":1}\n${PREFIX}{"a":1}\n`), null);
  // 前缀行后面 JSON 非法也算一行，仍然是多行
  assert.equal(f(`${PREFIX}{"a":1}\n${PREFIX}oops`), null);
});

test('parseSessionState：缩进的伪前缀行不算状态行，不影响唯一的真状态行', () => {
  const f = fn('parseSessionState');
  assert.deepEqual(f(`  ${PREFIX}{"x":0}\n${PREFIX}{"a":1}`), { a: 1 });
});

test('parseSessionState：行尾空白（空格、制表、\\r）去掉后解析', () => {
  const f = fn('parseSessionState');
  assert.deepEqual(f(`${PREFIX}{"a":1}   \t `), { a: 1 });
  assert.deepEqual(f(`conductor: x\r\n\r\n${PREFIX}{"a":1}\r\n`), { a: 1 });
});

test('parseSessionState：JSON 非法返回 null', () => {
  const f = fn('parseSessionState');
  for (const body of ['', '{', '{"a":1', "{'a':1}", 'undefined', '{"a":1} trailing']) {
    assert.equal(f(`${PREFIX}${body}`), null, `应为 null：${JSON.stringify(body)}`);
  }
});

test('parseSessionState：JSON 结果不是普通对象返回 null', () => {
  const f = fn('parseSessionState');
  for (const body of ['null', '[]', '[{"a":1}]', '1', '0', '"s"', 'true', 'false']) {
    assert.equal(f(`${PREFIX}${body}`), null, `应为 null：${body}`);
  }
});

test('parseSessionState：长度上限 65536，恰好 65536 可解析，65537 返回 null', () => {
  const f = fn('parseSessionState');
  const head = `${PREFIX}{"p":"`;
  const tail = '"}';
  const pad = (total) => head + 'x'.repeat(total - head.length - tail.length) + tail;
  const ok = pad(65536);
  assert.equal(ok.length, 65536);
  assert.deepEqual(f(ok), { p: 'x'.repeat(65536 - head.length - tail.length) });
  const tooLong = pad(65537);
  assert.equal(tooLong.length, 65537);
  assert.equal(f(tooLong), null);
});

test('parseSessionState(formatSessionState(s)) 与 s 深相等', () => {
  const parse = fn('parseSessionState');
  const format = fn('formatSessionState');
  const states = [
    {},
    { worker: 'w1', plan: 'max', families: ['claude', 'codex'], caps: ['cloud', 'local'], renewedAt: 1764400000000, pools: { claude: { until: null } }, lease: null },
    {
      worker: 'cloud-1',
      lease: { task: 'ENG-14', state: 'done', role: 'implement', family: 'codex', tier: 'build', model: 'gpt-x', headSha: SHA_C, result: '完成：中文摘要\n第二行\t制表' },
    },
    { worker: 'x\nConductor-State: {"evil":1}', note: '  \r\n', nested: { a: [1, { b: null }], c: true } },
    { worker: 'a'.repeat(300), lease: { task: 'T'.repeat(120), state: 'running' } },
  ];
  for (const s of states) {
    assert.deepEqual(parse(format(s)), s);
  }
});

// ---------------------------------------------------------------------------
// sessionBranches
// ---------------------------------------------------------------------------

const ls = (rows) => rows.map(([sha, ref]) => `${sha}\t${ref}`).join('\n') + '\n';

test('sessionBranches：只留 refs/heads/ 下、默认前缀 claude/ 与 worker/ 的分支', () => {
  const f = fn('sessionBranches');
  const out = ls([
    [SHA_A, 'HEAD'],
    [SHA_A, 'refs/heads/main'],
    [SHA_A, 'refs/heads/claude/sess-a'],
    [SHA_B, 'refs/heads/worker/mac1'],
    [SHA_A, 'refs/heads/feature/x'],
    [SHA_A, 'refs/heads/claudex/y'],
    [SHA_A, 'refs/tags/claude/tag1'],
    [SHA_A, 'refs/eng/board'],
    [SHA_A, 'refs/remotes/origin/claude/r'],
    [SHA_A, 'refs/heads/agent/w1/T-1'],
    [SHA_A, 'refs/heads/cp/claude/x'],
  ]);
  assert.deepEqual(f(out, {}), [
    { branch: 'claude/sess-a', sha: SHA_A },
    { branch: 'worker/mac1', sha: SHA_B },
  ]);
});

test('sessionBranches：自定义 prefixes', () => {
  const f = fn('sessionBranches');
  const out = ls([
    [SHA_A, 'refs/heads/claude/a'],
    [SHA_A, 'refs/heads/bot/b'],
    [SHA_B, 'refs/heads/worker/c'],
  ]);
  assert.deepEqual(f(out, { prefixes: ['bot/'] }), [{ branch: 'bot/b', sha: SHA_A }]);
  assert.deepEqual(f(out, { prefixes: [] }), []);
});

test('sessionBranches：排除等于 target 的分支', () => {
  const f = fn('sessionBranches');
  const out = ls([
    [SHA_A, 'refs/heads/claude/main'],
    [SHA_B, 'refs/heads/claude/other'],
  ]);
  assert.deepEqual(f(out, { target: 'claude/main' }), [{ branch: 'claude/other', sha: SHA_B }]);
  // target 只排除完全相等的
  assert.deepEqual(f(out, { target: 'claude/mai' }).map((r) => r.branch), ['claude/main', 'claude/other']);
});

test('sessionBranches：sha 必须是 40 位小写十六进制', () => {
  const f = fn('sessionBranches');
  const out = ls([
    ['A'.repeat(40), 'refs/heads/claude/upper'],
    ['a'.repeat(39), 'refs/heads/claude/short'],
    ['a'.repeat(41), 'refs/heads/claude/long'],
    ['g'.repeat(40), 'refs/heads/claude/nonhex'],
    ['a'.repeat(64), 'refs/heads/claude/sha256'],
    [SHA_C, 'refs/heads/claude/good'],
  ]);
  assert.deepEqual(f(out, {}), [{ branch: 'claude/good', sha: SHA_C }]);
});

test('sessionBranches：分支名不合规的去掉', () => {
  const f = fn('sessionBranches');
  const bad = [
    'claude/a..b',
    'claude//x',
    'claude/x/',
    'claude/x.lock',
    'claude/a~b',
    'claude/a:b',
    'claude/a^b',
    'claude/a@{b',
    'claude/中文',
    'claude/' + 'x'.repeat(194), // 201 个字符
  ];
  const good = 'claude/' + 'y'.repeat(193); // 正好 200 个字符
  assert.equal(good.length, 200);
  const out = ls([...bad.map((b) => [SHA_A, `refs/heads/${b}`]), [SHA_B, `refs/heads/${good}`]]);
  assert.deepEqual(f(out, {}), [{ branch: good, sha: SHA_B }]);
});

test('sessionBranches：允许的字符 A-Za-z0-9._/- 都能通过', () => {
  const f = fn('sessionBranches');
  const out = ls([[SHA_A, 'refs/heads/claude/Ab_9.x-y/z']]);
  assert.deepEqual(f(out, {}), [{ branch: 'claude/Ab_9.x-y/z', sha: SHA_A }]);
});

test('sessionBranches：空输入、空行返回空或被跳过', () => {
  const f = fn('sessionBranches');
  assert.deepEqual(f('', {}), []);
  assert.deepEqual(f(`\n\n${SHA_A}\trefs/heads/worker/w1\n\n`, {}), [{ branch: 'worker/w1', sha: SHA_A }]);
});

test('sessionBranches：按分支名升序，最多 max 个（先排序再截）', () => {
  const f = fn('sessionBranches');
  const out = ls([
    [SHA_A, 'refs/heads/worker/ccc'],
    [SHA_A, 'refs/heads/claude/bbb'],
    [SHA_B, 'refs/heads/worker/aaa'],
    [SHA_A, 'refs/heads/claude/aaa'],
  ]);
  assert.deepEqual(f(out, {}).map((r) => r.branch), ['claude/aaa', 'claude/bbb', 'worker/aaa', 'worker/ccc']);
  assert.deepEqual(f(out, { max: 2 }).map((r) => r.branch), ['claude/aaa', 'claude/bbb']);
});

test('sessionBranches：max 缺省为 50', () => {
  const f = fn('sessionBranches');
  const rows = [];
  for (let i = 59; i >= 0; i--) rows.push([SHA_A, `refs/heads/worker/w${String(i).padStart(3, '0')}`]);
  const got = f(ls(rows), {});
  assert.equal(got.length, 50);
  assert.equal(got[0].branch, 'worker/w000');
  assert.equal(got[49].branch, 'worker/w049');
});

// ---------------------------------------------------------------------------
// sessionStateProblems
// ---------------------------------------------------------------------------

const goodLease = (over = {}) => ({ task: 'ENG-14', state: 'running', role: 'test', family: 'claude', tier: 'strong', model: 'm', ...over });
const goodState = (over = {}) => ({ worker: 'w1', plan: 'pro', families: ['claude'], caps: ['cloud'], renewedAt: 1, pools: {}, lease: null, ...over });
const probs = (state, opts = {}) => fn('sessionStateProblems')(state, { branch: 'worker/w1', target: 'main', ...opts });

function assertStrings(list) {
  assert.ok(Array.isArray(list), '应返回数组');
  for (const p of list) assert.equal(typeof p, 'string');
}

test('sessionStateProblems：状态不是普通对象时只返回 ["状态不是对象"]', () => {
  for (const bad of [null, undefined, [], [goodState()], 'x', 42, true]) {
    assert.deepEqual(probs(bad), ['状态不是对象']);
  }
});

test('sessionStateProblems：合法状态（空闲、无 lease 字段）返回 []', () => {
  assert.deepEqual(probs(goodState()), []);
  const s = goodState();
  delete s.lease;
  assert.deepEqual(probs(s), []);
  assert.deepEqual(probs(goodState({ lease: undefined })), []);
  assert.deepEqual(probs(goodState({ worker: 'cloud-1' }), { branch: 'claude/sess-abc' }), []);
});

test('sessionStateProblems：工位名规则同 15.8（合法的不报）', () => {
  for (const w of ['a', 'A9', 'w.1', 'w_1', 'w-1', 'a'.repeat(64), '9lives']) {
    assert.deepEqual(probs(goodState({ worker: w })), [], `应合法：${w}`);
  }
});

test('sessionStateProblems：工位名不合法时报问题', () => {
  for (const w of ['', '-a', '.a', '_a', 'a..b', 'a.lock', 'a/b', 'a b', 'a'.repeat(65), '中文', 'a\n', undefined, null, 123]) {
    const got = probs(goodState({ worker: w }));
    assertStrings(got);
    assert.ok(got.length >= 1, `应报问题：${JSON.stringify(w)}`);
  }
});

test('sessionStateProblems：分支不以前缀开头报问题；自定义前缀生效', () => {
  assert.ok(probs(goodState(), { branch: 'feature/w1' }).length >= 1);
  assert.ok(probs(goodState(), { branch: 'main' }).length >= 1);
  assert.ok(probs(goodState(), { branch: 'workers/w1' }).length >= 1);
  assert.deepEqual(probs(goodState(), { branch: 'bot/w1', prefixes: ['bot/'] }), []);
  assert.ok(probs(goodState(), { branch: 'worker/w1', prefixes: ['bot/'] }).length >= 1);
});

test('sessionStateProblems：分支等于 target 报问题', () => {
  assert.ok(probs(goodState(), { branch: 'worker/w1', target: 'worker/w1' }).length >= 1);
});

test('sessionStateProblems：分支字符、长度、..、//、结尾规则', () => {
  const bad = [
    'worker/w 1',
    'worker/w~1',
    'worker/w:1',
    'worker/中文',
    'worker/a..b',
    'worker//w1',
    'worker/w1/',
    'worker/w1.lock',
    'worker/' + 'x'.repeat(194), // 201
  ];
  for (const b of bad) {
    assert.ok(probs(goodState(), { branch: b }).length >= 1, `分支应报问题：${b}`);
  }
  const ok200 = 'worker/' + 'x'.repeat(193);
  assert.equal(ok200.length, 200);
  assert.deepEqual(probs(goodState(), { branch: ok200 }), []);
  assert.deepEqual(probs(goodState(), { branch: 'worker/A-b_c.9/d' }), []);
});

test('sessionStateProblems：allow 是对象时按 allow 核对', () => {
  assert.deepEqual(probs(goodState(), { allow: { w1: 'worker/w1' } }), []);
  assert.ok(probs(goodState(), { allow: { w1: 'worker/other' } }).length >= 1);
  assert.ok(probs(goodState(), { allow: {} }).length >= 1);
  assert.ok(probs(goodState(), { allow: { w2: 'worker/w1' } }).length >= 1);
});

test('sessionStateProblems：allow 是对象时不看 bindings', () => {
  const bindings = { w1: 'worker/zzz', w2: 'worker/w1' };
  assert.deepEqual(probs(goodState(), { allow: { w1: 'worker/w1' }, bindings }), []);
  // 对照：同样的 bindings、allow 为 null 时会报问题
  assert.ok(probs(goodState(), { allow: null, bindings }).length >= 1);
});

test('sessionStateProblems：allow 不是对象时，bindings[worker] 绑定在别的分支报问题', () => {
  assert.ok(probs(goodState(), { bindings: { w1: 'worker/other' } }).length >= 1);
  assert.deepEqual(probs(goodState(), { bindings: { w1: 'worker/w1' } }), []);
  assert.deepEqual(probs(goodState(), { bindings: { w1: 'worker/w1', w2: 'worker/w2' } }), []);
  assert.deepEqual(probs(goodState(), { bindings: {} }), []);
  assert.deepEqual(probs(goodState(), { allow: null }), []);
});

test('sessionStateProblems：分支已被别的工位绑定（冒用）报问题', () => {
  assert.ok(probs(goodState(), { bindings: { w2: 'worker/w1' } }).length >= 1);
  // 本工位自己也绑定在这条分支，仍然有别的工位声称它 → 报问题
  assert.ok(probs(goodState(), { bindings: { w1: 'worker/w1', w2: 'worker/w1' } }).length >= 1);
});

test('sessionStateProblems：lease 不是普通对象报问题', () => {
  for (const l of ['x', 5, true, [], [goodLease()]]) {
    const got = probs(goodState({ lease: l }));
    assertStrings(got);
    assert.ok(got.length >= 1, `lease 应报问题：${JSON.stringify(l)}`);
  }
});

test('sessionStateProblems：各状态下合法 lease 返回 []', () => {
  for (const st of ['claim', 'running', 'failed', 'quota']) {
    assert.deepEqual(probs(goodState({ lease: goodLease({ state: st }) })), [], st);
  }
  assert.deepEqual(probs(goodState({ lease: goodLease({ state: 'done', headSha: SHA_C, result: '摘要' }) })), []);
  for (const fam of FAMILIES) {
    assert.deepEqual(probs(goodState({ lease: goodLease({ family: fam }) })), [], fam);
  }
  for (const tier of ['strong', 'build', 'light']) {
    assert.deepEqual(probs(goodState({ lease: goodLease({ tier }) })), [], tier);
  }
  for (const role of ['test', 'implement', 'review']) {
    assert.deepEqual(probs(goodState({ lease: goodLease({ role }) })), [], role);
  }
});

test('sessionStateProblems：lease 每个字段不合法各报恰好一个问题', () => {
  const cases = {
    'task 非法 ..': { task: 'a..b' },
    'task 以 .lock 结尾': { task: 'T.lock' },
    'task 缺失': { task: undefined },
    'task 含斜杠': { task: 'a/b' },
    'state 不在枚举': { state: 'idle' },
    'state 缺失（不给缺省值）': { state: undefined },
    'state interrupted': { state: 'interrupted' },
    'family 不在 FAMILIES': { family: 'openai' },
    'family 缺失': { family: undefined },
    'tier 不在枚举': { tier: 'max' },
    'tier 缺失': { tier: undefined },
    'role 不在枚举': { role: 'write' },
    'role 缺失': { role: undefined },
  };
  for (const [name, over] of Object.entries(cases)) {
    const got = probs(goodState({ lease: goodLease(over) }));
    assertStrings(got);
    assert.equal(got.length, 1, `${name}：应恰好一个问题，实得 ${JSON.stringify(got)}`);
  }
});

test('sessionStateProblems：state 为 done 时 headSha 必须是 40 位小写十六进制', () => {
  for (const h of [undefined, null, '', 'A'.repeat(40), 'a'.repeat(39), 'g'.repeat(40), 123]) {
    const got = probs(goodState({ lease: goodLease({ state: 'done', headSha: h }) }));
    assert.equal(got.length, 1, `headSha=${JSON.stringify(h)} 应恰好一个问题`);
  }
  // 非 done 状态不要求 headSha
  assert.deepEqual(probs(goodState({ lease: goodLease({ state: 'failed' }) })), []);
});

test('sessionStateProblems：多个 lease 字段同时不合法时各报一个', () => {
  const got = probs(goodState({ lease: { task: '..', state: 'bogus', family: 'x', tier: 'y', role: 'z' } }));
  assert.equal(got.length, 5);
  const got2 = probs(goodState({ lease: goodLease({ state: 'done', family: 'openai' }) }));
  assert.equal(got2.length, 2);
});

test('sessionStateProblems：工位、分支、lease 问题合并在同一列表里', () => {
  const got = probs(goodState({ worker: 'a..b', lease: goodLease({ tier: 'max' }) }), { branch: 'feature/x' });
  assertStrings(got);
  assert.ok(got.length >= 3, `至少 3 个问题，实得 ${JSON.stringify(got)}`);
});

// ---------------------------------------------------------------------------
// sessionAction
// ---------------------------------------------------------------------------

const act = (args) => fn('sessionAction')(args);
const claimOf = (worker, extra = {}) => ({ worker, branch: `worker/${worker}`, role: 'test', family: 'claude', tier: 'strong', at: 1, ...extra });
const st = (lease) => ({ worker: 'w1', lease });

function assertReason(r) {
  assert.equal(typeof r.reason, 'string', '应带 reason');
  assert.ok(r.reason.length > 0, 'reason 不应为空');
}

test('sessionAction 1：acks[worker].sha 等于 tipSha → skip（先于一切）', () => {
  const board = {
    claims: { 'T-1': claimOf('w1'), 'T-2': claimOf('w2') },
    acks: { w1: { sha: SHA_A, task: 'T-1', verdict: 'accepted' } },
  };
  // 即使 lease 为空且 mine 非空（本应 drop-claim）
  assert.equal(act({ board, worker: 'w1', tipSha: SHA_A, state: st(null) }).action, 'skip');
  // 即使任务被别人认领（本应 reject）
  assert.equal(act({ board, worker: 'w1', tipSha: SHA_A, state: st(goodLease({ task: 'T-2', state: 'claim' })) }).action, 'skip');
  // 即使是 done（本应 settle）
  assert.equal(act({ board, worker: 'w1', tipSha: SHA_A, state: st(goodLease({ task: 'T-1', state: 'done', headSha: SHA_C })) }).action, 'skip');
  assert.deepEqual(act({ board, worker: 'w1', tipSha: SHA_A, state: st(null) }), { action: 'skip' });
});

test('sessionAction：别的工位的 ack 不触发 skip', () => {
  const board = { claims: {}, acks: { w2: { sha: SHA_A, verdict: 'accepted' } } };
  assert.equal(act({ board, worker: 'w1', tipSha: SHA_A, state: st(null) }).action, 'idle');
});

test('sessionAction 2：lease 为空且没有认领 → idle；board 为空也可以', () => {
  assert.equal(act({ board: { claims: {}, acks: {} }, worker: 'w1', tipSha: SHA_A, state: st(null) }).action, 'idle');
  assert.equal(act({ board: null, worker: 'w1', tipSha: SHA_A, state: st(null) }).action, 'idle');
  assert.equal(act({ board: undefined, worker: 'w1', tipSha: SHA_A, state: { worker: 'w1' } }).action, 'idle');
  assert.equal(act({ board: {}, worker: 'w1', tipSha: SHA_A, state: st(null) }).action, 'idle');
  // ack 存在但 sha 不同 → 不 skip
  const board = { claims: { 'T-9': claimOf('w2') }, acks: { w1: { sha: SHA_B, verdict: 'settled' } } };
  assert.equal(act({ board, worker: 'w1', tipSha: SHA_A, state: st(null) }).action, 'idle');
});

test('sessionAction 2：lease 为空但 mine 非空 → drop-claim 编号最小的任务', () => {
  const board = { claims: { 'T-3': claimOf('w1'), 'T-1': claimOf('w1'), 'T-0': claimOf('w2') }, acks: {} };
  const r = act({ board, worker: 'w1', tipSha: SHA_A, state: st(null) });
  assert.equal(r.action, 'drop-claim');
  assert.equal(r.task, 'T-1');
  assertReason(r);
});

test('sessionAction 3：mine 里有不等于 lease.task 的任务 → drop-claim 第一个这样的任务', () => {
  const board = { claims: { C: claimOf('w1'), A: claimOf('w1'), B: claimOf('w1') }, acks: {} };
  let r = act({ board, worker: 'w1', tipSha: SHA_A, state: st(goodLease({ task: 'B', state: 'running' })) });
  assert.equal(r.action, 'drop-claim');
  assert.equal(r.task, 'A');
  assertReason(r);
  r = act({ board, worker: 'w1', tipSha: SHA_A, state: st(goodLease({ task: 'A', state: 'running' })) });
  assert.equal(r.action, 'drop-claim');
  assert.equal(r.task, 'B');
});

test('sessionAction 3：drop-claim 先于 claim / settle / reject', () => {
  const board = { claims: { 'T-old': claimOf('w1'), 'T-x': claimOf('w2') }, acks: {} };
  // 新认领一个没人认领的任务：本应 claim
  let r = act({ board, worker: 'w1', tipSha: SHA_A, state: st(goodLease({ task: 'T-new', state: 'claim' })) });
  assert.equal(r.action, 'drop-claim');
  assert.equal(r.task, 'T-old');
  // 认领别人的任务：本应 reject
  r = act({ board, worker: 'w1', tipSha: SHA_A, state: st(goodLease({ task: 'T-x', state: 'claim' })) });
  assert.equal(r.action, 'drop-claim');
  assert.equal(r.task, 'T-old');
  // 交别的任务的结果：本应 reject
  r = act({ board, worker: 'w1', tipSha: SHA_A, state: st(goodLease({ task: 'T-new', state: 'done', headSha: SHA_C })) });
  assert.equal(r.action, 'drop-claim');
  assert.equal(r.task, 'T-old');
});

test('sessionAction 4：claim 状态 —— 没人认领 → claim；本工位已认领 → track；别人认领 → reject 且理由带对方工位名', () => {
  const lease = goodLease({ task: 'T-1', state: 'claim' });
  let r = act({ board: { claims: {}, acks: {} }, worker: 'w1', tipSha: SHA_A, state: st(lease) });
  assert.equal(r.action, 'claim');
  assert.equal(r.task, 'T-1');

  r = act({ board: { claims: { 'T-1': claimOf('w1') } }, worker: 'w1', tipSha: SHA_A, state: st(lease) });
  assert.equal(r.action, 'track');
  assert.equal(r.task, 'T-1');

  r = act({ board: { claims: { 'T-1': claimOf('other-worker-7') } }, worker: 'w1', tipSha: SHA_A, state: st(lease) });
  assert.equal(r.action, 'reject');
  assert.equal(r.task, 'T-1');
  assertReason(r);
  assert.ok(r.reason.includes('other-worker-7'), `理由应包含对方工位名：${r.reason}`);
});

test('sessionAction 4：board 为空时 claim 状态 → claim', () => {
  const r = act({ board: null, worker: 'w1', tipSha: SHA_A, state: st(goodLease({ task: 'T-1', state: 'claim' })) });
  assert.equal(r.action, 'claim');
  assert.equal(r.task, 'T-1');
});

test('sessionAction 5：running —— 本工位的认领 → track，否则 reject', () => {
  const lease = goodLease({ task: 'T-1', state: 'running' });
  let r = act({ board: { claims: { 'T-1': claimOf('w1') } }, worker: 'w1', tipSha: SHA_A, state: st(lease) });
  assert.deepEqual([r.action, r.task], ['track', 'T-1']);

  r = act({ board: { claims: {} }, worker: 'w1', tipSha: SHA_A, state: st(lease) });
  assert.deepEqual([r.action, r.task], ['reject', 'T-1']);
  assertReason(r);

  r = act({ board: { claims: { 'T-1': claimOf('w2') } }, worker: 'w1', tipSha: SHA_A, state: st(lease) });
  assert.deepEqual([r.action, r.task], ['reject', 'T-1']);
  assertReason(r);
});

test('sessionAction 6：done/failed/quota —— 本工位的认领 → settle，否则 reject', () => {
  for (const s of ['done', 'failed', 'quota']) {
    const lease = goodLease({ task: 'T-1', state: s, headSha: s === 'done' ? SHA_C : undefined });
    let r = act({ board: { claims: { 'T-1': claimOf('w1') }, acks: { w1: { sha: SHA_B, verdict: 'accepted' } } }, worker: 'w1', tipSha: SHA_A, state: st(lease) });
    assert.deepEqual([r.action, r.task], ['settle', 'T-1'], s);

    r = act({ board: { claims: {} }, worker: 'w1', tipSha: SHA_A, state: st(lease) });
    assert.deepEqual([r.action, r.task], ['reject', 'T-1'], s);
    assertReason(r);

    r = act({ board: { claims: { 'T-1': claimOf('w2') } }, worker: 'w1', tipSha: SHA_A, state: st(lease) });
    assert.deepEqual([r.action, r.task], ['reject', 'T-1'], s);
    assertReason(r);
  }
});

test('sessionAction：重放同一状态提交 —— 写过 ack 后再算只得到 skip', () => {
  const board = { claims: {}, acks: {} };
  const tip = SHA_C;
  const state = st(goodLease({ task: 'T-1', state: 'claim' }));
  const first = act({ board, worker: 'w1', tipSha: tip, state });
  assert.equal(first.action, 'claim');
  // 模拟调用方接受认领
  const after = { claims: { 'T-1': claimOf('w1') }, acks: { w1: { sha: tip, task: 'T-1', verdict: 'accepted' } } };
  for (let i = 0; i < 3; i++) {
    assert.equal(act({ board: after, worker: 'w1', tipSha: tip, state }).action, 'skip');
  }
});

test('sessionAction：不修改传入的 board 与 state', () => {
  const board = { claims: { B: claimOf('w1'), A: claimOf('w1') }, acks: { w1: { sha: SHA_B, verdict: 'accepted' } } };
  const state = st(goodLease({ task: 'B', state: 'running' }));
  const b0 = structuredClone(board);
  const s0 = structuredClone(state);
  act({ board, worker: 'w1', tipSha: SHA_A, state });
  assert.deepEqual(board, b0);
  assert.deepEqual(state, s0);
});

// ---------------------------------------------------------------------------
// workerStep
// ---------------------------------------------------------------------------

const step = (args) => fn('workerStep')({ worker: 'w1', localRunning: [], nowMs: 10_000, renewMs: 1_000, ...args });
const ws = (lease, extra = {}) => ({ worker: 'w1', renewedAt: 9_500, lease, ...extra });

test('workerStep：lease 为空 → plan（不带 task）', () => {
  assert.deepEqual(step({ board: null, tipSha: SHA_A, state: ws(null) }), { action: 'plan' });
  assert.deepEqual(step({ board: {}, tipSha: SHA_A, state: { worker: 'w1' } }), { action: 'plan' });
  assert.deepEqual(step({ board: null, tipSha: undefined, state: null }), { action: 'plan' });
  assert.deepEqual(step({ board: null, tipSha: undefined, state: undefined }), { action: 'plan' });
});

test('workerStep：claim 没被处理 → wait', () => {
  const lease = goodLease({ task: 'T-1', state: 'claim' });
  // 没有 ack
  assert.deepEqual(step({ board: { claims: {}, acks: {} }, tipSha: SHA_A, state: ws(lease) }), { action: 'wait', task: 'T-1' });
  // ack 指向旧提交
  assert.deepEqual(
    step({ board: { claims: { 'T-1': claimOf('w1') }, acks: { w1: { sha: SHA_B, verdict: 'accepted' } } }, tipSha: SHA_A, state: ws(lease) }),
    { action: 'wait', task: 'T-1' },
  );
  // board 为空
  assert.deepEqual(step({ board: null, tipSha: SHA_A, state: ws(lease) }), { action: 'wait', task: 'T-1' });
});

test('workerStep：tipSha 为空时永远不算 acked（ack 没有 sha 也一样）', () => {
  const lease = goodLease({ task: 'T-1', state: 'claim' });
  const board = { claims: { 'T-1': claimOf('w1') }, acks: { w1: { verdict: 'accepted' } } };
  for (const tip of [undefined, null, '']) {
    assert.deepEqual(step({ board, tipSha: tip, state: ws(lease) }), { action: 'wait', task: 'T-1' });
  }
  const board2 = { claims: { 'T-1': claimOf('w1') }, acks: { w1: { sha: '', verdict: 'accepted' } } };
  assert.deepEqual(step({ board: board2, tipSha: '', state: ws(lease) }), { action: 'wait', task: 'T-1' });
});

test('workerStep：claim 被接受且认领归本工位 → start', () => {
  const lease = goodLease({ task: 'T-1', state: 'claim' });
  const board = { claims: { 'T-1': claimOf('w1') }, acks: { w1: { sha: SHA_A, task: 'T-1', verdict: 'accepted' } } };
  assert.deepEqual(step({ board, tipSha: SHA_A, state: ws(lease) }), { action: 'start', task: 'T-1' });
});

test('workerStep：claim 已处理但不是 accepted 或认领不归本工位 → clear', () => {
  const lease = goodLease({ task: 'T-1', state: 'claim' });
  const cases = [
    { claims: {}, acks: { w1: { sha: SHA_A, verdict: 'rejected', reason: 'x' } } },
    { claims: { 'T-1': claimOf('w1') }, acks: { w1: { sha: SHA_A, verdict: 'rejected' } } },
    { claims: { 'T-1': claimOf('w1') }, acks: { w1: { sha: SHA_A, verdict: 'expired' } } },
    { claims: {}, acks: { w1: { sha: SHA_A, verdict: 'accepted' } } },
    { claims: { 'T-1': claimOf('w2') }, acks: { w1: { sha: SHA_A, verdict: 'accepted' } } },
    { acks: { w1: { sha: SHA_A, verdict: 'accepted' } } },
  ];
  for (const board of cases) {
    assert.deepEqual(step({ board, tipSha: SHA_A, state: ws(lease) }), { action: 'clear', task: 'T-1' }, JSON.stringify(board));
  }
});

test('workerStep：running 但本地没在跑这个任务 → abandon（先于 renew）', () => {
  const lease = goodLease({ task: 'T-1', state: 'running' });
  const board = { claims: { 'T-1': claimOf('w1') }, acks: {} };
  assert.deepEqual(step({ board, tipSha: SHA_A, state: ws(lease, { renewedAt: 0 }), localRunning: [] }), { action: 'abandon', task: 'T-1' });
  assert.deepEqual(step({ board, tipSha: SHA_A, state: ws(lease), localRunning: ['T-2'] }), { action: 'abandon', task: 'T-1' });
  // localRunning 缺省为 []
  assert.deepEqual(
    fn('workerStep')({ board, worker: 'w1', tipSha: SHA_A, state: ws(lease), nowMs: 10_000, renewMs: 1_000 }),
    { action: 'abandon', task: 'T-1' },
  );
});

test('workerStep：running 被总控判过期或拒绝 → abandon（先于 renew）', () => {
  const lease = goodLease({ task: 'T-1', state: 'running' });
  for (const verdict of ['expired', 'rejected']) {
    const board = { claims: {}, acks: { w1: { sha: SHA_A, task: 'T-1', verdict } } };
    assert.deepEqual(
      step({ board, tipSha: SHA_A, state: ws(lease, { renewedAt: 0 }), localRunning: ['T-1'], nowMs: 1e9 }),
      { action: 'abandon', task: 'T-1' },
      verdict,
    );
  }
});

test('workerStep：running 的 expired/rejected 指向旧提交时不算，照常 renew / wait', () => {
  const lease = goodLease({ task: 'T-1', state: 'running' });
  const board = { claims: { 'T-1': claimOf('w1') }, acks: { w1: { sha: SHA_B, verdict: 'expired' } } };
  assert.deepEqual(step({ board, tipSha: SHA_A, state: ws(lease, { renewedAt: 0 }), localRunning: ['T-1'] }), { action: 'renew', task: 'T-1' });
  assert.deepEqual(step({ board, tipSha: SHA_A, state: ws(lease, { renewedAt: 9_999 }), localRunning: ['T-1'] }), { action: 'wait', task: 'T-1' });
});

test('workerStep：running 续约边界 —— 到 renewMs（含等于）→ renew，未到 → wait', () => {
  const lease = goodLease({ task: 'T-1', state: 'running' });
  const board = { claims: { 'T-1': claimOf('w1') }, acks: { w1: { sha: SHA_A, verdict: 'accepted' } } };
  const run = (renewedAt) => step({ board, tipSha: SHA_A, state: ws(lease, { renewedAt }), localRunning: ['T-1'], nowMs: 10_000, renewMs: 1_000 });
  assert.deepEqual(run(9_000), { action: 'renew', task: 'T-1' }); // 正好 renewMs
  assert.deepEqual(run(8_000), { action: 'renew', task: 'T-1' });
  assert.deepEqual(run(9_001), { action: 'wait', task: 'T-1' });
  assert.deepEqual(run(10_000), { action: 'wait', task: 'T-1' });
});

test('workerStep：running 缺 renewedAt 视为 0', () => {
  const lease = goodLease({ task: 'T-1', state: 'running' });
  const board = { claims: { 'T-1': claimOf('w1') }, acks: {} };
  const state = { worker: 'w1', lease };
  assert.deepEqual(step({ board, tipSha: SHA_A, state, localRunning: ['T-1'], nowMs: 1_000, renewMs: 1_000 }), { action: 'renew', task: 'T-1' });
  assert.deepEqual(step({ board, tipSha: SHA_A, state, localRunning: ['T-1'], nowMs: 999, renewMs: 1_000 }), { action: 'wait', task: 'T-1' });
});

test('workerStep：done/failed/quota —— 已处理 → clear，未处理 → wait', () => {
  for (const s of ['done', 'failed', 'quota']) {
    const lease = goodLease({ task: 'T-1', state: s, headSha: s === 'done' ? SHA_C : undefined });
    for (const verdict of ['settled', 'rejected', 'accepted', 'expired']) {
      const board = { claims: {}, acks: { w1: { sha: SHA_A, verdict } } };
      assert.deepEqual(step({ board, tipSha: SHA_A, state: ws(lease) }), { action: 'clear', task: 'T-1' }, `${s}/${verdict}`);
    }
    assert.deepEqual(step({ board: { claims: {}, acks: { w1: { sha: SHA_B, verdict: 'settled' } } }, tipSha: SHA_A, state: ws(lease) }), { action: 'wait', task: 'T-1' }, s);
    assert.deepEqual(step({ board: null, tipSha: SHA_A, state: ws(lease) }), { action: 'wait', task: 'T-1' }, s);
    // 别的工位的 ack 不算
    assert.deepEqual(step({ board: { acks: { w2: { sha: SHA_A, verdict: 'settled' } } }, tipSha: SHA_A, state: ws(lease) }), { action: 'wait', task: 'T-1' }, s);
  }
});

// ---------------------------------------------------------------------------
// integratorRole
// ---------------------------------------------------------------------------

const role = (args) => fn('integratorRole')(args);
const integ = (id) => ({ integrator: { id, host: 'h', epoch: 3, since: 1 } });

test('integratorRole：看板没有 integrator → takeover', () => {
  assert.equal(role({ board: null, me: 'm1' }), 'takeover');
  assert.equal(role({ board: undefined, me: 'm1' }), 'takeover');
  assert.equal(role({ board: {}, me: 'm1' }), 'takeover');
  assert.equal(role({ board: { integrator: null }, me: 'm1' }), 'takeover');
});

test('integratorRole：integrator.id 等于自己 → active（不管等了多久）', () => {
  assert.equal(role({ board: integ('m1'), me: 'm1' }), 'active');
  assert.equal(role({ board: integ('m1'), me: 'm1', unackedForMs: 1e12 }), 'active');
});

test('integratorRole：别人做主时，等结论超过阈值（含等于）→ takeover，否则 standby', () => {
  const b = integ('cloud');
  assert.equal(role({ board: b, me: 'mac' }), 'standby');
  assert.equal(role({ board: b, me: 'mac', unackedForMs: null }), 'standby');
  assert.equal(role({ board: b, me: 'mac', unackedForMs: 0 }), 'standby');
  assert.equal(role({ board: b, me: 'mac', unackedForMs: 1_799_999 }), 'standby');
  assert.equal(role({ board: b, me: 'mac', unackedForMs: 1_800_000 }), 'takeover');
  assert.equal(role({ board: b, me: 'mac', unackedForMs: 5_000_000 }), 'takeover');
});

test('integratorRole：自定义 takeoverAfterMs', () => {
  const b = integ('cloud');
  assert.equal(role({ board: b, me: 'mac', unackedForMs: 999, takeoverAfterMs: 1000 }), 'standby');
  assert.equal(role({ board: b, me: 'mac', unackedForMs: 1000, takeoverAfterMs: 1000 }), 'takeover');
  assert.equal(role({ board: b, me: 'mac', unackedForMs: 1_800_000, takeoverAfterMs: 3_600_000 }), 'standby');
});

test('integratorRole：unackedForMs 不是数字 → standby', () => {
  const b = integ('cloud');
  for (const u of ['99999999', undefined, {}, [], true]) {
    assert.equal(role({ board: b, me: 'mac', unackedForMs: u }), 'standby', JSON.stringify(u));
  }
});

// ---------------------------------------------------------------------------
// boardChanged
// ---------------------------------------------------------------------------

const changed = (a, b) => fn('boardChanged')(a, b);
const sampleBoard = () => ({
  version: 2,
  generatedAt: '2026-11-29T10:00:00Z',
  targetSha: SHA_A,
  integrator: { id: 'mac', host: 'mac.local', epoch: 1, since: 100 },
  ready: ['T-1', 'T-2'],
  claims: { 'T-1': { worker: 'w1', branch: 'worker/w1', role: 'test', family: 'claude', tier: 'strong', at: 5 } },
  acks: { w1: { sha: SHA_B, task: 'T-1', verdict: 'accepted' } },
  workers: { w1: 'worker/w1' },
});

test('boardChanged：prev 为空 → true', () => {
  assert.equal(changed(null, sampleBoard()), true);
  assert.equal(changed(undefined, sampleBoard()), true);
});

test('boardChanged：内容相同 → false', () => {
  assert.equal(changed(sampleBoard(), sampleBoard()), false);
});

test('boardChanged：只有顶层 generatedAt 不同（或一方没有）→ false', () => {
  const a = sampleBoard();
  const b = { ...sampleBoard(), generatedAt: '2026-11-30T00:00:00Z' };
  assert.equal(changed(a, b), false);
  const c = sampleBoard();
  delete c.generatedAt;
  assert.equal(changed(a, c), false);
  assert.equal(changed(c, a), false);
});

test('boardChanged：嵌套的 generatedAt 不忽略', () => {
  const a = sampleBoard();
  const b = sampleBoard();
  a.integrator.generatedAt = 1;
  b.integrator.generatedAt = 2;
  assert.equal(changed(a, b), true);
});

test('boardChanged：任意深度的键序不影响结果', () => {
  const a = sampleBoard();
  const b = {
    workers: { w1: 'worker/w1' },
    acks: { w1: { verdict: 'accepted', task: 'T-1', sha: SHA_B } },
    claims: { 'T-1': { at: 5, tier: 'strong', family: 'claude', role: 'test', branch: 'worker/w1', worker: 'w1' } },
    ready: ['T-1', 'T-2'],
    integrator: { since: 100, epoch: 1, host: 'mac.local', id: 'mac' },
    targetSha: SHA_A,
    generatedAt: 'whatever',
    version: 2,
  };
  assert.equal(changed(a, b), false);
  // 数组里的对象，键序也无关
  assert.equal(changed({ list: [{ a: 1, b: 2 }] }, { list: [{ b: 2, a: 1 }] }), false);
});

test('boardChanged：数组顺序不同 → true', () => {
  const a = sampleBoard();
  const b = sampleBoard();
  b.ready = ['T-2', 'T-1'];
  assert.equal(changed(a, b), true);
});

test('boardChanged：任何值、键的增删变化 → true', () => {
  const base = sampleBoard();
  const mut = [
    (b) => { b.integrator.epoch = 2; },
    (b) => { b.acks.w1.verdict = 'settled'; },
    (b) => { delete b.claims['T-1']; },
    (b) => { b.workers.w2 = 'worker/w2'; },
    (b) => { b.ready.push('T-3'); },
    (b) => { b.targetSha = SHA_C; },
    (b) => { b.integrator = null; },
    (b) => { b.version = '2'; },
  ];
  for (const m of mut) {
    const b = sampleBoard();
    m(b);
    assert.equal(changed(base, b), true, m.toString());
  }
});

test('boardChanged：不修改传入对象（generatedAt 仍在）', () => {
  const a = sampleBoard();
  const b = { ...sampleBoard(), generatedAt: 'x' };
  const a0 = structuredClone(a);
  const b0 = structuredClone(b);
  changed(a, b);
  assert.deepEqual(a, a0);
  assert.deepEqual(b, b0);
});

// ---------------------------------------------------------------------------
// 规格歧义（不测死，交由所有者澄清）：
// 1. formatSessionState“摘要里的控制字符去掉”：是否包括制表符 \t、DEL(0x7f) 与 C1 控制字符(0x80–0x9f)没说；
//    本文件只测 \n \r \0 ESC。先去控制字符再截断还是先截断，没说；截断按 UTF-16 码元还是码点也没说——只用 ASCII 测。
//    摘要里 worker、lease.task 不是字符串（如数字、缺失）时如何拼，没说，不测。
// 2. sessionAction 第 1 步 `acks[worker]?.sha === tipSha`：tipSha 与 ack.sha 都是 undefined 时字面上会得 skip，
//    与 workerStep 里 `!!tipSha` 的防护不一致；不测。
// 3. sessionAction 的 lease.state 不属于五个枚举值时（调用方本应先过 sessionStateProblems）返回什么，没说，不测。
// 4. workerStep 的 localRunning 元素形状：本文件按“任务编号字符串数组”写（['T-1']）；若规格意指对象数组
//    （如 [{ task }]），running 分支的用例需按规格澄清后调整。
// 5. workerStep 的 lease.state 不属于五个枚举值时返回什么，没说，不测。
// 6. sessionStateProblems：allow 是数组时算不算“对象”没说；branch 缺失或不是字符串时报几条没说；
//    两条 bindings 问题同时成立时报一条还是两条没说（只测非空）。工位名问题、分支问题的条数都没写“各报一个”，只测非空。
//    target 缺省（undefined）时的分支判断，不测。
// 7. sessionBranches：同一分支名重复出现、行内多余空白或 \r\n 行尾、lsRemoteOut 不是字符串时如何处理，没说，不测。
//    “按分支名升序”按码元比较还是 localeCompare 没说，用例只用大小写一致、等长的名字。
// 8. boardChanged：next 为空（prev 非空）时的结果，没说，不测。
// 9. parseSessionState：前缀之后、JSON 之前的空白（`Conductor-State:   {...}`）字面上交给 JSON.parse 处理，未单测。
// ---------------------------------------------------------------------------
