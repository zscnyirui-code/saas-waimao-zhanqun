// tools/eng/tests/eng11-handoff-sync.test.mjs
//
// ENG-11 多 Agent 交接一致性的独立验收测试。测试作者不负责实现，实现者不得改本文件。
// 期望值只来自 ENG-11 的目标行为（下文用 A–F 指代），不迁就现有实现：
//   A  tools/eng/lib/handoff-summary.mjs 导出 stateSummary(root)：从 .eng/state.json 生成按行的进度摘要
//   B  tools/eng/handoff-context.mjs 在原有交接段之后追加「[工程状态 · 自动生成]」段
//   C  tools/eng/agy-relay.mjs 的 summarizeWorkspaceProgress 读 .eng/state.json（不再读 .eng/tasks.json），并带 stateSummary；
//      C5 另依据 ENG-11 验收标准（两侧注入的上下文都含自动生成的状态）要求 Gemini 侧 SessionStart 注入也带 stateSummary
//   D  检查点提交信息总带 `Eng-Actor: <actor>`；AI 合著尾注按 ENG_COMMIT_TRAILER / actor 决定加不加
//   E  tools/eng/lib/util.mjs 的 actorId：--actor → ENG_ACTOR → Antigravity 环境为 gemini → CLAUDE_CODE_SESSION_ID → cli
//   F  tools/eng/collab.mjs lock-tests：--out 指向被忽略的 .eng/runtime/ 时拒绝，指向 .eng/test-locks/ 时照常写出
//
// 约定：
// - 所有写操作都在系统临时目录里进行（helpers.mjs 的 makeProject），用完清理；不读写真实项目的 .eng/ 与 .git/。
// - 被测模块一律动态 import：实现还不存在或导出不对时，只让相关用例失败，不让整个文件因导入错误崩溃。
// - B、F 把被测脚本复制到临时目录里相同的相对位置再运行：两个脚本都按自身位置找项目根（../../）。
// - 夹具里的任务 ID、持有者名互不为前缀，按子串断言不会误判。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { at, childEnv, describeRun, makeProject, okData } from './helpers.mjs';

/** 真实项目里的 tools/eng 目录（只读：被测模块从这里加载、复制）。 */
const ENG_DIR = path.resolve(import.meta.dirname, '..');
/** 真实项目根目录（只读：F 组复制它的 .gitignore）。 */
const REPO_ROOT = path.resolve(ENG_DIR, '..', '..');

/** 动态加载 tools/eng 下的模块并确认导出了这些函数；加载失败时让当前用例失败（而不是整个文件崩溃）。 */
async function importEng(rel, names) {
  const file = path.join(ENG_DIR, rel);
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (e) {
    assert.fail(`无法加载 tools/eng/${rel}（实现可能还不存在）：${e?.message ?? e}`);
  }
  for (const n of names) {
    assert.equal(typeof mod[n], 'function', `tools/eng/${rel} 应导出函数 ${n}，实际 ${typeof mod[n]}`);
  }
  return mod;
}

const loadSummary = async () => (await importEng('lib/handoff-summary.mjs', ['stateSummary'])).stateSummary;

/** 建一个空的临时目录作为“项目根”，用例结束时自动清理。 */
function tmpRoot(t, opts = { git: false, init: false }) {
  const p = makeProject(opts);
  t.after(() => p.cleanup());
  return p;
}

