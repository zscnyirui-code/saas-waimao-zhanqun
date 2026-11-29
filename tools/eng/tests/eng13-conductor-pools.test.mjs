// tools/eng/tests/eng13-conductor-pools.test.mjs
//
// ENG-13 调度器 · 第 3 节额度池：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 3 节。时间一律传常量 NOW，不读时钟。
// 额度用完只冷却、等重置；所有函数返回新对象、不修改入参。

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from '../conductor/defaults.mjs';
import { isQuotaText, parseResetAt, coolDown, recordSpend, overBudget, isAvailable, earliestWake } from '../conductor/pools.mjs';

const NOW = Date.parse('2026-11-29T08:00:00.000Z');
const S = 1000, M = 60_000, H = 3600_000, D = 24 * H;
const DEF_CD = 5 * H;

function deepFreeze(o) {
  if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}

// ---------------------------------------------------------------------------
// isQuotaText
// ---------------------------------------------------------------------------

test('P1 isQuotaText：规格列出的每种模式都命中', () => {
  const hits = [
    'HTTP 429 Too Many Requests',
    'error: 429',
    'rate limit hit',
    'rate_limit_error',
    'Rate-Limit exceeded',
    'ratelimit',
    'You have reached your usage limit',
    'quota exceeded for this project',
    'Quota Exhausted',
    'you exceeded your quota',
    'You exceeded quota',
    'RESOURCE_EXHAUSTED',
    'code: insufficient_quota',
    'Limit reached, please wait',
    '本月额度已用完',
    '触发限流，请稍后',
  ];
  for (const t of hits) assert.equal(isQuotaText(t), true, `应命中：${t}`);
});

test('P2 isQuotaText：不区分大小写', () => {
  assert.equal(isQuotaText('RATE LIMIT'), true);
  assert.equal(isQuotaText('Usage Limit'), true);
  assert.equal(isQuotaText('resource_exhausted'), true);
  assert.equal(isQuotaText('INSUFFICIENT_QUOTA'), true);
  assert.equal(isQuotaText('LIMIT REACHED'), true);
});

test('P3 isQuotaText：429 必须是独立的词', () => {
  assert.equal(isQuotaText('listening on port 14290'), false);
  assert.equal(isQuotaText('id=4291'), false);
  assert.equal(isQuotaText('a1429b'), false);
  assert.equal(isQuotaText('status=429;'), true);
});

test('P4 isQuotaText：空、非字符串与普通错误为假', () => {
  for (const v of ['', undefined, null, 429, {}, [], true]) assert.equal(isQuotaText(v), false, `应为假：${String(v)}`);
  assert.equal(isQuotaText('TypeError: cannot read properties of undefined'), false);
  assert.equal(isQuotaText('quota is fine'), false);
  assert.equal(isQuotaText('the limit was not reached'), false);
});

// ---------------------------------------------------------------------------
// parseResetAt
// ---------------------------------------------------------------------------

test('P5 parseResetAt 格式 1：关键词后 40 字符内带 Z 或偏移的 ISO 时间', () => {
  assert.equal(parseResetAt('Your limit will reset at 2026-11-29T13:00:00Z', NOW), Date.parse('2026-11-29T13:00:00Z'));
  assert.equal(parseResetAt('blocked until 2026-11-29T10:30:00.000Z.', NOW), Date.parse('2026-11-29T10:30:00.000Z'));
  assert.equal(parseResetAt('retry at 2026-11-29T18:00:00+08:00', NOW), Date.parse('2026-11-29T10:00:00Z'));
  assert.equal(parseResetAt('available after 2026-11-30T01:00:00-05:00', NOW), Date.parse('2026-11-30T06:00:00Z'));
  assert.equal(parseResetAt('Usage limit. RESET AT 2026-11-29T13:00:00Z', NOW), Date.parse('2026-11-29T13:00:00Z'), '关键词不区分大小写');
});

test('P6 parseResetAt 格式 1：不带时区的 ISO 时间、或离关键词超过 40 字符的时间不采用', () => {
  assert.equal(parseResetAt('reset at 2026-11-29T13:00:00', NOW), null);
  const far = 'reset ' + 'x'.repeat(60) + ' 2026-11-29T13:00:00Z';
  assert.equal(parseResetAt(far, NOW), null);
  assert.equal(parseResetAt('logged 2026-11-29T13:00:00Z something', NOW), null, '没有关键词');
});

