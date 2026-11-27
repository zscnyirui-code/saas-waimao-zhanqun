// tools/eng/tests/r1-a-project-missing.test.mjs
//
// A 组第 2 轮修复的回归测试：L5“project.json 丢了、事件日志还在时，不能被引去 init”（规格 §10、§11、§12）。
// 复核发现：task list、status、checkpoint save 已改成退出码 3 并提示 repair，但
// - 会话启动 Hook（session start）仍只说“这个目录还没有初始化工程状态系统”；
// - 按这个提示运行 init 会以退出码 0 新建一份 project.json（阶段、基线、备份配置全回到默认），
//   并追加第二条 project.init 事件；之后 verify、repair 都不再报任何问题，原来的配置就这样静默丢失。
// 这里覆盖：session start 的提示、init 拒绝执行、其它直接读 project.json 的命令的提示、
// 以及 verify 核对 project.json 的 project_id 与事件日志第一条 project.init 事件（project_mismatch），
// repair 只取回 project_id 对得上的版本。
//
// 约定同 r1-a-locks-tasks.test.mjs：黑盒，只经命令行与临时项目里 .eng/ 的文件观察；每个用例自建临时项目、结束后清理。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { atSec, canonical, describeRun, expectError, makeProject, okData, PROJECT_ID, problemCodes, sha256, snapshotTree, treeDiff } from './helpers.mjs';

const A = (sec = 0, extra = {}) => ({ ENG_NOW: atSec(sec), ...extra });
const REPORT = '.eng/runtime/recovery-report.md';
const PROJECT = '.eng/project.json';
const EVENTS = '.eng/events.jsonl';

const brief = (value, n = 900) => JSON.stringify(value ?? null).slice(0, n);

function setup(t, { git = false, init = true } = {}) {
  const p = makeProject({ git, init });
  t.after(() => p.cleanup());
  return p;
}