function writeState(p, state) {
  p.write('.eng/state.json', `${JSON.stringify(state, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// 夹具：手写的 .eng/state.json。字段与真实状态文件一致：tasks 以任务 ID 为键，
// checkpoints 以 CP-xxxxxx 为键（字段有 saved_at、note）；完成的任务只剩 last_claimed_by。
// ---------------------------------------------------------------------------

const task = (id, status, extra = {}) => ({
  id,
  title: `任务 ${id}`,
  kind: 'feature',
  priority: 'P2',
  status,
  deps: [],
  fps: [],
  notes: [],
  evidence: [],
  attempts: 1,
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
  ...extra,
});

const cp = (id, saved_at, note, extra = {}) => ({
  id,
  saved_at,
  note,
  trigger: 'manual',
  commit_requested: false,
  wip_requested: false,
  task: null,
  write_error: null,
  ...extra,
});

const stateWith = (tasks = [], checkpoints = []) => ({
  schema: 1,
  seq: 100,
  head: '0'.repeat(64),
  tasks: Object.fromEntries(tasks.map((t) => [t.id, t])),
  checkpoints: Object.fromEntries(checkpoints.map((c) => [c.id, c])),
  agents: {},
  tests: {},
  requirements: {},
  blockers: {},
  backups: {},
  counters: {},
  figma: {},
  env: {},
  db: {},
});

/** 65 个字的检查点备注：摘要里只应保留前 40 个字。 */
const LONG_NOTE = `检查点备注${'甲乙丙丁戊己庚辛壬癸'.repeat(6)}`;

const READY_IDS = ['RDY-01', 'RDY-02', 'RDY-03', 'RDY-04', 'RDY-05', 'RDY-06', 'RDY-07'];

/**
 * 覆盖全部五行的夹具。插入顺序故意打乱，排序必须按规则来，不能靠对象里的先后。
 * 最近完成按 completed_at（没有才用 passed_at）倒序取前 6：
 *   DONE-03(11-28 passed_at) > DONE-01(11-27) > DONE-02(11-26) > DONE-04(11-25) > DONE-05(11-24 passed_at) > DONE-06(11-23)；
 *   DONE-07(11-22)、DONE-08(11-21) 落选。DONE-01 的 passed_at 是 11-20：若错用 passed_at 优先，它会落选而 DONE-07 入选。
 * 最新检查点按 saved_at：CP-000009（11-28）；CP-000010 编号最大但保存最早，不能被选中。
 */
function fullState() {
  const tasks = [
    task('DONE-08', 'completed', { last_claimed_by: 'gemini-h4', passed_at: '2026-11-21T10:00:00.000Z', completed_at: '2026-11-21T12:00:00.000Z' }),
    task('ENG-11', 'in_progress', { claimed_by: 'lead-claude', last_claimed_by: 'old-holder', in_progress_since: '2026-11-28T08:00:00.000Z' }),
    task('DONE-02', 'completed', { last_claimed_by: 'lead-claude', passed_at: '2026-11-26T10:00:00.000Z', completed_at: '2026-11-26T12:00:00.000Z' }),
    task('PEND-01', 'pending'),
    task('RDY-03', 'ready'),
    task('DONE-05', 'passed', { last_claimed_by: 'gemini-h4', passed_at: '2026-11-24T12:00:00.000Z' }),
    task('PKG-38', 'interrupted', { last_claimed_by: 'gemini-h4' }),
    task('RDY-01', 'ready'),
    task('DONE-01', 'completed', { last_claimed_by: 'gemini-h4', passed_at: '2026-11-20T12:00:00.000Z', completed_at: '2026-11-27T12:00:00.000Z' }),
    task('PKG-40', 'under_review', { last_claimed_by: 'gemini-h4' }),
    task('RDY-07', 'ready'),
    task('BLK-01', 'blocked', { last_claimed_by: 'blocked-holder' }),
    task('DONE-07', 'completed', { last_claimed_by: 'codex-x', passed_at: '2026-11-22T10:00:00.000Z', completed_at: '2026-11-22T12:00:00.000Z' }),
    task('RDY-02', 'ready'),
    task('M-J3', 'testing'),
    task('DONE-03', 'passed', { last_claimed_by: 'codex-x', passed_at: '2026-11-28T12:00:00.000Z' }),
    task('RDY-05', 'ready'),
    task('FAIL-01', 'failed', { last_claimed_by: 'failed-holder' }),
    task('FRZ-09', 'interrupted'),
    task('RDY-04', 'ready'),
    task('DONE-06', 'completed', { last_claimed_by: 'lead-claude', passed_at: '2026-11-23T10:00:00.000Z', completed_at: '2026-11-23T12:00:00.000Z' }),
    task('RDY-06', 'ready'),
    task('DONE-04', 'completed', { last_claimed_by: 'lead-claude', passed_at: '2026-11-25T10:00:00.000Z', completed_at: '2026-11-25T12:00:00.000Z' }),
  ];
  const checkpoints = [
    cp('CP-000007', '2026-11-25T08:00:00.000Z', '中间的检查点'),
    cp('CP-000009', '2026-11-28T09:15:42.123Z', LONG_NOTE),
    cp('CP-000010', '2026-11-20T08:00:00.000Z', '编号最大但保存最早', { trigger: 'turn_end' }),
    cp('CP-000008', '2026-11-26T08:00:00.000Z', '另一个较早的检查点'),
  ];
  return stateWith(tasks, checkpoints);
}

const LABELS = ['进行中：', '已中断：', '就绪：', '最近完成：', '最新检查点：'];

/** 摘要的各行（去掉末尾至多一个换行；不许有空行）。 */
function summaryLines(s) {
  const body = s.endsWith('\n') ? s.slice(0, -1) : s;
  if (body === '') return [];
  const lines = body.split('\n');
  assert.ok(
    lines.every((l) => l.trim() !== ''),
    `A：只输出非空的行，摘要里不应有空行，实际：\n${s}`,
  );
  return lines;
}

/** 以 label 开头的那一行；没有就让用例失败。 */
function lineOf(s, label) {
  const hit = summaryLines(s).filter((l) => l.startsWith(label));
  assert.equal(hit.length, 1, `A：应恰有一行以「${label}」开头，实际 ${hit.length} 行：\n${s}`);
  return hit[0];
}

const labelOf = (line) => LABELS.find((p) => line.startsWith(p)) ?? `（无法识别的行）${line.slice(0, 20)}`;

// ---------------------------------------------------------------------------
// A  stateSummary(root)
// ---------------------------------------------------------------------------

describe('A stateSummary(root)：从 .eng/state.json 生成进度摘要', () => {
  it('A1 五类信息齐全时按「进行中→已中断→就绪→最近完成→最新检查点」顺序各占一行', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    writeState(p, fullState());
    const s = stateSummary(p.root);
    assert.equal(typeof s, 'string', 'A：stateSummary 应返回字符串');
    assert.deepEqual(summaryLines(s).map(labelOf), LABELS, `A：行首应依次是 ${LABELS.join(' ')}，实际：\n${s}`);
  });

  it('A2 进行中收 in_progress/under_review/testing；持有者取 claimed_by，没有取 last_claimed_by，都没有就不写箭头', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    writeState(p, fullState());
    const s = stateSummary(p.root);
    const line = lineOf(s, '进行中：');
    assert.ok(line.includes('ENG-11 ←lead-claude'), `A：in_progress 的 ENG-11 应写成「ENG-11 ←lead-claude」（claimed_by 优先），实际：${line}`);
    assert.ok(!s.includes('old-holder'), `A：有 claimed_by 时不应再用 last_claimed_by（old-holder），实际：\n${s}`);
    assert.ok(line.includes('PKG-40 ←gemini-h4'), `A：under_review 的 PKG-40 没有 claimed_by，应取 last_claimed_by 写成「PKG-40 ←gemini-h4」，实际：${line}`);
    assert.ok(line.includes('M-J3'), `A：testing 的 M-J3 应在「进行中」一行，实际：${line}`);
    assert.ok(!/M-J3\s*←/.test(line), `A：M-J3 没有任何持有者，不应写箭头，实际：${line}`);
    for (const id of ['PKG-38', 'FRZ-09', ...READY_IDS, 'DONE-01', 'PEND-01', 'BLK-01', 'FAIL-01']) {
      assert.ok(!line.includes(id), `A：${id} 不是进行中三态，不应出现在「进行中」一行，实际：${line}`);
    }
  });

  it('A3 已中断一行列出 interrupted 的任务 ID', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    writeState(p, fullState());
    const line = lineOf(stateSummary(p.root), '已中断：');
    for (const id of ['PKG-38', 'FRZ-09']) assert.ok(line.includes(id), `A：「已中断」一行应列出 ${id}，实际：${line}`);
    for (const id of ['ENG-11', 'PKG-40', 'M-J3', 'RDY-01', 'DONE-01', 'FAIL-01']) {
      assert.ok(!line.includes(id), `A：${id} 不是 interrupted，不应出现在「已中断」一行，实际：${line}`);
    }
  });

  it('A4 就绪最多列 5 个，多出的写「等 N 个」（7 个就绪 → 列 5 个，等 2 个）', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    writeState(p, fullState());
    const line = lineOf(stateSummary(p.root), '就绪：');
    const listed = READY_IDS.filter((id) => line.includes(id));
    assert.equal(listed.length, 5, `A：7 个就绪任务只列 5 个，实际列了 ${listed.length} 个：${line}`);
    assert.ok(line.includes('等 2 个'), `A：多出的 2 个应写「等 2 个」，实际：${line}`);
    for (const id of ['ENG-11', 'PKG-38', 'PEND-01', 'BLK-01', 'FAIL-01', 'DONE-01']) {
      assert.ok(!line.includes(id), `A：${id} 不是 ready，不应出现在「就绪」一行，实际：${line}`);
    }
  });

  it('A5 恰好 5 个就绪时全部列出，不写「等」', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    const ids = READY_IDS.slice(0, 5);
    writeState(p, stateWith(ids.map((id) => task(id, 'ready'))));
    const line = lineOf(stateSummary(p.root), '就绪：');
    for (const id of ids) assert.ok(line.includes(id), `A：5 个就绪应全部列出，缺 ${id}：${line}`);
    assert.ok(!line.includes('等'), `A：没有多出的就绪任务时不应写「等 N 个」，实际：${line}`);
  });

  it('A6 最近完成：completed/passed 按 completed_at（没有才用 passed_at）倒序取前 6，每项「ID（YYYY-MM-DD ←last_claimed_by）」', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    writeState(p, fullState());
    const line = lineOf(stateSummary(p.root), '最近完成：');
    const expected = [
      'DONE-03（2026-11-28 ←codex-x）',
      'DONE-01（2026-11-27 ←gemini-h4）',
      'DONE-02（2026-11-26 ←lead-claude）',
      'DONE-04（2026-11-25 ←lead-claude）',
      'DONE-05（2026-11-24 ←gemini-h4）',
      'DONE-06（2026-11-23 ←lead-claude）',
    ];
    let last = -1;
    for (const item of expected) {
      const pos = line.indexOf(item);
      assert.ok(pos >= 0, `A：「最近完成」应含「${item}」（日期取 completed_at，没有才取 passed_at），实际：${line}`);
      assert.ok(pos > last, `A：「最近完成」应按完成时间倒序，「${item}」的位置不对，实际：${line}`);
      last = pos;
    }
    for (const id of ['DONE-07', 'DONE-08']) {
      assert.ok(!line.includes(id), `A：只取最近 6 个，较早的 ${id} 不应出现，实际：${line}`);
    }
    assert.ok(!line.includes('2026-11-20'), `A：DONE-01 有 completed_at，日期不应取 passed_at（2026-11-20），实际：${line}`);
    for (const id of ['ENG-11', 'PKG-38', 'RDY-01', 'FAIL-01', 'BLK-01']) {
      assert.ok(!line.includes(id), `A：${id} 不是 completed/passed，不应出现在「最近完成」一行，实际：${line}`);
    }
  });

  it('A7 最新检查点按 saved_at 取最新一个，写成「CP-编号 YYYY-MM-DDTHH:MM 备注」，备注截到 40 字', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    writeState(p, fullState());
    const line = lineOf(stateSummary(p.root), '最新检查点：');
    const head = `最新检查点：CP-000009 2026-11-28T09:15 ${LONG_NOTE.slice(0, 40)}`;
    assert.ok(
      line.startsWith(head),
      `A：应选 saved_at 最新的 CP-000009，时间取 saved_at（UTC ISO）的前 16 位，备注保留前 40 字；期望以「${head}」开头，实际：${line}`,
    );
    assert.ok(!line.includes(LONG_NOTE.slice(0, 41)), `A：备注应截到 40 字，第 41 个字不应出现，实际：${line}`);
    for (const id of ['CP-000010', 'CP-000008', 'CP-000007']) {
      assert.ok(!line.includes(id), `A：只写 saved_at 最新的一个检查点，${id} 不应出现（CP-000010 编号最大但保存最早），实际：${line}`);
    }
  });

  it('A8 只输出非空的行：只有就绪任务时只有「就绪」一行，没有空的「进行中：」等', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    writeState(p, stateWith([task('RDY-01', 'ready'), task('RDY-02', 'ready'), task('PEND-01', 'pending'), task('BLK-01', 'blocked')]));
    const s = stateSummary(p.root);
    const lines = summaryLines(s);
    assert.deepEqual(lines.map(labelOf), ['就绪：'], `A：只有就绪任务时摘要只应有「就绪」一行，实际：\n${s}`);
    for (const l of ['进行中：', '已中断：', '最近完成：', '最新检查点：']) {
      assert.ok(!s.includes(l), `A：没有内容的「${l}」不应输出，实际：\n${s}`);
    }
  });

  it('A9 只有检查点、没有任务时只有「最新检查点」一行，40 字以内的备注原样保留', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    writeState(p, stateWith([], [cp('CP-000001', '2026-11-27T22:05:09.000Z', '只有一个检查点')]));
    const s = stateSummary(p.root);
    assert.deepEqual(summaryLines(s).map(labelOf), ['最新检查点：'], `A：只有检查点时摘要只应有一行，实际：\n${s}`);
    assert.ok(
      lineOf(s, '最新检查点：').startsWith('最新检查点：CP-000001 2026-11-27T22:05 只有一个检查点'),
      `A：应写成「CP-000001 2026-11-27T22:05 只有一个检查点」，实际：\n${s}`,
    );
  });

  it('A10 没有任务也没有检查点时返回空字符串', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    writeState(p, stateWith([], []));
    assert.equal(stateSummary(p.root), '', 'A：五类都为空时摘要应为空字符串');
  });

  it('A11 state.json 缺失、JSON 损坏、根目录不存在时返回空字符串，不抛异常', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    p.write('HANDOVER.md', '# 交接\n\n## 有交接但没有状态文件\n');
    assert.equal(stateSummary(p.root), '', 'A：.eng/state.json 缺失时应返回空字符串');

    p.write('.eng/state.json', '{"tasks": {"ENG-11": {"id": "ENG-11", "status": "in_pro');
    assert.equal(stateSummary(p.root), '', 'A：.eng/state.json 是损坏的 JSON 时应返回空字符串');

    p.write('.eng/state.json', '');
    assert.equal(stateSummary(p.root), '', 'A：.eng/state.json 是空文件时应返回空字符串');

    assert.equal(stateSummary(p.abs('不存在的目录')), '', 'A：根目录不存在时应返回空字符串');
  });

  it('A12 整段不超过 1000 个字符（大量进行中、已中断任务时也不超）', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t);
    const tasks = [];
    for (let i = 0; i < 80; i++) {
      const n = String(i).padStart(3, '0');
      tasks.push(task(`LONG-RUNNING-TASK-${n}`, 'in_progress', { claimed_by: `holder-with-a-rather-long-name-${n}` }));
      tasks.push(task(`LONG-INTERRUPTED-${n}`, 'interrupted'));
      tasks.push(task(`LONG-READY-${n}`, 'ready'));
      tasks.push(task(`LONG-DONE-${n}`, 'completed', { last_claimed_by: `finisher-with-a-long-name-${n}`, completed_at: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T12:00:00.000Z` }));
    }
    writeState(p, stateWith(tasks, [cp('CP-000123', '2026-11-28T10:00:00.000Z', LONG_NOTE)]));
    const s = stateSummary(p.root);
    assert.ok(s.length > 0, 'A：有大量任务时摘要不应为空');
    assert.ok(s.length <= 1000, `A：整段不应超过 1000 个字符，实际 ${s.length} 个`);
    assert.ok(s.startsWith('进行中：'), `A：截短后第一行仍应是「进行中：」，实际开头：${s.slice(0, 40)}`);
  });

  it('A13 对真实 eng 命令产生的 state.json 同样适用（init、认领、中断、通过、保存检查点）', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpRoot(t, { git: false, init: true });
    const env = (min) => ({ ENG_NOW: at(min) });
    const ok = (args, min, what) => okData(p.run(args, { env: env(min) }), what);
    for (const id of ['T-RUN', 'T-INT', 'T-RDY', 'T-DONE']) ok(['task', 'add', '--id', id, '--title', `任务 ${id}`], 1, `准备：task add ${id}`);
    ok(['task', 'set', 'T-RUN', '--status', 'in_progress', '--agent', 'claude-run'], 10, '准备：T-RUN 进入 in_progress');
    ok(['task', 'set', 'T-INT', '--status', 'in_progress', '--agent', 'gemini-int'], 11, '准备：T-INT 进入 in_progress');
    ok(['task', 'set', 'T-INT', '--status', 'interrupted'], 12, '准备：T-INT 中断');
    ok(['task', 'set', 'T-DONE', '--status', 'in_progress', '--agent', 'codex-done'], 20, '准备：T-DONE 进入 in_progress');
    ok(['test', 'record', '--task', 'T-DONE', '--suite', 'unit', '--result', 'pass'], 30, '准备：T-DONE 记一条通过');
    ok(['task', 'set', 'T-DONE', '--status', 'testing'], 40, '准备：T-DONE 进入 testing');
    ok(['task', 'set', 'T-DONE', '--status', 'passed'], 50, '准备：T-DONE 标为 passed');
    ok(['checkpoint', 'save', '--note', '集成用例检查点', '--no-git'], 90, '准备：保存检查点');

    const s = stateSummary(p.root);
    assert.ok(lineOf(s, '进行中：').includes('T-RUN ←claude-run'), `A：应含「T-RUN ←claude-run」，实际：\n${s}`);
    assert.ok(lineOf(s, '已中断：').includes('T-INT'), `A：「已中断」应含 T-INT，实际：\n${s}`);
    assert.ok(lineOf(s, '就绪：').includes('T-RDY'), `A：「就绪」应含 T-RDY，实际：\n${s}`);
    assert.ok(
      lineOf(s, '最近完成：').includes(`T-DONE（${at(50).slice(0, 10)} ←codex-done）`),
      `A：passed 的 T-DONE 没有 completed_at，应按 passed_at 写成「T-DONE（${at(50).slice(0, 10)} ←codex-done）」，实际：\n${s}`,
    );
    assert.match(
      lineOf(s, '最新检查点：'),
      new RegExp(`^最新检查点：CP-\\d{6} ${at(90).slice(0, 16)} 集成用例检查点`),
      `A：最新检查点应写成「CP-编号 ${at(90).slice(0, 16)} 集成用例检查点」，实际：\n${s}`,
    );
  });
});