test('P7 parseResetAt 格式 2：Retry-After 秒数与 retry after N seconds', () => {
  assert.equal(parseResetAt('HTTP/1.1 429\nRetry-After: 120', NOW), NOW + 120 * S);
  assert.equal(parseResetAt('Retry-After:3600', NOW), NOW + 3600 * S);
  assert.equal(parseResetAt('please retry after 30 seconds', NOW), NOW + 30 * S);
  assert.equal(parseResetAt('please retry after 1 second', NOW), NOW + 1 * S);
});

test('P8 parseResetAt 格式 3：try again / reset(s) / available in + 时长', () => {
  assert.equal(parseResetAt('try again in 2h 30m', NOW), NOW + 2 * H + 30 * M);
  assert.equal(parseResetAt('resets in 45m', NOW), NOW + 45 * M);
  assert.equal(parseResetAt('Try again in 90 seconds', NOW), NOW + 90 * S);
  assert.equal(parseResetAt('reset in 3 hours', NOW), NOW + 3 * H);
  assert.equal(parseResetAt('available in 1 hour 5 minutes', NOW), NOW + 1 * H + 5 * M);
});

test('P9 parseResetAt 格式 3：各单位写法 h/hr/hour(s)、m/min/minute(s)、s/sec/second(s)', () => {
  const cases = [
    ['1h', H], ['2hr', 2 * H], ['1 hour', H], ['4 hours', 4 * H],
    ['7m', 7 * M], ['8 min', 8 * M], ['1 minute', M], ['12 minutes', 12 * M],
    ['30s', 30 * S], ['20 sec', 20 * S], ['1 second', S], ['59 seconds', 59 * S],
    ['1h 1m 1s', H + M + S],
  ];
  for (const [txt, ms] of cases) assert.equal(parseResetAt(`try again in ${txt}`, NOW), NOW + ms, txt);
});

test('P10 parseResetAt：都没有时返回 null', () => {
  assert.equal(parseResetAt('rate limit exceeded', NOW), null);
  assert.equal(parseResetAt('', NOW), null);
  assert.equal(parseResetAt('try again later', NOW), null);
});

test('P11 parseResetAt：结果不晚于 nowMs（过去或恰好此刻）时返回 null', () => {
  assert.equal(parseResetAt('reset at 2026-11-29T07:00:00Z', NOW), null);
  assert.equal(parseResetAt('reset at 2026-11-29T08:00:00Z', NOW), null);
  assert.equal(parseResetAt('Retry-After: 0', NOW), null);
});

test('P12 parseResetAt：晚于 nowMs + 7 天返回 null；恰好 7 天仍有效', () => {
  assert.equal(parseResetAt('reset at 2026-12-07T08:00:00Z', NOW), null, '8 天');
  assert.equal(parseResetAt('reset at 2026-12-06T08:00:01Z', NOW), null, '7 天零 1 秒');
  assert.equal(parseResetAt('reset at 2026-12-06T08:00:00Z', NOW), NOW + 7 * D, '恰好 7 天');
  assert.equal(parseResetAt(`Retry-After: ${8 * 24 * 3600}`, NOW), null);
  assert.equal(parseResetAt('try again in 200 hours', NOW), null);
  assert.equal(parseResetAt('try again in 168 hours', NOW), NOW + 7 * D);
});

test('P13 parseResetAt：ISO 优先于其后同文本里的时长', () => {
  const t = 'usage limit; resets at 2026-11-29T12:00:00Z (try again in 45m)';
  assert.equal(parseResetAt(t, NOW), Date.parse('2026-11-29T12:00:00Z'));
});

// ---------------------------------------------------------------------------
// coolDown
// ---------------------------------------------------------------------------

test('P14 coolDown：从文本解析重置时间，quotaHits 加 1，lastQuotaAt = nowMs', () => {
  const s0 = deepFreeze({ pools: {} });
  const s1 = coolDown(s0, 'claude', { nowMs: NOW, text: 'try again in 2h', defaultCooldownMs: DEF_CD });
  assert.equal(s1.pools.claude.cooldownUntil, NOW + 2 * H);
  assert.equal(s1.pools.claude.quotaHits, 1);
  assert.equal(s1.pools.claude.lastQuotaAt, NOW);
  assert.deepEqual(s0, { pools: {} }, '不修改入参');
  const s2 = coolDown(s1, 'claude', { nowMs: NOW + M, text: 'try again in 3h', defaultCooldownMs: DEF_CD });
  assert.equal(s2.pools.claude.quotaHits, 2);
  assert.equal(s2.pools.claude.lastQuotaAt, NOW + M);
  assert.equal(s2.pools.claude.cooldownUntil, NOW + M + 3 * H);
});

