// tools/eng/tests/eng13-conductor-routing.test.mjs
//
// ENG-13 调度器 · 第 2 节路由：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 1–3 节。
// 覆盖 classifyTask、placementOf、implementerOfReview、roleFor、chooseAgent 与硬规则 H1–H5、
// cooling 与 no_eligible 的区分及 wakeAt。时间一律传常量 NOW。

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from '../conductor/defaults.mjs';
import { classifyTask, placementOf, implementerOfReview, roleFor, chooseAgent } from '../conductor/routing.mjs';

const NOW = Date.parse('2026-11-29T08:00:00.000Z');
const H = 3600_000;
const clone = (o) => structuredClone(o);
const cfg = (mut) => { const c = clone(DEFAULT_CONFIG); if (mut) mut(c); return c; };
const EMPTY = { pools: {} };
const cooling = (map) => ({ pools: Object.fromEntries(Object.entries(map).map(([f, until]) => [f, { cooldownUntil: until }])) });
const today = new Date(NOW).toISOString().slice(0, 10);
const month = today.slice(0, 7);

function deepFreeze(o) {
  if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}

function pick(r) { return { family: r.family, tier: r.tier, model: r.model }; }

// ---------------------------------------------------------------------------
// classifyTask
// ---------------------------------------------------------------------------

test('R1 classifyTask：kind=review 或 XR- 前缀优先判为 review（先于 security）', () => {
  const c = DEFAULT_CONFIG;
  assert.equal(classifyTask({ id: 'XR-M-A2', title: '交叉评审 M-A2' }, c), 'review');
  assert.equal(classifyTask({ id: 'XR-ENG-12' }, c), 'review');
  assert.equal(classifyTask({ id: 'M-A2', kind: 'review' }, c), 'review');
});

test('R2 classifyTask：security 名单先于 frontend、e2e、infra', () => {
  const c = DEFAULT_CONFIG;
  assert.equal(classifyTask({ id: 'M-A2' }, c), 'security');
  assert.equal(classifyTask({ id: 'FRZ-04' }, c), 'security');
  assert.equal(classifyTask({ id: 'CH-2' }, c), 'security', 'CH-2 在 security 名单里，先于 CH- 的 e2e 规则');
  const c2 = cfg((x) => { x.categories.security.push('ENG-77'); x.categories.frontend.push('ENG-77'); });
  assert.equal(classifyTask({ id: 'ENG-77' }, c2), 'security');
});

test('R3 classifyTask：frontend 名单先于 infra（ENG-10 是前端）', () => {
  assert.equal(classifyTask({ id: 'FRZ-09' }, DEFAULT_CONFIG), 'frontend');
  assert.equal(classifyTask({ id: 'ENG-10', kind: 'infra' }, DEFAULT_CONFIG), 'frontend');
  assert.equal(classifyTask({ id: 'M-C3' }, DEFAULT_CONFIG), 'frontend');
});

test('R4 classifyTask：CH- 前缀（不在 security 名单）判为 e2e，先于 lowrisk 与 infra', () => {
  assert.equal(classifyTask({ id: 'CH-1', kind: 'chain' }, DEFAULT_CONFIG), 'e2e');
  assert.equal(classifyTask({ id: 'CH-3' }, DEFAULT_CONFIG), 'e2e');
  const c = cfg((x) => { x.categories.lowrisk.push('CH-9'); });
  assert.equal(classifyTask({ id: 'CH-9', kind: 'infra' }, c), 'e2e');
});

test('R5 classifyTask：kind=infra、ENG- 或 M-J 前缀判为 infra，先于 lowrisk', () => {
  assert.equal(classifyTask({ id: 'ENG-13' }, DEFAULT_CONFIG), 'infra');
  assert.equal(classifyTask({ id: 'M-J1' }, DEFAULT_CONFIG), 'infra');
  assert.equal(classifyTask({ id: 'M-X1', kind: 'infra' }, DEFAULT_CONFIG), 'infra');
  const c = cfg((x) => { x.categories.lowrisk.push('ENG-99', 'M-J7'); });
  assert.equal(classifyTask({ id: 'ENG-99' }, c), 'infra');
  assert.equal(classifyTask({ id: 'M-J7' }, c), 'infra');
});