// ---------------------------------------------------------------------------
// B  tools/eng/handoff-context.mjs（Claude 侧 SessionStart / UserPromptSubmit 钩子）
// ---------------------------------------------------------------------------

/** 原有输出的开头（保持不变）。 */
const HOOK_HEAD = '[本地项目交接 · HANDOVER.md] 这段记录用于理解项目进度。用户要求继续时，按最新交接的未完项接手；本轮有具体要求时以用户消息为准。\n';
const AUTO_MARK = '[工程状态 · 自动生成]';

/** 原有输出：HANDOVER.md 手写部分的第一个二级标题区段，超过 2400 字截断。B 要求它保持不变。 */
function originalHookOutput(section) {
  const limit = 2400;
  const excerpt = section.length > limit ? `${section.slice(0, limit)}…（完整内容见 HANDOVER.md 顶部）` : section;
  return `${HOOK_HEAD}## ${excerpt}\n`;
}

const SECTION = '2026-11-28 交接（Claude 写）\n\n- 验收测试已写完，等实现。\n- 下一步：实现交接摘要。';
const HANDOVER = [
  '# 工程交接',
  '',
  `## ${SECTION}`,
  '',
  '## 2026-11-27 更早的交接',
  '',
  '更早的区段不注入。',
  '',
  '<!-- eng:auto:start -->',
  '## 自动生成区（钩子不读这里）',
  '',
  '<!-- eng:auto:end -->',
  '',
].join('\n');

