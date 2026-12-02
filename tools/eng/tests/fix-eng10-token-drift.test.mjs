// tools/eng/tests/fix-eng10-token-drift.test.mjs
//
// FIX-ENG-10 独立验收测试（J2-03，由不负责实现的 Agent 编写，实现者不得修改）。
// 来源：docs/engineering/reviews/ENG-10-cross-review.md 两条中级发现——令牌账本与代码漂移无人察觉。
//
// 接口约定（修复方向）：
// - figma upsert --kind token_set 的载荷带 source（相对项目根）且未给 source_sha256 时，
//   自动计算该文件的 SHA-256（十六进制小写）写入记录的 source_sha256。
// - recover --json 的 data.figma 增加：
//     token_drift: [{ id, source, recorded, actual }]  （源文件不存在时 actual 为 null）
//     token_unhashed: [id]                             （带 source 但没有 source_sha256 的旧记录）
//   有漂移时 next_actions 有一条同时含“令牌”和该令牌集 id 的提示。
//
// 全部在临时项目里进行（helpers.makeProject），绝不读写真实 .eng/。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { at, describeRun, makeProject } from './helpers.mjs';
import { eventHash } from '../lib/store.mjs';

const SRC = 'packages/ui/tokens.css';
const CSS_V1 = ':root { --color-primary: #0a58ca; --space-2: 8px; }\n';
const CSS_V2 = ':root { --color-primary: #d63384; --space-2: 8px; }\n';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function okData(res, what) {
  assert.equal(res.code, 0, `${what} 应成功${describeRun(res)}`);
  assert.ok(res.json && res.json.ok === true && res.json.data, `${what} 应输出 {ok:true,data}${describeRun(res)}`);
  return res.json.data;
}

function upsertTokenSet(p, id, obj, env) {
  const r = p.runText(['figma', 'upsert', '--kind', 'token_set', '--id', id, '--json', JSON.stringify(obj)], { env });
  assert.equal(r.code, 0, `figma upsert --kind token_set --id ${id} 应成功${describeRun(r)}`);
}

function tokenSet(p, id) {
  const d = okData(p.run(['figma', 'show']), 'figma show');
  const it = (d.token_sets || []).find((x) => x.id === id);
  assert.ok(it, `figma show 应列出令牌集 ${id}，实际 ${JSON.stringify(d.token_sets)}`);
  return it;
}

function recover(p, env) {
  return okData(p.run(['recover'], { env }), 'recover');
}

function setup(t) {
  const p = makeProject();
  t.after(() => p.cleanup());
  p.write(SRC, CSS_V1);
  upsertTokenSet(p, 'TS-core', { name: '核心令牌', status: 'synced', source: SRC }, { ENG_NOW: at(1) });
  return p;
}

test('FIX-ENG-10 #1 upsert 令牌集带 source 时自动写入正确的 source_sha256', (t) => {
  const p = setup(t);
  const it = tokenSet(p, 'TS-core');
  assert.equal(it.source, SRC);
  assert.equal(it.source_sha256, sha(CSS_V1), 'source_sha256 应为源文件当前内容的 SHA-256（十六进制）');
});

test('FIX-ENG-10 #1b 显式给出 source_sha256 时原样保留、不被覆盖', (t) => {
  const p = makeProject();
  t.after(() => p.cleanup());
  p.write(SRC, CSS_V1);
  const given = 'a'.repeat(64);
  upsertTokenSet(p, 'TS-x', { name: 'x', source: SRC, source_sha256: given }, { ENG_NOW: at(1) });
  assert.equal(tokenSet(p, 'TS-x').source_sha256, given);
});

test('FIX-ENG-10 #2 源文件改动后 recover 报告 token_drift 并在 next_actions 提示', (t) => {
  const p = setup(t);
  p.write(SRC, CSS_V2);
  const d = recover(p, { ENG_NOW: at(5) });
  assert.ok(Array.isArray(d.figma?.token_drift), `data.figma.token_drift 应为数组，实际 ${JSON.stringify(d.figma)}`);
  const hit = d.figma.token_drift.find((x) => x.id === 'TS-core');
  assert.ok(hit, `token_drift 应含 TS-core，实际 ${JSON.stringify(d.figma.token_drift)}`);
  assert.equal(hit.source, SRC);
  assert.equal(hit.recorded, sha(CSS_V1));
  assert.equal(hit.actual, sha(CSS_V2));
  assert.notEqual(hit.recorded, hit.actual);
  assert.ok(
    d.next_actions.some((s) => s.includes('令牌') && s.includes('TS-core')),
    `next_actions 应有一条含“令牌”与 TS-core 的提示，实际 ${JSON.stringify(d.next_actions)}`,
  );
});

