// tools/eng/tests/eng13-conductor-plan.test.mjs
//
// ENG-13 调度器 · 第 8 节派工计划：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 2、3、8 节。时间一律传常量 NOW。
// 排序只用“名额只够一个时派谁”来断言，不依赖 dispatch 数组的顺序；
// 规格没写名额用完后剩余任务进不进 skipped，相关用例不断言这一点。

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from '../conductor/defaults.mjs';
import { planTick } from '../conductor/plan.mjs';

const NOW = Date.parse('2026-11-29T08:00:00.000Z');
const H = 3600_000;
const cfg = (mut) => { const c = structuredClone(DEFAULT_CONFIG); if (mut) mut(c); return c; };
const EMPTY = { pools: {} };
const cooling = (map) => ({ pools: Object.fromEntries(Object.entries(map).map(([f, until]) => [f, { cooldownUntil: until }])) });
const ids = (arr) => arr.map((x) => x.taskId).sort();
const count = (arr, fam) => arr.filter((x) => x.family === fam).length;

function deepFreeze(o) {
  if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}

test('L1 stopped=true：什么都不派', () => {
  const r = planTick({ ready: [{ id: 'M-B1' }, { id: 'XR-M-B2' }], config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, stopped: true });
  assert.deepEqual(r, { dispatch: [], skipped: [], wakeAt: null });
});

test('L2 派出项的形状 { taskId, role, family, tier, model }，角色由 roleFor 决定', () => {
  const r = planTick({
    ready: [{ id: 'M-B1' }, { id: 'M-B2' }],
    config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW,
    history: { 'M-B2': { testsLocked: true, testAuthor: 'codex' } },
  });
  const b1 = r.dispatch.find((d) => d.taskId === 'M-B1');
  const b2 = r.dispatch.find((d) => d.taskId === 'M-B2');
  assert.deepEqual({ ...b1 }, { taskId: 'M-B1', role: 'test', family: 'gemini', tier: 'strong', model: DEFAULT_CONFIG.pools.gemini.models.strong });
  assert.deepEqual({ ...b2 }, { taskId: 'M-B2', role: 'implement', family: 'claude', tier: 'build', model: 'claude-sonnet-5-5' }, 'H2：测试作者 codex 被排除');
  assert.deepEqual(r.skipped, []);
  assert.equal(r.wakeAt, null);
});