/** 把钩子脚本与 lib/ 复制到临时项目里相同的相对位置（脚本按自身位置找项目根 ../../）。 */
function installHook(p) {
  fs.mkdirSync(p.abs('tools/eng'), { recursive: true });
  fs.copyFileSync(path.join(ENG_DIR, 'handoff-context.mjs'), p.abs('tools/eng/handoff-context.mjs'));
  fs.cpSync(path.join(ENG_DIR, 'lib'), p.abs('tools/eng/lib'), { recursive: true });
}

/** 像 Claude Code 那样运行钩子：stdin 给一段事件 JSON，收 stdout 与退出码。 */
function runHook(p, { cwd } = {}) {
  const r = spawnSync(process.execPath, [p.abs('tools/eng/handoff-context.mjs')], {
    cwd: cwd ?? p.root,
    env: childEnv(),
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '继续' }),
    encoding: 'utf8',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', signal: r.signal ?? null, spawnError: r.error?.message ?? null };
}

const hookInfo = (r) =>
  [
    '',
    `  退出码: ${r.code}${r.signal ? `（信号 ${r.signal}）` : ''}${r.spawnError ? `（启动失败 ${r.spawnError}）` : ''}`,
    `  stdout: ${r.stdout || '（空）'}`,
    `  stderr: ${r.stderr.trim().slice(-1500) || '（空）'}`,
  ].join('\n');

/** 断言 text 以自动生成段开头（允许前面有换行），且段里原样含有 stateSummary 的结果。 */
function assertAutoSegment(text, summary, r, what) {
  const seg = text.replace(/^\n+/, '');
  assert.ok(seg.startsWith(AUTO_MARK), `B：${what}应以「${AUTO_MARK}」开头${hookInfo(r)}`);
  assert.ok(summary.length > 0, `B：夹具的 stateSummary 不应为空（测试前提）`);
  assert.ok(seg.includes(summary), `B：自动生成段的内容应是 stateSummary(项目根)：\n${summary}${hookInfo(r)}`);
}

describe('B handoff-context.mjs 在原有交接段之后追加自动生成的工程状态段', () => {
  it('B1 HANDOVER.md 与 state.json 都在：原有输出不变，其后是「[工程状态 · 自动生成]」段', async (t) => {
    const p = tmpRoot(t);
    installHook(p);
    p.write('HANDOVER.md', HANDOVER);
    writeState(p, fullState());
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    const original = originalHookOutput(SECTION);
    assert.ok(r.stdout.startsWith(original), `B：原有输出（第一个区段）应原样在最前面，期望开头：\n${original}${hookInfo(r)}`);
    const rest = r.stdout.slice(original.length);
    assert.ok(rest.includes('ENG-11 ←lead-claude'), `B：追加段应含进行中的「ENG-11 ←lead-claude」${hookInfo(r)}`);
    assert.ok(rest.includes('DONE-03（2026-11-28 ←codex-x）'), `B：追加段应含最近完成的「DONE-03（2026-11-28 ←codex-x）」${hookInfo(r)}`);
    assert.ok(!rest.includes('更早的交接'), `B：追加段不应带入 HANDOVER.md 的其他区段${hookInfo(r)}`);
    const stateSummary = await loadSummary();
    assertAutoSegment(rest, stateSummary(p.root), r, '原有输出之后的追加段');
  });

  it('B2 第一个区段超过 2400 字时照旧截断，自动生成段完整追加在截断说明之后', async (t) => {
    const p = tmpRoot(t);
    installHook(p);
    const longSection = `2026-11-28 很长的交接\n\n${'长'.repeat(3000)}`;
    p.write('HANDOVER.md', `# 工程交接\n\n## ${longSection}\n`);
    writeState(p, fullState());
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    const original = originalHookOutput(longSection);
    assert.ok(r.stdout.startsWith(original), `B：超长区段应照旧截到 2400 字并附「…（完整内容见 HANDOVER.md 顶部）」${hookInfo(r)}`);
    const stateSummary = await loadSummary();
    assertAutoSegment(r.stdout.slice(original.length), stateSummary(p.root), r, '截断说明之后的追加段');
  });

  it('B3 HANDOVER.md 不存在、state.json 存在：只输出自动生成段', async (t) => {
    const p = tmpRoot(t);
    installHook(p);
    writeState(p, fullState());
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.ok(!r.stdout.includes(HOOK_HEAD.trim()), `B：没有 HANDOVER.md 时不应输出原有交接段的开头${hookInfo(r)}`);
    assert.ok(r.stdout.includes('ENG-11 ←lead-claude'), `B：应输出自动生成段（含「ENG-11 ←lead-claude」）${hookInfo(r)}`);
    const stateSummary = await loadSummary();
    assertAutoSegment(r.stdout, stateSummary(p.root), r, '只有 state.json 时的输出');
  });

  it('B4 HANDOVER.md 的手写部分没有二级标题区段（## 只在自动区里）、state.json 存在：只输出自动生成段', async (t) => {
    const p = tmpRoot(t);
    installHook(p);
    p.write('HANDOVER.md', '# 工程交接\n\n还没有交接记录。\n\n<!-- eng:auto:start -->\n## 自动生成区\n\n不注入。\n<!-- eng:auto:end -->\n');
    writeState(p, fullState());
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.ok(!r.stdout.includes(HOOK_HEAD.trim()), `B：没有区段时不应输出原有交接段${hookInfo(r)}`);
    assert.ok(!r.stdout.includes('不注入。'), `B：自动区（eng:auto:start 之后）的内容不应注入${hookInfo(r)}`);
    const stateSummary = await loadSummary();
    assertAutoSegment(r.stdout, stateSummary(p.root), r, '没有区段时的输出');
  });

  it('B5 HANDOVER.md 与 state.json 都没有：什么都不输出，退出码 0', (t) => {
    const p = tmpRoot(t);
    installHook(p);
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.equal(r.stdout, '', `B：两者都没有时 stdout 应为空${hookInfo(r)}`);
  });

  it('B6 HANDOVER.md 在、state.json 缺失：只有原有输出，不附空的自动生成段', (t) => {
    const p = tmpRoot(t);
    installHook(p);
    p.write('HANDOVER.md', HANDOVER);
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.equal(r.stdout, originalHookOutput(SECTION), `B：没有 state.json 时 stateSummary 为空，输出应与原有输出完全相同${hookInfo(r)}`);
  });

  it('B7 state.json 损坏时钩子不崩溃：退出码 0，原有输出照旧', (t) => {
    const p = tmpRoot(t);
    installHook(p);
    p.write('.eng/state.json', '{"tasks": {"ENG-11": ');
    const bare = runHook(p);
    assert.equal(bare.code, 0, `B：state.json 损坏、没有 HANDOVER.md 时退出码也应为 0${hookInfo(bare)}`);
    p.write('HANDOVER.md', HANDOVER);
    const r = runHook(p);
    assert.equal(r.code, 0, `B：state.json 损坏时退出码应为 0${hookInfo(r)}`);
    assert.ok(r.stdout.startsWith(originalHookOutput(SECTION)), `B：state.json 损坏时原有输出应照旧${hookInfo(r)}`);
  });

  it('B8 按脚本自身位置找项目根：当前目录是另一个带交接与状态的目录时也不读它', async (t) => {
    const p = tmpRoot(t);
    installHook(p);
    p.write('HANDOVER.md', HANDOVER);
    writeState(p, fullState());
    const decoy = p.scratch('decoy');
    fs.mkdirSync(path.join(decoy, '.eng'), { recursive: true });
    fs.writeFileSync(path.join(decoy, 'HANDOVER.md'), '# 别的项目\n\n## 诱饵交接区段\n\n不应出现。\n');
    fs.writeFileSync(path.join(decoy, '.eng', 'state.json'), JSON.stringify(stateWith([task('DECOY-77', 'in_progress', { claimed_by: 'decoy-holder' })])));
    const r = runHook(p, { cwd: decoy });
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.ok(r.stdout.startsWith(originalHookOutput(SECTION)), `B：应读脚本所在项目的 HANDOVER.md，而不是当前目录的${hookInfo(r)}`);
    assert.ok(!r.stdout.includes('诱饵') && !r.stdout.includes('DECOY-77'), `B：不应读当前目录里的交接或状态文件${hookInfo(r)}`);
    assert.ok(r.stdout.includes('ENG-11 ←lead-claude'), `B：自动生成段应来自脚本所在项目的 state.json${hookInfo(r)}`);
  });
});