test('FIX-ENG-10 #3 源文件未改动时 token_drift 为空、无令牌漂移提示', (t) => {
  const p = setup(t);
  const d = recover(p, { ENG_NOW: at(5) });
  assert.deepEqual(d.figma?.token_drift, [], `未改动时 token_drift 应为 []，实际 ${JSON.stringify(d.figma)}`);
  assert.ok(!(d.figma.token_unhashed || []).includes('TS-core'), '已登记哈希的令牌集不应出现在 token_unhashed');
  assert.ok(!d.next_actions.some((s) => s.includes('TS-core')), `不应有关于 TS-core 的提示，实际 ${JSON.stringify(d.next_actions)}`);
});

test('FIX-ENG-10 #4 源文件被删除也算漂移，actual 为 null', (t) => {
  const p = setup(t);
  p.rm(SRC);
  const d = recover(p, { ENG_NOW: at(5) });
  const hit = (d.figma?.token_drift || []).find((x) => x.id === 'TS-core');
  assert.ok(hit, `删除源文件后 token_drift 应含 TS-core，实际 ${JSON.stringify(d.figma)}`);
  assert.equal(hit.recorded, sha(CSS_V1));
  assert.equal(hit.actual, null);
  assert.ok(d.next_actions.some((s) => s.includes('令牌') && s.includes('TS-core')), `next_actions 应有提示，实际 ${JSON.stringify(d.next_actions)}`);
});

/** 模拟修复前的旧记录：直接按哈希链向临时项目的事件日志追加一条不带 source_sha256 的 figma.upserted。 */
function appendLegacyTokenSet(p, id, source) {
  const file = p.abs('.eng/events.jsonl');
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const last = JSON.parse(lines[lines.length - 1]);
  const body = {
    seq: last.seq + 1, ts: at(2), type: 'figma.upserted', actor: last.actor, session: last.session,
    data: { kind: 'token_set', id, obj: { name: '旧令牌', status: 'synced', source } },
  };
  const ev = { ...body, prev: last.hash, hash: eventHash(last.hash, body) };
  fs.appendFileSync(file, `${JSON.stringify(ev)}\n`);
  assert.ok(path.resolve(file).startsWith(p.root));
}

test('FIX-ENG-10 #5 没有 source_sha256 的旧记录报告为 token_unhashed，不当作一致', (t) => {
  const p = setup(t);
  p.write('packages/ui/legacy.css', CSS_V1);
  appendLegacyTokenSet(p, 'TS-legacy', 'packages/ui/legacy.css');
  assert.equal(tokenSet(p, 'TS-legacy').source_sha256, undefined, '前置：旧记录不应带 source_sha256');
  const d = recover(p, { ENG_NOW: at(5) });
  assert.ok(Array.isArray(d.figma?.token_unhashed), `data.figma.token_unhashed 应为数组，实际 ${JSON.stringify(d.figma)}`);
  assert.ok(d.figma.token_unhashed.includes('TS-legacy'), `token_unhashed 应含 TS-legacy，实际 ${JSON.stringify(d.figma.token_unhashed)}`);
  assert.ok(!d.figma.token_unhashed.includes('TS-core'), '有哈希的 TS-core 不应算未登记');
  assert.ok(!(d.figma.token_drift || []).some((x) => x.id === 'TS-core'), 'TS-core 未改动，不应漂移');
});

test('FIX-ENG-10 #6 漂移后重新 upsert（不给哈希）会刷新 source_sha256，recover 不再报漂移', (t) => {
  const p = setup(t);
  p.write(SRC, CSS_V2);
  upsertTokenSet(p, 'TS-core', { status: 'synced', source: SRC }, { ENG_NOW: at(3) });
  assert.equal(tokenSet(p, 'TS-core').source_sha256, sha(CSS_V2));
  const d = recover(p, { ENG_NOW: at(5) });
  assert.deepEqual(d.figma?.token_drift, []);
});