test('R6 classifyTask：lowrisk 名单与其余默认为 backend', () => {
  assert.equal(classifyTask({ id: 'M-B7' }, DEFAULT_CONFIG), 'lowrisk');
  assert.equal(classifyTask({ id: 'M-G4' }, DEFAULT_CONFIG), 'lowrisk');
  assert.equal(classifyTask({ id: 'M-B1' }, DEFAULT_CONFIG), 'backend');
  assert.equal(classifyTask({ id: 'PKG-13', kind: 'feature' }, DEFAULT_CONFIG), 'backend');
  // 前缀必须在开头：中间含 ENG-、CH- 不算
  assert.equal(classifyTask({ id: 'M-ENG-1' }, DEFAULT_CONFIG), 'backend');
  assert.equal(classifyTask({ id: 'M-CH-1' }, DEFAULT_CONFIG), 'backend');
});

test('R7 classifyTask：名单来自传入的 config，而不是写死的默认名单', () => {
  const c = cfg((x) => { x.categories.security = []; x.categories.lowrisk = []; });
  assert.equal(classifyTask({ id: 'M-A2' }, c), 'backend');
  assert.equal(classifyTask({ id: 'M-B7' }, c), 'backend');
  const c2 = cfg((x) => { x.categories.security = ['M-B1']; });
  assert.equal(classifyTask({ id: 'M-B1' }, c2), 'security');
});

// ---------------------------------------------------------------------------
// placementOf / implementerOfReview / roleFor
// ---------------------------------------------------------------------------

test('R8 placementOf：按 config.placement 取值，缺省为 cloud', () => {
  assert.equal(placementOf({ id: 'FRZ-09' }, DEFAULT_CONFIG), 'local-only');
  assert.equal(placementOf({ id: 'ENG-10' }, DEFAULT_CONFIG), 'local-only');
  assert.equal(placementOf({ id: 'FRZ-07' }, DEFAULT_CONFIG), 'heavy');
  assert.equal(placementOf({ id: 'M-B1' }, DEFAULT_CONFIG), 'cloud');
  const c = cfg((x) => { x.placement['M-B1'] = 'real-db'; });
  assert.equal(placementOf({ id: 'M-B1' }, c), 'real-db');
});

test('R9 implementerOfReview：从 XR 标题的「实现 <家族>」取实现方', () => {
  assert.equal(implementerOfReview({ id: 'XR-ENG-12', title: '交叉评审 ENG-12（实现 claude → 评审须为 gemini 或 codex）' }), 'claude');
  assert.equal(implementerOfReview({ id: 'XR-M-B1', title: '交叉评审 M-B1（实现codex）' }), 'codex');
  assert.equal(implementerOfReview({ id: 'XR-M-B2', title: '交叉评审 M-B2（实现  gemini）' }), 'gemini');
});

test('R10 implementerOfReview：取不到时返回 null', () => {
  assert.equal(implementerOfReview({ id: 'XR-M-B1', title: '交叉评审 M-B1' }), null);
  assert.equal(implementerOfReview({ id: 'XR-M-B1', title: '' }), null);
  assert.equal(implementerOfReview({ id: 'XR-M-B1' }), null);
});