// ---------------------------------------------------------------------------
// C  tools/eng/agy-relay.mjs 的 summarizeWorkspaceProgress(root)（Gemini / Antigravity 侧）
// ---------------------------------------------------------------------------

/** C 组夹具：进行中三态各一个、就绪 2 个、completed 3 个 + passed 2 个，另有不该被统计的状态。 */
function relayState() {
  return stateWith(
    [
      task('ENG-11', 'in_progress', { claimed_by: 'lead-claude' }),
      task('PKG-40', 'under_review', { claimed_by: 'gemini-h4' }),
      task('M-J3', 'testing', { claimed_by: 'codex-x' }),
      task('RDY-01', 'ready'),
      task('RDY-02', 'ready'),
      task('DONE-01', 'completed', { last_claimed_by: 'gemini-h4', passed_at: '2026-11-27T10:00:00.000Z', completed_at: '2026-11-27T12:00:00.000Z' }),
      task('DONE-02', 'completed', { last_claimed_by: 'lead-claude', passed_at: '2026-11-26T10:00:00.000Z', completed_at: '2026-11-26T12:00:00.000Z' }),
      task('DONE-03', 'completed', { last_claimed_by: 'codex-x', passed_at: '2026-11-25T10:00:00.000Z', completed_at: '2026-11-25T12:00:00.000Z' }),
      task('DONE-04', 'passed', { last_claimed_by: 'gemini-h4', passed_at: '2026-11-28T12:00:00.000Z' }),
      task('DONE-05', 'passed', { last_claimed_by: 'lead-claude', passed_at: '2026-11-24T12:00:00.000Z' }),
      task('PKG-38', 'interrupted', { last_claimed_by: 'gemini-h4' }),
      task('PEND-01', 'pending'),
      task('BLK-01', 'blocked'),
      task('FAIL-01', 'failed'),
    ],
    [cp('CP-000009', '2026-11-28T09:15:00.000Z', '接力用例检查点')],
  );
}

/** 旧实现读的 .eng/tasks.json：放一份内容不同的诱饵，新实现不应读它。 */
function writeDecoyTasksJson(p) {
  p.write(
    '.eng/tasks.json',
    JSON.stringify({
      tasks: [
        { id: 'DECOY-RUN', title: '诱饵进行中', status: 'in_progress', owner: 'decoy' },
        { id: 'DECOY-RDY', title: '诱饵就绪', status: 'ready' },
        { id: 'DECOY-DONE', title: '诱饵完成', status: 'completed' },
      ],
    }),
  );
}

const entryText = (e) => (typeof e === 'string' ? e : JSON.stringify(e));

/** list 里恰好有一项提到 id，且一共 ids.length 项。 */
function assertEntries(list, ids, what) {
  assert.ok(Array.isArray(list), `C：${what}应是数组，实际 ${JSON.stringify(list)}`);
  const texts = list.map(entryText);
  for (const id of ids) {
    const n = texts.filter((x) => x.includes(id)).length;
    assert.equal(n, 1, `C：${what}应恰有一项是 ${id}，实际 ${JSON.stringify(texts)}`);
  }
  assert.equal(texts.length, ids.length, `C：${what}应正好 ${ids.length} 项（${ids.join('、')}），实际 ${JSON.stringify(texts)}`);
  assert.ok(!texts.some((x) => x.includes('DECOY')), `C：${what}不应来自 .eng/tasks.json，实际 ${JSON.stringify(texts)}`);
}

const loadRelay = () => importEng('agy-relay.mjs', ['summarizeWorkspaceProgress', 'buildRelayPrompt']);