test('L3 总并发上限：本轮最多派 maxConcurrent - running.length 个', () => {
  const ready = ['M-B1', 'M-B2', 'M-B3', 'M-B4', 'M-B5'].map((id) => ({ id }));
  const r = planTick({ ready, config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.equal(r.dispatch.length, 3);
  const r2 = planTick({ ready, running: [{ taskId: 'M-X1', family: 'codex' }], config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.equal(r2.dispatch.length, 2);
  const r3 = planTick({ ready, running: [{ taskId: 'X1', family: 'codex' }, { taskId: 'X2', family: 'claude' }, { taskId: 'X3', family: 'gemini' }], config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.equal(r3.dispatch.length, 0);
  const r4 = planTick({ ready, running: [1, 2, 3, 4].map((i) => ({ taskId: `X${i}`, family: 'codex' })), config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.equal(r4.dispatch.length, 0, '在跑数已超过上限也不能派出负数个或更多');
});

test('L4 家族上限：家族满了就看下一个候选（gemini 上限 2，第三个写测试任务落到 claude）', () => {
  const ready = ['M-B1', 'M-B2', 'M-B3'].map((id) => ({ id }));
  const r = planTick({ ready, config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.equal(r.dispatch.length, 3);
  assert.equal(count(r.dispatch, 'gemini'), 2);
  assert.equal(count(r.dispatch, 'claude'), 1);
});

test('L5 家族上限把 running 里的同家族计入', () => {
  const ready = ['M-B1', 'M-B2'].map((id) => ({ id }));
  const r = planTick({ ready, running: [{ taskId: 'M-Z1', family: 'gemini' }], config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.equal(r.dispatch.length, 2);
  assert.equal(count(r.dispatch, 'gemini'), 1);
  assert.equal(count(r.dispatch, 'claude'), 1);
});

test('L6 家族 maxConcurrent 缺省视为 1', () => {
  const c = cfg((x) => { delete x.pools.gemini.maxConcurrent; x.maxConcurrent = 10; });
  const ready = ['M-B1', 'M-B2', 'M-B3'].map((id) => ({ id }));
  const r = planTick({ ready, config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(count(r.dispatch, 'gemini'), 1);
  assert.equal(count(r.dispatch, 'claude'), 2);
});

test('L7 候选家族全满时不派、进 skipped（安全类不降级到候选表外）', () => {
  const c = cfg((x) => { x.maxConcurrent = 10; });
  const ready = ['M-A2', 'M-A4', 'M-A5'].map((id) => ({ id }));
  const r = planTick({ ready, config: c, pools: EMPTY, nowMs: NOW, history: Object.fromEntries(ready.map((t) => [t.id, { testsLocked: true }])) });
  assert.equal(r.dispatch.length, 2, '安全类实现只有 claude:strong，claude 上限 2');
  assert.ok(r.dispatch.every((d) => d.family === 'claude' && d.role === 'implement'));
  assert.equal(r.skipped.length, 1);
  assert.ok(ready.some((t) => t.id === r.skipped[0].taskId));
  assert.ok(!r.dispatch.some((d) => d.taskId === r.skipped[0].taskId));
});

test('L8 在跑的任务不再派', () => {
  const r = planTick({ ready: [{ id: 'M-B1' }, { id: 'M-B2' }], running: [{ taskId: 'M-B1', family: 'codex' }], config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.deepEqual(ids(r.dispatch), ['M-B2']);
});

test('L9 placement：不在 hostCaps 里的任务进 skipped（reason=placement），缺省 hostCaps=[cloud]', () => {
  const ready = [{ id: 'FRZ-07' }, { id: 'FRZ-09' }, { id: 'M-B1' }];
  const r = planTick({ ready, config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.deepEqual(ids(r.dispatch), ['M-B1']);
  const sk = Object.fromEntries(r.skipped.map((s) => [s.taskId, s]));
  assert.equal(sk['FRZ-07'].reason, 'placement');
  assert.equal(sk['FRZ-09'].reason, 'placement');
  assert.equal(r.wakeAt, null);
  const r2 = planTick({ ready, config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, hostCaps: ['cloud', 'heavy'] });
  assert.deepEqual(ids(r2.dispatch), ['FRZ-07', 'M-B1']);
  assert.equal(r2.skipped.find((s) => s.taskId === 'FRZ-09').reason, 'placement');
  const r3 = planTick({ ready: [{ id: 'FRZ-09' }, { id: 'M-B1' }], config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, hostCaps: ['local-only'] });
  assert.deepEqual(ids(r3.dispatch), ['FRZ-09'], '只有 local-only 能力的主机不接 cloud 任务');
  assert.equal(r3.skipped.find((s) => s.taskId === 'M-B1').reason, 'placement');
});

test('L10 placement 过滤不占并发名额', () => {
  const c = cfg((x) => { x.maxConcurrent = 1; });
  const r = planTick({ ready: [{ id: 'FRZ-07', priority: 'P0' }, { id: 'M-B9' }], fanout: { 'FRZ-07': 99 }, config: c, pools: EMPTY, nowMs: NOW });
  assert.deepEqual(ids(r.dispatch), ['M-B9']);
});

// ---------------------------------------------------------------------------
// 排序（名额 = 1，看派谁）
// ---------------------------------------------------------------------------

const one = cfg((x) => { x.maxConcurrent = 1; });
const first = (ready, extra = {}) => {
  const r = planTick({ ready, config: one, pools: EMPTY, nowMs: NOW, ...extra });
  assert.equal(r.dispatch.length, 1);
  return r.dispatch[0].taskId;
};

test('L11 排序：review 类别最先（先于更高 fanout 与 P0）', () => {
  assert.equal(first([{ id: 'M-B2', priority: 'P0' }, { id: 'XR-M-B1', title: '交叉评审 M-B1（实现 claude）', priority: 'P2' }], { fanout: { 'M-B2': 50 } }), 'XR-M-B1');
  assert.equal(first([{ id: 'M-A1', priority: 'P0' }, { id: 'M-Z1', kind: 'review' }], { fanout: { 'M-A1': 5 } }), 'M-Z1');
});

test('L12 排序：其次 fanout 降序（先于 priority）', () => {
  assert.equal(first([{ id: 'M-B1', priority: 'P0' }, { id: 'M-B2', priority: 'P2' }], { fanout: { 'M-B1': 1, 'M-B2': 5 } }), 'M-B2');
  assert.equal(first([{ id: 'M-B1' }, { id: 'M-B2' }], { fanout: { 'M-B2': 1 } }), 'M-B2', '没写 fanout 的视为最少');
});

test('L13 排序：再按 priority，P0 < P1 < P2，缺省视为 P2', () => {
  assert.equal(first([{ id: 'M-B1', priority: 'P2' }, { id: 'M-B2', priority: 'P0' }]), 'M-B2');
  assert.equal(first([{ id: 'M-B1', priority: 'P2' }, { id: 'M-B2', priority: 'P1' }]), 'M-B2');
  assert.equal(first([{ id: 'M-B1' }, { id: 'M-B9', priority: 'P1' }]), 'M-B9', '缺省 P2 排在 P1 之后');
  assert.equal(first([{ id: 'M-B2', priority: 'P2' }, { id: 'M-B1' }]), 'M-B1', '缺省与 P2 相同，按 id');
});

test('L14 排序：最后按 id 字典序（不是自然数序）', () => {
  assert.equal(first([{ id: 'M-B9' }, { id: 'M-B10' }]), 'M-B10');
  assert.equal(first([{ id: 'M-C1' }, { id: 'M-B1' }]), 'M-B1');
});

test('L15 排序与输入顺序无关', () => {
  const a = [{ id: 'M-B3' }, { id: 'M-B1', priority: 'P0' }, { id: 'M-B2' }];
  assert.equal(first(a), 'M-B1');
  assert.equal(first([...a].reverse()), 'M-B1');
});

test('L16 高优先级任务家族满了不挡住后面别的家族的任务', () => {
  const c = cfg((x) => { x.maxConcurrent = 10; x.roles.security.implement = ['claude:strong']; });
  const r = planTick({
    ready: [{ id: 'M-A2', priority: 'P0' }, { id: 'M-B1', priority: 'P2' }],
    running: [{ taskId: 'R1', family: 'claude' }, { taskId: 'R2', family: 'claude' }],
    history: { 'M-A2': { testsLocked: true }, 'M-B1': { testsLocked: true } },
    config: c, pools: EMPTY, nowMs: NOW,
  });
  assert.deepEqual(ids(r.dispatch), ['M-B1']);
  assert.equal(r.dispatch[0].family, 'codex');
  assert.ok(r.skipped.some((s) => s.taskId === 'M-A2'));
});

// ---------------------------------------------------------------------------
// 冷却、wakeAt、hostFamilies
// ---------------------------------------------------------------------------

test('L17 选不到的任务进 skipped（含 reason 与 wakeAt），总 wakeAt 取非空最小值', () => {
  const p = cooling({ claude: NOW + 2 * H, gemini: NOW + 1 * H, codex: NOW + 3 * H });
  const r = planTick({
    ready: [{ id: 'M-A2' }, { id: 'M-B1' }],
    history: { 'M-A2': { testsLocked: true } },
    config: DEFAULT_CONFIG, pools: p, nowMs: NOW,
  });
  assert.deepEqual(r.dispatch, []);
  const sk = Object.fromEntries(r.skipped.map((s) => [s.taskId, s]));
  assert.equal(sk['M-A2'].reason, 'cooling');
  assert.equal(sk['M-A2'].wakeAt, NOW + 2 * H, '安全实现只等 claude');
  assert.equal(sk['M-B1'].reason, 'cooling');
  assert.equal(sk['M-B1'].wakeAt, NOW + 1 * H);
  assert.equal(r.wakeAt, NOW + 1 * H);
});

test('L18 no_eligible 的 wakeAt 为 null，不影响总 wakeAt', () => {
  const c = cfg((x) => { x.roles.security.implement = ['deepseek:build']; });
  const p = cooling({ gemini: NOW + 4 * H, claude: NOW + 5 * H, codex: NOW + 6 * H });
  const r = planTick({ ready: [{ id: 'M-A2' }, { id: 'M-B1' }], history: { 'M-A2': { testsLocked: true } }, config: c, pools: p, nowMs: NOW });
  const sk = Object.fromEntries(r.skipped.map((s) => [s.taskId, s]));
  assert.equal(sk['M-A2'].reason, 'no_eligible');
  assert.equal(sk['M-A2'].wakeAt, null);
  assert.equal(r.wakeAt, NOW + 4 * H);
  const r2 = planTick({ ready: [{ id: 'M-A2' }], history: { 'M-A2': { testsLocked: true } }, config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r2.wakeAt, null);
});

test('L19 hostFamilies 传给 chooseAgent：只派本机可用的家族', () => {
  const r = planTick({ ready: [{ id: 'M-B1' }, { id: 'M-B2' }], config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, hostFamilies: ['codex'] });
  assert.ok(r.dispatch.length >= 1);
  assert.ok(r.dispatch.every((d) => d.family === 'codex'));
  const r2 = planTick({ ready: [{ id: 'M-A2' }], history: { 'M-A2': { testsLocked: true } }, config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, hostFamilies: ['codex', 'gemini'] });
  assert.deepEqual(r2.dispatch, []);
  assert.equal(r2.skipped[0].reason, 'no_eligible');
});

test('L20 硬规则在计划层同样生效：评审不派给实现方与 DeepSeek，实现不派给测试作者', () => {
  const c = cfg((x) => { x.maxConcurrent = 10; x.roles.review.review = ['deepseek:build', 'codex:strong', 'gemini:strong']; });
  const r = planTick({
    ready: [{ id: 'XR-M-B1', title: '交叉评审 M-B1（实现 codex）' }, { id: 'M-B7' }],
    history: { 'M-B7': { testsLocked: true, testAuthor: 'deepseek' } },
    config: c, pools: EMPTY, nowMs: NOW,
  });
  const xr = r.dispatch.find((d) => d.taskId === 'XR-M-B1');
  assert.equal(xr.family, 'gemini');
  assert.equal(xr.role, 'review');
  const b7 = r.dispatch.find((d) => d.taskId === 'M-B7');
  assert.equal(b7.family, 'codex');
  assert.equal(b7.role, 'implement');
});

test('L21 不修改入参（深冻结的 ready、running、config、pools、history 也能工作）', () => {
  const args = deepFreeze({
    ready: [{ id: 'M-B1' }, { id: 'M-B2' }, { id: 'FRZ-07' }],
    running: [{ taskId: 'M-Z1', family: 'gemini' }],
    config: structuredClone(DEFAULT_CONFIG), pools: cooling({ codex: NOW + H }), nowMs: NOW,
    history: { 'M-B2': { testsLocked: true } }, fanout: { 'M-B1': 2 },
  });
  const r = planTick(args);
  assert.equal(r.dispatch.length, 2);
});

test('L22 空 ready 返回空计划', () => {
  assert.deepEqual(planTick({ ready: [], config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW }), { dispatch: [], skipped: [], wakeAt: null });
});