test('R11 roleFor：review 类别恒为 review；否则看 history.testsLocked', () => {
  assert.equal(roleFor({ id: 'XR-M-B1' }, DEFAULT_CONFIG, undefined), 'review');
  assert.equal(roleFor({ id: 'XR-M-B1' }, DEFAULT_CONFIG, { testsLocked: true }), 'review');
  assert.equal(roleFor({ id: 'M-B1' }, DEFAULT_CONFIG, undefined), 'test');
  assert.equal(roleFor({ id: 'M-B1' }, DEFAULT_CONFIG, {}), 'test');
  assert.equal(roleFor({ id: 'M-B1' }, DEFAULT_CONFIG, { testsLocked: false }), 'test');
  assert.equal(roleFor({ id: 'M-B1' }, DEFAULT_CONFIG, { testsLocked: true }), 'implement');
  assert.equal(roleFor({ id: 'M-A2' }, DEFAULT_CONFIG, { testsLocked: true }), 'implement');
});

// ---------------------------------------------------------------------------
// chooseAgent：正常路径
// ---------------------------------------------------------------------------

test('R12 chooseAgent：按候选顺序返回第一个合格可用的 { family, tier, model }', () => {
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.deepEqual(pick(r), { family: 'gemini', tier: 'strong', model: DEFAULT_CONFIG.pools.gemini.models.strong });
  const r2 = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.deepEqual(pick(r2), { family: 'codex', tier: 'build', model: DEFAULT_CONFIG.pools.codex.models.build });
  const r3 = chooseAgent({ task: { id: 'M-A2' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.deepEqual(pick(r3), { family: 'claude', tier: 'strong', model: 'claude-opus-5-5' });
  const r4 = chooseAgent({ task: { id: 'FRZ-09' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.deepEqual(pick(r4), { family: 'claude', tier: 'build', model: 'claude-sonnet-5-5' });
});

test('R13 chooseAgent：lowrisk 实现首选 DeepSeek（已批准）', () => {
  const r = chooseAgent({ task: { id: 'M-B7' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.deepEqual(pick(r), { family: 'deepseek', tier: 'build', model: DEFAULT_CONFIG.pools.deepseek.models.build });
});

test('R14 chooseAgent：model 取自传入 config 的 pools[家族].models[档位]', () => {
  const c = cfg((x) => { x.pools.gemini.models.strong = 'gemini-test-zz'; });
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r.model, 'gemini-test-zz');
});

test('R15 chooseAgent：review 类别无论传入的 role 是什么都按 review 候选表选', () => {
  const task = { id: 'XR-M-B1', title: '交叉评审 M-B1（实现 claude）' };
  for (const role of ['review', 'test', 'implement']) {
    const r = chooseAgent({ task, role, config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
    assert.equal(r.family, 'codex', `role=${role}`);
    assert.equal(r.tier, 'strong');
  }
});

test('R16 chooseAgent：不修改入参（config、pools、history 深冻结也能正常工作）', () => {
  const c = deepFreeze(clone(DEFAULT_CONFIG));
  const p = deepFreeze(cooling({ gemini: NOW + H }));
  const h = deepFreeze({ implementer: 'claude' });
  const r = chooseAgent({ task: deepFreeze({ id: 'M-B1' }), role: 'test', config: c, pools: p, nowMs: NOW, history: h });
  assert.equal(r.family, 'codex');
});

// ---------------------------------------------------------------------------
// H1 评审
// ---------------------------------------------------------------------------

test('R17 H1：评审排除标题里的实现方家族', () => {
  const r = chooseAgent({ task: { id: 'XR-M-B1', title: '交叉评审 M-B1（实现 codex）' }, role: 'review', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.equal(r.family, 'gemini');
});

test('R18 H1：评审排除 history.implementer 的家族', () => {
  const r = chooseAgent({ task: { id: 'XR-M-B1', title: '交叉评审 M-B1' }, role: 'review', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: { implementer: 'codex' } });
  assert.equal(r.family, 'gemini');
  const r2 = chooseAgent({ task: { id: 'XR-M-B1' }, role: 'review', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: { implementer: 'gemini' } });
  assert.equal(r2.family, 'codex');
});

test('R19 H1：非 review 类别的任务以 review 角色选人时同样排除实现方', () => {
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'review', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: { implementer: 'codex' } });
  assert.equal(r.family, 'claude', 'backend.review = codex, claude, gemini，排除 codex 后是 claude');
});

test('R20 H1：评审永远排除 DeepSeek，即使配置把它放在候选首位', () => {
  const c = cfg((x) => { x.roles.review.review = ['deepseek:build', 'claude:strong']; x.roles.backend.review = ['deepseek:build', 'gemini:strong']; });
  const r = chooseAgent({ task: { id: 'XR-M-B1', title: '交叉评审 M-B1（实现 codex）' }, role: 'review', config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r.family, 'claude');
  const r2 = chooseAgent({ task: { id: 'M-B1' }, role: 'review', config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r2.family, 'gemini');
});

test('R21 H1：评审候选只剩 DeepSeek 与实现方时不跳出候选表，返回 no_eligible', () => {
  const c = cfg((x) => { x.roles.review.review = ['deepseek:build', 'codex:strong']; });
  const r = chooseAgent({ task: { id: 'XR-M-B1', title: '交叉评审 M-B1（实现 codex）' }, role: 'review', config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r.family, null);
  assert.equal(r.reason, 'no_eligible');
  assert.equal(r.wakeAt, null);
});

// ---------------------------------------------------------------------------
// H2 / H3
// ---------------------------------------------------------------------------

test('R22 H2：实现排除测试作者的家族', () => {
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: { testAuthor: 'codex', testsLocked: true } });
  assert.deepEqual(pick(r), { family: 'claude', tier: 'build', model: 'claude-sonnet-5-5' });
  const r2 = chooseAgent({ task: { id: 'M-A2' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: { testAuthor: 'claude' } });
  assert.equal(r2.family, null, '安全类实现只有 claude，测试作者是 claude 时宁可不派');
  assert.equal(r2.reason, 'no_eligible');
});

test('R23 H2：同一家族的不同档位也一并排除（按家族而不是按候选项）', () => {
  const r = chooseAgent({ task: { id: 'FRZ-09' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: { testAuthor: 'claude' } });
  assert.equal(r.family, null);
  assert.equal(r.reason, 'no_eligible');
});

test('R24 H3：写测试排除已知实现方的家族；未知时不排除', () => {
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: { implementer: 'gemini' } });
  assert.equal(r.family, 'claude');
  const r2 = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: {} });
  assert.equal(r2.family, 'gemini');
});

test('R25 H2/H3 只作用于各自角色：写测试不排除 testAuthor，实现不排除 implementer', () => {
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: { testAuthor: 'gemini' } });
  assert.equal(r.family, 'gemini');
  const r2 = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, history: { implementer: 'codex' } });
  assert.equal(r2.family, 'codex');
});

// ---------------------------------------------------------------------------
// H4 安全类
// ---------------------------------------------------------------------------

test('R26 H4：安全类任何角色都排除 DeepSeek（配置把它放首位也不行）', () => {
  const c = cfg((x) => {
    x.roles.security.implement = ['deepseek:build', 'claude:strong'];
    x.roles.security.test = ['deepseek:build', 'gemini:strong'];
  });
  const r = chooseAgent({ task: { id: 'M-A2' }, role: 'implement', config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r.family, 'claude');
  const r2 = chooseAgent({ task: { id: 'M-E2' }, role: 'test', config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r2.family, 'gemini');
});

test('R27 H4：安全类候选只有 DeepSeek 时不降级到别的家族', () => {
  const c = cfg((x) => { x.roles.security.implement = ['deepseek:build']; });
  const r = chooseAgent({ task: { id: 'M-A2' }, role: 'implement', config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r.family, null);
  assert.equal(r.reason, 'no_eligible');
  assert.equal(r.wakeAt, null);
});

test('R28 H4：非安全类任务 DeepSeek 照常可用（对照组）', () => {
  const c = cfg((x) => { x.roles.backend.implement = ['deepseek:build']; });
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r.family, 'deepseek');
});

// ---------------------------------------------------------------------------
// H5 不可用
// ---------------------------------------------------------------------------

test('R29 H5：pools 里家族不存在或 enabled=false 时跳过', () => {
  const c = cfg((x) => { x.pools.codex.enabled = false; });
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: c, pools: EMPTY, nowMs: NOW });
  assert.equal(r.family, 'claude');
  const c2 = cfg((x) => { delete x.pools.codex; });
  const r2 = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: c2, pools: EMPTY, nowMs: NOW });
  assert.equal(r2.family, 'claude');
});

test('R30 H5：DeepSeek 未获批准（false、缺失或非布尔 true）时跳过', () => {
  for (const mut of [(x) => { x.approvals.deepseek = false; }, (x) => { delete x.approvals.deepseek; }, (x) => { x.approvals.deepseek = 'true'; }, (x) => { x.approvals = {}; }]) {
    const r = chooseAgent({ task: { id: 'M-B7' }, role: 'implement', config: cfg(mut), pools: EMPTY, nowMs: NOW });
    assert.equal(r.family, 'codex');
  }
});

test('R31 H5：hostFamilies 给出时只用其中的家族；缺省不限制', () => {
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, hostFamilies: ['claude', 'gemini'] });
  assert.equal(r.family, 'claude');
  const r2 = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW, hostFamilies: [] });
  assert.equal(r2.family, null);
  assert.equal(r2.reason, 'no_eligible');
  const r3 = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: DEFAULT_CONFIG, pools: EMPTY, nowMs: NOW });
  assert.equal(r3.family, 'codex');
});