describe('C agy-relay 的 summarizeWorkspaceProgress 读真实状态文件 .eng/state.json', () => {
  it('C1 从 state.json 读任务：inProgress 收进行中三态，ready 收就绪，completedCount 统计 completed 与 passed', async (t) => {
    const { summarizeWorkspaceProgress } = await loadRelay();
    const p = tmpRoot(t);
    writeState(p, relayState());
    writeDecoyTasksJson(p);
    const r = summarizeWorkspaceProgress(p.root);
    assertEntries(r.inProgress, ['ENG-11', 'PKG-40', 'M-J3'], 'inProgress ');
    assertEntries(r.ready, ['RDY-01', 'RDY-02'], 'ready ');
    assert.equal(r.completedCount, 5, `C：completedCount 应统计 3 个 completed 与 2 个 passed，共 5，实际 ${r.completedCount}`);
  });

  it('C2 返回值带 stateSummary 字段，等于 stateSummary(root)', async (t) => {
    const { summarizeWorkspaceProgress } = await loadRelay();
    const p = tmpRoot(t);
    writeState(p, relayState());
    const r = summarizeWorkspaceProgress(p.root);
    assert.equal(typeof r.stateSummary, 'string', `C：返回值应有字符串字段 stateSummary，实际 ${JSON.stringify(r.stateSummary)}`);
    const stateSummary = await loadSummary();
    assert.equal(r.stateSummary, stateSummary(p.root), 'C：stateSummary 字段应等于 stateSummary(root)');
    assert.ok(r.stateSummary.includes('ENG-11 ←lead-claude'), `C：stateSummary 字段应含「ENG-11 ←lead-claude」，实际：\n${r.stateSummary}`);
  });

  it('C3 只有 .eng/tasks.json、没有 state.json 时不再读它：全部为空，不抛异常', async (t) => {
    const { summarizeWorkspaceProgress } = await loadRelay();
    const p = tmpRoot(t);
    writeDecoyTasksJson(p);
    const r = summarizeWorkspaceProgress(p.root);
    assert.deepEqual(r.inProgress, [], `C：没有 state.json 时 inProgress 应为空（不读 .eng/tasks.json），实际 ${JSON.stringify(r.inProgress)}`);
    assert.deepEqual(r.ready, [], `C：没有 state.json 时 ready 应为空（不读 .eng/tasks.json），实际 ${JSON.stringify(r.ready)}`);
    assert.equal(r.completedCount, 0, `C：没有 state.json 时 completedCount 应为 0，实际 ${r.completedCount}`);
    assert.equal(r.stateSummary, '', `C：没有 state.json 时 stateSummary 应为空字符串，实际 ${JSON.stringify(r.stateSummary)}`);
  });

  it('C4 Gemini 的接力提示词里能看到 state.json 中的进行中与就绪任务', async (t) => {
    const { buildRelayPrompt } = await loadRelay();
    const p = tmpRoot(t);
    writeState(p, relayState());
    writeDecoyTasksJson(p);
    const prompt = buildRelayPrompt({
      root: p.root,
      targetPool: 'google',
      targetModel: 'gemini-test-model',
      actor: 'gemini',
      state: { pendingBatches: [], goalSummary: '' },
      triggerReason: 'eng11_test',
    });
    assert.equal(typeof prompt, 'string', 'C：buildRelayPrompt 应返回字符串');
    for (const id of ['ENG-11', 'RDY-01']) assert.ok(prompt.includes(id), `C：接力提示词应能看到 state.json 里的 ${id}，实际：\n${prompt}`);
    assert.ok(!prompt.includes('DECOY'), `C：接力提示词不应带入 .eng/tasks.json 的内容，实际：\n${prompt}`);
  });

  // 依据：ENG-11 任务的验收标准“Claude 与 Gemini 两侧注入的上下文都含从 .eng/state.json 自动生成的
  // 进行中/已中断/就绪/最近完成/最新检查点”。Gemini 侧的注入是 Antigravity SessionStart 钩子的 systemMessage。
  it('C5 Gemini 侧 SessionStart 注入的 systemMessage 含 stateSummary(root)（ENG-11 验收标准）', async (t) => {
    const { handleHookEvent } = await importEng('agy-relay.mjs', ['handleHookEvent']);
    const p = tmpRoot(t);
    p.write('HANDOVER.md', HANDOVER);
    writeState(p, relayState());
    const out = await handleHookEvent(
      'session-start',
      { conversationId: 'conv-eng11-c5', modelName: 'gemini-4-carbon-high' },
      { root: p.root, skipCliSideEffects: true },
    );
    const msg = out?.injectSteps?.[0]?.systemMessage?.systemMessage;
    assert.equal(typeof msg, 'string', `C：session-start 应注入 systemMessage，实际 ${JSON.stringify(out)}`);
    assert.ok(msg.includes('ENG-11 ←lead-claude'), `C：Gemini 注入的上下文应含进行中的「ENG-11 ←lead-claude」，实际：\n${msg}`);
    const stateSummary = await loadSummary();
    assert.ok(msg.includes(stateSummary(p.root)), `C：Gemini 注入的上下文应原样含 stateSummary(root)，实际：\n${msg}`);
    assert.ok(msg.includes(SECTION.split('\n')[0]), `C：原有的 HANDOVER.md 交接摘录应照旧注入，实际：\n${msg}`);
  });
});

// ---------------------------------------------------------------------------
// D  检查点提交的署名（node tools/eng/cli.mjs checkpoint save --commit）
// ---------------------------------------------------------------------------

/** 项目配置里的 AI 合著尾注（eng project set --commit-trailer）。 */
const PROJECT_TRAILER = 'Co-Authored-By: Test Claude <claude-test@example.invalid>';
/** 环境变量 ENG_COMMIT_TRAILER 给的另一条尾注。 */
const ENV_TRAILER = 'Co-Authored-By: Test Gemini <gemini-test@example.invalid>';
/** 去掉 Antigravity 的环境变量，免得在 Antigravity 终端里跑测试时 actor 被解析成 gemini。 */
const NO_AGY = Object.freeze({ ANTIGRAVITY_LS_ADDRESS: undefined, ANTIGRAVITY_PROJECT_ID: undefined });
/** 假的 Claude Code 会话 ID。 */
const SID = '0a1b2c3d-1111-4111-8111-111111111111';

/**
 * 在一个新的 Git 临时项目里：设项目尾注 → 改一个文件 → checkpoint save --commit，返回提交信息。
 * env 叠加在 helpers 的默认环境（ENG_ACTOR=tester）之上；值为 undefined 表示删除该变量。
 */
function commitMessageOf(t, { args = [], env = {} } = {}) {
  const p = tmpRoot(t, { git: true, init: true });
  okData(p.run(['project', 'set', '--commit-trailer', PROJECT_TRAILER], { env: { ENG_NOW: at(1) } }), '准备：project set --commit-trailer');
  assert.equal(p.readJson('.eng/project.json').commit_trailer, PROJECT_TRAILER, '准备：项目配置里应已写入 commit_trailer');
  p.write('work/change.txt', `改动 ${crypto.randomUUID()}\n`);
  const res = p.run(['checkpoint', 'save', '--note', 'ENG-11 署名用例', '--commit', ...args], { env: { ENG_NOW: at(5), ...NO_AGY, ...env } });
  const data = okData(res, 'checkpoint save --commit');
  assert.equal(data.checkpoint?.git?.write_error ?? null, null, `D：Git 写入不应失败${describeRun(res)}`);
  assert.match(String(data.commit ?? ''), /^[0-9a-f]{40}$/, `D：checkpoint save --commit 应产生一个提交${describeRun(res)}`);
  const msg = p.git(['log', '-1', '--format=%B', data.commit]).stdout;
  return { msg, res };
}

const msgLines = (msg) => msg.split('\n').map((l) => l.trimEnd());

/** 提交信息恰有一行 `Eng-Actor: <actor>`；尾注 trailer 为 null 时不应有任何 Co-Authored-By 行。 */
function assertSignature(msg, { actor, trailer }, what) {
  const lines = msgLines(msg);
  const actorLines = lines.filter((l) => /^Eng-Actor:/i.test(l));
  assert.deepEqual(actorLines, [`Eng-Actor: ${actor}`], `D：${what}：提交信息应恰有一行「Eng-Actor: ${actor}」，实际提交信息：\n${msg}`);
  const coLines = lines.filter((l) => /^Co-Authored-By:/i.test(l));
  if (trailer === null) {
    assert.deepEqual(coLines, [], `D：${what}：不应加任何 AI 合著尾注，实际提交信息：\n${msg}`);
  } else {
    assert.deepEqual(coLines, [trailer], `D：${what}：应只加一行尾注「${trailer}」，实际提交信息：\n${msg}`);
  }
}

