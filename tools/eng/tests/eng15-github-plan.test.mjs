// tools/eng/tests/eng15-github-plan.test.mjs
//
// ENG-15 GitHub 原生协作 · 纯函数接口：独立验收测试（J2-03：测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/AGENTS-ON-GITHUB.md 第 3 节（3.1–3.8）。
// 依赖的现有模块只用来确认规格引用的行为：conductor/defaults.mjs、conductor/routing.mjs、conductor/safety.mjs。
// 规格有歧义的地方不写断言（见测试作者的汇报）。

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from '../conductor/defaults.mjs';
import {
  formatIssueMarker,
  parseIssueMarker,
  formatPrMarker,
  parsePrMarker,
  taskIssue,
  planSync,
  planDispatch,
  policyProblems,
  writebackSteps,
  wantedFromReady,
  pendingReviews,
} from '../github/plan.mjs';

const clone = (o) => structuredClone(o);
const cfg = () => clone(DEFAULT_CONFIG);

// ---------------------------------------------------------------- 公共构造

const IM = { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build', avoid: ['w1'] };
const PM = { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build', worker: 'codex', issue: 12 };

const rawIssue = (json) => `<!-- agents-task ${typeof json === 'string' ? json : JSON.stringify(json)} -->`;
const rawPr = (json) => `<!-- agents-pr ${typeof json === 'string' ? json : JSON.stringify(json)} -->`;
const wrap = (line) => `说明第一行\n${line}\n其余正文`;

function issueOf(number, marker, { state = 'open', labels, extraLabels = [], body } = {}) {
  const m = { avoid: [], ...marker };
  return {
    number,
    state,
    title: `[${m.task}] t`,
    body: body ?? `${formatIssueMarker(m)}\n正文`,
    labels: labels ?? ['agents', `role:${m.role}`, `family:${m.family}`, `tier:${m.tier}`, 'prio:P2', ...extraLabels],
  };
}

const want = (id, role, family, tier, { priority, avoid = [], title = `任务 ${id}`, accept = `验收 ${id}` } = {}) => ({
  task: { id, title, ...(priority ? { priority } : {}), accept },
  role,
  family,
  tier,
  avoid,
});

const laneName = (l) => (typeof l === 'string' && l.startsWith('lane:') ? l.slice(5) : l);
const byNum = (a, b) => a.number - b.number || String(a.lane).localeCompare(String(b.lane));
const norm = (list) => list.map((x) => ({ number: x.number, lane: laneName(x.lane) })).sort(byNum);

// ================================================================ 3.1 标记

test('3.1 formatIssueMarker：一行、前缀后缀正确、JSON 只含五个字段', () => {
  const s = formatIssueMarker({ ...IM, extra: 'x', worker: 'nope' });
  assert.equal(typeof s, 'string');
  assert.ok(!s.includes('\n'));
  assert.ok(s.startsWith('<!-- agents-task '));
  assert.ok(s.endsWith(' -->'));
  const json = JSON.parse(s.slice('<!-- agents-task '.length, -' -->'.length));
  assert.deepEqual(json, IM);
});

test('3.1 formatIssueMarker：avoid 缺省为 []', () => {
  const { avoid, ...rest } = IM;
  const s = formatIssueMarker(rest);
  const json = JSON.parse(s.slice('<!-- agents-task '.length, -' -->'.length));
  assert.deepEqual(json, { ...rest, avoid: [] });
});

test('3.1 Issue 标记 format→parse 往返（含正文其他行）', () => {
  assert.deepEqual(parseIssueMarker(formatIssueMarker(IM)), IM);
  assert.deepEqual(parseIssueMarker(wrap(formatIssueMarker(IM))), IM);
  const { avoid, ...rest } = IM;
  assert.deepEqual(parseIssueMarker(formatIssueMarker(rest)), { ...rest, avoid: [] });
});

test('3.1 parseIssueMarker：每种家族、角色、档位都能读回', () => {
  for (const family of ['claude', 'codex', 'gemini', 'deepseek'])
    for (const role of ['test', 'implement', 'review'])
      for (const tier of ['strong', 'build', 'light']) {
        const m = { task: 'A.b_c-9', role, family, tier, avoid: [] };
        assert.deepEqual(parseIssueMarker(rawIssue(m)), m);
      }
});

test('3.1 parseIssueMarker：多余字段忽略', () => {
  assert.deepEqual(parseIssueMarker(rawIssue({ ...IM, foo: 1, worker: 'x' })), IM);
});

test('3.1 parseIssueMarker：body 不是字符串 → null', () => {
  for (const b of [undefined, null, 1, {}, [formatIssueMarker(IM)], Buffer.from(formatIssueMarker(IM))]) {
    assert.equal(parseIssueMarker(b), null);
  }
});

test('3.1 parseIssueMarker：长度超过 65536 → null，恰好 65536 可读', () => {
  const line = formatIssueMarker(IM);
  const ok = line + '\n' + 'x'.repeat(65536 - line.length - 1);
  assert.equal(ok.length, 65536);
  assert.deepEqual(parseIssueMarker(ok), IM);
  assert.equal(parseIssueMarker(ok + 'x'), null);
});

test('3.1 parseIssueMarker：零个或两个标记 → null', () => {
  assert.equal(parseIssueMarker(''), null);
  assert.equal(parseIssueMarker('普通正文，没有标记'), null);
  assert.equal(parseIssueMarker(rawPr(PM)), null);
  const one = formatIssueMarker(IM);
  assert.equal(parseIssueMarker(`${one}\n${one}`), null);
  assert.equal(parseIssueMarker(`${one}\n${formatIssueMarker({ ...IM, task: 'M-B2' })}`), null);
});

test('3.1 parseIssueMarker：坏 JSON、数组、null、非对象 → null', () => {
  for (const j of ['{bad', '{"task":"M-B1"', '["M-B1","implement"]', '[]', 'null', '"M-B1"', '42', 'true']) {
    assert.equal(parseIssueMarker(rawIssue(j)), null, j);
  }
});

test('3.1 parseIssueMarker：字段格式不合 → null', () => {
  const bad = [
    { task: '' },
    { task: '-M-B1' },
    { task: 'M B1' },
    { task: 'M/B1' },
    { task: 'A' + 'b'.repeat(64) },
    { task: 12 },
    { role: 'author' },
    { role: 'Test' },
    { family: 'openai' },
    { family: 'Claude' },
    { tier: 'max' },
    { tier: 'Strong' },
  ];
  for (const b of bad) assert.equal(parseIssueMarker(rawIssue({ ...IM, ...b })), null, JSON.stringify(b));
  for (const k of ['task', 'role', 'family', 'tier']) {
    const m = { ...IM };
    delete m[k];
    assert.equal(parseIssueMarker(rawIssue(m)), null, `缺 ${k}`);
  }
  // 边界：64 个字符的任务编号合法
  const id64 = 'A' + 'b'.repeat(63);
  assert.deepEqual(parseIssueMarker(rawIssue({ ...IM, task: id64 })), { ...IM, task: id64 });
});

test('3.1 parseIssueMarker：avoid 不是工位名数组 → null', () => {
  for (const avoid of ['w1', { w1: true }, [1], ['W1'], ['-w1'], [''], ['w_1'], ['a'.repeat(40)], ['ok', null]]) {
    assert.equal(parseIssueMarker(rawIssue({ ...IM, avoid })), null, JSON.stringify(avoid));
  }
  // 边界：39 个字符的工位名合法
  const w39 = 'a'.repeat(39);
  assert.deepEqual(parseIssueMarker(rawIssue({ ...IM, avoid: [w39, 'shaoyi-max-1'] })), { ...IM, avoid: [w39, 'shaoyi-max-1'] });
});

test('3.1 formatPrMarker：一行、前缀 agents-pr、只含六个字段', () => {
  const s = formatPrMarker({ ...PM, avoid: ['x'], extra: 1 });
  assert.ok(!s.includes('\n'));
  assert.ok(s.startsWith('<!-- agents-pr '));
  assert.ok(s.endsWith(' -->'));
  assert.deepEqual(JSON.parse(s.slice('<!-- agents-pr '.length, -' -->'.length)), PM);
});

test('3.1 PR 标记 format→parse 往返，多余字段忽略', () => {
  assert.deepEqual(parsePrMarker(formatPrMarker(PM)), PM);
  assert.deepEqual(parsePrMarker(wrap(formatPrMarker(PM))), PM);
  assert.deepEqual(parsePrMarker(rawPr({ ...PM, avoid: ['w1'], foo: 'bar' })), PM);
});

test('3.1 parsePrMarker：返回 null 的各种情况', () => {
  for (const b of [undefined, null, 5, {}]) assert.equal(parsePrMarker(b), null);
  const line = formatPrMarker(PM);
  const big = line + '\n' + 'x'.repeat(65536 - line.length - 1);
  assert.deepEqual(parsePrMarker(big), PM);
  assert.equal(parsePrMarker(big + 'y'), null);
  assert.equal(parsePrMarker('没有标记'), null);
  assert.equal(parsePrMarker(formatIssueMarker(IM)), null);
  assert.equal(parsePrMarker(`${line}\n${line}`), null);
  for (const j of ['{bad', '[1,2]', 'null', '"x"']) assert.equal(parsePrMarker(rawPr(j)), null, j);
  const badFields = [
    { task: 'M B1' },
    { role: 'x' },
    { family: 'gpt' },
    { tier: 'heavy' },
    { worker: 'Codex' },
    { worker: '' },
    { worker: 'a'.repeat(40) },
    { worker: 3 },
    { issue: 0 },
    { issue: -1 },
    { issue: 1.5 },
    { issue: '12' },
    { issue: null },
  ];
  for (const b of badFields) assert.equal(parsePrMarker(rawPr({ ...PM, ...b })), null, JSON.stringify(b));
  for (const k of ['task', 'role', 'family', 'tier', 'worker', 'issue']) {
    const m = { ...PM };
    delete m[k];
    assert.equal(parsePrMarker(rawPr(m)), null, `缺 ${k}`);
  }
});

// ================================================================ 3.2 taskIssue

test('3.2 taskIssue：标题、标签、正文首行标记、验收原文与文档指引', () => {
  const task = { id: 'M-B1', title: '询盘接收', priority: 'P1', accept: '询盘能落库；跨租户读不到' };
  const r = taskIssue({ task, role: 'implement', family: 'codex', tier: 'build', avoid: ['w1'] });
  assert.equal(r.title, '[M-B1] 询盘接收');
  assert.deepEqual(r.labels, ['agents', 'role:implement', 'family:codex', 'tier:build', 'prio:P1']);
  const first = r.body.split('\n')[0];
  assert.equal(first, formatIssueMarker({ task: 'M-B1', role: 'implement', family: 'codex', tier: 'build', avoid: ['w1'] }));
  assert.deepEqual(parseIssueMarker(r.body), { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build', avoid: ['w1'] });
  assert.ok(r.body.includes('询盘能落库；跨租户读不到'));
  assert.ok(r.body.includes('AGENTS-ON-GITHUB.md'));
});

test('3.2 taskIssue：缺 priority 用 P2；缺 avoid 读回 []', () => {
  const r = taskIssue({ task: { id: 'X-1', title: 't', accept: 'a' }, role: 'test', family: 'gemini', tier: 'strong' });
  assert.deepEqual(r.labels, ['agents', 'role:test', 'family:gemini', 'tier:strong', 'prio:P2']);
  assert.deepEqual(parseIssueMarker(r.body), { task: 'X-1', role: 'test', family: 'gemini', tier: 'strong', avoid: [] });
});

test('3.2 taskIssue：标题超过 256 个字符截断为 256，不超过不截', () => {
  const long = taskIssue({ task: { id: 'X-1', title: '长'.repeat(300), accept: '' }, role: 'test', family: 'claude', tier: 'strong' });
  assert.equal(long.title.length, 256);
  assert.ok(long.title.startsWith('[X-1] 长'));
  const exact = '[X-1] ' + 'a'.repeat(250);
  const r = taskIssue({ task: { id: 'X-1', title: 'a'.repeat(250), accept: '' }, role: 'test', family: 'claude', tier: 'strong' });
  assert.equal(r.title, exact);
});

// ================================================================ 3.3 planSync

test('3.3 planSync：没有 Issue 时为每个 wanted 创建 taskIssue 结果', () => {
  const w = [want('M-B1', 'implement', 'codex', 'build', { priority: 'P1', avoid: ['w1'] })];
  const r = planSync({ wanted: w, issues: [] });
  assert.deepEqual(r.create, [taskIssue(w[0])]);
  assert.deepEqual(r.close, []);
  assert.deepEqual(r.relabel, []);
  assert.deepEqual(r.invalid, []);
});

test('3.3 planSync：已有开着的同键 Issue 不再创建，也不动', () => {
  const w = [want('M-B1', 'implement', 'codex', 'build')];
  const r = planSync({ wanted: w, issues: [issueOf(5, { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build' })] });
  assert.deepEqual(r, { create: [], close: [], relabel: [], invalid: [] });
});

test('3.3 planSync：键含角色——同任务不同角色算不同键', () => {
  const w = [want('M-B1', 'implement', 'codex', 'build')];
  const r = planSync({ wanted: w, issues: [issueOf(5, { task: 'M-B1', role: 'test', family: 'gemini', tier: 'strong' })] });
  assert.deepEqual(r.create, [taskIssue(w[0])]);
  assert.deepEqual(r.close, [{ number: 5, reason: 'not-ready' }]);
});

test('3.3 planSync：只有关着的同键 Issue 时照样创建', () => {
  const w = [want('M-B1', 'implement', 'codex', 'build')];
  const r = planSync({ wanted: w, issues: [issueOf(5, { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build' }, { state: 'closed' })] });
  assert.deepEqual(r.create, [taskIssue(w[0])]);
  assert.deepEqual(r.close, []);
});

test('3.3 planSync：invalid——带 agents、开着、标记读不出来，升序，不关不改', () => {
  const issues = [
    { number: 9, state: 'open', title: 'x', body: '没有标记', labels: ['agents'] },
    { number: 3, state: 'open', title: 'x', body: rawIssue('{bad'), labels: ['agents', 'lane:codex'] },
    { number: 4, state: 'closed', title: 'x', body: '没有标记', labels: ['agents'] },
    { number: 6, state: 'open', title: 'x', body: '没有标记', labels: ['bug'] },
  ];
  const r = planSync({ wanted: [], issues });
  assert.deepEqual(r.invalid, [3, 9]);
  assert.deepEqual(r.close, []);
  assert.deepEqual(r.relabel, []);
  assert.deepEqual(r.create, []);
});

test('3.3 planSync：不带 agents 标签的 Issue 一律忽略', () => {
  const m = { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build' };
  const plain = issueOf(5, m, { labels: ['role:implement', 'family:codex', 'tier:build'] });
  const other = issueOf(6, { task: 'Z-9', role: 'test', family: 'claude', tier: 'strong' }, { labels: [] });
  const w = [want('M-B1', 'implement', 'codex', 'build')];
  const r = planSync({ wanted: w, issues: [plain, other] });
  assert.deepEqual(r.create, [taskIssue(w[0])]);
  assert.deepEqual(r.close, []);
  assert.deepEqual(r.invalid, []);
});

test('3.3 planSync：duplicate——留编号最小的，其余关', () => {
  const m = { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build' };
  const w = [want('M-B1', 'implement', 'codex', 'build')];
  const r = planSync({ wanted: w, issues: [issueOf(20, m), issueOf(7, m), issueOf(11, m)] });
  assert.deepEqual(r.close, [{ number: 11, reason: 'duplicate' }, { number: 20, reason: 'duplicate' }]);
  assert.deepEqual(r.create, []);
  assert.deepEqual(r.relabel, []);
});

test('3.3 planSync：关着的同键 Issue 不算重复', () => {
  const m = { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build' };
  const w = [want('M-B1', 'implement', 'codex', 'build')];
  const r = planSync({ wanted: w, issues: [issueOf(3, m, { state: 'closed' }), issueOf(8, m)] });
  assert.deepEqual(r.close, []);
  assert.deepEqual(r.create, []);
});

test('3.3 planSync：not-ready——不在 wanted 的开着 Issue 关掉，有 lane 的也关', () => {
  const issues = [
    issueOf(4, { task: 'A-1', role: 'test', family: 'claude', tier: 'strong' }),
    issueOf(2, { task: 'A-2', role: 'implement', family: 'codex', tier: 'build' }, { extraLabels: ['lane:codex'] }),
    issueOf(1, { task: 'A-3', role: 'test', family: 'claude', tier: 'strong' }, { state: 'closed' }),
  ];
  const r = planSync({ wanted: [], issues });
  assert.deepEqual(r.close, [{ number: 2, reason: 'not-ready' }, { number: 4, reason: 'not-ready' }]);
});

test('3.3 planSync：relabel——无 lane、家族变了：只加减家族标签', () => {
  const r = planSync({
    wanted: [want('M-B1', 'implement', 'claude', 'build')],
    issues: [issueOf(5, { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build' })],
  });
  assert.deepEqual(r.relabel, [{ number: 5, add: ['family:claude'], remove: ['family:codex'] }]);
  assert.deepEqual(r.create, []);
  assert.deepEqual(r.close, []);
});

test('3.3 planSync：relabel——无 lane、档位变了：只加减档位标签', () => {
  const r = planSync({
    wanted: [want('M-B1', 'implement', 'codex', 'strong')],
    issues: [issueOf(5, { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build' })],
  });
  assert.deepEqual(r.relabel, [{ number: 5, add: ['tier:strong'], remove: ['tier:build'] }]);
});

test('3.3 planSync：relabel——家族与档位都变', () => {
  const r = planSync({
    wanted: [want('M-B1', 'implement', 'claude', 'strong')],
    issues: [issueOf(5, { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build' })],
  });
  assert.equal(r.relabel.length, 1);
  assert.equal(r.relabel[0].number, 5);
  assert.deepEqual(r.relabel[0].add, ['family:claude', 'tier:strong']);
  assert.deepEqual([...r.relabel[0].remove].sort(), ['family:codex', 'tier:build']);
});

test('3.3 planSync：有 lane 的不 relabel；没变化的不 relabel', () => {
  const r = planSync({
    wanted: [want('M-B1', 'implement', 'claude', 'strong'), want('M-B2', 'test', 'gemini', 'strong')],
    issues: [
      issueOf(5, { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build' }, { extraLabels: ['lane:codex'] }),
      issueOf(6, { task: 'M-B2', role: 'test', family: 'gemini', tier: 'strong' }),
    ],
  });
  assert.deepEqual(r, { create: [], close: [], relabel: [], invalid: [] });
});

test('3.3 planSync：create 按优先级（缺省 P2）再按任务编号排序', () => {
  const w = [
    want('C-1', 'test', 'claude', 'strong', { priority: 'P3' }),
    want('B-1', 'test', 'claude', 'strong'),
    want('A-1', 'test', 'claude', 'strong', { priority: 'P2' }),
    want('Z-1', 'test', 'claude', 'strong', { priority: 'P0' }),
    want('D-1', 'test', 'claude', 'strong', { priority: 'P1' }),
  ];
  const r = planSync({ wanted: w, issues: [] });
  assert.deepEqual(r.create.map((c) => c.title.slice(1, c.title.indexOf(']'))), ['Z-1', 'D-1', 'A-1', 'B-1', 'C-1']);
});

test('3.3 planSync：maxCreate 截断（排序后取前几项），缺省 20', () => {
  const w = [
    want('C-1', 'test', 'claude', 'strong', { priority: 'P3' }),
    want('B-1', 'test', 'claude', 'strong', { priority: 'P0' }),
    want('A-1', 'test', 'claude', 'strong', { priority: 'P1' }),
  ];
  const r = planSync({ wanted: w, issues: [], maxCreate: 2 });
  assert.deepEqual(r.create, [taskIssue(w[1]), taskIssue(w[2])]);
  assert.deepEqual(planSync({ wanted: w, issues: [], maxCreate: 0 }).create, []);

  const many = Array.from({ length: 25 }, (_, i) => want(`T-${String(i).padStart(2, '0')}`, 'test', 'claude', 'strong'));
  const d = planSync({ wanted: many, issues: [] });
  assert.equal(d.create.length, 20);
  assert.deepEqual(d.create, many.slice(0, 20).map((x) => taskIssue(x)));
});

test('3.3 planSync：综合——同一编号不会出现在两个列表里', () => {
  const issues = [
    issueOf(1, { task: 'A-1', role: 'test', family: 'claude', tier: 'strong' }),
    issueOf(2, { task: 'A-1', role: 'test', family: 'claude', tier: 'strong' }),
    issueOf(3, { task: 'A-2', role: 'test', family: 'claude', tier: 'strong' }),
    issueOf(4, { task: 'A-3', role: 'implement', family: 'codex', tier: 'build' }),
    { number: 5, state: 'open', title: 'x', body: 'bad', labels: ['agents'] },
    issueOf(6, { task: 'A-4', role: 'test', family: 'claude', tier: 'strong' }, { extraLabels: ['lane:w1'] }),
  ];
  const wanted = [
    want('A-1', 'test', 'gemini', 'strong'),
    want('A-3', 'implement', 'claude', 'build'),
    want('A-5', 'test', 'claude', 'strong'),
  ];
  const r = planSync({ wanted, issues });
  assert.deepEqual(r.invalid, [5]);
  assert.deepEqual(r.close, [
    { number: 2, reason: 'duplicate' },
    { number: 3, reason: 'not-ready' },
    { number: 6, reason: 'not-ready' },
  ]);
  const rel = [...r.relabel].sort((a, b) => a.number - b.number);
  assert.deepEqual(rel, [
    { number: 1, add: ['family:gemini'], remove: ['family:claude'] },
    { number: 4, add: ['family:claude'], remove: ['family:codex'] },
  ]);
  assert.deepEqual(r.create, [taskIssue(wanted[2])]);
  const nums = [...r.invalid, ...r.close.map((c) => c.number), ...r.relabel.map((c) => c.number)];
  assert.equal(new Set(nums).size, nums.length);
});

// ================================================================ 3.4 planDispatch

const W = (name, families, extra = {}) => ({ name, kind: 'action', families, ...extra });
const roster = (workers, extra = {}) => ({ version: 1, workers, ...extra });

test('3.4 planDispatch：基本分派，lane 为工位名，stale 空', () => {
  const issues = [issueOf(3, { task: 'A-1', role: 'implement', family: 'codex', tier: 'build' })];
  const r = planDispatch({ issues, roster: roster([W('codex', ['codex']), W('gemini', ['gemini'])]) });
  assert.deepEqual(norm(r.assign), [{ number: 3, lane: 'codex' }]);
  assert.deepEqual(r.stale, []);
});

test('3.4 planDispatch：候选过滤——hold、已有 lane、标记坏的、关着的、不带 agents 都不分', () => {
  const m = { task: 'A-1', role: 'implement', family: 'codex', tier: 'build' };
  const issues = [
    issueOf(1, m, { extraLabels: ['agents:hold'] }),
    issueOf(2, { ...m, task: 'A-2' }, { extraLabels: ['lane:codex'] }),
    { number: 3, state: 'open', title: 'x', body: '坏标记', labels: ['agents', 'family:codex'] },
    issueOf(4, { ...m, task: 'A-4' }, { state: 'closed' }),
    issueOf(5, { ...m, task: 'A-5' }, { labels: ['family:codex'] }),
    issueOf(6, { ...m, task: 'A-6' }),
  ];
  const r = planDispatch({ issues, roster: roster([W('codex', ['codex']), W('codex2', ['codex'])], { maxPerWorker: 5 }) });
  assert.deepEqual(r.assign.map((a) => a.number), [6]);
  // 2 号的 lane:codex 计入 codex 的负载，所以 6 号给 codex2
  assert.deepEqual(norm(r.assign), [{ number: 6, lane: 'codex2' }]);
});

test('3.4 planDispatch：优先级（缺省 P2）再按编号决定谁先拿到唯一名额', () => {
  const mk = (n, prio) => issueOf(n, { task: `A-${n}`, role: 'test', family: 'claude', tier: 'strong' }, {
    labels: ['agents', 'role:test', 'family:claude', 'tier:strong', ...(prio ? [`prio:${prio}`] : [])],
  });
  const ros = roster([W('w1', ['claude'])]);
  assert.deepEqual(norm(planDispatch({ issues: [mk(1, 'P3'), mk(9, 'P0'), mk(4, 'P1')], roster: ros }).assign), [{ number: 9, lane: 'w1' }]);
  assert.deepEqual(norm(planDispatch({ issues: [mk(7, 'P2'), mk(5, 'P2')], roster: ros }).assign), [{ number: 5, lane: 'w1' }]);
  // 没有 prio 标签算 P2：P1 先于它，它先于 P3
  assert.deepEqual(norm(planDispatch({ issues: [mk(1, 'P3'), mk(2, null)], roster: ros }).assign), [{ number: 2, lane: 'w1' }]);
  assert.deepEqual(norm(planDispatch({ issues: [mk(1, null), mk(2, 'P1')], roster: ros }).assign), [{ number: 2, lane: 'w1' }]);
});

test('3.4 planDispatch：家族必须匹配；写了 tiers 的工位须含档位，没写的不限档位', () => {
  const strong = issueOf(1, { task: 'A-1', role: 'implement', family: 'claude', tier: 'strong' });
  const gem = issueOf(2, { task: 'A-2', role: 'test', family: 'gemini', tier: 'strong' });
  const light = roster([W('pro', ['claude'], { tiers: ['build', 'light'] })]);
  assert.deepEqual(planDispatch({ issues: [strong, gem], roster: light }).assign, []);
  const any = roster([W('any', ['claude'])]);
  assert.deepEqual(norm(planDispatch({ issues: [strong, gem], roster: any }).assign), [{ number: 1, lane: 'any' }]);
  const full = roster([W('max', ['claude'], { tiers: ['strong', 'build', 'light'] }), W('pro', ['claude'], { tiers: ['build'] })]);
  assert.deepEqual(norm(planDispatch({ issues: [strong], roster: full }).assign), [{ number: 1, lane: 'max' }]);
});

test('3.4 planDispatch：avoid 里的工位不接', () => {
  const i = issueOf(1, { task: 'A-1', role: 'implement', family: 'claude', tier: 'build', avoid: ['aaa'] });
  const r = planDispatch({ issues: [i], roster: roster([W('aaa', ['claude']), W('bbb', ['claude'])]) });
  assert.deepEqual(norm(r.assign), [{ number: 1, lane: 'bbb' }]);
  const r2 = planDispatch({ issues: [i], roster: roster([W('aaa', ['claude'])]) });
  assert.deepEqual(r2.assign, []);
});

test('3.4 planDispatch：maxPerWorker 缺省 1；已有负载占满就不分', () => {
  const m = (n) => issueOf(n, { task: `A-${n}`, role: 'test', family: 'claude', tier: 'strong' });
  const ros = roster([W('w1', ['claude'])]);
  assert.equal(planDispatch({ issues: [m(1), m(2)], roster: ros }).assign.length, 1);
  assert.equal(planDispatch({ issues: [m(1), m(2), m(3)], roster: { ...ros, maxPerWorker: 2 } }).assign.length, 2);
  const busy = issueOf(9, { task: 'A-9', role: 'test', family: 'claude', tier: 'strong' }, { extraLabels: ['lane:w1'] });
  assert.deepEqual(planDispatch({ issues: [busy, m(1)], roster: ros }).assign, []);
  // 关着的 lane Issue 不算负载
  const closedBusy = issueOf(9, { task: 'A-9', role: 'test', family: 'claude', tier: 'strong' }, { state: 'closed', extraLabels: ['lane:w1'] });
  assert.deepEqual(norm(planDispatch({ issues: [closedBusy, m(1)], roster: ros }).assign), [{ number: 1, lane: 'w1' }]);
});

test('3.4 planDispatch：取负载最小的，负载相同按名字字典序', () => {
  const busy = issueOf(9, { task: 'A-9', role: 'test', family: 'claude', tier: 'strong' }, { extraLabels: ['lane:aaa'] });
  const c = issueOf(1, { task: 'A-1', role: 'test', family: 'claude', tier: 'strong' });
  const ros = roster([W('ccc', ['claude']), W('aaa', ['claude']), W('bbb', ['claude'])], { maxPerWorker: 3 });
  assert.deepEqual(norm(planDispatch({ issues: [busy, c], roster: ros }).assign), [{ number: 1, lane: 'bbb' }]);
  assert.deepEqual(norm(planDispatch({ issues: [c], roster: ros }).assign), [{ number: 1, lane: 'aaa' }]);
});

test('3.4 planDispatch：分出去后负载加一（轮流分配）', () => {
  const m = (n) => issueOf(n, { task: `A-${n}`, role: 'test', family: 'claude', tier: 'strong' });
  const ros = roster([W('b', ['claude']), W('a', ['claude'])], { maxPerWorker: 2 });
  const r = planDispatch({ issues: [m(3), m(1), m(2), m(4), m(5)], roster: ros });
  assert.deepEqual(norm(r.assign), [
    { number: 1, lane: 'a' },
    { number: 2, lane: 'b' },
    { number: 3, lane: 'a' },
    { number: 4, lane: 'b' },
  ]);
});

test('3.4 planDispatch：名单里不合格的工位（名字坏、没有 families）被忽略', () => {
  const c = issueOf(1, { task: 'A-1', role: 'test', family: 'claude', tier: 'strong' });
  const ros = roster([
    W('Bad_Name', ['claude']),
    W('-x', ['claude']),
    { name: 'nofam', kind: 'action' },
    W('a'.repeat(40), ['claude']),
  ]);
  assert.deepEqual(planDispatch({ issues: [c], roster: ros }).assign, []);
  const ros2 = roster([...ros.workers, W('zzz', ['claude'])]);
  assert.deepEqual(norm(planDispatch({ issues: [c], roster: ros2 }).assign), [{ number: 1, lane: 'zzz' }]);
});

test('3.4 planDispatch：stale——名单里没有的 lane，按编号升序；多 lane 每个都判断', () => {
  const m = (n, extra, opts = {}) => issueOf(n, { task: `A-${n}`, role: 'test', family: 'claude', tier: 'strong' }, { extraLabels: extra, ...opts });
  const issues = [
    m(8, ['lane:gone']),
    m(3, ['lane:w1', 'lane:old', 'lane:older']),
    m(5, ['lane:w1']),
    m(6, ['lane:gone'], { state: 'closed' }),
    { ...m(7, []), labels: ['lane:gone'] },
  ];
  const r = planDispatch({ issues, roster: roster([W('w1', ['claude'])], { maxPerWorker: 9 }) });
  assert.deepEqual(norm(r.stale), [
    { number: 3, lane: 'old' },
    { number: 3, lane: 'older' },
    { number: 8, lane: 'gone' },
  ]);
  assert.deepEqual(r.stale.map((s) => s.number), [3, 3, 8]);
  assert.deepEqual(r.assign, []);
});

// ================================================================ 3.5 policyProblems

const ISSUE_M = { task: 'M-B1', role: 'implement', family: 'codex', tier: 'build', avoid: [] };
function pol({ marker = PM, headRef = 'agent/codex/M-B1', issue, issueMarker = ISSUE_M, files, lockedPaths } = {}) {
  return {
    pr: { body: `实现说明\n${formatPrMarker(marker)}\n`, headRef },
    issue:
      issue === undefined
        ? { number: marker.issue, state: 'open', body: `${formatIssueMarker(issueMarker)}\n正文`, labels: ['agents', `role:${issueMarker.role}`, `lane:${marker.worker}`] }
        : issue,
    files: files ?? [{ path: 'packages/core/src/inquiry.ts', status: 'modified' }],
    lockedPaths: lockedPaths ?? ['packages/core/tests/inquiry.test.ts'],
  };
}
const ok = (input) => assert.deepEqual(policyProblems(input), []);
const bad = (input, msg) => {
  const p = policyProblems(input);
  assert.ok(Array.isArray(p) && p.length > 0, msg ?? '应当有问题');
  for (const x of p) assert.equal(typeof x, 'string');
};

test('3.5 policyProblems：合规的实现 PR 返回空数组', () => {
  ok(pol());
  ok(pol({ headRef: 'claude/m-b1' }));
  ok(pol({ files: [
    { path: 'packages/core/src/a.ts', status: 'added' },
    { path: 'packages/core/src/b.ts', status: 'removed' },
    { path: 'packages/core/src/c.ts', status: 'renamed', previous: 'packages/core/src/old-c.ts' },
    { path: 'docs/claude/notes.md', status: 'modified' },
  ] }));
});

test('3.5 规则 1：没有 PR 标记只返回一条问题，其余不查', () => {
  for (const body of ['没有标记', rawPr('{bad'), `${formatPrMarker(PM)}\n${formatPrMarker(PM)}`, null]) {
    const input = pol({ headRef: 'feature/x', issue: null, files: [{ path: '.github/x.yml', status: 'modified' }] });
    input.pr.body = body;
    const p = policyProblems(input);
    assert.equal(p.length, 1, String(body));
    assert.equal(typeof p[0], 'string');
  }
  const empty = pol({ files: [] });
  empty.pr.body = '';
  assert.equal(policyProblems(empty).length, 1);
});

test('3.5 规则 2：headRef 须以 claude/ 或 agent/ 开头', () => {
  for (const h of ['feature/x', 'main', 'claude', 'agent', 'claudex/a', 'agents/x', 'x/claude/y', '']) bad(pol({ headRef: h }), h);
});

test('3.5 规则 3：Issue 不匹配的各种情况', () => {
  bad(pol({ issue: null }), 'issue 为 null');
  const base = pol().issue;
  bad(pol({ issue: { ...base, state: 'closed' } }), '关着');
  bad(pol({ issue: { ...base, number: 13 } }), '编号不同');
  bad(pol({ issue: { ...base, body: '没有标记' } }), 'Issue 标记读不出');
  bad(pol({ issueMarker: { ...ISSUE_M, task: 'M-B2' } }), '任务不同');
  bad(pol({ issueMarker: { ...ISSUE_M, role: 'test' } }), '角色不同');
  bad(pol({ issueMarker: { ...ISSUE_M, family: 'claude' } }), '家族不同');
  bad(pol({ issue: { ...base, labels: ['agents'] } }), '缺 lane');
  bad(pol({ issue: { ...base, labels: ['agents', 'lane:gemini'] } }), 'lane 是别人');
  // 档位不在第 3 条的比较字段里
  ok(pol({ issueMarker: { ...ISSUE_M, tier: 'strong' } }));
});

test('3.5 规则 4：每个禁区路径都不能碰（所有角色、任何状态）', () => {
  const forbidden = [
    '.github/workflows/agents-dispatch.yml',
    '.github/agents/workers.json',
    '.claude/settings.json',
    'CLAUDE.md',
    'AGENTS.md',
    'GEMINI.md',
    'claude/方案/外贸AI建站平台-开发方案-V4.4.md',
    'gpt/notes.md',
    'gemini/notes.md',
    'Claude outputs/a.md',
    'tools/accept/drill-stack.mjs',
    'tools/eng/github/plan.mjs',
    'tools/eng/collab.mjs',
    '.eng/state.json',
    '.eng/events.jsonl',
    '.eng/conductor-history.json',
    '.eng/evidence/TR-1.json',
  ];
  for (const path of forbidden) {
    for (const status of ['added', 'modified', 'removed']) {
      bad(pol({ files: [{ path, status }] }), `implement ${status} ${path}`);
    }
    bad(pol({ files: [{ path, status: 'renamed', previous: 'packages/core/src/x.ts' }] }), `renamed 到 ${path}`);
    bad(pol({ files: [{ path: 'packages/core/src/x.ts', status: 'renamed', previous: path }] }), `renamed 旧路径 ${path}`);
  }
});

test('3.5 规则 4：禁区对 test 与 review 角色同样生效', () => {
  const tm = { ...PM, role: 'test', family: 'gemini', tier: 'strong', worker: 'gemini' };
  const tim = { ...ISSUE_M, role: 'test', family: 'gemini', tier: 'strong' };
  const lock = { path: '.eng/test-locks/locks-m-b1.json', status: 'added' };
  for (const path of ['.github/x/tests/a.test.yml', 'tools/eng/github/tests/x.test.mjs', '.eng/state.json', '.claude/tests/x.test.js']) {
    bad(pol({ marker: tm, issueMarker: tim, headRef: 'agent/g', files: [lock, { path, status: 'added' }] }), `test ${path}`);
  }
  const rm = { ...PM, task: 'XR-M-B1', role: 'review', family: 'gemini', tier: 'strong', worker: 'gemini' };
  const rim = { ...ISSUE_M, task: 'XR-M-B1', role: 'review', family: 'gemini', tier: 'strong' };
  const review = { path: 'docs/engineering/reviews/M-B1-cross-review.md', status: 'added' };
  bad(pol({ marker: rm, issueMarker: rim, files: [review, { path: 'CLAUDE.md', status: 'modified' }] }), 'review 改 CLAUDE.md');
});

const TM = { ...PM, role: 'test', family: 'gemini', tier: 'strong', worker: 'gemini' };
const TIM = { ...ISSUE_M, role: 'test', family: 'gemini', tier: 'strong' };
const tpol = (files, extra = {}) => pol({ marker: TM, issueMarker: TIM, files, ...extra });
const LOCK_ADD = { path: '.eng/test-locks/locks-m-b1-tests.json', status: 'added' };

test('3.5 规则 5：test 角色——新增锁定清单加测试文件通过', () => {
  ok(tpol([LOCK_ADD, { path: 'packages/core/tests/inquiry.test.ts', status: 'added' }]));
  ok(tpol([LOCK_ADD]));
  ok(tpol([LOCK_ADD, { path: '.eng/test-locks/locks-m-b1-more.json', status: 'added' }]));
});

test('3.5 规则 5：test 角色——测试路径的各种形态都放行', () => {
  for (const path of [
    'packages/core/test/helper.mjs',
    'packages/core/tests/a.ts',
    'apps/admin/src/__tests__/page.tsx',
    'packages/db/fixtures/seed.sql',
    'packages/core/src/a.test.ts',
    'apps/web/src/b.spec.js',
    'a.test.mjs',
    'tools/eng/tests/eng99.test.mjs',
  ]) {
    for (const status of ['added', 'modified']) ok(tpol([LOCK_ADD, { path, status }]), `${status} ${path}`);
  }
});

test('3.5 规则 5：test 角色——没有新增锁定清单违规', () => {
  bad(tpol([{ path: 'packages/core/tests/a.test.ts', status: 'added' }]), '没有锁定清单');
});

test('3.5 规则 5：test 角色——修改、删除、改名已有锁定清单违规（即使另有新增）', () => {
  for (const status of ['modified', 'removed']) {
    bad(tpol([{ path: '.eng/test-locks/locks-old.json', status }]), status);
    bad(tpol([LOCK_ADD, { path: '.eng/test-locks/locks-old.json', status }]), `${status} + 新增`);
  }
  bad(tpol([LOCK_ADD, { path: '.eng/test-locks/locks-new.json', status: 'renamed', previous: '.eng/test-locks/locks-old.json' }]), 'renamed');
});

test('3.5 规则 5：test 角色——.eng 下非锁定清单文件、非测试路径违规', () => {
  bad(tpol([LOCK_ADD, { path: '.eng/state.json', status: 'modified' }]), '.eng/state.json');
  bad(tpol([LOCK_ADD, { path: '.eng/locks/x.json', status: 'added' }]), '.eng/locks');
  bad(tpol([LOCK_ADD, { path: '.eng/test-locks.json', status: 'added' }]), '.eng/test-locks.json 不在目录下');
  for (const path of ['packages/core/src/inquiry.ts', 'src/testing/a.ts', 'src/attest.mjs', 'README.md']) {
    bad(tpol([LOCK_ADD, { path, status: 'added' }]), path);
  }
  bad(tpol([LOCK_ADD, { path: 'packages/core/tests/a.test.ts', status: 'added' }, { path: 'packages/core/src/a.ts', status: 'modified' }]), '混入业务代码');
});

test('3.5 规则 6：implement 改、删、改名锁定测试违规', () => {
  const locked = 'packages/core/tests/inquiry.test.ts';
  bad(pol({ files: [{ path: locked, status: 'modified' }] }), 'modified');
  bad(pol({ files: [{ path: locked, status: 'removed' }] }), 'removed');
  bad(pol({ files: [{ path: 'packages/core/tests/moved.test.ts', status: 'renamed', previous: locked }] }), 'renamed');
  bad(pol({ files: [{ path: 'packages/core/src/a.ts', status: 'modified' }, { path: locked, status: 'modified' }] }), '混在正常改动里');
});

test('3.5 规则 6：implement 在 .eng/test-locks/ 下新增文件违规', () => {
  bad(pol({ files: [{ path: 'packages/core/src/a.ts', status: 'modified' }, LOCK_ADD] }), '新增锁定清单');
});

test('3.5 规则 6：implement 改业务代码与未锁定的测试通过', () => {
  ok(pol({ files: [
    { path: 'packages/core/src/inquiry.ts', status: 'modified' },
    { path: 'packages/core/tests/extra.test.ts', status: 'added' },
  ] }));
});

const RM = { ...PM, task: 'XR-M-B1', role: 'review', family: 'gemini', tier: 'strong', worker: 'gemini' };
const RIM = { ...ISSUE_M, task: 'XR-M-B1', role: 'review', family: 'gemini', tier: 'strong' };
const rpol = (files, marker = RM, issueMarker = RIM) => pol({ marker, issueMarker, files });

test('3.5 规则 7：review 只能新增或修改恰好一个被评任务的评审报告', () => {
  ok(rpol([{ path: 'docs/engineering/reviews/M-B1-cross-review.md', status: 'added' }]));
  ok(rpol([{ path: 'docs/engineering/reviews/M-B1-cross-review.md', status: 'modified' }]));
  bad(rpol([{ path: 'docs/engineering/reviews/M-B1-cross-review.md', status: 'removed' }]), 'removed');
  bad(rpol([{ path: 'docs/engineering/reviews/XR-M-B1-cross-review.md', status: 'added' }]), '用了 XR 编号');
  bad(rpol([{ path: 'docs/engineering/reviews/M-B2-cross-review.md', status: 'added' }]), '别的任务');
  bad(rpol([{ path: 'docs/engineering/M-B1-cross-review.md', status: 'added' }]), '目录不对');
  bad(rpol([
    { path: 'docs/engineering/reviews/M-B1-cross-review.md', status: 'added' },
    { path: 'docs/engineering/reviews/notes.md', status: 'added' },
  ]), '两个文件');
  bad(rpol([
    { path: 'docs/engineering/reviews/M-B1-cross-review.md', status: 'added' },
    { path: 'packages/core/src/a.ts', status: 'modified' },
  ]), '混入代码');
});

test('3.5 规则 7：XR-FOO-r2 评的是 FOO', () => {
  const m = { ...RM, task: 'XR-FOO-r2' };
  const im = { ...RIM, task: 'XR-FOO-r2' };
  ok(rpol([{ path: 'docs/engineering/reviews/FOO-cross-review.md', status: 'added' }], m, im));
  bad(rpol([{ path: 'docs/engineering/reviews/FOO-r2-cross-review.md', status: 'added' }], m, im), 'FOO-r2');
});

test('3.5 规则 8：文件数为 0 → 一条问题', () => {
  const p = policyProblems(pol({ files: [] }));
  assert.equal(p.length, 1);
  assert.equal(typeof p[0], 'string');
});

test('3.5：多个违规同时存在时都报出来（问题数多于一条）', () => {
  const p = policyProblems(pol({ headRef: 'feature/x', issue: null, files: [{ path: '.github/x.yml', status: 'modified' }] }));
  assert.ok(p.length >= 3, JSON.stringify(p));
});

// ================================================================ 3.6 writebackSteps

const TASK = (id) => ({ id, status: 'in_progress', priority: 'P1', title: `任务 ${id}` });
const isEng = (s, ...prefix) => s.kind === 'eng' && Array.isArray(s.args) && prefix.every((p, i) => s.args[i] === p);

test('3.6 writebackSteps：test 角色——history 再 note，不认领、不改状态', () => {
  const marker = { task: 'M-B1', role: 'test', family: 'gemini', tier: 'strong', worker: 'gem-1', issue: 3 };
  const steps = writebackSteps({ marker, task: TASK('M-B1'), history: null, mergedSha: 'abc123', review: null });
  assert.deepEqual(steps.map((s) => s.kind), ['history', 'eng']);
  assert.equal(steps[0].task, 'M-B1');
  assert.deepEqual(steps[0].patch, { testsLocked: true, testAuthor: 'gemini', testTier: 'strong', testAuthorWorker: 'gem-1', testsSha: 'abc123' });
  assert.ok(isEng(steps[1], 'task', 'note', 'M-B1'));
  for (const s of steps) if (s.kind === 'eng') assert.ok(!['claim', 'set', 'release'].includes(s.args[1]));
});

test('3.6 writebackSteps：implement 角色——步骤种类、顺序与关键参数', () => {
  const marker = { task: 'M-B1', role: 'implement', family: 'claude', tier: 'strong', worker: 'shaoyi-max-1', issue: 12 };
  const steps = writebackSteps({ marker, task: TASK('M-B1'), history: { testsLocked: true }, mergedSha: 'def456', review: null });
  assert.deepEqual(steps.map((s) => s.kind), ['eng', 'test-run', 'eng', 'eng', 'history', 'eng', 'checkpoint']);
  assert.deepEqual(steps[0].args, ['task', 'claim', 'M-B1', '--agent', 'shaoyi-max-1.claude']);
  assert.equal(steps[1].task, 'M-B1');
  assert.equal(steps[1].suite, 'gate');
  assert.equal(steps[1].command, 'pnpm accept');
  assert.deepEqual(steps[2].args, ['task', 'set', 'M-B1', '--status', 'testing']);
  assert.deepEqual(steps[3].args, ['task', 'set', 'M-B1', '--status', 'passed', '--evidence', '$EVIDENCE']);
  assert.equal(steps[4].task, 'M-B1');
  assert.deepEqual(steps[4].patch, { implementer: 'claude', implementerTier: 'strong', implementerWorker: 'shaoyi-max-1', mergedSha: 'def456' });
  assert.ok(isEng(steps[5], 'task', 'note', 'M-B1'));
  assert.equal(typeof steps[6].note, 'string');
  // '$EVIDENCE' 只出现在 test-run 之后
  const firstEvidence = steps.findIndex((s) => JSON.stringify(s).includes('$EVIDENCE'));
  assert.ok(firstEvidence > 1);
});

const RV_MARKER = { task: 'XR-M-B1', role: 'review', family: 'gemini', tier: 'strong', worker: 'gemini', issue: 30 };

test('3.6 writebackSteps：review APPROVED', () => {
  const steps = writebackSteps({ marker: RV_MARKER, task: TASK('XR-M-B1'), history: null, mergedSha: 'aaa', review: { ok: true, verdict: 'APPROVED' } });
  assert.deepEqual(steps.map((s) => s.kind), ['eng', 'test-run', 'eng', 'eng', 'eng', 'eng', 'history', 'checkpoint']);
  assert.deepEqual(steps[0].args, ['task', 'claim', 'XR-M-B1', '--agent', 'gemini.gemini']);
  assert.equal(steps[1].task, 'XR-M-B1');
  assert.equal(steps[1].suite, 'review');
  assert.equal(steps[1].command, 'node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-B1-cross-review.md');
  assert.deepEqual(steps[2].args, ['task', 'set', 'XR-M-B1', '--status', 'testing']);
  assert.deepEqual(steps[3].args, ['task', 'set', 'XR-M-B1', '--status', 'passed', '--evidence', '$EVIDENCE']);
  assert.deepEqual(steps[4].args, ['task', 'set', 'XR-M-B1', '--status', 'completed']);
  assert.deepEqual(steps[5].args, ['task', 'set', 'M-B1', '--status', 'completed']);
  assert.equal(steps[6].task, 'XR-M-B1');
  assert.deepEqual(steps[6].patch, { reviewer: 'gemini', verdict: 'APPROVED' });
});

test('3.6 writebackSteps：review CHANGES_REQUESTED 重开被评任务', () => {
  const steps = writebackSteps({ marker: RV_MARKER, task: TASK('XR-M-B1'), history: null, mergedSha: 'aaa', review: { ok: true, verdict: 'CHANGES_REQUESTED' } });
  assert.deepEqual(steps.map((s) => s.kind), ['eng', 'test-run', 'eng', 'eng', 'eng', 'eng', 'eng', 'history', 'history', 'checkpoint']);
  assert.deepEqual(steps[4].args, ['task', 'set', 'XR-M-B1', '--status', 'completed']);
  const a5 = steps[5].args;
  assert.deepEqual(a5.slice(0, 7), ['task', 'set', 'M-B1', '--status', 'in_progress', '--agent', 'gemini.gemini']);
  assert.equal(a5[7], '--reason');
  assert.equal(typeof a5[8], 'string');
  assert.ok(a5[8].length > 0);
  const a6 = steps[6].args;
  assert.deepEqual(a6.slice(0, 7), ['task', 'release', 'M-B1', '--agent', 'gemini.gemini', '--to', 'ready']);
  assert.equal(a6[7], '--reason');
  assert.ok(typeof a6[8] === 'string' && a6[8].length > 0);
  assert.equal(steps[7].task, 'M-B1');
  assert.deepEqual(steps[7].patch, { failures: 0, xrVerdict: 'CHANGES_REQUESTED' });
  assert.equal(steps[8].task, 'XR-M-B1');
  assert.deepEqual(steps[8].patch, { reviewer: 'gemini', verdict: 'CHANGES_REQUESTED' });
  assert.ok(!steps.some((s) => s.kind === 'eng' && s.args[2] === 'M-B1' && s.args.includes('completed')));
});

test('3.6 writebackSteps：XR-FOO-r2 的被评任务是 FOO', () => {
  const marker = { ...RV_MARKER, task: 'XR-FOO-r2', worker: 'w9', family: 'codex' };
  const steps = writebackSteps({ marker, task: TASK('XR-FOO-r2'), history: null, mergedSha: 'b', review: { ok: true, verdict: 'APPROVED' } });
  assert.deepEqual(steps[0].args, ['task', 'claim', 'XR-FOO-r2', '--agent', 'w9.codex']);
  assert.equal(steps[1].command, 'node tools/eng/collab.mjs verify-review docs/engineering/reviews/FOO-cross-review.md');
  assert.deepEqual(steps[5].args, ['task', 'set', 'FOO', '--status', 'completed']);
});

test('3.6 writebackSteps：review.ok 不为真或 verdict 为空 → 只有一步 error', () => {
  for (const review of [
    { ok: false, verdict: 'APPROVED' },
    { ok: true, verdict: null },
    { ok: true, verdict: '' },
    { ok: true },
    null,
    undefined,
  ]) {
    const steps = writebackSteps({ marker: RV_MARKER, task: TASK('XR-M-B1'), history: null, mergedSha: 'a', review });
    assert.equal(steps.length, 1, JSON.stringify(review));
    assert.equal(steps[0].kind, 'error');
    assert.equal(typeof steps[0].message, 'string');
  }
});

// ================================================================ 3.7 wantedFromReady

const RT = (id, extra = {}) => ({ id, title: `任务 ${id}`, kind: 'module', priority: 'P1', accept: `验收 ${id}`, status: 'ready', ...extra });
const FULL = roster([
  { name: 'shaoyi-max-1', kind: 'claude-routine', families: ['claude'], tiers: ['strong', 'build', 'light'] },
  W('codex', ['codex']),
  W('gemini', ['gemini']),
], { maxPerWorker: 1 });

test('3.7 wantedFromReady：产出字段只含 task 的 id/title/priority/accept', () => {
  const r = wantedFromReady({ ready: [RT('M-B1', { deps: ['x'], notes: [] })], history: {}, config: cfg(), roster: FULL });
  assert.deepEqual(r, [{
    task: { id: 'M-B1', title: '任务 M-B1', priority: 'P1', accept: '验收 M-B1' },
    role: 'test',
    family: 'gemini',
    tier: 'strong',
    avoid: [],
  }]);
});

test('3.7 wantedFromReady：placement 非 cloud 跳过，cloud 或没写不跳过；保持 ready 的顺序', () => {
  const c = cfg();
  c.placement = { ...c.placement, 'M-B2': 'cloud', 'M-B3': 'local-only' };
  const ready = [RT('M-B2'), RT('FRZ-09'), RT('FRZ-07'), RT('M-B3'), RT('M-B1')];
  const r = wantedFromReady({ ready, history: {}, config: c, roster: FULL });
  assert.deepEqual(r.map((w) => w.task.id), ['M-B2', 'M-B1']);
});

test('3.7 wantedFromReady：history.exhausted 为真跳过', () => {
  const r = wantedFromReady({ ready: [RT('M-B1'), RT('M-B2')], history: { 'M-B1': { exhausted: true } }, config: cfg(), roster: FULL });
  assert.deepEqual(r.map((w) => w.task.id), ['M-B2']);
});

test('3.7 wantedFromReady：testsLocked 决定 implement，avoid 取 testAuthorWorker', () => {
  const history = { 'M-B1': { testsLocked: true, testAuthor: 'gemini', testTier: 'strong', testAuthorWorker: 'gemini' } };
  const r = wantedFromReady({ ready: [RT('M-B1')], history, config: cfg(), roster: FULL });
  assert.equal(r.length, 1);
  assert.equal(r[0].role, 'implement');
  assert.equal(r[0].family, 'codex');
  assert.equal(r[0].tier, 'build');
  assert.deepEqual(r[0].avoid, ['gemini']);
});

test('3.7 wantedFromReady：test 角色 avoid 取 implementerWorker，且排除实现者家族', () => {
  const history = { 'M-B2': { implementer: 'gemini', implementerTier: 'strong', implementerWorker: 'gem-7' } };
  const r = wantedFromReady({ ready: [RT('M-B2')], history, config: cfg(), roster: FULL });
  assert.equal(r.length, 1);
  assert.equal(r[0].role, 'test');
  assert.equal(r[0].family, 'claude');
  assert.equal(r[0].tier, 'strong');
  assert.deepEqual(r[0].avoid, ['gem-7']);
});

test('3.7 wantedFromReady：评审任务 role=review、avoid 为 []，排除实现方家族', () => {
  const t = RT('XR-M-B1', { kind: 'review', title: '交叉评审 M-B1（实现 codex）' });
  const r = wantedFromReady({ ready: [t], history: {}, config: cfg(), roster: FULL });
  assert.equal(r.length, 1);
  assert.equal(r[0].role, 'review');
  assert.equal(r[0].family, 'gemini');
  assert.equal(r[0].tier, 'strong');
  assert.deepEqual(r[0].avoid, []);
});

test('3.7 wantedFromReady：hostFamilies 来自名单——只有 claude 时', () => {
  const only = roster([{ name: 'shaoyi-max-1', kind: 'claude-routine', families: ['claude'] }]);
  // backend 的 test 候选有 claude:strong → 选 claude
  const a = wantedFromReady({ ready: [RT('M-B1')], history: {}, config: cfg(), roster: only });
  assert.equal(a.length, 1);
  assert.equal(a[0].family, 'claude');
  assert.equal(a[0].tier, 'strong');
  // security（FRZ-04）的 test 候选只有 gemini/codex → 跳过
  const b = wantedFromReady({ ready: [RT('FRZ-04')], history: {}, config: cfg(), roster: only });
  assert.deepEqual(b, []);
  // 名单为空也一样选不出
  assert.deepEqual(wantedFromReady({ ready: [RT('M-B1')], history: {}, config: cfg(), roster: roster([]) }), []);
});

test('3.7 wantedFromReady：不合格工位的家族不计入 hostFamilies', () => {
  const r = roster([
    { name: 'shaoyi-max-1', kind: 'claude-routine', families: ['claude'] },
    W('Bad_Gemini', ['gemini']),
    W('-codex', ['codex']),
  ]);
  assert.deepEqual(wantedFromReady({ ready: [RT('FRZ-04')], history: {}, config: cfg(), roster: r }), []);
  const r2 = roster([...r.workers, W('gemini', ['gemini'])]);
  const out = wantedFromReady({ ready: [RT('FRZ-04')], history: {}, config: cfg(), roster: r2 });
  assert.equal(out.length, 1);
  assert.equal(out[0].family, 'gemini');
});

test('3.7 wantedFromReady：选不出家族（实现者被排除后无人可选）跳过', () => {
  const only = roster([{ name: 'w1', kind: 'claude-routine', families: ['claude'] }]);
  const history = { 'M-B1': { testsLocked: true, testAuthor: 'claude', testTier: 'strong', testAuthorWorker: 'w1' } };
  assert.deepEqual(wantedFromReady({ ready: [RT('M-B1')], history, config: cfg(), roster: only }), []);
});

// ================================================================ 3.8 pendingReviews

const T = (id, status) => ({ id, status, title: id, kind: id.startsWith('XR-') ? 'review' : 'module' });

test('3.8 pendingReviews：passed、有 mergedSha、未登记 → existing:false，带 implementer', () => {
  const r = pendingReviews({ tasks: [T('M-B1', 'passed')], history: { 'M-B1': { mergedSha: 'abc', implementer: 'codex' } } });
  assert.deepEqual(r, [{ task: 'M-B1', xr: 'XR-M-B1', existing: false, implementer: 'codex' }]);
});

test('3.8 pendingReviews：implementer 缺省为 null', () => {
  const r = pendingReviews({ tasks: [T('M-B1', 'passed')], history: { 'M-B1': { mergedSha: 'abc' } } });
  assert.deepEqual(r, [{ task: 'M-B1', xr: 'XR-M-B1', existing: false, implementer: null }]);
});

test('3.8 pendingReviews：各个跳过条件', () => {
  const tasks = [
    T('A-1', 'completed'),
    T('A-2', 'in_progress'),
    T('A-3', 'passed'),
    T('A-4', 'passed'),
    T('XR-A-9', 'passed'),
    T('A-5', 'passed'),
    T('A-6', 'testing'),
  ];
  const history = {
    'A-1': { mergedSha: 'a' },
    'A-2': { mergedSha: 'a' },
    'A-3': { implementer: 'codex' },
    // A-4 没有历史
    'XR-A-9': { mergedSha: 'a' },
    'A-5': { mergedSha: 's5', xrFor: 's5' },
    'A-6': { mergedSha: 'a' },
  };
  assert.deepEqual(pendingReviews({ tasks, history }), []);
});

test('3.8 pendingReviews：xrFor 与 mergedSha 不同（重做后再合并）要再登记', () => {
  const tasks = [T('A-5', 'passed'), T('XR-A-5', 'completed')];
  const r = pendingReviews({ tasks, history: { 'A-5': { mergedSha: 'new', xrFor: 'old', implementer: 'claude' } } });
  assert.deepEqual(r, [{ task: 'A-5', xr: 'XR-A-5-r2', existing: false, implementer: 'claude' }]);
});

test('3.8 pendingReviews：沿用未完成的 XR（existing:true）', () => {
  for (const st of ['ready', 'in_progress', 'testing', 'passed', 'pending']) {
    const r = pendingReviews({ tasks: [T('M-B1', 'passed'), T('XR-M-B1', st)], history: { 'M-B1': { mergedSha: 'x', implementer: 'codex' } } });
    assert.deepEqual(r, [{ task: 'M-B1', xr: 'XR-M-B1', existing: true, implementer: 'codex' }], st);
  }
  const r2 = pendingReviews({
    tasks: [T('M-B1', 'passed'), T('XR-M-B1', 'completed'), T('XR-M-B1-r2', 'ready')],
    history: { 'M-B1': { mergedSha: 'x' } },
  });
  assert.deepEqual(r2, [{ task: 'M-B1', xr: 'XR-M-B1-r2', existing: true, implementer: null }]);
});

test('3.8 pendingReviews：已完成、failed、blocked 的 XR 不算，编号冲突时取 -r2', () => {
  for (const st of ['completed', 'failed', 'blocked']) {
    const r = pendingReviews({ tasks: [T('M-B1', 'passed'), T('XR-M-B1', st)], history: { 'M-B1': { mergedSha: 'x' } } });
    assert.deepEqual(r, [{ task: 'M-B1', xr: 'XR-M-B1-r2', existing: false, implementer: null }], st);
  }
  const r3 = pendingReviews({
    tasks: [T('M-B1', 'passed'), T('XR-M-B1', 'completed'), T('XR-M-B1-r2', 'blocked')],
    history: { 'M-B1': { mergedSha: 'x' } },
  });
  assert.deepEqual(r3, [{ task: 'M-B1', xr: 'XR-M-B1-r3', existing: false, implementer: null }]);
});

test('3.8 pendingReviews：别的任务的 XR 不算本任务的', () => {
  const r = pendingReviews({ tasks: [T('M-B1', 'passed'), T('XR-M-B10', 'ready')], history: { 'M-B1': { mergedSha: 'x' } } });
  assert.deepEqual(r, [{ task: 'M-B1', xr: 'XR-M-B1', existing: false, implementer: null }]);
});

test('3.8 pendingReviews：按任务编号排序', () => {
  const tasks = [T('C-1', 'passed'), T('A-1', 'passed'), T('B-1', 'passed')];
  const history = { 'C-1': { mergedSha: 'c' }, 'A-1': { mergedSha: 'a' }, 'B-1': { mergedSha: 'b' } };
  assert.deepEqual(pendingReviews({ tasks, history }).map((x) => x.task), ['A-1', 'B-1', 'C-1']);
});

// ================================================================ 纯函数性质

test('纯函数：同样输入两次结果 deepEqual，且不修改传入对象', () => {
  const syncIssues = [
    issueOf(1, { task: 'A-1', role: 'test', family: 'claude', tier: 'strong' }),
    issueOf(2, { task: 'A-1', role: 'test', family: 'claude', tier: 'strong' }),
    issueOf(3, { task: 'A-2', role: 'implement', family: 'codex', tier: 'build' }, { extraLabels: ['lane:gone'] }),
    { number: 4, state: 'open', title: 'x', body: 'bad', labels: ['agents'] },
  ];
  const syncWanted = [want('A-1', 'test', 'gemini', 'strong'), want('A-5', 'test', 'claude', 'strong', { priority: 'P0' })];
  const cases = [
    [formatIssueMarker, IM],
    [parseIssueMarker, wrap(formatIssueMarker(IM))],
    [formatPrMarker, PM],
    [parsePrMarker, formatPrMarker(PM)],
    [taskIssue, { task: { id: 'X-1', title: 't', priority: 'P1', accept: 'a' }, role: 'test', family: 'claude', tier: 'strong', avoid: ['w1'] }],
    [planSync, { wanted: syncWanted, issues: syncIssues, maxCreate: 5 }],
    [planDispatch, { issues: syncIssues, roster: roster([W('b', ['claude']), W('a', ['claude', 'codex'])], { maxPerWorker: 2 }) }],
    [policyProblems, pol({ headRef: 'x', files: [{ path: '.github/a', status: 'renamed', previous: 'tools/accept/b' }] })],
    [writebackSteps, { marker: RV_MARKER, task: TASK('XR-M-B1'), history: { reviewer: null }, mergedSha: 'a', review: { ok: true, verdict: 'CHANGES_REQUESTED' } }],
    [writebackSteps, { marker: { ...PM, worker: 'w' }, task: TASK('M-B1'), history: { testsLocked: true }, mergedSha: 'a', review: null }],
    [wantedFromReady, { ready: [RT('M-B1'), RT('XR-M-B2', { kind: 'review', title: '交叉评审（实现 codex）' })], history: { 'M-B1': { testsLocked: true, testAuthor: 'gemini', testAuthorWorker: 'g' } }, config: cfg(), roster: FULL }],
    [pendingReviews, { tasks: [T('B-1', 'passed'), T('A-1', 'passed'), T('XR-A-1', 'completed')], history: { 'A-1': { mergedSha: 'a' }, 'B-1': { mergedSha: 'b', implementer: 'codex' } } }],
  ];
  for (const [fn, input] of cases) {
    const before = clone(input);
    const r1 = fn(input);
    assert.deepEqual(input, before, `${fn.name} 修改了输入`);
    const r2 = fn(clone(before));
    assert.deepEqual(r1, r2, `${fn.name} 两次结果不同`);
  }
});