test('R32 H5：档位在 models 里没有型号时跳过该候选', () => {
  const c = cfg((x) => {
    x.roles.backend.implement = ['deepseek:strong', 'codex:nosuch', 'claude:build'];
    delete x.pools.deepseek.models.strong;
  });
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'implement', config: c, pools: EMPTY, nowMs: NOW });
  assert.deepEqual(pick(r), { family: 'claude', tier: 'build', model: 'claude-sonnet-5-5' });
});

test('R33 H5：超预算的 DeepSeek 跳过，换下一个候选', () => {
  const p = { pools: { deepseek: { spend: { day: { [today]: 3 }, month: { [month]: 3 } } } } };
  const r = chooseAgent({ task: { id: 'M-B7' }, role: 'implement', config: DEFAULT_CONFIG, pools: p, nowMs: NOW });
  assert.equal(r.family, 'codex');
});

test('R34 H5：冷却中的家族跳过；cooldownUntil 恰等于 nowMs 视为已结束', () => {
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: DEFAULT_CONFIG, pools: cooling({ gemini: NOW + H }), nowMs: NOW });
  assert.equal(r.family, 'claude');
  const r2 = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: DEFAULT_CONFIG, pools: cooling({ gemini: NOW }), nowMs: NOW });
  assert.equal(r2.family, 'gemini');
  const r3 = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: DEFAULT_CONFIG, pools: cooling({ gemini: NOW - 1 }), nowMs: NOW });
  assert.equal(r3.family, 'gemini');
});