describe('D 检查点提交带 Eng-Actor 行，AI 合著尾注按 ENG_COMMIT_TRAILER 与 actor 决定', () => {
  const CASES = [
    { name: 'D1 --actor claude：Eng-Actor: claude，加项目配置的尾注', args: ['--actor', 'claude'], env: {}, actor: 'claude', trailer: PROJECT_TRAILER },
    { name: 'D2 ENG_ACTOR=claude（不带 --actor）：同样加项目配置的尾注', args: [], env: { ENG_ACTOR: 'claude' }, actor: 'claude', trailer: PROJECT_TRAILER },
    {
      name: 'D3 只有 CLAUDE_CODE_SESSION_ID：Eng-Actor: session:前 8 位，加项目配置的尾注',
      args: [],
      env: { ENG_ACTOR: undefined, CLAUDE_CODE_SESSION_ID: SID },
      actor: `session:${SID.slice(0, 8)}`,
      trailer: PROJECT_TRAILER,
    },
    { name: 'D4 --actor gemini：Eng-Actor: gemini，不加 Claude 署名', args: ['--actor', 'gemini'], env: {}, actor: 'gemini', trailer: null },
    { name: 'D5 --actor codex：Eng-Actor: codex，不加 Claude 署名', args: ['--actor', 'codex'], env: {}, actor: 'codex', trailer: null },
    {
      name: 'D6 没有任何身份信息（actor 为 cli）：Eng-Actor: cli，不加尾注',
      args: [],
      env: { ENG_ACTOR: undefined, CLAUDE_CODE_SESSION_ID: undefined },
      actor: 'cli',
      trailer: null,
    },
    { name: 'D7 其他 actor（ENG_ACTOR=tester）：Eng-Actor: tester，不加尾注', args: [], env: { ENG_ACTOR: 'tester' }, actor: 'tester', trailer: null },
    {
      name: 'D8 Antigravity 终端里（有 ANTIGRAVITY_PROJECT_ID，也有 Claude 会话 ID）不带 actor：Eng-Actor: gemini，不加 Claude 署名',
      args: [],
      env: { ENG_ACTOR: undefined, ANTIGRAVITY_PROJECT_ID: 'agy-proj-test', CLAUDE_CODE_SESSION_ID: SID },
      actor: 'gemini',
      trailer: null,
    },
    {
      name: 'D9 设了 ENG_COMMIT_TRAILER 就用它：actor 为 gemini 时也加这一条',
      args: ['--actor', 'gemini'],
      env: { ENG_COMMIT_TRAILER: ENV_TRAILER },
      actor: 'gemini',
      trailer: ENV_TRAILER,
    },
    {
      name: 'D10 ENG_COMMIT_TRAILER 优先于项目配置：actor 为 claude 时只加环境变量给的尾注',
      args: ['--actor', 'claude'],
      env: { ENG_COMMIT_TRAILER: ENV_TRAILER },
      actor: 'claude',
      trailer: ENV_TRAILER,
    },
    {
      name: 'D11 ENG_COMMIT_TRAILER 为空串：不加任何尾注（actor 为 claude 也不加），Eng-Actor 照样有',
      args: ['--actor', 'claude'],
      env: { ENG_COMMIT_TRAILER: '' },
      actor: 'claude',
      trailer: null,
    },
  ];
  for (const c of CASES) {
    it(c.name, (t) => {
      const { msg } = commitMessageOf(t, { args: c.args, env: c.env });
      assertSignature(msg, c, c.name.split(' ')[0]);
    });
  }
});

// ---------------------------------------------------------------------------
// E  actor 解析（tools/eng/lib/util.mjs 的 actorId）
// ---------------------------------------------------------------------------

const ACTOR_ENV_KEYS = ['ENG_ACTOR', 'ANTIGRAVITY_LS_ADDRESS', 'ANTIGRAVITY_PROJECT_ID', 'CLAUDE_CODE_SESSION_ID'];