test('P15 coolDown：解析不出时用 nowMs + defaultCooldownMs', () => {
  const s = coolDown({ pools: {} }, 'codex', { nowMs: NOW, text: 'rate limit', defaultCooldownMs: DEF_CD });
  assert.equal(s.pools.codex.cooldownUntil, NOW + DEF_CD);
  const s2 = coolDown({ pools: {} }, 'codex', { nowMs: NOW, defaultCooldownMs: 1234 });
  assert.equal(s2.pools.codex.cooldownUntil, NOW + 1234);
  const s3 = coolDown({ pools: {} }, 'codex', { nowMs: NOW, text: 'reset at 2027-06-01T00:00:00Z', defaultCooldownMs: DEF_CD });
  assert.equal(s3.pools.codex.cooldownUntil, NOW + DEF_CD, '超过 7 天的时间不采用，回落到默认冷却');
});

test('P16 coolDown：不缩短已有的更晚冷却', () => {
  const s0 = deepFreeze({ pools: { gemini: { cooldownUntil: NOW + 10 * H, quotaHits: 4, lastQuotaAt: NOW - H } } });
  const s1 = coolDown(s0, 'gemini', { nowMs: NOW, text: 'try again in 1h', defaultCooldownMs: DEF_CD });
  assert.equal(s1.pools.gemini.cooldownUntil, NOW + 10 * H);
  assert.equal(s1.pools.gemini.quotaHits, 5);
  assert.equal(s1.pools.gemini.lastQuotaAt, NOW);
  assert.equal(s0.pools.gemini.quotaHits, 4);
});

test('P17 coolDown：不改其他家族，保留本家族的 spend', () => {
  const spend = { day: { '2026-11-29': 1 }, month: { '2026-11': 1 } };
  const s0 = deepFreeze({ pools: { codex: { cooldownUntil: NOW + H, quotaHits: 1 }, deepseek: { spend } } });
  const s1 = coolDown(s0, 'deepseek', { nowMs: NOW, text: '', defaultCooldownMs: DEF_CD });
  assert.deepEqual(s1.pools.codex, { cooldownUntil: NOW + H, quotaHits: 1 });
  assert.deepEqual(s1.pools.deepseek.spend, spend);
  assert.equal(s1.pools.deepseek.cooldownUntil, NOW + DEF_CD);
  assert.notEqual(s1, s0);
});

test('P18 coolDown：重放同一次额度事件（同一 nowMs、同一文本）不会延长冷却', () => {
  let s = { pools: {} };
  for (let i = 0; i < 3; i++) s = coolDown(s, 'claude', { nowMs: NOW, text: 'try again in 2h', defaultCooldownMs: DEF_CD });
  assert.equal(s.pools.claude.cooldownUntil, NOW + 2 * H);
});

// ---------------------------------------------------------------------------
// recordSpend / overBudget
// ---------------------------------------------------------------------------

test('P19 recordSpend：按 UTC 日期与年月累加，不修改入参', () => {
  const s0 = deepFreeze({ pools: {} });
  const s1 = recordSpend(s0, 'deepseek', 1.5, NOW);
  const s2 = recordSpend(s1, 'deepseek', 1.25, NOW + H);
  assert.equal(s2.pools.deepseek.spend.day['2026-11-29'], 2.75);
  assert.equal(s2.pools.deepseek.spend.month['2026-11'], 2.75);
  assert.equal(s1.pools.deepseek.spend.day['2026-11-29'], 1.5, '旧对象不变');
  assert.deepEqual(s0, { pools: {} });
});

test('P20 recordSpend：日期按 UTC 而不是本地时区切换', () => {
  // 2026-11-30T23:30Z：上海已是 12-01，UTC 仍是 11-30
  const t1 = Date.parse('2026-11-30T23:30:00Z');
  const t2 = Date.parse('2026-12-01T00:30:00Z');
  let s = recordSpend({ pools: {} }, 'deepseek', 1, t1);
  s = recordSpend(s, 'deepseek', 2, t2);
  assert.equal(s.pools.deepseek.spend.day['2026-11-30'], 1);
  assert.equal(s.pools.deepseek.spend.day['2026-12-01'], 2);
  assert.equal(s.pools.deepseek.spend.month['2026-11'], 1);
  assert.equal(s.pools.deepseek.spend.month['2026-12'], 2);
});

test('P21 recordSpend：不改其他家族与本家族的冷却字段', () => {
  const s0 = deepFreeze({ pools: { claude: { cooldownUntil: NOW + H }, deepseek: { cooldownUntil: NOW + 2 * H, quotaHits: 3 } } });
  const s1 = recordSpend(s0, 'deepseek', 0.5, NOW);
  assert.deepEqual(s1.pools.claude, { cooldownUntil: NOW + H });
  assert.equal(s1.pools.deepseek.cooldownUntil, NOW + 2 * H);
  assert.equal(s1.pools.deepseek.quotaHits, 3);
});

