// tools/eng/tests/eng13-conductor-fleet.test.mjs
//
// ENG-13 调度器 · 第 14.7 节 fleet.mjs（多工位）：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 14.6、14.7 节。
// 约定：
// - 档位配置的形状取 DEFAULT_CONFIG.planProfiles：{ maxConcurrent, pools: { <家族>: { maxConcurrent, tiers } } }。
// - 规格没规定返回数组的顺序时，按任务名或工位名排序后比较。

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from '../conductor/defaults.mjs';
import { chooseAgent } from '../conductor/routing.mjs';
import { applyPlanProfile, boardPayload, leaseActions, liveWorkers, excludeLeased } from '../conductor/fleet.mjs';

const NOW = Date.parse('2026-11-29T08:00:00.000Z');
const TTL = 10 * 60_000;

function deepFreeze(o) {
  if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}
const clone = (o) => structuredClone(o);

// ---------------------------------------------------------------------------
// applyPlanProfile
// ---------------------------------------------------------------------------

test('F1 applyPlanProfile：plan 为空时原样返回副本（不是同一对象，不带 warning）', () => {
  const config = deepFreeze(clone(DEFAULT_CONFIG));
  for (const plan of [undefined, null, '']) {
    const r = applyPlanProfile(config, plan);
    assert.notEqual(r, config, `plan=${plan} 应返回副本`);
    assert.deepEqual(r, config);
    assert.equal('warning' in r, false);
  }
});

test('F2 applyPlanProfile：档位不存在时返回副本并带 warning（字符串，含档位名），其余不变', () => {
  const config = deepFreeze(clone(DEFAULT_CONFIG));
  const r = applyPlanProfile(config, 'ultra-plan');
  assert.notEqual(r, config);
  assert.equal(typeof r.warning, 'string');
  assert.ok(r.warning.includes('ultra-plan'), r.warning);
  const { warning, ...rest } = r;
  assert.deepEqual(rest, config);
});

test('F3 applyPlanProfile：pro 档收紧总并发、claude 并发，删掉 strong 档；别的家族不动', () => {
  const config = deepFreeze(clone(DEFAULT_CONFIG));
  const r = applyPlanProfile(config, 'pro');
  const prof = DEFAULT_CONFIG.planProfiles.pro;
  assert.equal(r.maxConcurrent, Math.min(DEFAULT_CONFIG.maxConcurrent, prof.maxConcurrent));
  assert.equal(r.maxConcurrent, 1);
  assert.equal(r.pools.claude.maxConcurrent, 1);
  assert.deepEqual(Object.keys(r.pools.claude.models).sort(), ['build', 'light']);
  assert.equal(r.pools.claude.models.build, DEFAULT_CONFIG.pools.claude.models.build);
  assert.equal(r.pools.claude.models.light, DEFAULT_CONFIG.pools.claude.models.light);
  assert.equal('strong' in r.pools.claude.models, false);
  for (const f of ['codex', 'gemini', 'deepseek']) assert.deepEqual(r.pools[f], DEFAULT_CONFIG.pools[f], `${f} 不应变`);
  // 入参未被改
  assert.equal(config.pools.claude.models.strong, DEFAULT_CONFIG.pools.claude.models.strong);
  assert.equal(config.maxConcurrent, DEFAULT_CONFIG.maxConcurrent);
});

test('F4 applyPlanProfile：max / team 档并发 2、保留全部档位', () => {
  for (const plan of ['max', 'team']) {
    const r = applyPlanProfile(deepFreeze(clone(DEFAULT_CONFIG)), plan);
    assert.equal(r.maxConcurrent, Math.min(DEFAULT_CONFIG.maxConcurrent, 2));
    assert.equal(r.pools.claude.maxConcurrent, 2);
    assert.deepEqual(r.pools.claude.models, DEFAULT_CONFIG.pools.claude.models);
  }
});