/** 在本进程里临时设置（值为 undefined 表示删除）这几个环境变量，执行 fn 后原样恢复。 */
function withActorEnv(vars, fn) {
  const saved = Object.fromEntries(ACTOR_ENV_KEYS.map((k) => [k, process.env[k]]));
  try {
    for (const k of ACTOR_ENV_KEYS) {
      const v = Object.hasOwn(vars, k) ? vars[k] : undefined;
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const ALL_ACTOR_ENV = Object.freeze({
  ENG_ACTOR: 'bob',
  ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9',
  ANTIGRAVITY_PROJECT_ID: 'agy-proj-test',
  CLAUDE_CODE_SESSION_ID: SID,
});

/** 读临时项目事件日志的最后一条。 */
function lastEvent(p) {
  const lines = p.read('.eng/events.jsonl').split('\n').filter(Boolean);
  return JSON.parse(lines.at(-1));
}

describe('E actorId：--actor → ENG_ACTOR → Antigravity 环境为 gemini → CLAUDE_CODE_SESSION_ID → cli', () => {
  const loadActorId = async () => (await importEng('lib/util.mjs', ['actorId'])).actorId;

  it('E1 --actor 最优先（其余变量都设了也一样）', async () => {
    const actorId = await loadActorId();
    assert.equal(withActorEnv(ALL_ACTOR_ENV, () => actorId({ actor: 'alice' })), 'alice', 'E：给了 --actor 时 actor 应为它');
  });

  it('E2 没有 --actor 时 ENG_ACTOR 优先于 Antigravity 与 Claude 会话', async () => {
    const actorId = await loadActorId();
    assert.equal(withActorEnv(ALL_ACTOR_ENV, () => actorId({})), 'bob', 'E：有 ENG_ACTOR 时 actor 应为它');
    assert.equal(withActorEnv(ALL_ACTOR_ENV, () => actorId()), 'bob', 'E：不传参数时同样按 ENG_ACTOR');
  });

  it('E3 有 ANTIGRAVITY_LS_ADDRESS 时为 gemini（即使也有 CLAUDE_CODE_SESSION_ID）', async () => {
    const actorId = await loadActorId();
    const got = withActorEnv({ ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9', CLAUDE_CODE_SESSION_ID: SID }, () => actorId({}));
    assert.equal(got, 'gemini', `E：Antigravity 环境（ANTIGRAVITY_LS_ADDRESS）里 actor 应为 gemini，实际 ${got}`);
  });

  it('E4 只有 ANTIGRAVITY_PROJECT_ID 时也为 gemini', async () => {
    const actorId = await loadActorId();
    const got = withActorEnv({ ANTIGRAVITY_PROJECT_ID: 'agy-proj-test' }, () => actorId({}));
    assert.equal(got, 'gemini', `E：Antigravity 环境（ANTIGRAVITY_PROJECT_ID）里 actor 应为 gemini，实际 ${got}`);
  });

  it('E5 只有 CLAUDE_CODE_SESSION_ID 时为 session:前 8 位', async () => {
    const actorId = await loadActorId();
    const got = withActorEnv({ CLAUDE_CODE_SESSION_ID: SID }, () => actorId({}));
    assert.equal(got, `session:${SID.slice(0, 8)}`, `E：只有 Claude 会话 ID 时 actor 应为 session:${SID.slice(0, 8)}，实际 ${got}`);
  });

  it('E6 什么都没有时为 cli', async () => {
    const actorId = await loadActorId();
    const got = withActorEnv({}, () => actorId({}));
    assert.equal(got, 'cli', `E：没有任何身份信息时 actor 应为 cli，实际 ${got}`);
  });

  it('E7 经 eng 命令黑盒验证：Antigravity 终端里不带 actor 的事件署名为 gemini，--actor 仍最优先', (t) => {
    const p = tmpRoot(t, { git: false, init: true });
    const agyLs = { ENG_NOW: at(1), ENG_ACTOR: undefined, ...NO_AGY, ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9', CLAUDE_CODE_SESSION_ID: SID };
    okData(p.run(['task', 'add', '--id', 'T1', '--title', '任务 T1'], { env: agyLs }), 'task add（Antigravity 环境，ANTIGRAVITY_LS_ADDRESS）');
    assert.equal(lastEvent(p).actor, 'gemini', 'E：Antigravity 环境里不带 actor 的 eng 命令，事件 actor 应为 gemini');

    const agyProj = { ENG_NOW: at(2), ENG_ACTOR: undefined, ...NO_AGY, ANTIGRAVITY_PROJECT_ID: 'agy-proj-test' };
    okData(p.run(['task', 'note', 'T1', '--text', '只有项目 ID'], { env: agyProj }), 'task note（Antigravity 环境，ANTIGRAVITY_PROJECT_ID）');
    assert.equal(lastEvent(p).actor, 'gemini', 'E：只有 ANTIGRAVITY_PROJECT_ID 时事件 actor 也应为 gemini');

    okData(p.run(['task', 'note', 'T1', '--text', '显式身份', '--actor', 'claude'], { env: { ...agyLs, ENG_NOW: at(3) } }), 'task note --actor claude');
    assert.equal(lastEvent(p).actor, 'claude', 'E：--actor 应优先于 Antigravity 环境');

    okData(p.run(['task', 'note', 'T1', '--text', 'ENG_ACTOR'], { env: { ...agyLs, ENG_NOW: at(4), ENG_ACTOR: 'bob' } }), 'task note（ENG_ACTOR=bob）');
    assert.equal(lastEvent(p).actor, 'bob', 'E：ENG_ACTOR 应优先于 Antigravity 环境');

    const claudeOnly = { ENG_NOW: at(5), ENG_ACTOR: undefined, ...NO_AGY, CLAUDE_CODE_SESSION_ID: SID };
    okData(p.run(['task', 'note', 'T1', '--text', 'Claude 会话'], { env: claudeOnly }), 'task note（只有 Claude 会话 ID）');
    assert.equal(lastEvent(p).actor, `session:${SID.slice(0, 8)}`, 'E：没有 Antigravity 变量时回到 session:前 8 位');

    const nothing = { ENG_NOW: at(6), ENG_ACTOR: undefined, ...NO_AGY, CLAUDE_CODE_SESSION_ID: undefined };
    okData(p.run(['task', 'note', 'T1', '--text', '无身份'], { env: nothing }), 'task note（无任何身份）');
    assert.equal(lastEvent(p).actor, 'cli', 'E：没有任何身份信息时事件 actor 应为 cli');
  });
});

// ---------------------------------------------------------------------------
// F  tools/eng/collab.mjs lock-tests 的 --out 位置
// ---------------------------------------------------------------------------

const SAMPLE_TEST = "import assert from 'node:assert/strict';\nassert.equal(1, 1);\n";

/**
 * 临时 Git 项目里放好 collab.mjs（连同 lib/）、真实项目的 .gitignore 和一个测试文件。
 * collab.mjs 按自身位置找项目根，所以锁定清单只会写进这个临时项目。
 */
function collabProject(t) {
  const p = tmpRoot(t, { git: true, init: false });
  fs.mkdirSync(p.abs('tools/eng'), { recursive: true });
  fs.copyFileSync(path.join(ENG_DIR, 'collab.mjs'), p.abs('tools/eng/collab.mjs'));
  fs.cpSync(path.join(ENG_DIR, 'lib'), p.abs('tools/eng/lib'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, '.gitignore'), p.abs('.gitignore'));
  p.write('tests/sample.test.mjs', SAMPLE_TEST);
  return p;
}

function runCollab(p, args) {
  const r = spawnSync(process.execPath, [p.abs('tools/eng/collab.mjs'), ...args], {
    cwd: p.root,
    env: childEnv(),
    encoding: 'utf8',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', signal: r.signal ?? null, spawnError: r.error?.message ?? null };
}

const collabInfo = (r, args) =>
  [
    '',
    `  命令: collab.mjs ${args.join(' ')}`,
    `  退出码: ${r.code}${r.signal ? `（信号 ${r.signal}）` : ''}${r.spawnError ? `（启动失败 ${r.spawnError}）` : ''}`,
    `  stdout: ${r.stdout.trim().slice(-1500) || '（空）'}`,
    `  stderr: ${r.stderr.trim().slice(-1500) || '（空）'}`,
  ].join('\n');

/** 断言 lock-tests 被拒绝：退出码非 0、错误信息提到 .eng/test-locks/、清单没有写出来。 */
function assertRefused(p, out, { json = false } = {}) {
  const args = ['lock-tests', 'tests/sample.test.mjs', '--out', out, ...(json ? ['--json'] : [])];
  const r = runCollab(p, args);
  assert.notEqual(r.code, 0, `F：--out 指向 .eng/runtime/ 时应报错、退出码非 0${collabInfo(r, args)}`);
  assert.ok(r.code !== null, `F：collab.mjs 应正常退出而不是被杀掉${collabInfo(r, args)}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /\.eng\/test-locks\//, `F：错误信息里应提到 .eng/test-locks/${collabInfo(r, args)}`);
  const target = path.isAbsolute(out) ? out : path.resolve(p.root, out);
  assert.ok(!fs.existsSync(target), `F：被拒绝时不应写出锁定清单 ${out}${collabInfo(r, args)}`);
  return r;
}

describe('F collab.mjs lock-tests：锁定清单不能写进被忽略的 .eng/runtime/', () => {
  it('F1 --out .eng/runtime/<文件>：报错、退出码非 0、错误信息提到 .eng/test-locks/，不写文件', (t) => {
    const p = collabProject(t);
    assertRefused(p, '.eng/runtime/eng11-tests.json');
    const runtimeDir = p.abs('.eng/runtime');
    const left = fs.existsSync(runtimeDir) ? fs.readdirSync(runtimeDir, { recursive: true }) : [];
    assert.deepEqual(left, [], `F：被拒绝后 .eng/runtime/ 下不应留下任何文件，实际 ${JSON.stringify(left)}`);
  });

  it('F2 带 --json 时同样拒绝：退出码非 0，输出里说明应改用 .eng/test-locks/', (t) => {
    const p = collabProject(t);
    const r = assertRefused(p, '.eng/runtime/sub/eng11-tests.json', { json: true });
    let doc = null;
    try {
      doc = JSON.parse(r.stdout);
    } catch {
      doc = null;
    }
    assert.ok(doc && doc.ok === false, `F：--json 时被拒绝，stdout 应是 ok:false 的 JSON${collabInfo(r, ['lock-tests', '…', '--json'])}`);
  });

  it('F3 其他写法指向 .eng/runtime/ 也拒绝：./ 前缀、带 .. 的路径、绝对路径', (t) => {
    const p = collabProject(t);
    for (const out of ['./.eng/runtime/a-tests.json', 'tests/../.eng/runtime/b-tests.json', p.abs('.eng/runtime/c-tests.json')]) {
      assertRefused(p, out);
    }
  });

  it('F4 --out .eng/test-locks/<文件>：照常写出，清单里是测试文件的 SHA-256', (t) => {
    const p = collabProject(t);
    const args = ['lock-tests', 'tests/sample.test.mjs', '--out', '.eng/test-locks/eng11-tests.json'];
    const r = runCollab(p, args);
    assert.equal(r.code, 0, `F：--out 指向 .eng/test-locks/ 时应成功${collabInfo(r, args)}`);
    assert.ok(p.exists('.eng/test-locks/eng11-tests.json'), `F：应写出 .eng/test-locks/eng11-tests.json${collabInfo(r, args)}`);
    const manifest = p.readJson('.eng/test-locks/eng11-tests.json');
    const digest = crypto.createHash('sha256').update(SAMPLE_TEST).digest('hex');
    assert.ok(Array.isArray(manifest.files), `F：锁定清单应有 files 数组，实际 ${JSON.stringify(manifest)}`);
    assert.deepEqual(
      manifest.files.map((f) => ({ path: f.path, sha256: f.sha256 })),
      [{ path: 'tests/sample.test.mjs', sha256: digest }],
      'F：锁定清单应记下测试文件的相对路径与 SHA-256',
    );
  });

  it('F5 前提核对：项目 .gitignore 忽略 .eng/runtime/、不忽略 .eng/test-locks/（锁定清单能入库）', (t) => {
    const p = collabProject(t);
    const ignored = (rel) => p.git(['check-ignore', '-q', '--no-index', rel], { check: false }).code === 0;
    assert.equal(ignored('.eng/runtime/eng11-tests.json'), true, 'F：.eng/runtime/ 应被 .gitignore 忽略');
    assert.equal(ignored('.eng/test-locks/eng11-tests.json'), false, 'F：.eng/test-locks/ 不应被 .gitignore 忽略，否则锁定清单不入库');
  });
});
