// tools/eng/tests/eng13-conductor-config.test.mjs
//
// ENG-13 调度器 · 第 1 节配置：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 1 节。
// - defaults.mjs 导出 DEFAULT_CONFIG
// - config.mjs 导出 loadConfig(root)：读 <root>/.eng/conductor.json 与 DEFAULT_CONFIG 深合并；
//   文件不存在返回深拷贝；数组整体替换，对象逐键合并。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_CONFIG } from '../conductor/defaults.mjs';
import { loadConfig } from '../conductor/config.mjs';

function tmpRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng13-config-'));
  return dir;
}
function writeConf(root, obj) {
  fs.mkdirSync(path.join(root, '.eng'), { recursive: true });
  fs.writeFileSync(path.join(root, '.eng', 'conductor.json'), JSON.stringify(obj));
}
const sorted = (a) => [...a].sort();

test('C1 DEFAULT_CONFIG 的标量默认值与规格一致', () => {
  assert.equal(DEFAULT_CONFIG.schema, 1);
  assert.equal(DEFAULT_CONFIG.maxConcurrent, 3);
  assert.equal(DEFAULT_CONFIG.wallMs, 90 * 60_000);
  assert.equal(DEFAULT_CONFIG.stallMs, 30 * 60_000);
  assert.equal(DEFAULT_CONFIG.probeEveryMs, 60_000);
  assert.equal(DEFAULT_CONFIG.maxRetries, 2);
  assert.equal(DEFAULT_CONFIG.defaultCooldownMs, 5 * 3600_000);
  assert.equal(DEFAULT_CONFIG.approvals.deepseek, true);
});

test('C2 DEFAULT_CONFIG 的四个额度池：启用、并发上限、型号与 DeepSeek 预算', () => {
  const p = DEFAULT_CONFIG.pools;
  for (const fam of ['claude', 'codex', 'gemini', 'deepseek']) {
    assert.ok(p[fam], `缺少 pools.${fam}`);
    assert.equal(p[fam].enabled, true, `${fam} 默认应启用`);
    assert.ok(Array.isArray(p[fam].keys), `${fam}.keys 应为数组`);
  }
  assert.equal(p.claude.maxConcurrent, 2);
  assert.equal(p.codex.maxConcurrent, 2);
  assert.equal(p.gemini.maxConcurrent, 2);
  assert.equal(p.deepseek.maxConcurrent, 1);
  assert.deepEqual(p.claude.models, { strong: 'claude-opus-5-5', build: 'claude-sonnet-5-5', light: 'claude-haiku-5-5' });
  for (const fam of ['codex', 'gemini']) {
    for (const tier of ['strong', 'build', 'light']) {
      assert.equal(typeof p[fam].models[tier], 'string', `${fam}.models.${tier}`);
      assert.ok(p[fam].models[tier].length > 0);
    }
  }
  assert.equal(typeof p.deepseek.models.build, 'string');
  assert.equal(typeof p.deepseek.models.light, 'string');
  assert.ok(p.deepseek.models.build.length > 0 && p.deepseek.models.light.length > 0);
  assert.deepEqual(p.deepseek.keys, ['DEEPSEEK_API_KEY']);
  assert.equal(typeof p.deepseek.baseUrl, 'string');
  assert.ok(p.deepseek.baseUrl.length > 0);
  assert.equal(p.deepseek.budget.dailyUsd, 3);
  assert.equal(p.deepseek.budget.monthlyUsd, 60);
});

test('C3 默认 categories：security、frontend、lowrisk 名单与规格逐项一致', () => {
  const c = DEFAULT_CONFIG.categories;
  assert.deepEqual(sorted(c.security), sorted(['FRZ-04', 'M-A2', 'M-A4', 'M-A5', 'M-E2', 'M-E3', 'M-E4', 'M-H5', 'M-H6', 'M-I2', 'M-I3', 'CH-2', 'CH-5', 'CH-7']));
  assert.deepEqual(sorted(c.frontend), sorted(['FRZ-09', 'ENG-10', 'M-C3', 'M-I7']));
  assert.deepEqual(sorted(c.lowrisk), sorted(['M-B7', 'M-C9', 'M-G1', 'M-G3', 'M-G4']));
});

test('C4 默认 placement：FRZ-09、ENG-10 仅本地，FRZ-07 重型', () => {
  const pl = DEFAULT_CONFIG.placement;
  assert.equal(pl['FRZ-09'], 'local-only');
  assert.equal(pl['ENG-10'], 'local-only');
  assert.equal(pl['FRZ-07'], 'heavy');
});

test('C5 默认 roles 路由表（方案第 3 节）逐格一致，且顺序即优先级', () => {
  const r = DEFAULT_CONFIG.roles;
  const expect = {
    security: { test: ['gemini:strong', 'codex:strong'], implement: ['claude:strong'], review: ['codex:strong', 'gemini:strong'] },
    frontend: { test: ['gemini:strong', 'codex:strong'], implement: ['claude:build', 'claude:strong'], review: ['codex:strong', 'gemini:strong'] },
    backend: { test: ['gemini:strong', 'claude:strong', 'codex:strong'], implement: ['codex:build', 'claude:build', 'deepseek:build'], review: ['codex:strong', 'claude:strong', 'gemini:strong'] },
    lowrisk: { test: ['claude:strong', 'gemini:strong'], implement: ['deepseek:build', 'codex:build', 'claude:build'], review: ['codex:strong', 'claude:strong'] },
    infra: { test: ['gemini:strong', 'claude:strong'], implement: ['codex:build', 'claude:build'], review: ['claude:strong', 'codex:strong', 'gemini:strong'] },
    e2e: { test: ['gemini:strong', 'claude:strong'], implement: ['claude:build', 'codex:build'], review: ['codex:strong', 'claude:strong'] },
  };
  for (const [cat, roles] of Object.entries(expect)) {
    for (const [role, list] of Object.entries(roles)) {
      assert.deepEqual(r[cat][role], list, `roles.${cat}.${role}`);
    }
  }
  assert.deepEqual(r.review.review, ['codex:strong', 'gemini:strong', 'claude:strong']);
});