test('F5 applyPlanProfile：总并发取 min(原值, 档位值)；原值缺省用档位值', () => {
  const base = clone(DEFAULT_CONFIG);
  base.planProfiles = { p: { maxConcurrent: 4, pools: { claude: { maxConcurrent: 3 } } } };
  base.maxConcurrent = 2;
  assert.equal(applyPlanProfile(deepFreeze(clone(base)), 'p').maxConcurrent, 2, '原值更小取原值');
  base.maxConcurrent = 9;
  assert.equal(applyPlanProfile(deepFreeze(clone(base)), 'p').maxConcurrent, 4, '档位值更小取档位值');
  delete base.maxConcurrent;
  assert.equal(applyPlanProfile(deepFreeze(clone(base)), 'p').maxConcurrent, 4, '原值缺省取档位值');
});

test('F6 applyPlanProfile：档位列出的家族并发设为档位值（可以比原值大）；没给 tiers 的家族 models 不动', () => {
  const base = clone(DEFAULT_CONFIG);
  base.planProfiles = { p: { maxConcurrent: 5, pools: { codex: { maxConcurrent: 4 }, gemini: { maxConcurrent: 1, tiers: ['light'] } } } };
  const r = applyPlanProfile(deepFreeze(base), 'p');
  assert.equal(r.pools.codex.maxConcurrent, 4);
  assert.deepEqual(r.pools.codex.models, DEFAULT_CONFIG.pools.codex.models);
  assert.equal(r.pools.gemini.maxConcurrent, 1);
  assert.deepEqual(r.pools.gemini.models, { light: DEFAULT_CONFIG.pools.gemini.models.light });
  assert.deepEqual(r.pools.claude, DEFAULT_CONFIG.pools.claude, '档位没提到的家族不动');
  assert.deepEqual(r.pools.deepseek, DEFAULT_CONFIG.pools.deepseek);
});

test('F7 applyPlanProfile：结果与入参不共享可变子对象', () => {
  const config = clone(DEFAULT_CONFIG);
  const r = applyPlanProfile(config, 'pro');
  r.pools.codex.models.extra = 'x';
  r.pools.claude.models.build = 'changed';
  assert.equal('extra' in config.pools.codex.models, false);
  assert.equal(config.pools.claude.models.build, DEFAULT_CONFIG.pools.claude.models.build);
  const r2 = applyPlanProfile(config, '');
  r2.pools.claude.maxConcurrent = 99;
  assert.equal(config.pools.claude.maxConcurrent, DEFAULT_CONFIG.pools.claude.maxConcurrent);
});

test('F8 pro 工位派不到 strong 档：安全类实现（claude:strong）无合格候选；max 工位能派', () => {
  const task = { id: 'FRZ-04', title: '安全任务', kind: 'feature' };
  const history = { testAuthor: 'gemini', testsLocked: true };
  const pro = applyPlanProfile(clone(DEFAULT_CONFIG), 'pro');
  const r1 = chooseAgent({ task, role: 'implement', config: pro, pools: { pools: {} }, nowMs: NOW, history, hostFamilies: ['claude'] });
  assert.equal(r1.family, null);
  assert.equal(r1.reason, 'no_eligible');
  const max = applyPlanProfile(clone(DEFAULT_CONFIG), 'max');
  const r2 = chooseAgent({ task, role: 'implement', config: max, pools: { pools: {} }, nowMs: NOW, history, hostFamilies: ['claude'] });
  assert.deepEqual({ family: r2.family, tier: r2.tier, model: r2.model }, { family: 'claude', tier: 'strong', model: DEFAULT_CONFIG.pools.claude.models.strong });
});

test('F9 pro 工位仍能派 build 档的后端实现', () => {
  const pro = applyPlanProfile(clone(DEFAULT_CONFIG), 'pro');
  const r = chooseAgent({ task: { id: 'M-B1', title: '报价', kind: 'feature' }, role: 'implement', config: pro, pools: { pools: {} }, nowMs: NOW, history: { testAuthor: 'gemini', testsLocked: true }, hostFamilies: ['claude'] });
  assert.deepEqual({ family: r.family, tier: r.tier }, { family: 'claude', tier: 'build' });
});

