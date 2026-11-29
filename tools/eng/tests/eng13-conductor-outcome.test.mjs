// tools/eng/tests/eng13-conductor-outcome.test.mjs
//
// ENG-13 调度器 · 第 4 节结果判定：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 4 节。

import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyExit, decideNext } from '../conductor/outcome.mjs';

const base = { code: 0, signal: null, stdout: '', stderr: '', timedOut: false, stalled: false, result: undefined };
const ex = (o) => classifyExit({ ...base, ...o });

// ---------------------------------------------------------------------------
// classifyExit
// ---------------------------------------------------------------------------

test('O1 code=0 且 result.status=done 且未超时未卡死 → done', () => {
  assert.equal(ex({ code: 0, result: { status: 'done', summary: 'ok' } }), 'done');
});

test('O2 成功运行的输出里出现 rate limit / 429 / 额度 不能判成 quota', () => {
  const noisy = '实现了限流功能：rate limit 中间件返回 429；额度表已建';
  assert.equal(ex({ code: 0, stdout: noisy, stderr: 'usage limit test passed', result: { status: 'done' } }), 'done');
  // code=0 但没有 result：判 error，而不是 quota
  assert.equal(ex({ code: 0, stdout: noisy, stderr: 'RESOURCE_EXHAUSTED', result: undefined }), 'error');
});

test('O3 result.status=quota → quota（不论退出码）', () => {
  assert.equal(ex({ code: 0, result: { status: 'quota' } }), 'quota');
  assert.equal(ex({ code: 1, result: { status: 'quota' } }), 'quota');
});

test('O4 退出码非 0 且尾部输出含额度文本 → quota（stderr 或 stdout 都算）', () => {
  assert.equal(ex({ code: 1, stderr: 'Error: 429 Too Many Requests' }), 'quota');
  assert.equal(ex({ code: 2, stdout: 'You have hit your usage limit. Try again in 2h' }), 'quota');
  assert.equal(ex({ code: 1, stderr: 'xx', stdout: 'insufficient_quota' }), 'quota');
});

test('O5 额度文本只看 stderr + stdout 的最后 4000 个字符', () => {
  const early = 'rate limit mentioned long ago\n';
  // stderr 开头提到 rate limit，后面跟着 5000 个字符的 stdout → 已被挤出尾部窗口
  assert.equal(ex({ code: 1, stderr: early, stdout: 'x'.repeat(5000) }), 'error');
  // stdout 末尾出现 → 在窗口内
  assert.equal(ex({ code: 1, stderr: 'y'.repeat(5000), stdout: 'z'.repeat(5000) + ' RESOURCE_EXHAUSTED' }), 'quota');
  // stderr 在前、stdout 在后拼接：stderr 末尾的额度文字，后面只有 3000 个字符 → 仍在窗口内
  assert.equal(ex({ code: 1, stderr: 'a'.repeat(9000) + ' quota exceeded', stdout: 'b'.repeat(3000) }), 'quota');
});

test('O6 未超时未卡死、非额度的非 0 退出 → error', () => {
  assert.equal(ex({ code: 1, stderr: 'TypeError: x is undefined' }), 'error');
  assert.equal(ex({ code: 127, stderr: 'spawn claude ENOENT' }), 'error');
});

test('O7 timedOut → timeout；stalled → stalled（无额度文本时）', () => {
  assert.equal(ex({ code: null, signal: 'SIGTERM', timedOut: true }), 'timeout');
  assert.equal(ex({ code: null, signal: 'SIGKILL', stalled: true }), 'stalled');
  assert.equal(ex({ code: null, signal: 'SIGTERM', timedOut: true, stalled: true }), 'timeout', 'timedOut 先于 stalled');
});

test('O8 超时或卡死时即使 code=0 且 result=done 也不算 done', () => {
  assert.equal(ex({ code: 0, result: { status: 'done' }, timedOut: true }), 'timeout');
  assert.equal(ex({ code: 0, result: { status: 'done' }, stalled: true }), 'stalled');
});

test('O9 code=0 但 result 缺失或 status 不是 done → error', () => {
  assert.equal(ex({ code: 0 }), 'error');
  assert.equal(ex({ code: 0, result: null }), 'error');
  assert.equal(ex({ code: 0, result: {} }), 'error');
  assert.equal(ex({ code: 0, result: { status: 'blocked' } }), 'error');
  assert.equal(ex({ code: 0, result: { status: 'DONE' } }), 'error');
});

test('O10 code 非 0 时 result=done 也不算 done', () => {
  assert.equal(ex({ code: 1, result: { status: 'done' } }), 'error');
});

test('O11 stdout、stderr 缺省（undefined）不抛异常', () => {
  assert.equal(classifyExit({ code: 1 }), 'error');
  assert.equal(classifyExit({ code: 0, result: { status: 'done' } }), 'done');
});

// ---------------------------------------------------------------------------
// decideNext
// ---------------------------------------------------------------------------

test('O12 done → integrate', () => {
  assert.equal(decideNext({ outcome: 'done', failures: 0, maxRetries: 2 }).action, 'integrate');
  assert.equal(decideNext({ outcome: 'done', failures: 5, maxRetries: 2 }).action, 'integrate');
});

test('O13 quota → requeue 并冷却，不论失败次数多少都不判 fail', () => {
  for (const failures of [0, 1, 2, 3, 10]) {
    const d = decideNext({ outcome: 'quota', failures, maxRetries: 2 });
    assert.equal(d.action, 'requeue', `failures=${failures}`);
    assert.equal(d.cooldown, true);
  }
});

test('O14 第 1 次失败：retry，不换模型', () => {
  for (const outcome of ['timeout', 'stalled', 'error']) {
    const d = decideNext({ outcome, failures: 1, maxRetries: 2 });
    assert.equal(d.action, 'retry', outcome);
    assert.equal(d.switchModel, false, outcome);
  }
});

test('O15 第 2 次失败：retry 且换模型（failures >= 2）', () => {
  for (const outcome of ['timeout', 'stalled', 'error']) {
    const d = decideNext({ outcome, failures: 2, maxRetries: 2 });
    assert.equal(d.action, 'retry', outcome);
    assert.equal(d.switchModel, true, outcome);
  }
});

test('O16 失败次数超过 maxRetries：fail 并登记阻塞', () => {
  for (const outcome of ['timeout', 'stalled', 'error']) {
    const d = decideNext({ outcome, failures: 3, maxRetries: 2 });
    assert.equal(d.action, 'fail', outcome);
    assert.equal(d.blocker, true, outcome);
  }
});

test('O17 阈值随 maxRetries 变化：maxRetries=0 第 1 次就 fail；maxRetries=5 第 4 次仍 retry 且换模型', () => {
  assert.equal(decideNext({ outcome: 'error', failures: 1, maxRetries: 0 }).action, 'fail');
  const d = decideNext({ outcome: 'error', failures: 4, maxRetries: 5 });
  assert.equal(d.action, 'retry');
  assert.equal(d.switchModel, true);
  const d2 = decideNext({ outcome: 'error', failures: 5, maxRetries: 5 });
  assert.equal(d2.action, 'retry');
  assert.equal(decideNext({ outcome: 'error', failures: 6, maxRetries: 5 }).action, 'fail');
});