test('C6 roles 里每一项的档位都能在对应家族的 models 里找到型号', () => {
  for (const [cat, roles] of Object.entries(DEFAULT_CONFIG.roles)) {
    for (const [role, list] of Object.entries(roles)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const [fam, tier] = item.split(':');
        assert.ok(DEFAULT_CONFIG.pools[fam], `${cat}.${role} 引用了不存在的家族 ${fam}`);
        assert.equal(typeof DEFAULT_CONFIG.pools[fam].models[tier], 'string', `${cat}.${role} 的 ${item} 没有型号`);
      }
    }
  }
});

test('C7 配置文件不存在时 loadConfig 返回与 DEFAULT_CONFIG 相等的深拷贝', () => {
  const root = tmpRoot();
  try {
    const before = JSON.stringify(DEFAULT_CONFIG);
    const cfg = loadConfig(root);
    assert.deepEqual(cfg, DEFAULT_CONFIG);
    assert.notEqual(cfg, DEFAULT_CONFIG);
    assert.notEqual(cfg.pools, DEFAULT_CONFIG.pools);
    // 深拷贝：改返回值的深层字段不影响 DEFAULT_CONFIG
    cfg.pools.claude.models.strong = '被改了';
    cfg.categories.security.push('X-1');
    cfg.approvals.deepseek = false;
    assert.equal(JSON.stringify(DEFAULT_CONFIG), before);
    // 再读一次仍是原样
    assert.deepEqual(loadConfig(root), DEFAULT_CONFIG);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('C8 深合并：对象逐键合并，未出现的键保留默认值', () => {
  const root = tmpRoot();
  try {
    writeConf(root, {
      maxConcurrent: 5,
      pools: { claude: { maxConcurrent: 1, models: { strong: 'claude-x' } }, deepseek: { budget: { dailyUsd: 1 } } },
      placement: { 'M-B1': 'real-db' },
    });
    const cfg = loadConfig(root);
    assert.equal(cfg.maxConcurrent, 5);
    assert.equal(cfg.wallMs, DEFAULT_CONFIG.wallMs);
    assert.equal(cfg.pools.claude.maxConcurrent, 1);
    assert.equal(cfg.pools.claude.enabled, true);
    assert.equal(cfg.pools.claude.models.strong, 'claude-x');
    assert.equal(cfg.pools.claude.models.build, 'claude-sonnet-5-5');
    assert.equal(cfg.pools.claude.models.light, 'claude-haiku-5-5');
    assert.deepEqual(cfg.pools.codex, DEFAULT_CONFIG.pools.codex);
    assert.equal(cfg.pools.deepseek.budget.dailyUsd, 1);
    assert.equal(cfg.pools.deepseek.budget.monthlyUsd, 60);
    assert.equal(cfg.placement['M-B1'], 'real-db');
    assert.equal(cfg.placement['FRZ-09'], 'local-only');
    assert.equal(cfg.placement['FRZ-07'], 'heavy');
    // 合并不污染 DEFAULT_CONFIG
    assert.equal(DEFAULT_CONFIG.maxConcurrent, 3);
    assert.equal(DEFAULT_CONFIG.pools.claude.models.strong, 'claude-opus-5-5');
    assert.equal(DEFAULT_CONFIG.placement['M-B1'], undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('C9 数组整体替换，不与默认数组拼接', () => {
  const root = tmpRoot();
  try {
    writeConf(root, {
      categories: { security: ['M-Z9'] },
      roles: { backend: { implement: ['claude:build'] } },
      pools: { deepseek: { keys: ['MY_DS_KEY'] } },
    });
    const cfg = loadConfig(root);
    assert.deepEqual(cfg.categories.security, ['M-Z9']);
    assert.deepEqual(sorted(cfg.categories.frontend), sorted(DEFAULT_CONFIG.categories.frontend));
    assert.deepEqual(cfg.roles.backend.implement, ['claude:build']);
    assert.deepEqual(cfg.roles.backend.test, DEFAULT_CONFIG.roles.backend.test);
    assert.deepEqual(cfg.roles.security, DEFAULT_CONFIG.roles.security);
    assert.deepEqual(cfg.pools.deepseek.keys, ['MY_DS_KEY']);
    assert.equal(DEFAULT_CONFIG.categories.security.length, 14);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('C10 配置文件里的标量 false 也能覆盖默认值（例如停用某个家族、撤回 DeepSeek 批准）', () => {
  const root = tmpRoot();
  try {
    writeConf(root, { approvals: { deepseek: false }, pools: { gemini: { enabled: false } } });
    const cfg = loadConfig(root);
    assert.equal(cfg.approvals.deepseek, false);
    assert.equal(cfg.pools.gemini.enabled, false);
    assert.equal(cfg.pools.gemini.maxConcurrent, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