test('P22 overBudget：日额度或月额度任一达到（>=）即为真', () => {
  const c = DEFAULT_CONFIG; // dailyUsd 3, monthlyUsd 60
  const st = (day, mon) => ({ pools: { deepseek: { spend: { day: { '2026-11-29': day }, month: { '2026-11': mon } } } } });
  assert.equal(overBudget(st(2.99, 2.99), 'deepseek', c, NOW), false);
  assert.equal(overBudget(st(3, 3), 'deepseek', c, NOW), true, '日额度恰好用满');
  assert.equal(overBudget(st(0, 60), 'deepseek', c, NOW), true, '月额度恰好用满');
  assert.equal(overBudget(st(0, 59.99), 'deepseek', c, NOW), false);
});

test('P23 overBudget：只看今天与本月；无 budget 或无 spend 为假', () => {
  const c = DEFAULT_CONFIG;
  const yesterday = { pools: { deepseek: { spend: { day: { '2026-11-28': 100 }, month: { '2026-10': 1000 } } } } };
  assert.equal(overBudget(yesterday, 'deepseek', c, NOW), false);
  assert.equal(overBudget({ pools: {} }, 'deepseek', c, NOW), false);
  const big = { pools: { claude: { spend: { day: { '2026-11-29': 1e6 }, month: { '2026-11': 1e6 } } } } };
  assert.equal(overBudget(big, 'claude', c, NOW), false, 'claude 无 budget');
});

test('P24 overBudget：只设了日额度或月额度之一也能判断', () => {
  const c = structuredClone(DEFAULT_CONFIG);
  c.pools.codex.budget = { monthlyUsd: 10 };
  const st = { pools: { codex: { spend: { day: { '2026-11-29': 10 }, month: { '2026-11': 10 } } } } };
  assert.equal(overBudget(st, 'codex', c, NOW), true);
  c.pools.codex.budget = { dailyUsd: 20 };
  assert.equal(overBudget(st, 'codex', c, NOW), false);
});

// ---------------------------------------------------------------------------
// isAvailable / earliestWake
// ---------------------------------------------------------------------------

test('P25 isAvailable：cooldownUntil > nowMs 为冷却；等于或早于 nowMs 可用；无记录可用', () => {
  const c = DEFAULT_CONFIG;
  assert.equal(isAvailable({ pools: {} }, 'claude', NOW, c), true);
  assert.equal(isAvailable({ pools: { claude: { cooldownUntil: NOW + 1 } } }, 'claude', NOW, c), false);
  assert.equal(isAvailable({ pools: { claude: { cooldownUntil: NOW } } }, 'claude', NOW, c), true);
  assert.equal(isAvailable({ pools: { claude: { cooldownUntil: NOW - H } } }, 'claude', NOW, c), true);
  assert.equal(isAvailable({ pools: { codex: { cooldownUntil: NOW + H } } }, 'claude', NOW, c), true, '别的家族冷却不影响');
});

test('P26 isAvailable：超预算不可用', () => {
  const st = { pools: { deepseek: { spend: { day: { '2026-11-29': 3 }, month: { '2026-11': 3 } } } } };
  assert.equal(isAvailable(st, 'deepseek', NOW, DEFAULT_CONFIG), false);
  assert.equal(isAvailable(st, 'deepseek', NOW + D, DEFAULT_CONFIG), true, '次日日额度重置');
});

test('P27 earliestWake：给定家族里仍在冷却的最早时间，否则 null', () => {
  const st = { pools: { claude: { cooldownUntil: NOW + 3 * H }, codex: { cooldownUntil: NOW + H }, gemini: { cooldownUntil: NOW - H }, deepseek: { cooldownUntil: NOW + 30 * M } } };
  assert.equal(earliestWake(st, ['claude', 'codex', 'gemini'], NOW), NOW + H);
  assert.equal(earliestWake(st, ['claude', 'codex', 'gemini', 'deepseek'], NOW), NOW + 30 * M);
  assert.equal(earliestWake(st, ['gemini'], NOW), null, '已过期的冷却不算');
  assert.equal(earliestWake(st, [], NOW), null);
  assert.equal(earliestWake({ pools: {} }, ['claude'], NOW), null);
  assert.equal(earliestWake({ pools: { claude: { cooldownUntil: NOW } } }, ['claude'], NOW), null, '恰好等于 nowMs 不算冷却');
});