// ---------------------------------------------------------------------------
// cooling 与 no_eligible
// ---------------------------------------------------------------------------

test('R35 全部候选只因冷却不可用 → cooling，wakeAt 为其中最早的 cooldownUntil', () => {
  const p = cooling({ gemini: NOW + 3 * H, claude: NOW + 1 * H, codex: NOW + 2 * H });
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: DEFAULT_CONFIG, pools: p, nowMs: NOW });
  assert.equal(r.family, null);
  assert.equal(r.reason, 'cooling');
  assert.equal(r.wakeAt, NOW + 1 * H);
});

test('R36 安全类唯一候选冷却 → cooling（等待而不降级）', () => {
  const r = chooseAgent({ task: { id: 'M-A2' }, role: 'implement', config: DEFAULT_CONFIG, pools: cooling({ claude: NOW + 2 * H }), nowMs: NOW });
  assert.equal(r.family, null);
  assert.equal(r.reason, 'cooling');
  assert.equal(r.wakeAt, NOW + 2 * H);
});

test('R37 冷却中但另有条件不满足（hostFamilies 不含）不算 cooling → no_eligible', () => {
  const r = chooseAgent({ task: { id: 'M-A2' }, role: 'implement', config: DEFAULT_CONFIG, pools: cooling({ claude: NOW + 2 * H }), nowMs: NOW, hostFamilies: ['codex'] });
  assert.equal(r.family, null);
  assert.equal(r.reason, 'no_eligible');
  assert.equal(r.wakeAt, null);
});