// ---------------------------------------------------------------------------
// boardPayload
// ---------------------------------------------------------------------------

const FULL_TASK = (id) => ({
  id, title: `任务 ${id}`, kind: 'feature', priority: 2, accept: [`${id} 的验收`], status: 'ready',
  owner: 'someone', deps: ['X-1'], notes: ['内部备注'], requirements: ['R-1'], evidence: ['ev'],
});

test('F10 boardPayload：结构与字段；ready 每项只保留六个字段', () => {
  const ready = deepFreeze([FULL_TASK('M-B1'), FULL_TASK('M-B2')]);
  const r = boardPayload({ ready, history: {}, fanout: {}, target: 'main', targetSha: 'a'.repeat(40), nowMs: NOW });
  assert.deepEqual(r, {
    generatedAt: NOW,
    target: 'main',
    targetSha: 'a'.repeat(40),
    ready: ['M-B1', 'M-B2'].map((id) => ({ id, title: `任务 ${id}`, kind: 'feature', priority: 2, accept: [`${id} 的验收`], status: 'ready' })),
    history: {},
    fanout: {},
  });
});

test('F11 boardPayload：缺字段的任务不会凭空多出别的字段', () => {
  const r = boardPayload({ ready: [{ id: 'M-C1', title: 'T', secret: 'x', deps: [] }], history: {}, fanout: {}, target: 'main', targetSha: 'b', nowMs: NOW });
  const allowed = new Set(['id', 'title', 'kind', 'priority', 'accept', 'status']);
  for (const k of Object.keys(r.ready[0])) assert.ok(allowed.has(k), `不应有字段 ${k}`);
  assert.equal(r.ready[0].id, 'M-C1');
  assert.equal(r.ready[0].title, 'T');
});

test('F12 boardPayload：history、fanout 只保留 ready 里出现的任务，值原样保留', () => {
  const history = deepFreeze({ 'M-B1': { testAuthor: 'gemini', testsLocked: true }, 'M-Z9': { implementer: 'codex' }, 'ENG-1': { failures: 2 } });
  const fanout = deepFreeze({ 'M-B2': 3, 'M-Z9': 1 });
  const r = boardPayload({ ready: [FULL_TASK('M-B1'), FULL_TASK('M-B2')], history, fanout, target: 'main', targetSha: 'c', nowMs: NOW });
  assert.deepEqual(r.history, { 'M-B1': { testAuthor: 'gemini', testsLocked: true } });
  assert.deepEqual(r.fanout, { 'M-B2': 3 });
  // 入参不变
  assert.equal(Object.keys(history).length, 3);
  assert.equal(Object.keys(fanout).length, 2);
});

test('F13 boardPayload：ready 为空时 history、fanout 都为空', () => {
  const r = boardPayload({ ready: [], history: { 'M-B1': { x: 1 } }, fanout: { 'M-B1': 1 }, target: 'dev', targetSha: 'd', nowMs: NOW + 5 });
  assert.deepEqual(r, { generatedAt: NOW + 5, target: 'dev', targetSha: 'd', ready: [], history: {}, fanout: {} });
});

// ---------------------------------------------------------------------------
// leaseActions
// ---------------------------------------------------------------------------

const lease = (task, renewedAt, state, more = {}) => ({ task, holder: `w-${task}`, renewedAt, ttlMs: TTL, sha: `sha-${task}`, ...(state === undefined ? {} : { state }), ...more });