/** 事件日志里的事件（解析后）。 */
function events(p) {
  return p.read(EVENTS).split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const initEvents = (p) => events(p).filter((e) => e.type === 'project.init');

/** 按 §2.1 的哈希链在末尾追加事件（模拟旧版本留下的现场）。 */
function appendEvents(p, items) {
  const list = events(p);
  let { seq, hash: prev } = list[list.length - 1];
  const lines = [];
  for (const it of items) {
    seq += 1;
    const body = { seq, ts: it.ts, type: it.type, actor: it.actor ?? 'tester', session: it.session ?? 'sess-a', data: it.data };
    const hash = sha256(`${prev}\n${canonical(body)}`);
    lines.push(JSON.stringify({ ...body, prev, hash }));
    prev = hash;
  }
  fs.appendFileSync(p.abs(EVENTS), `${lines.join('\n')}\n`);
}

/** 准备一个“用过一阵”的项目：阶段改成 freeze、备份保留份数改成 3、加一个任务。 */
function used(p) {
  okData(p.run(['project', 'set', '--phase', 'freeze', '--backup-keep', '3'], { env: A(10) }), '准备阶段：project set');
  okData(p.run(['task', 'add', '--id', 'T1', '--title', '任务 T1'], { env: A(20) }), '准备阶段：task add T1');
  const proj = p.readJson(PROJECT);
  assert.equal(proj.phase, 'freeze', '前提：阶段已改成 freeze');
  return p.read(PROJECT);
}

const errorText = (res) => `${res.json?.error?.message ?? ''}${res.stderr ?? ''}${res.stdout ?? ''}`;

// ===========================================================================
// session start：提示先 recover / repair、不要 init
// ===========================================================================

test('第 2 轮 · L5：project.json 丢失、事件日志还在——session start 提示先 recover / repair、不要 init，不说“还没有初始化”；退出码 0、只读', (t) => {
  const p = setup(t);
  used(p);
  p.rm(PROJECT);

  const before = snapshotTree(p.base);
  const res = p.runText(['session', 'start'], { env: A(60), timeout: 30_000 });
  assert.equal(res.code, 0, `§12：session start 永远退出码 0${describeRun(res)}`);
  const out = res.stdout;
  assert.ok(!out.includes('还没有初始化'), `§12 / L5：project.json 丢了而事件日志还在，这是状态损坏，不能说成“还没有初始化”把人引去 init${describeRun(res)}`);
  assert.ok(out.includes('project.json'), `§12 / L5：应点明 project.json 丢失${describeRun(res)}`);
  assert.ok(out.includes('recover') && out.includes('repair'), `§12 / L5：应提示先运行 recover 或 repair${describeRun(res)}`);
  assert.match(out, /不要[^。\n]*init/, `§12 / L5：应明确说不要运行 init${describeRun(res)}`);
  assert.deepEqual(snapshotTree(p.base), before, `§12：session start 只读，不得新建、删除或改动任何文件（尤其不能凭空建 project.json）：\n${treeDiff(before, snapshotTree(p.base))}`);

  const js = okData(p.run(['session', 'start'], { env: A(70), timeout: 30_000 }), 'session start --json');
  assert.equal(js.initialized, true, `§12 / L5：有事件日志就算初始化过（只是 project.json 丢了），实际 ${brief(js)}`);
  assert.equal(js.project_missing, true, `§12 / L5：data 里标出 project_missing，实际 ${brief(js)}`);
  assert.ok(!p.exists(PROJECT), 'L5：session start 不许新建 project.json');
});

test('第 2 轮 · L5：project.json 损坏（半个 JSON）——session start 同样提示 recover / repair、不要 init；退出码 0、只读', (t) => {
  const p = setup(t);
  const good = used(p);
  p.write(PROJECT, good.slice(0, Math.floor(good.length / 2)));

  const before = snapshotTree(p.base);
  const res = p.runText(['session', 'start'], { env: A(60), timeout: 30_000 });
  assert.equal(res.code, 0, `§12：session start 永远退出码 0${describeRun(res)}`);
  assert.ok(res.stdout.includes('project.json') && res.stdout.includes('repair'), `§12 / L5：应点明 project.json 损坏并提示 repair${describeRun(res)}`);
  assert.match(res.stdout, /不要[^。\n]*init/, `§12 / L5：应明确说不要运行 init${describeRun(res)}`);
  assert.deepEqual(snapshotTree(p.base), before, `§12：session start 只读：\n${treeDiff(before, snapshotTree(p.base))}`);
});

// ===========================================================================
// init：project.json 丢了、事件日志还在时拒绝执行
// ===========================================================================

test('第 2 轮 · L5：project.json 丢失、事件日志还在——init 拒绝执行（退出码 3、project_missing、指向 repair）；不新建 project.json、不追加事件', (t) => {
  const p = setup(t);
  used(p);
  p.rm(PROJECT);
  const eventsBefore = p.read(EVENTS);
  const stateBefore = p.read('.eng/state.json');

  // 复核的复现：换一个 project_id 重新 init
  const other = p.run(['init', '--project-id', 'other', '--name', '新'], { env: A(60) });
  expectError(other, 3, 'project_missing', 'L5：init（另一个 project_id）');
  assert.ok(errorText(other).includes('repair'), `L5：错误信息应指向 repair${describeRun(other)}`);
  // 更常见的情形：照着原来的 project_id 重新 init——同样会丢掉阶段、基线与备份配置
  const same = p.run(['init', '--project-id', PROJECT_ID, '--name', '测试项目'], { env: A(70) });
  expectError(same, 3, 'project_missing', 'L5：init（同一个 project_id）');

  assert.ok(!p.exists(PROJECT), 'L5：被拒绝的 init 不许留下新的 project.json');
  assert.equal(p.read(EVENTS), eventsBefore, 'L5：被拒绝的 init 不许追加事件（不能有第二条 project.init）');
  assert.equal(p.read('.eng/state.json'), stateBefore, 'L5：被拒绝的 init 不许改快照');
  assert.equal(initEvents(p).length, 1, 'L5：事件日志里仍只有一条 project.init');

  // 之后 verify 仍然报出来，不会因为 init 而“变好”
  const v = p.run(['verify'], { env: A(80) });
  assert.equal(v.code, 5, `§10：project.json 仍缺失，verify 退出码 5${describeRun(v)}`);
  assert.equal(v.json?.ok, false, `§1：校验失败时外层信封 ok:false${describeRun(v)}`);
  assert.ok(problemCodes(v).includes('project_missing'), `§10：problems 里应有 project_missing，实际 ${brief(problemCodes(v))}`);
});

test('第 2 轮 · L5：已入库的项目丢了 project.json——init 被拒之后 repair 取回原来那份（阶段、备份配置都在），verify 通过', (t) => {
  const p = setup(t, { git: true });
  const good = used(p);
  p.commitAll('原来的状态入库');
  p.rm(PROJECT);

  expectError(p.run(['init', '--project-id', PROJECT_ID, '--name', '测试项目'], { env: A(60) }), 3, 'project_missing', 'L5：init');
  okData(p.run(['repair'], { env: A(70) }), '§10：repair 从 Git 取回 project.json');
  assert.equal(p.read(PROJECT), good, '§10：取回的应是入库的那份');
  const proj = p.readJson(PROJECT);
  assert.equal(proj.phase, 'freeze', 'L5：原来的阶段还在');
  assert.equal(proj.backup?.keep, 3, 'L5：原来的备份配置还在');
  okData(p.run(['verify'], { env: A(80) }), '§10：repair 之后 verify 通过');
  assert.equal(initEvents(p).length, 1, 'L5：仍只有一条 project.init');
});

test('第 2 轮 · L5：真没初始化的目录照旧——没有 .eng/、或 .eng/ 里只有空的事件日志时，session start 说“还没有初始化”，init 正常建立', (t) => {
  const p = setup(t, { init: false });
  const s0 = okData(p.run(['session', 'start'], { env: A(0), timeout: 30_000 }), 'session start（没有 .eng/）');
  assert.equal(s0.initialized, false, `§12：没有 .eng/ 时 initialized=false，实际 ${brief(s0)}`);

  p.write(EVENTS, '');
  const s1 = p.runText(['session', 'start'], { env: A(10), timeout: 30_000 });
  assert.equal(s1.code, 0, describeRun(s1));
  assert.ok(s1.stdout.includes('还没有初始化'), `§12：空的事件日志里没有任何历史，仍算没初始化${describeRun(s1)}`);

  const r = okData(p.run(['init', '--project-id', 'fresh', '--name', '新项目'], { env: A(20) }), '§12：空的事件日志不算原来的状态，init 应正常建立');
  assert.notEqual(r.created, false, `§12：init 应新建，实际 ${brief(r)}`);
  assert.equal(p.readJson(PROJECT).project_id, 'fresh');
  assert.equal(initEvents(p).length, 1, '§12：init 追加一条 project.init');
  okData(p.run(['verify'], { env: A(30) }), '§10：新建之后 verify 通过');
});

// ===========================================================================
// 其它直接读 project.json 的命令：同样退出码 3、指向 recover / repair
// ===========================================================================

test('第 2 轮 · L5：project.json 丢失时 project show / project set / backup create 也退出码 3（project_missing），指向 repair，不说“还没有初始化”', (t) => {
  const p = setup(t);
  used(p);
  p.rm(PROJECT);
  const dest = p.scratch('bk');

  for (const [what, args] of [
    ['project show', ['project', 'show']],
    ['project set', ['project', 'set', '--phase', 'other']],
    ['backup create', ['backup', 'create', '--dest', dest]],
  ]) {
    const res = p.run(args, { env: A(60) });
    expectError(res, 3, 'project_missing', `L5 / §10：${what}`);
    assert.ok(errorText(res).includes('repair'), `L5：${what} 的错误信息应指向 repair${describeRun(res)}`);
    assert.ok(!errorText(res).includes('还没有初始化'), `L5：${what} 不能说成“还没有初始化”${describeRun(res)}`);
    assert.ok(!p.exists(PROJECT), `L5：${what} 不许新建 project.json`);
  }
  assert.ok(!fs.existsSync(dest), 'L5：backup create 失败时不应在目的地留下东西');
});

// ===========================================================================
// verify 核对身份：project.json 的 project_id 必须等于第一条 project.init 事件记的
// ===========================================================================

test('第 2 轮 · L5（可选 3）：project.json 的 project_id 与第一条 project.init 不一致——verify 报 project_mismatch（退出码 5、信封 ok:false）；repair 无从取回时退出码 3 并写明手工步骤；recover 不崩溃、不覆盖；改回后通过', (t) => {
  const p = setup(t);
  used(p);
  const proj = p.readJson(PROJECT);
  proj.project_id = 'other';
  const bad = `${JSON.stringify(proj, null, 2)}\n`;
  p.write(PROJECT, bad);

  const v = p.run(['verify'], { env: A(60) });
  assert.equal(v.code, 5, `§10：身份对不上时 verify 退出码 5${describeRun(v)}`);
  assert.equal(v.json?.ok, false, `§1：校验失败时外层信封 ok:false${describeRun(v)}`);
  assert.ok(problemCodes(v).includes('project_mismatch'), `§10：problems 里应有 project_mismatch，实际 ${brief(problemCodes(v))}`);

  const r = p.run(['repair'], { env: A(70) });
  expectError(r, 3, 'project_unrecoverable', '§10：不是 Git 仓库、无从取回时 repair');
  assert.ok(errorText(r).includes('project_id'), `§10：手工步骤里应写明 project_id 对不上${describeRun(r)}`);
  assert.equal(p.read(PROJECT), bad, '§10：取不回时 repair 不动现有的 project.json');

  p.rm(REPORT);
  const rec = p.run(['recover'], { env: A(80) });
  const d = okData(rec, '§11：project.json 身份对不上时 recover 不崩溃（报告生成了就退出码 0）');
  assert.ok((d.integrity?.problems ?? []).some((x) => x?.code === 'project_mismatch'), `§11：integrity.problems 应列出 project_mismatch，实际 ${brief(d.integrity)}`);
  assert.ok(d.next_actions.some((s) => s.includes('project.json')), `§11：next_actions 应给出 project.json 的处理指引，实际 ${brief(d.next_actions)}`);
  assert.ok(p.read(REPORT).includes('project_mismatch'), '§11：恢复报告里应写明 project_mismatch');
  assert.equal(p.read(PROJECT), bad, '§11：recover 取不回时不动现有的 project.json（绝不自己新建）');

  proj.project_id = PROJECT_ID;
  p.write(PROJECT, `${JSON.stringify(proj, null, 2)}\n`);
  okData(p.run(['verify'], { env: A(90) }), '§10：project_id 改回后 verify 通过');
});

test('第 2 轮 · L5（可选 3）：旧版本留下的“重新 init”现场（project.json 换了 project_id、多了一条 project.init，且已提交）——verify 报 project_mismatch；repair 跳过 HEAD 里身份不对的那份，从检查点取回对得上的', (t) => {
  const p = setup(t, { git: true });
  const good = used(p);
  p.commitAll('原来的状态入库');
  p.git(['tag', 'cp/CP-000001']); // 检查点标签：repair 的候选之一（§10）

  // 模拟旧版本的 init：project.json 丢失后被新建（阶段、备份配置回到默认），并追加了第二条 project.init
  p.rm(PROJECT);
  const fresh = { schema: 1, project_id: 'other', name: '新', created_at: atSec(100), baseline: { version: null, file: null }, architecture: { version: null, doc: null }, phase: 'bootstrap', backup: {} };
  p.write(PROJECT, `${JSON.stringify(fresh, null, 2)}\n`);
  appendEvents(p, [{ ts: atSec(100), type: 'project.init', data: { project_id: 'other', name: '新' } }]);
  p.commitAll('重新 init 之后又提交了'); // HEAD 里的 project.json 也是身份不对的那份

  const v = p.run(['verify'], { env: A(110) });
  assert.equal(v.code, 5, `§10：旧版本重新 init 的现场，verify 不能再报完好${describeRun(v)}`);
  assert.ok(problemCodes(v).includes('project_mismatch'), `§10：problems 里应有 project_mismatch，实际 ${brief(problemCodes(v))}`);

  const r = okData(p.run(['repair'], { env: A(120) }), '§10：repair 取回身份对得上的 project.json');
  assert.ok((r.actions ?? []).some((a) => String(a).includes('cp/CP-000001')), `§10：应从检查点标签取回（HEAD 里那份身份不对，不能用），实际 actions=${brief(r.actions)}`);
  assert.equal(p.read(PROJECT), good, '§10：取回的应是原来入库的那份');
  assert.equal(p.readJson(PROJECT).phase, 'freeze', 'L5：原来的阶段回来了');
  const q = fs.existsSync(p.abs('.eng/quarantine')) ? fs.readdirSync(p.abs('.eng/quarantine')) : [];
  assert.ok(q.some((n) => n.startsWith('project.json.')), `§10：被替换掉的那份应先复制到 quarantine/，实际 ${brief(q)}`);
  okData(p.run(['verify'], { env: A(130) }), '§10：repair 之后 verify 通过');
});