test('R38 冷却中但被硬规则排除的家族不参与 wakeAt；只看“只因冷却”的候选', () => {
  // review 候选 codex、gemini、claude；codex 是实现方（被 H1 排除）且冷却到 +1h；gemini 只因冷却到 +3h；claude 停用
  const c = cfg((x) => { x.pools.claude.enabled = false; });
  const p = cooling({ codex: NOW + 1 * H, gemini: NOW + 3 * H });
  const r = chooseAgent({ task: { id: 'XR-M-B1', title: '交叉评审 M-B1（实现 codex）' }, role: 'review', config: c, pools: p, nowMs: NOW });
  assert.equal(r.family, null);
  assert.equal(r.reason, 'cooling');
  assert.equal(r.wakeAt, NOW + 3 * H);
});

test('R39 被硬规则排除的家族即使冷却也不会让结果变成 cooling', () => {
  const c = cfg((x) => { x.pools.claude.enabled = false; x.pools.gemini.enabled = false; });
  const p = cooling({ codex: NOW + 1 * H });
  const r = chooseAgent({ task: { id: 'XR-M-B1', title: '交叉评审 M-B1（实现 codex）' }, role: 'review', config: c, pools: p, nowMs: NOW });
  assert.equal(r.family, null);
  assert.equal(r.reason, 'no_eligible');
  assert.equal(r.wakeAt, null);
});

test('R40 冷却叠加超预算不算“只因冷却” → no_eligible；单纯超预算也是 no_eligible', () => {
  const c = cfg((x) => { x.roles.lowrisk.implement = ['deepseek:build']; });
  const over = { day: { [today]: 5 }, month: { [month]: 5 } };
  const r = chooseAgent({ task: { id: 'M-B7' }, role: 'implement', config: c, pools: { pools: { deepseek: { cooldownUntil: NOW + H, spend: over } } }, nowMs: NOW });
  assert.equal(r.reason, 'no_eligible');
  assert.equal(r.wakeAt, null);
  const r2 = chooseAgent({ task: { id: 'M-B7' }, role: 'implement', config: c, pools: { pools: { deepseek: { spend: over } } }, nowMs: NOW });
  assert.equal(r2.family, null);
  assert.equal(r2.reason, 'no_eligible');
  assert.equal(r2.wakeAt, null);
});

test('R41 冷却中的 DeepSeek 若未获批准，不算 cooling', () => {
  const c = cfg((x) => { x.roles.lowrisk.implement = ['deepseek:build']; x.approvals.deepseek = false; });
  const r = chooseAgent({ task: { id: 'M-B7' }, role: 'implement', config: c, pools: cooling({ deepseek: NOW + H }), nowMs: NOW });
  assert.equal(r.reason, 'no_eligible');
  assert.equal(r.wakeAt, null);
});

test('R42 有候选可用时即使别的候选冷却也直接返回可用者（不返回 reason）', () => {
  const r = chooseAgent({ task: { id: 'M-B1' }, role: 'test', config: DEFAULT_CONFIG, pools: cooling({ gemini: NOW + H, claude: NOW + H }), nowMs: NOW });
  assert.equal(r.family, 'codex');
  assert.equal(r.tier, 'strong');
});
