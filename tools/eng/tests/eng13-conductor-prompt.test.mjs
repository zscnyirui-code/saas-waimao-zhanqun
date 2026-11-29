// tools/eng/tests/eng13-conductor-prompt.test.mjs
//
// ENG-13 调度器 · 第 7 节任务提示：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 7 节。
// 规格只规定“必须包含”的内容，不规定措辞：这里只断言必然以原文出现的编号、路径、命令、字段名，
// 以及规格里用引号写明的“不许修改”。

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildTaskPrompt } from '../conductor/prompt.mjs';

const TASK = { id: 'M-B1', title: '报价单生成与版本管理', accept: '报价金额以最小货币单位整数加币种存储；跨租户读写均被拒绝（错误码 TENANT_MISMATCH）', kind: 'feature', priority: 'P1' };
const WT = '/work/repo-wt/M-B1';
const has = (s, sub, msg) => assert.ok(s.includes(sub), msg ?? `提示里应包含：${sub}`);

function common(p, task = TASK, wt = WT) {
  assert.equal(typeof p, 'string');
  has(p, task.id);
  has(p, task.title);
  has(p, task.accept, '验收条件原文');
  has(p, wt, '工作区路径');
  has(p, 'git commit');
  has(p, 'node tools/eng/cli.mjs');
  has(p, '简体中文');
  has(p, '.conductor/result.json');
  for (const f of ['status', 'summary', 'tests', 'passed', 'failed', 'files', 'questions']) has(p, f, `result.json 字段 ${f}`);
  for (const s of ['done', 'blocked', 'quota']) has(p, s, `status 取值 ${s}`);
}

test('T1 test 角色：通用内容齐全，并要求只写测试、用 lock-tests 生成 locks-<编号小写>-tests.json', () => {
  const p = buildTaskPrompt({ task: TASK, role: 'test', worktree: WT });
  common(p);
  has(p, 'node tools/eng/collab.mjs lock-tests');
  has(p, '.eng/test-locks/locks-m-b1-tests.json');
});

test('T2 test 角色：锁定清单名按任务编号小写（含多段编号）', () => {
  const t = { id: 'ENG-13', title: '多 AI 调度器', accept: '见规格' };
  const p = buildTaskPrompt({ task: t, role: 'test', worktree: '/w/ENG-13' });
  has(p, '.eng/test-locks/locks-eng-13-tests.json');
  const t2 = { id: 'FRZ-04', title: 'x', accept: 'y' };
  has(buildTaskPrompt({ task: t2, role: 'test', worktree: '/w' }), '.eng/test-locks/locks-frz-04-tests.json');
});

test('T3 implement 角色：逐个列出锁定测试路径并写明“不许修改”，异议写进 questions', () => {
  const locked = ['packages/core/tests/quote.test.ts', 'packages/db/tests/quote-rls.test.ts', 'tools/eng/tests/m-b1 带空格.test.mjs'];
  const p = buildTaskPrompt({ task: TASK, role: 'implement', worktree: WT, lockedTests: locked });
  common(p);
  for (const l of locked) has(p, l);
  has(p, '不许修改');
  has(p, 'questions');
});

test('T4 implement 角色：lockedTests 缺省时也能生成（不抛异常）', () => {
  const p = buildTaskPrompt({ task: TASK, role: 'implement', worktree: WT });
  common(p);
});

test('T5 review 角色：按模板写 reviews/<被评审任务>-cross-review.md 并 verify-review；被评审编号去掉 XR- 前缀', () => {
  const t = { id: 'XR-ENG-12', title: '交叉评审 ENG-12（实现 claude → 评审须为 gemini 或 codex）', accept: '评审报告经 verify-review 通过' };
  const p = buildTaskPrompt({ task: t, role: 'review', worktree: '/w/XR-ENG-12' });
  common(p, t, '/w/XR-ENG-12');
  has(p, 'docs/engineering/templates/cross-review.md');
  has(p, 'docs/engineering/reviews/ENG-12-cross-review.md');
  has(p, 'node tools/eng/collab.mjs verify-review');
  assert.ok(!p.includes('reviews/XR-ENG-12-cross-review.md'), '文件名不能带 XR- 前缀');
});

test('T6 有 handoff 时原样附上（含换行与特殊字符）', () => {
  const handoff = '上次停在第 3 步：\n- 已提交 abc1234\n- 待办：补 `quote_versions` 的 RLS 测试 <tenant_id> & "引号"';
  for (const role of ['test', 'implement', 'review']) {
    const t = role === 'review' ? { id: 'XR-M-B1', title: '交叉评审 M-B1（实现 codex）', accept: 'a' } : TASK;
    const p = buildTaskPrompt({ task: t, role, worktree: WT, handoff });
    has(p, handoff, `${role}：handoff 原样附上`);
  }
});

test('T7 没有 handoff 时不出现 undefined、null 字样', () => {
  for (const role of ['test', 'implement']) {
    const p = buildTaskPrompt({ task: TASK, role, worktree: WT });
    assert.ok(!p.includes('undefined'), `${role} 提示里出现了 undefined`);
    assert.ok(!/\bnull\b/.test(p), `${role} 提示里出现了 null`);
  }
});

test('T8 纯函数：同样输入两次输出相同，不修改入参', () => {
  const task = structuredClone(TASK);
  const locked = ['a.test.mjs'];
  const a = buildTaskPrompt({ task, role: 'implement', worktree: WT, lockedTests: locked, handoff: 'h' });
  const b = buildTaskPrompt({ task, role: 'implement', worktree: WT, lockedTests: locked, handoff: 'h' });
  assert.equal(a, b);
  assert.deepEqual(task, TASK);
  assert.deepEqual(locked, ['a.test.mjs']);
});