test('F14 leaseActions：done/failed/quota 映射为 integrate/failed/quota，过期也不变', () => {
  const fresh = NOW - 1000;
  const stale = NOW - TTL - 1;
  const leases = deepFreeze([
    lease('D1', fresh, 'done', { result: { summary: 's', tests: 't' } }), lease('D2', stale, 'done'),
    lease('F1', fresh, 'failed'), lease('F2', stale, 'failed'),
    lease('Q1', fresh, 'quota'), lease('Q2', stale, 'quota'),
  ]);
  const r = leaseActions(leases, NOW);
  assert.equal(r.length, 6);
  const m = Object.fromEntries(r.map((x) => [x.task, x.action]));
  assert.deepEqual(m, { D1: 'integrate', D2: 'integrate', F1: 'failed', F2: 'failed', Q1: 'quota', Q2: 'quota' });
});

test('F15 leaseActions：running 或缺省 state：过期 expire，否则 track；恰好到期（renewedAt + ttlMs == nowMs）仍 track', () => {
  const leases = deepFreeze([
    lease('R1', NOW - 1000, 'running'),
    lease('R2', NOW - TTL - 1, 'running'),
    lease('N1', NOW - 1000),
    lease('N2', NOW - TTL - 1),
    lease('B1', NOW - TTL, 'running'),
    lease('X1', NOW - TTL - 1, 'weird-state'),
  ]);
  const m = Object.fromEntries(leaseActions(leases, NOW).map((x) => [x.task, x.action]));
  assert.deepEqual(m, { R1: 'track', R2: 'expire', N1: 'track', N2: 'expire', B1: 'track', X1: 'expire' });
});

test('F16 leaseActions：每项带 task、holder 与原租约', () => {
  const l = lease('M-B1', NOW, 'done', { role: 'implement', family: 'claude', tier: 'build', model: 'm', branch: 'agent/w1/M-B1', result: { summary: 'ok', tests: 'pass' } });
  const r = leaseActions(deepFreeze([l]), NOW);
  assert.equal(r.length, 1);
  assert.equal(r[0].task, 'M-B1');
  assert.equal(r[0].holder, 'w-M-B1');
  assert.equal(r[0].action, 'integrate');
  assert.deepEqual(r[0].lease, l);
});

test('F17 leaseActions：空列表返回 []', () => {
  assert.deepEqual(leaseActions([], NOW), []);
});

// ---------------------------------------------------------------------------
// liveWorkers / excludeLeased
// ---------------------------------------------------------------------------

test('F18 liveWorkers：保留 renewedAt + ttlMs >= nowMs 的工位（边界含等于）', () => {
  const ws = deepFreeze([
    { worker: 'a', renewedAt: NOW, families: ['claude'] },
    { worker: 'b', renewedAt: NOW - TTL, families: ['codex'] },
    { worker: 'c', renewedAt: NOW - TTL - 1, families: ['gemini'] },
    { worker: 'd', renewedAt: NOW - 5 * TTL, families: ['claude'] },
  ]);
  const r = liveWorkers(ws, NOW, TTL);
  assert.deepEqual([...r].sort((x, y) => x.worker.localeCompare(y.worker)), [ws[0], ws[1]]);
  assert.deepEqual(liveWorkers([], NOW, TTL), []);
});

test('F19 excludeLeased：去掉已有租约（任何状态）的任务，保留其余', () => {
  const ready = deepFreeze([{ id: 'A', title: 'a' }, { id: 'B', title: 'b' }, { id: 'C', title: 'c' }, { id: 'D', title: 'd' }]);
  const leases = deepFreeze([lease('B', NOW, 'running'), lease('D', NOW - 10 * TTL, 'done'), lease('Z', NOW, 'running')]);
  const r = excludeLeased(ready, leases);
  assert.deepEqual([...r].sort((x, y) => x.id.localeCompare(y.id)), [{ id: 'A', title: 'a' }, { id: 'C', title: 'c' }]);
  assert.deepEqual(excludeLeased(ready, []).map((t) => t.id).sort(), ['A', 'B', 'C', 'D']);
  assert.equal(ready.length, 4);
});
