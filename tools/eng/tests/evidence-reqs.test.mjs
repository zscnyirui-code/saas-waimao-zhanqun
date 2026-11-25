// tools/eng/tests/evidence-reqs.test.mjs
//
// 规格 §6「测试证据」与 §7「需求追踪」的验收测试：
//   test run（通过 / 失败 / --json / 日志尾部 / 挂到任务）、test record、test list；
//   req import（初始状态、幂等、不动 status）、req set（追加去重、verified 的前置条件）、req list、req stats。
// 黑盒：只通过命令行与临时项目里 .eng/ 的文件观察行为。
// 唯一依据是 docs/engineering/ENG-STATE-SPEC.md；断言信息里的 “§n” 就是规格的章节号。
//
// 约定：
// - 每个用例自建临时项目（setup），结束后清理；所有命令都带 --root <临时目录>。
// - 时间用 ENG_NOW 控制：ctx.run 每执行一条命令把时钟拨快一分钟；读命令用 {hold:true} 沿用上一条的时间。
//   不 sleep、不等超时（所以 --timeout 真的超时那条路这里不测）。
// - 规格只写明了两处 --json 的数据形状：`test run` → {run:TestRun}，`req stats` → {total,this_round,…}。
//   其余命令（test record / test list / req import / req set / req list）的形状规格没写，这里一律不挑位置：
//   · 测试记录：在 `test list --json` 的输出里按“id 形如 TR-000001 且带 result 的对象”收集（collectRuns）；
//   · 需求：在 `req list --json` 的输出里按“带 id、status、this_round 的对象”收集（collectReqs）；
//   · 新记录的 ID：比较任务 evidence[] 在命令前后的差（newRecord）。
// - `test run` 失败（退出码 1）时外层信封长什么样规格没写，只要求 stdout 是一个 JSON 文档且里面有 run（findRun）。
// - 被 `test run` 执行的命令是写在临时项目之外的一个探针脚本（probe.mjs），用当前的 node 执行。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { at, describeRun, expectError, makeProject, okData } from './helpers.mjs';

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

const TR_ID = /^TR-\d{6}$/;
const RUN_RESULTS = ['pass', 'fail', 'timeout', 'error'];
const REQ_STATUSES = ['planned', 'in_progress', 'implemented', 'verified', 'accepted', 'blocked', 'deferred', 'dropped'];

/** 探针往 stdout / stderr 写的固定标记（不出现在命令行里，所以也不会出现在 TestRun.cmd 里）。 */
const OUT_MARK = 'child-stdout-marker';
const ERR_MARK = 'child-stderr-marker';

/** 需求引用的测试文件（相对临时项目根）。 */
const TEST_PATH = 'tests/reg.test.mjs';

/** 规格 §2：evidence 日志最多 200 行且不超过 64 KB。 */
const MAX_LOG_LINES = 200;
const MAX_LOG_BYTES = 64 * 1024;

/**
 * 被 `eng test run` 执行的探针。用法：node probe.mjs <mode> [参数…]
 *   emit <退出码>              往 stdout、stderr 各写一行固定标记，再以该退出码结束
 *   lines <行数> [每行补的宽度]  往 stdout 写 line-0001 … line-NNNN
 *   argv <输出文件> [参数…]     把收到的参数与当前工作目录写进输出文件
 */
const PROBE_SOURCE = [
  "import fs from 'node:fs';",
  '',
  'const [mode, ...rest] = process.argv.slice(2);',
  "if (mode === 'emit') {",
  "  process.stdout.write(['child', 'stdout', 'marker'].join('-') + '\\n');",
  "  process.stderr.write(['child', 'stderr', 'marker'].join('-') + '\\n');",
  '  process.exitCode = Number(rest[0] ?? 0);',
  "} else if (mode === 'lines') {",
  '  const count = Number(rest[0]);',
  '  const width = Number(rest[1] ?? 0);',
  "  const pad = width > 0 ? ' ' + 'x'.repeat(width) : '';",
  "  let text = '';",
  "  for (let i = 1; i <= count; i += 1) text += 'line-' + String(i).padStart(4, '0') + pad + '\\n';",
  '  process.stdout.write(text);',
  "} else if (mode === 'argv') {",
  '  fs.writeFileSync(rest[0], JSON.stringify({ argv: rest.slice(1), cwd: process.cwd() }));',
  '} else {',
  '  process.exitCode = 64;',
  '}',
  '',
].join('\n');

/** 任务说明里给的最小 manifest（§7：req import 读 .modules[].function_points[]）。 */
const baseManifest = () => ({
  modules: [
    {
      id: 'A1',
      name: '注册',
      domain: 'A',
      line: 1,
      function_points: [
        { id: 'A1-01', title: '注册方式', release: 'R1', this_round: true },
        { id: 'A1-02', title: '以后再做', release: 'R3', this_round: false },
      ],
    },
  ],
});

/** 两个模块、五个功能点（本轮四个），给过滤与统计用。 */
const bigManifest = () => ({
  modules: [
    ...baseManifest().modules,
    {
      id: 'B2',
      name: '询盘',
      domain: 'B',
      line: 2,
      function_points: [
        { id: 'B2-01', title: '询盘表单', release: 'R1', this_round: true },
        { id: 'B2-02', title: '询盘分配', release: 'R1', this_round: true },
        { id: 'B2-03', title: '询盘提醒', release: 'R2', this_round: true },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const brief = (value, n = 600) => JSON.stringify(value ?? null).slice(0, n);
const sorted = (list) => [...(list ?? [])].sort();
const byId = (list) => [...(list ?? [])].sort((a, b) => String(a.id).localeCompare(String(b.id)));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 关联字段（req.task 等）可能是 ID 字符串，也可能是带 id 的对象，规格没写明，两种都接受。 */
const idOf = (x) => (typeof x === 'string' ? x : (x?.id ?? null));

/** evidence[] 里的测试记录 ID（元素是字符串或带 TR-… 的对象都接受）。 */
function evidenceIds(list) {
  return (Array.isArray(list) ? list : []).map((x) => {
    if (typeof x === 'string') return x;
    if (x !== null && typeof x === 'object') {
      if (typeof x.id === 'string') return x.id;
      return Object.values(x).find((v) => typeof v === 'string' && TR_ID.test(v)) ?? null;
    }
    return null;
  });
}

/** 在任意 JSON 里按出现顺序收集“长得像 TestRun 的对象”：id 形如 TR-000001 且带 result。按 id 去重。 */
function collectRuns(value) {
  const out = [];
  const seen = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (v === null || typeof v !== 'object') return;
    if (typeof v.id === 'string' && TR_ID.test(v.id) && typeof v.result === 'string') {
      if (!seen.has(v.id)) {
        seen.add(v.id);
        out.push(v);
      }
      return;
    }
    for (const x of Object.values(v)) walk(x);
  };
  walk(value);
  return out;
}

/** 在任意 JSON 里按出现顺序收集“长得像 Req 的对象”：带字符串 id、Req 的 status、以及 this_round。按 id 去重。 */
function collectReqs(value) {
  const out = [];
  const seen = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (v === null || typeof v !== 'object') return;
    if (typeof v.id === 'string' && REQ_STATUSES.includes(v.status) && Object.hasOwn(v, 'this_round')) {
      if (!seen.has(v.id)) {
        seen.add(v.id);
        out.push(v);
      }
      return;
    }
    for (const x of Object.values(v)) walk(x);
  };
  walk(value);
  return out;
}

/** `test run --json` 输出里的 run（§6：stdout 只留 JSON：{run:TestRun}）。按键名 run 找，不挑外层信封。 */
function findRun(json) {
  let found = null;
  const walk = (v) => {
    if (found !== null || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (isObject(v.run)) {
      found = v.run;
      return;
    }
    for (const x of Object.values(v)) walk(x);
  };
  walk(json);
  return found;
}

/** 日志文本的行（末尾的换行不算多出一行）。 */
function logLines(text) {
  const lines = String(text).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * 建一个独立的临时项目并返回用例上下文。
 * ctx.run(args)    ：带 --json 执行一条命令，先把 ENG_NOW 拨快一分钟；{hold:true} 时沿用上一条命令的时间。
 * ctx.runText(args)：同上，但不带 --json（给人看的文本输出）。
 * ctx.now          ：最近一条命令用的 ENG_NOW。
 */
function setup(t, { git = false } = {}) {
  const p = makeProject({ git });
  t.after(() => p.cleanup());
  let minute = 0;
  const ctx = { p, probe: null, now: at(0) };
  const stepping = (runner) => (args, { env, hold = false } = {}) => {
    if (!hold) minute += 1;
    ctx.now = at(minute);
    return runner(args, { env: { ...env, ENG_NOW: ctx.now } });
  };
  ctx.run = stepping(p.run);
  ctx.runText = stepping(p.runText);
  return ctx;
}

/** 断言命令被拒绝，但不对退出码与错误码做假设（规格没写明的那几处用）。 */
function expectRejected(res, what) {
  assert.notEqual(res.code, 0, `${what}：应被拒绝（退出码非 0）${describeRun(res)}`);
  assert.ok(
    res.json !== null && typeof res.json === 'object' && res.json.ok === false && typeof res.json.error?.code === 'string',
    `${what}：失败时 stdout 应输出 {"ok":false,"error":{"code","message"}}（§1）${describeRun(res)}`,
  );
}

function addTask(ctx, id) {
  return okData(ctx.run(['task', 'add', '--id', id, '--title', `任务 ${id}`]), `§4.2 task add --id ${id}`);
}

/** 任务 evidence[] 里的测试记录 ID（§4 Task.evidence；读命令不拨时钟）。 */
function taskEvidence(ctx, id) {
  const res = ctx.run(['task', 'show', id], { hold: true });
  const data = okData(res, `§4.2 task show ${id}`);
  assert.ok(isObject(data.task), `§4.2：task show --json 的 data 应为 {task:Task, lock:Lock|null}，实际 ${brief(data)}`);
  return evidenceIds(data.task.evidence);
}

// ---- §6 测试证据 ----------------------------------------------------------

/** 探针脚本的绝对路径（第一次用到时写到临时项目之外，不弄脏临时项目的工作区）。 */
function probe(ctx) {
  if (ctx.probe === null) {
    ctx.probe = ctx.p.scratch('probe.mjs');
    fs.writeFileSync(ctx.probe, PROBE_SOURCE);
  }
  return ctx.probe;
}

/**
 * eng test run --task <task> --suite <suite> [extra…] -- node probe.mjs <probeArgs…>，返回原始结果。
 * text=true 时不带 --json。
 */
function testRun(ctx, task, suite, probeArgs, { extra = [], text = false } = {}) {
  const runner = text ? ctx.runText : ctx.run;
  return runner(['test', 'run', '--task', task, '--suite', suite, ...extra, '--', process.execPath, probe(ctx), ...probeArgs]);
}

/** 执行 test run（带 --json）并要求成功，返回 run（§6：{run:TestRun}）。 */
function testRunOk(ctx, task, suite, probeArgs, opts) {
  const res = testRun(ctx, task, suite, probeArgs, opts);
  const data = okData(res, `§6 test run --task ${task} --suite ${suite}（命令成功时退出码 0）`);
  assert.ok(isObject(data.run), `§6：test run --json 的 data 应为 {run:TestRun}，实际 ${brief(data)}`);
  assert.match(String(data.run.id), TR_ID, `§6：TestRun.id 形如 TR-000001，实际 ${brief(data.run.id)}`);
  return { res, run: data.run };
}

/** test list --json 里的测试记录（读命令不拨时钟）。 */
function listRuns(ctx, extra = []) {
  const what = `§6 test list ${extra.join(' ')}`.trim();
  return collectRuns(okData(ctx.run(['test', 'list', ...extra], { hold: true }), what));
}

/** 在 test list 里按 ID 找一条记录。 */
function runById(ctx, id, what = '§6 test list') {
  const runs = listRuns(ctx);
  const found = runs.find((r) => r.id === id);
  assert.ok(found, `${what}：test list 里应能查到记录 ${id}，实际有 ${brief(runs.map((r) => r.id))}`);
  return found;
}

/** 执行 fn（一条会产生测试记录的命令），再从任务的 evidence[] 里找出新挂上的那条记录的 ID。 */
function newRecord(ctx, task, fn, what) {
  const before = taskEvidence(ctx, task);
  const res = fn();
  const fresh = taskEvidence(ctx, task).filter((id) => !before.includes(id));
  assert.equal(
    fresh.length,
    1,
    `${what}：§6 记录应自动挂到任务的 evidence[]（执行后应恰好多出一条），实际多出 ${brief(fresh)}${describeRun(res)}`,
  );
  assert.match(String(fresh[0]), TR_ID, `${what}：§6 测试记录的 id 形如 TR-000001，实际 ${brief(fresh[0])}`);
  return { res, id: fresh[0] };
}

/** eng test record --task <task> <args…>；返回 {res, id}，id 是新记录的 TR-…。 */
function record(ctx, task, args, what = `§6 test record --task ${task}`) {
  return newRecord(ctx, task, () => ctx.run(['test', 'record', '--task', task, ...args]), what);
}

/** 记一条 pass 记录并要求成功，返回 TR-…。 */
function recordPass(ctx, task, args = ['--suite', 'unit']) {
  const what = `§6 test record --task ${task} ${args.join(' ')} --result pass`;
  const { res, id } = record(ctx, task, [...args, '--result', 'pass'], what);
  okData(res, what);
  return id;
}

/** 500 行输出（line-0001 … line-0500）的尾部：最多 200 行、以最后一行结尾、中间不缺行（§2）。 */
function assertTailOf500(text, what) {
  const lines = logLines(text);
  assert.ok(lines.length <= MAX_LOG_LINES, `${what}：§2 evidence 日志最多 ${MAX_LOG_LINES} 行，实际 ${lines.length} 行`);
  const nums = [...String(text).matchAll(/line-(\d{4})/g)].map((m) => Number(m[1]));
  assert.ok(
    nums.length > 0 && nums.at(-1) === 500,
    `${what}：§2 / §6 留下的应是输出的尾部，最后一行 line-0500 应在日志里，实际最后是 ${brief(nums.at(-1))}`,
  );
  assert.ok(
    nums[0] > 300,
    `${what}：§2 最多留 ${MAX_LOG_LINES} 行，所以 line-0300 及更早的行不应在日志里，实际最早是 line-${String(nums[0]).padStart(4, '0')}`,
  );
  assert.deepEqual(
    nums,
    nums.map((_, i) => nums[0] + i),
    `${what}：§2 留下的应是连续的尾部（中间不缺行、不重复）`,
  );
}

// ---- §7 需求追踪 ----------------------------------------------------------

/** 把 manifest 写进临时项目，返回绝对路径。 */
function writeManifest(ctx, manifest, rel = 'spec/manifest.json') {
  return ctx.p.write(rel, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** req import --manifest <文件>，要求成功。 */
function importManifest(ctx, manifest, what = '§7 req import --manifest') {
  return okData(ctx.run(['req', 'import', '--manifest', writeManifest(ctx, manifest)]), what);
}

/** req list --json 里的需求（读命令不拨时钟）。 */
function reqList(ctx, extra = []) {
  const what = `§7 req list ${extra.join(' ')}`.trim();
  return collectReqs(okData(ctx.run(['req', 'list', ...extra], { hold: true }), what));
}

const reqIds = (ctx, extra = []) => sorted(reqList(ctx, extra).map((r) => r.id));

/** 在 req list 里按 ID 找一条需求。 */
function reqOf(ctx, id) {
  const reqs = reqList(ctx);
  const found = reqs.find((r) => r.id === id);
  assert.ok(found, `§7：req list 里应有需求 ${id}，实际有 ${brief(reqs.map((r) => r.id))}`);
  return found;
}

/** 只发起 req set，返回原始结果（由调用方断言成功或失败）。 */
function reqSet(ctx, id, args) {
  return ctx.run(['req', 'set', id, ...args]);
}

/** 发起 req set 并要求成功。 */
function reqSetOk(ctx, id, args, what = `§7 req set ${id} ${args.join(' ')}`) {
  return okData(reqSet(ctx, id, args), what);
}

/** req stats --json 的 data（§7：{total, this_round, by_status, by_module, coverage}）。读命令不拨时钟。 */
function statsData(ctx) {
  const res = ctx.run(['req', 'stats'], { hold: true });
  const data = okData(res, '§7 req stats');
  assert.ok(
    typeof data.total === 'number' && typeof data.this_round === 'number' && isObject(data.by_status) && isObject(data.by_module),
    `§7：req stats --json 应为 {total, this_round, by_status:{…}, by_module:{…}, coverage}${describeRun(res)}`,
  );
  return data;
}

/** by_status 里某个状态的计数（计数为 0 的状态规格没说是写 0 还是不写，缺了按 0 算）。 */
const statusCount = (stats, status) => stats.by_status[status] ?? 0;

function assertModuleStats(stats, module, expected, when) {
  const m = stats.by_module[module];
  assert.ok(isObject(m), `§7：req stats 的 by_module 应有模块 ${module}（${when}），实际 ${brief(stats.by_module)}`);
  assert.deepEqual(
    { total: m.total, verified: m.verified, accepted: m.accepted },
    expected,
    `§7：by_module.${module} 应为 {total,verified,accepted}=${brief(expected)}（${when}），实际 ${brief(m)}`,
  );
}

function assertCoverage(stats, expected, when) {
  assert.ok(
    typeof stats.coverage === 'number' && Math.abs(stats.coverage - expected) < 1e-9,
    `§7：coverage 应为 (verified+accepted)/this_round = ${expected}（${when}），实际 ${brief(stats.coverage)}`,
  );
}

/** 给需求备齐“至少一条 pass 证据 + 至少一个存在的测试文件路径”，再设为 verified（§7）。 */
function verifyReq(ctx, fp, task) {
  const file = `tests/${fp}.test.mjs`;
  ctx.p.write(file, '// 占位的测试文件\n');
  const tr = recordPass(ctx, task);
  reqSetOk(ctx, fp, ['--task', task, '--evidence', tr]);
  reqSetOk(ctx, fp, ['--test', file]);
  reqSetOk(ctx, fp, ['--status', 'verified'], `§7：${fp} 已有 pass 证据和存在的测试文件，设为 verified 应成功`);
}

// ---------------------------------------------------------------------------
// §6 test run
// ---------------------------------------------------------------------------

test('§6 test run：命令成功 → 退出码 0；--json 时 stdout 只有一个 JSON 文档 {ok:true,data:{run:TestRun}}，命令输出走 stderr', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');

  const res = testRun(ctx, 'T1', 'unit', ['emit', '0']);
  assert.equal(res.code, 0, `§6：命令成功时 test run 退出码应为 0${describeRun(res)}`);
  assert.ok(
    res.json !== null,
    `§6：--json 时命令输出走 stderr，stdout 只留一个 JSON 文档（整个 stdout 应能直接 JSON.parse）${describeRun(res)}`,
  );
  const data = okData(res, '§6 test run（命令成功）');
  const run = data.run;
  assert.ok(isObject(run), `§6：test run --json 的 data 应为 {run:TestRun}，实际 ${brief(data)}`);

  assert.match(String(run.id), TR_ID, `§6：TestRun.id 形如 TR-000001，实际 ${brief(run.id)}`);
  assert.equal(run.task, 'T1', '§6：TestRun.task 应为 --task 指定的任务');
  assert.equal(run.suite, 'unit', '§6：TestRun.suite 应为 --suite 指定的名字');
  assert.equal(run.result, 'pass', '§6：命令成功（退出码 0）时 TestRun.result 应为 pass');
  assert.equal(run.exit_code, 0, '§6：TestRun.exit_code 应为命令的退出码 0');
  assert.equal(run.log, `evidence/${run.id}.log`, '§6：TestRun.log 应为 "evidence/<id>.log"（相对 .eng/）');

  assert.ok(
    !res.stdout.includes(OUT_MARK) && !res.stdout.includes(ERR_MARK),
    `§6：--json 时命令输出走 stderr，不应出现在 stdout 里${describeRun(res)}`,
  );
  assert.ok(res.stderr.includes(OUT_MARK), `§6：--json 时命令的 stdout 应透传到 eng 的 stderr${describeRun(res)}`);
  assert.ok(res.stderr.includes(ERR_MARK), `§6：输出实时透传——命令的 stderr 也应出现在 eng 的 stderr${describeRun(res)}`);

  assert.equal(run.started_at, ctx.now, `§1 / §6：TestRun.started_at 应为开始执行的时间（ENG_NOW=${ctx.now}）`);
  assert.ok(
    typeof run.duration_ms === 'number' && Number.isFinite(run.duration_ms) && run.duration_ms >= 0,
    `§6：TestRun.duration_ms 应为非负的毫秒数，实际 ${brief(run.duration_ms)}`,
  );
  assert.ok(
    JSON.stringify(run.cmd ?? null).includes('probe.mjs'),
    `§6：TestRun.cmd 应记下执行的命令（其中有 probe.mjs），实际 ${brief(run.cmd)}`,
  );
  assert.ok(typeof run.cwd === 'string' && run.cwd.length > 0, `§6：TestRun.cwd 应记下命令的工作目录，实际 ${brief(run.cwd)}`);
});

test('§6 / §2 test run：输出的尾部写入 .eng/evidence/TR-….log，记录自动挂到任务的 evidence[]，test list 里能查到', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  addTask(ctx, 'T2');

  const { res, run } = testRunOk(ctx, 'T1', 'unit', ['emit', '0']);
  const logRel = `.eng/evidence/${run.id}.log`;
  assert.ok(ctx.p.exists(logRel), `§2 / §6：测试输出的尾部应写入 ${logRel}${describeRun(res)}`);
  assert.ok(
    ctx.p.read(logRel).includes(OUT_MARK),
    `§6：${logRel} 里应有命令的输出（${OUT_MARK}），实际内容 ${brief(ctx.p.read(logRel))}`,
  );

  assert.deepEqual(taskEvidence(ctx, 'T1'), [run.id], '§6：记录自动挂到任务的 evidence[]');
  assert.deepEqual(taskEvidence(ctx, 'T2'), [], '§6：记录只挂到 --task 指定的任务，别的任务的 evidence[] 不变');

  const listed = runById(ctx, run.id, '§6 test run 之后');
  for (const key of ['task', 'suite', 'result', 'exit_code', 'log', 'started_at']) {
    assert.deepEqual(listed[key], run[key], `§6：test list 里的记录应与 test run 返回的 run 一致（字段 ${key}）`);
  }
});

test('§6 test run：命令失败 → 退出码 1；仍留下 result=fail 的记录（exit_code 是命令的退出码）、日志与任务证据，stdout 仍只有一个含 run 的 JSON', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');

  const res = testRun(ctx, 'T1', 'unit', ['emit', '3']);
  assert.equal(res.code, 1, `§6：命令失败时 test run 退出码应为 1${describeRun(res)}`);

  const ids = taskEvidence(ctx, 'T1');
  assert.equal(
    ids.length,
    1,
    `§6：失败的运行同样是一条记录，应自动挂到任务的 evidence[]，实际 ${brief(ids)}${describeRun(res)}`,
  );
  const rec = runById(ctx, ids[0], '§6 test run（命令失败）');
  assert.equal(rec.result, 'fail', '§6：命令以非 0 退出时 TestRun.result 应为 fail');
  assert.equal(rec.exit_code, 3, '§6：TestRun.exit_code 应为命令的退出码 3');
  assert.equal(rec.task, 'T1', '§6：TestRun.task 应为 --task 指定的任务');
  assert.equal(rec.suite, 'unit', '§6：TestRun.suite 应为 --suite 指定的名字');
  assert.equal(rec.log, `evidence/${rec.id}.log`, '§6：TestRun.log 应为 "evidence/<id>.log"');
  const logRel = `.eng/evidence/${rec.id}.log`;
  assert.ok(ctx.p.exists(logRel), `§2 / §6：失败的运行也应把输出尾部写入 ${logRel}`);
  assert.ok(ctx.p.read(logRel).includes(OUT_MARK), `§6：${logRel} 里应有命令的输出（${OUT_MARK}）`);

  assert.ok(
    res.json !== null,
    `§6：--json 时即使命令失败，stdout 也只留一个 JSON 文档（整个 stdout 应能直接 JSON.parse）${describeRun(res)}`,
  );
  const run = findRun(res.json);
  assert.ok(run !== null, `§6：test run --json 的 stdout 应含 run（{run:TestRun}），命令失败时也一样${describeRun(res)}`);
  assert.equal(run.id, rec.id, '§6：stdout 里的 run 应就是刚记下的那条记录');
  assert.equal(run.result, 'fail', '§6：stdout 里的 run.result 应为 fail');
  assert.equal(run.exit_code, 3, '§6：stdout 里的 run.exit_code 应为命令的退出码 3');
  assert.ok(!res.stdout.includes(OUT_MARK), `§6：--json 时命令输出走 stderr，不应出现在 stdout 里${describeRun(res)}`);
  assert.ok(res.stderr.includes(OUT_MARK), `§6：--json 时命令的 stdout 应透传到 eng 的 stderr${describeRun(res)}`);
});

test('§6 test run：不带 --json 时退出码同样是 0 / 1，命令输出透传，两次运行都留下记录', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');

  const pass = testRun(ctx, 'T1', 'unit', ['emit', '0'], { text: true });
  assert.equal(pass.code, 0, `§6：命令成功时 test run 退出码应为 0（不带 --json 也一样）${describeRun(pass)}`);
  const shown = `${pass.stdout}\n${pass.stderr}`;
  assert.ok(shown.includes(OUT_MARK), `§6：输出实时透传——命令的 stdout 应出现在 eng 的输出里${describeRun(pass)}`);
  assert.ok(shown.includes(ERR_MARK), `§6：输出实时透传——命令的 stderr 应出现在 eng 的输出里${describeRun(pass)}`);

  const fail = testRun(ctx, 'T1', 'unit', ['emit', '5'], { text: true });
  assert.equal(fail.code, 1, `§6：命令失败时 test run 退出码应为 1（不带 --json 也一样）${describeRun(fail)}`);

  const runs = listRuns(ctx);
  assert.deepEqual(
    sorted(runs.map((r) => r.result)),
    ['fail', 'pass'],
    `§6：一次成功、一次失败，应各留一条记录（pass 与 fail），实际 ${brief(runs.map((r) => [r.id, r.result]))}`,
  );
  assert.equal(taskEvidence(ctx, 'T1').length, 2, '§6：两条记录都应挂到任务的 evidence[]');
});

test('§6 test run：`--` 之后的命令与参数原样执行（带空格、分号、$、* 的参数不被再次解析；-- 之后的选项不归 eng）', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const out = ctx.p.scratch('argv.json');
  const args = ['two words', 'semi;colon', '$HOME', 'star*', "it's", '--json', '--suite', 'other'];

  const { res, run } = testRunOk(ctx, 'T1', 'unit', ['argv', out, ...args]);
  assert.ok(fs.existsSync(out), `§6：test run 应真的执行 -- 之后的命令${describeRun(res)}`);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(out, 'utf8')).argv,
    args,
    '§6：`-- <命令> [参数…]` 里的参数应一个不多、一个不少、原样传给命令',
  );
  assert.equal(run.suite, 'unit', '§6：-- 之后的 --suite 属于被执行的命令，不应改写 eng 自己的 --suite');
  assert.equal(run.result, 'pass', '§6：命令成功时 result 应为 pass');
});

test('§6 test run --cwd：命令在指定目录里执行，TestRun.cwd 指向该目录', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  ctx.p.write('pkg/sub/.keep', '');
  const dir = fs.realpathSync(ctx.p.abs('pkg/sub'));
  const out = ctx.p.scratch('cwd.json');

  const { res, run } = testRunOk(ctx, 'T1', 'unit', ['argv', out], { extra: ['--cwd', dir] });
  assert.ok(fs.existsSync(out), `§6：test run 应真的执行 -- 之后的命令${describeRun(res)}`);
  assert.equal(
    fs.realpathSync(JSON.parse(fs.readFileSync(out, 'utf8')).cwd),
    dir,
    '§6：--cwd <dir> 指定命令的工作目录，命令应在该目录里执行',
  );
  assert.ok(typeof run.cwd === 'string' && run.cwd.length > 0, `§6：TestRun.cwd 应记下命令的工作目录，实际 ${brief(run.cwd)}`);
  const recorded = path.resolve(ctx.p.root, run.cwd);
  assert.equal(
    fs.existsSync(recorded) ? fs.realpathSync(recorded) : recorded,
    dir,
    `§6：TestRun.cwd 应指向 --cwd 指定的目录（绝对路径或相对项目根都可以），实际 ${brief(run.cwd)}`,
  );
});

test('§6 test run --timeout：没有超时的命令照常记为 pass、退出码 0', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const { run } = testRunOk(ctx, 'T1', 'unit', ['emit', '0'], { extra: ['--timeout', '60'] });
  assert.equal(run.result, 'pass', '§6：命令在 --timeout 之内成功结束，result 应为 pass（不是 timeout）');
  assert.equal(run.exit_code, 0, '§6：TestRun.exit_code 应为命令的退出码 0');
});

test('§2 / §6 evidence 日志只留输出的尾部：500 行输出最多留 200 行', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const { run } = testRunOk(ctx, 'T1', 'long', ['lines', '500']);
  const logRel = `.eng/evidence/${run.id}.log`;
  assert.ok(ctx.p.exists(logRel), `§2 / §6：测试输出的尾部应写入 ${logRel}`);
  assertTailOf500(ctx.p.read(logRel), `test run 的 ${logRel}`);
});

test('§2 / §6 evidence 日志只留输出的尾部：约 300 KB 的输出留下的不超过 64 KB', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  // 150 行、每行约 2 KB：行数没到 200，但总量约 300 KB，受 64 KB 这一条限制。
  const { run } = testRunOk(ctx, 'T1', 'wide', ['lines', '150', '2000']);
  const logRel = `.eng/evidence/${run.id}.log`;
  assert.ok(ctx.p.exists(logRel), `§2 / §6：测试输出的尾部应写入 ${logRel}`);

  const size = fs.statSync(ctx.p.abs(logRel)).size;
  assert.ok(size <= MAX_LOG_BYTES, `§2：evidence 日志不超过 64 KB（${MAX_LOG_BYTES} 字节），实际 ${size} 字节`);
  const text = ctx.p.read(logRel);
  assert.ok(logLines(text).length <= MAX_LOG_LINES, `§2：evidence 日志最多 ${MAX_LOG_LINES} 行，实际 ${logLines(text).length} 行`);
  assert.ok(text.includes('line-0150'), '§2 / §6：留下的应是输出的尾部，最后一行 line-0150 应在日志里');
  assert.ok(
    !text.includes('line-0100'),
    '§2：line-0100 距离结尾约 100 KB，超出 64 KB 的上限，不应在日志里（留下的是尾部，不是开头）',
  );
});

test('§6 test run：命令无法启动（可执行文件不存在）也算没成功——退出码 1，不留下 pass 记录', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const missing = ctx.p.scratch('no-such-command');

  const res = ctx.run(['test', 'run', '--task', 'T1', '--suite', 'unit', '--', missing, 'arg']);
  assert.equal(res.code, 1, `§6：test run 的退出码——命令成功为 0，否则为 1；命令无法启动时应为 1${describeRun(res)}`);

  const runs = listRuns(ctx);
  for (const r of runs) {
    assert.ok(RUN_RESULTS.includes(r.result), `§6：TestRun.result 只能是 pass|fail|timeout|error，实际 ${brief(r.result)}`);
    assert.notEqual(r.result, 'pass', `§6：命令没有成功，不许留下 result=pass 的记录，实际 ${brief(r)}`);
  }
});

test('§2.2 / §6 测试记录的编号：从 TR-000001 起连续递增，通过、失败、手工记录都占号', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');

  const first = newRecord(ctx, 'T1', () => testRun(ctx, 'T1', 'unit', ['emit', '0']), '§6 test run（成功）');
  const second = newRecord(ctx, 'T1', () => testRun(ctx, 'T1', 'unit', ['emit', '2']), '§6 test run（失败）');
  const third = record(ctx, 'T1', ['--suite', 'manual', '--result', 'pass']);

  assert.equal(first.id, 'TR-000001', '§2.2 / §6：counters.TR 从 0 起，第一条测试记录应是 TR-000001');
  assert.equal(second.id, 'TR-000002', '§6：第二条测试记录应是 TR-000002（失败的运行同样占号）');
  assert.equal(third.id, 'TR-000003', '§6：第三条测试记录应是 TR-000003（test record 与 test run 共用编号）');
  assert.ok(ctx.p.exists('.eng/evidence/TR-000001.log'), '§2：第一次运行的日志应在 .eng/evidence/TR-000001.log');
  assert.ok(ctx.p.exists('.eng/evidence/TR-000002.log'), '§2：第二次运行的日志应在 .eng/evidence/TR-000002.log');
  assert.deepEqual(
    sorted(listRuns(ctx).map((r) => r.id)),
    ['TR-000001', 'TR-000002', 'TR-000003'],
    '§6：test list 应列出全部三条记录',
  );
});

test('§6 test run（Git 仓库里）：git_head 是当时的 HEAD；工作区有未提交改动时 dirty=true', (t) => {
  const ctx = setup(t, { git: true });
  addTask(ctx, 'T1');
  const head = ctx.p.commitAll('准备：把 .eng 提交进去');
  ctx.p.write('README.md', '# 改过但没有提交\n');

  const { run } = testRunOk(ctx, 'T1', 'unit', ['emit', '0']);
  assert.ok(
    typeof run.git_head === 'string' && run.git_head.length >= 7 && head.startsWith(run.git_head),
    `§6：TestRun.git_head 应为运行时的 HEAD（${head}，允许缩写），实际 ${brief(run.git_head)}`,
  );
  assert.equal(run.dirty, true, '§6：工作区有未提交的改动（README.md 改了没提交），TestRun.dirty 应为 true');
});

test('§4.1 规则 2 / §6：test run 的 pass 记录就是任务走到 passed 的证据；只有失败的运行时不行', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const set = (status) => ctx.run(['task', 'set', 'T1', '--status', status]);
  const setOk = (status) => okData(set(status), `§4.1 流转表：task set T1 --status ${status}`);

  setOk('in_progress');
  const failed = testRun(ctx, 'T1', 'unit', ['emit', '1']);
  assert.equal(failed.code, 1, `§6：命令失败时 test run 退出码应为 1${describeRun(failed)}`);
  setOk('testing');
  expectError(set('passed'), 4, 'evidence_required', '§4.1 规则 2：任务只有一条失败的 test run 记录就设为 passed');

  setOk('in_progress');
  const { run } = testRunOk(ctx, 'T1', 'unit', ['emit', '0']);
  setOk('testing');
  okData(set('passed'), `§4.1 规则 2：进入 in_progress 之后有一条 test run 的 pass 记录（${run.id}），testing → passed 应成功`);

  const shown = okData(ctx.run(['task', 'show', 'T1'], { hold: true }), '§4.2 task show T1');
  assert.equal(shown.task?.status, 'passed', '§4.1 规则 2：有 test run 的 pass 证据之后任务应为 passed');
  assert.ok(
    evidenceIds(shown.task?.evidence).includes(run.id),
    `§6：passed 之后任务的 evidence[] 里应仍有 ${run.id}，实际 ${brief(shown.task?.evidence)}`,
  );
});

// ---------------------------------------------------------------------------
// §6 test record
// ---------------------------------------------------------------------------

test('§6 test record --result pass：--cmd / --summary / --passed / --failed / --skipped 落到 TestRun 字段上，记录自动挂到任务', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');

  const { res, id } = record(ctx, 'T1', [
    '--suite', 'e2e',
    '--result', 'pass',
    '--cmd', 'pnpm accept',
    '--summary', '12 项全部通过',
    '--passed', '12',
    '--failed', '0',
    '--skipped', '1',
  ]);
  okData(res, '§6 test record --result pass');

  const rec = runById(ctx, id, '§6 test record 之后');
  assert.equal(rec.task, 'T1', '§6：TestRun.task 应为 --task 指定的任务');
  assert.equal(rec.suite, 'e2e', '§6：TestRun.suite 应为 --suite 指定的名字');
  assert.equal(rec.result, 'pass', '§6：TestRun.result 应为 --result 指定的 pass');
  assert.equal(rec.summary, '12 项全部通过', '§6：TestRun.summary 应为 --summary 的文字');
  assert.deepEqual(
    rec.counts,
    { passed: 12, failed: 0, skipped: 1 },
    `§6：TestRun.counts 应为 {passed,failed,skipped} 三个数（来自 --passed / --failed / --skipped），实际 ${brief(rec.counts)}`,
  );
  assert.ok(
    JSON.stringify(rec.cmd ?? null).includes('pnpm accept'),
    `§6：TestRun.cmd 应为 --cmd 给的命令，实际 ${brief(rec.cmd)}`,
  );
  assert.equal(rec.started_at, ctx.now, `§1 / §6：记录时间应为当时的 ENG_NOW（${ctx.now}）`);
  assert.deepEqual(taskEvidence(ctx, 'T1'), [id], '§6：记录自动挂到任务的 evidence[]');
});

test('§6 test record --result fail：记下一条 result=fail 的记录并挂到任务', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');

  const { id } = record(ctx, 'T1', [
    '--suite', 'manual',
    '--result', 'fail',
    '--summary', '有 2 项失败',
    '--passed', '10',
    '--failed', '2',
    '--skipped', '0',
  ]);
  const rec = runById(ctx, id, '§6 test record --result fail 之后');
  assert.equal(rec.result, 'fail', '§6：TestRun.result 应为 --result 指定的 fail');
  assert.equal(rec.task, 'T1', '§6：TestRun.task 应为 --task 指定的任务');
  assert.equal(rec.suite, 'manual', '§6：TestRun.suite 应为 --suite 指定的名字');
  assert.equal(rec.summary, '有 2 项失败', '§6：TestRun.summary 应为 --summary 的文字');
  assert.deepEqual(
    rec.counts,
    { passed: 10, failed: 2, skipped: 0 },
    `§6：TestRun.counts 应为 {passed,failed,skipped} 三个数，实际 ${brief(rec.counts)}`,
  );
});

test('§6 test record --log <文件>：日志落在 .eng/evidence/TR-….log，记录的 log 字段指向它', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const logFile = ctx.p.scratch('manual.log');
  fs.writeFileSync(logFile, ['手工回归开始', 'manual-log-marker-7f3a', '手工回归结束', ''].join('\n'));

  const { res, id } = record(ctx, 'T1', ['--suite', 'manual', '--result', 'pass', '--log', logFile]);
  okData(res, '§6 test record --log');

  const rec = runById(ctx, id, '§6 test record --log 之后');
  assert.equal(rec.log, `evidence/${id}.log`, '§6：TestRun.log 应为 "evidence/<id>.log"（相对 .eng/）');
  const logRel = `.eng/evidence/${id}.log`;
  assert.ok(ctx.p.exists(logRel), `§2 / §6：--log 给的日志应存进 ${logRel}${describeRun(res)}`);
  assert.ok(
    ctx.p.read(logRel).includes('manual-log-marker-7f3a'),
    `§6：${logRel} 里应有 --log 文件的内容，实际 ${brief(ctx.p.read(logRel))}`,
  );
});

test('§2 / §6 test record --log：过长的日志同样只留尾部（500 行最多留 200 行）', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const logFile = ctx.p.scratch('long.log');
  const lines = Array.from({ length: 500 }, (_, i) => `line-${String(i + 1).padStart(4, '0')}`);
  fs.writeFileSync(logFile, `${lines.join('\n')}\n`);

  const { res, id } = record(ctx, 'T1', ['--suite', 'manual', '--result', 'pass', '--log', logFile]);
  okData(res, '§6 test record --log（500 行）');
  const logRel = `.eng/evidence/${id}.log`;
  assert.ok(ctx.p.exists(logRel), `§2 / §6：--log 给的日志应存进 ${logRel}${describeRun(res)}`);
  assertTailOf500(ctx.p.read(logRel), `test record --log 的 ${logRel}`);
});

// ---------------------------------------------------------------------------
// §6 test list 与被拒的用法
// ---------------------------------------------------------------------------

test('§6 test list：--task 只列该任务的记录，--last N 只列最近 N 条', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  addTask(ctx, 'T2');
  assert.deepEqual(listRuns(ctx), [], '§6：还没有任何测试记录时 test list 应为空');

  // 记录的先后：T1、T2、T1、T2、T1（时间逐条递增）。
  const a = recordPass(ctx, 'T1');
  const b = recordPass(ctx, 'T2');
  const c = record(ctx, 'T1', ['--suite', 'unit', '--result', 'fail']).id;
  const d = recordPass(ctx, 'T2', ['--suite', 'e2e']);
  const e = recordPass(ctx, 'T1', ['--suite', 'e2e']);
  assert.equal(new Set([a, b, c, d, e]).size, 5, `§6：五条记录的 id 应互不相同，实际 ${brief([a, b, c, d, e])}`);

  const ids = (extra) => sorted(listRuns(ctx, extra).map((r) => r.id));
  assert.deepEqual(ids([]), sorted([a, b, c, d, e]), '§6：test list 不带选项应列出全部记录');
  assert.deepEqual(ids(['--task', 'T1']), sorted([a, c, e]), '§6：test list --task T1 只列 T1 的记录');
  assert.deepEqual(ids(['--task', 'T2']), sorted([b, d]), '§6：test list --task T2 只列 T2 的记录');
  assert.deepEqual(ids(['--last', '2']), sorted([d, e]), '§6：test list --last 2 只列最近的两条');
  assert.deepEqual(ids(['--last', '1']), [e], '§6：test list --last 1 只列最近的一条');
  assert.deepEqual(ids(['--task', 'T1', '--last', '1']), [e], '§6：test list --task T1 --last 1 只列 T1 最近的一条');
  assert.deepEqual(ids(['--last', '50']), sorted([a, b, c, d, e]), '§6：--last 比记录总数大时列出全部');

  const listed = listRuns(ctx, ['--task', 'T1']);
  assert.ok(
    listed.every((r) => r.task === 'T1'),
    `§6：test list --task T1 的每条记录 task 都应是 T1，实际 ${brief(listed.map((r) => [r.id, r.task]))}`,
  );
  assert.deepEqual(
    Object.fromEntries(listRuns(ctx).map((r) => [r.id, r.result])),
    { [a]: 'pass', [b]: 'pass', [c]: 'fail', [d]: 'pass', [e]: 'pass' },
    '§6：test list 里每条记录的 result 应与记录时给的一致',
  );
});

test('§6 缺必填项或取值不对的 test run / test record 被拒：不执行命令、不留下记录', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const out = ctx.p.scratch('should-not-exist.json');
  const cmd = ['--', process.execPath, probe(ctx), 'argv', out];

  const cases = [
    [['test', 'run', '--task', 'T1', '--suite', 'unit'], '§6 test run：没有给 -- <命令>'],
    [['test', 'run', '--task', 'T1', '--suite', 'unit', '--'], '§6 test run：-- 之后没有命令'],
    [['test', 'run', '--suite', 'unit', ...cmd], '§6 test run：缺 --task'],
    [['test', 'run', '--task', 'T1', ...cmd], '§6 test run：缺 --suite'],
    [['test', 'record', '--suite', 'unit', '--result', 'pass'], '§6 test record：缺 --task'],
    [['test', 'record', '--task', 'T1', '--result', 'pass'], '§6 test record：缺 --suite'],
    [['test', 'record', '--task', 'T1', '--suite', 'unit'], '§6 test record：缺 --result'],
    [['test', 'record', '--task', 'T1', '--suite', 'unit', '--result', 'maybe'], '§6 test record：--result 只能是 pass|fail'],
  ];
  for (const [args, what] of cases) expectRejected(ctx.run(args), what);

  assert.ok(!fs.existsSync(out), '§6：缺 --task / --suite 的 test run 是用法错误，不应执行 -- 之后的命令');
  assert.deepEqual(listRuns(ctx), [], '§6：被拒的 test run / test record 不应留下任何测试记录');
  assert.deepEqual(taskEvidence(ctx, 'T1'), [], '§6：被拒的 test run / test record 不应往任务的 evidence[] 挂东西');
});

// ---------------------------------------------------------------------------
// §7 req import
// ---------------------------------------------------------------------------

test('§7 req import：读 .modules[].function_points[]；this_round=true 的初始为 planned，否则为 deferred；模块信息落到 Req 字段', (t) => {
  const ctx = setup(t);
  importManifest(ctx, baseManifest());
  const importedAt = ctx.now;

  const reqs = reqList(ctx);
  assert.deepEqual(
    sorted(reqs.map((r) => r.id)),
    ['A1-01', 'A1-02'],
    `§7：manifest 里有两个功能点，req list 应正好两条，实际 ${brief(reqs.map((r) => r.id))}`,
  );
  const a = reqs.find((r) => r.id === 'A1-01');
  const b = reqs.find((r) => r.id === 'A1-02');

  assert.equal(a.this_round, true, '§7：A1-01 的 this_round 应为 true（来自 manifest）');
  assert.equal(a.status, 'planned', '§7：导入时 this_round=true 的初始状态为 planned');
  assert.equal(b.this_round, false, '§7：A1-02 的 this_round 应为 false（来自 manifest）');
  assert.equal(b.status, 'deferred', '§7：导入时 this_round 不为真的初始状态为 deferred');

  assert.equal(a.title, '注册方式', '§7：Req.title 来自功能点的 title');
  assert.equal(b.title, '以后再做', '§7：Req.title 来自功能点的 title');
  assert.equal(a.release, 'R1', '§7：Req.release 来自功能点的 release');
  assert.equal(b.release, 'R3', '§7：Req.release 来自功能点的 release');
  for (const r of [a, b]) {
    assert.equal(r.module, 'A1', `§7：${r.id} 的 Req.module 应为所属模块的 id`);
    assert.equal(r.module_name, '注册', `§7：${r.id} 的 Req.module_name 应为所属模块的 name`);
    assert.equal(r.domain, 'A', `§7：${r.id} 的 Req.domain 应为所属模块的 domain`);
    assert.ok(
      r.line === undefined || r.line === null || r.line === 1,
      `§7：${r.id} 的 Req.line（可选）有值时应为所属模块的 line=1，实际 ${brief(r.line)}`,
    );
    assert.deepEqual(r.code, [], `§7：新导入的 ${r.id} 的 code 应为空数组`);
    assert.deepEqual(r.tests, [], `§7：新导入的 ${r.id} 的 tests 应为空数组`);
    assert.deepEqual(r.evidence, [], `§7：新导入的 ${r.id} 的 evidence 应为空数组`);
    assert.equal(r.updated_at, importedAt, `§1 / §7：新导入的 ${r.id} 的 updated_at 应为导入时的 ENG_NOW（${importedAt}）`);
  }
});

test('§7 req import 幂等：同一份 manifest 重复导入，条目不增不减、内容不变', (t) => {
  const ctx = setup(t);
  importManifest(ctx, baseManifest());
  const strip = (reqs) => byId(reqs).map(({ updated_at: _ignored, ...rest }) => rest);
  const before = strip(reqList(ctx));
  const statsBefore = statsData(ctx);
  assert.equal(before.length, 2, `§7：第一次导入后应有两条需求，实际 ${before.length} 条`);

  importManifest(ctx, baseManifest(), '§7 req import（第二次，应幂等）');
  importManifest(ctx, baseManifest(), '§7 req import（第三次，应幂等）');

  assert.deepEqual(strip(reqList(ctx)), before, '§7：req import 幂等——重复导入后需求条目与内容（updated_at 之外）都不应变');
  assert.deepEqual(statsData(ctx), statsBefore, '§7：req import 幂等——重复导入后 req stats 不应变');
});

test('§7 req import：已有条目只更新标题等元数据，不动 status（也不丢已登记的 note / code）；manifest 里新增的功能点照常导入', (t) => {
  const ctx = setup(t);
  importManifest(ctx, baseManifest());
  ctx.p.write('src/reg.mjs', '// 占位的代码文件\n');
  reqSetOk(ctx, 'A1-01', ['--status', 'in_progress', '--note', '做了一半', '--code', 'src/reg.mjs']);
  reqSetOk(ctx, 'A1-02', ['--status', 'dropped']);

  const changed = baseManifest();
  changed.modules[0].function_points[0].title = '注册方式（邮箱 + 手机）';
  changed.modules[0].function_points.push({ id: 'A1-03', title: '新增的功能点', release: 'R1', this_round: true });
  importManifest(ctx, changed, '§7 req import（改了标题、加了功能点之后重新导入）');

  const a = reqOf(ctx, 'A1-01');
  assert.equal(a.title, '注册方式（邮箱 + 手机）', '§7：重新导入时已有条目的标题应更新');
  assert.equal(a.status, 'in_progress', '§7：重新导入不动已有条目的 status（A1-01 应仍为 in_progress，不回到 planned）');
  assert.equal(a.note, '做了一半', '§7：重新导入只更新标题等元数据，已登记的 note 不应丢');
  assert.deepEqual(a.code, ['src/reg.mjs'], '§7：重新导入只更新标题等元数据，已登记的 code 不应丢');
  assert.equal(reqOf(ctx, 'A1-02').status, 'dropped', '§7：重新导入不动已有条目的 status（A1-02 应仍为 dropped，不回到 deferred）');

  const c = reqOf(ctx, 'A1-03');
  assert.equal(c.status, 'planned', '§7：manifest 里新增的 this_round=true 的功能点，导入后初始为 planned');
  assert.equal(c.title, '新增的功能点', '§7：新增功能点的 title 来自 manifest');
  assert.deepEqual(reqIds(ctx), ['A1-01', 'A1-02', 'A1-03'], '§7：重新导入后应正好三条需求（不重复）');
});

// ---------------------------------------------------------------------------
// §7 req set
// ---------------------------------------------------------------------------

test('§7 req set：--status / --task / --note 落到 Req 字段上，updated_at 更新；别的需求不受影响', (t) => {
  const ctx = setup(t);
  importManifest(ctx, baseManifest());
  const importedAt = ctx.now;
  addTask(ctx, 'T1');

  reqSetOk(ctx, 'A1-01', ['--status', 'in_progress', '--task', 'T1', '--note', '先做邮箱注册']);
  const a = reqOf(ctx, 'A1-01');
  assert.equal(a.status, 'in_progress', '§7：req set --status in_progress 之后 status 应为 in_progress');
  assert.equal(idOf(a.task), 'T1', `§7：req set --task T1 之后 Req.task 应为 T1，实际 ${brief(a.task)}`);
  assert.equal(a.note, '先做邮箱注册', '§7：req set --note 之后 Req.note 应为给的文字');
  assert.equal(a.updated_at, ctx.now, `§1 / §7：req set 之后 updated_at 应为当时的 ENG_NOW（${ctx.now}）`);
  assert.equal(a.title, '注册方式', '§7：req set 不应改动标题');

  const b = reqOf(ctx, 'A1-02');
  assert.equal(b.status, 'deferred', '§7：没有被 req set 的 A1-02 状态不应变');
  assert.equal(b.updated_at, importedAt, '§7：没有被 req set 的 A1-02 的 updated_at 不应变');

  for (const status of ['implemented', 'blocked', 'planned']) {
    reqSetOk(ctx, 'A1-01', ['--status', status]);
    assert.equal(reqOf(ctx, 'A1-01').status, status, `§7：req set --status ${status} 之后 status 应为 ${status}`);
  }
  assert.equal(idOf(reqOf(ctx, 'A1-01').task), 'T1', '§7：只改 status 时，之前登记的 task 应保留');
});

test('§7 req set --code / --test：追加并去重', (t) => {
  const ctx = setup(t);
  importManifest(ctx, baseManifest());
  for (const f of ['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'tests/a.test.mjs', 'tests/b.test.mjs']) {
    ctx.p.write(f, '// 占位\n');
  }

  reqSetOk(ctx, 'A1-01', ['--code', 'src/a.mjs,src/b.mjs', '--test', 'tests/a.test.mjs']);
  let r = reqOf(ctx, 'A1-01');
  assert.deepEqual(sorted(r.code), ['src/a.mjs', 'src/b.mjs'], `§7：--code p1,p2 应登记两个代码路径，实际 ${brief(r.code)}`);
  assert.deepEqual(sorted(r.tests), ['tests/a.test.mjs'], `§7：--test p1 应登记一个测试路径，实际 ${brief(r.tests)}`);

  reqSetOk(ctx, 'A1-01', ['--code', 'src/b.mjs,src/c.mjs', '--test', 'tests/a.test.mjs,tests/b.test.mjs']);
  r = reqOf(ctx, 'A1-01');
  assert.deepEqual(
    sorted(r.code),
    ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'],
    `§7：--code 是追加并去重（原有的保留、重复的不再加），实际 ${brief(r.code)}`,
  );
  assert.deepEqual(
    sorted(r.tests),
    ['tests/a.test.mjs', 'tests/b.test.mjs'],
    `§7：--test 是追加并去重（原有的保留、重复的不再加），实际 ${brief(r.tests)}`,
  );

  reqSetOk(ctx, 'A1-01', ['--code', 'src/a.mjs,src/a.mjs', '--test', 'tests/b.test.mjs,tests/b.test.mjs']);
  r = reqOf(ctx, 'A1-01');
  assert.deepEqual(
    sorted(r.code),
    ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'],
    `§7：同一条命令里重复给的 --code 路径也应去重，实际 ${brief(r.code)}`,
  );
  assert.deepEqual(
    sorted(r.tests),
    ['tests/a.test.mjs', 'tests/b.test.mjs'],
    `§7：同一条命令里重复给的 --test 路径也应去重，实际 ${brief(r.tests)}`,
  );
  assert.deepEqual(reqOf(ctx, 'A1-02').code, [], '§7：--code 只追加到指定的需求，别的需求不变');
  assert.equal(r.status, 'planned', '§7：只给 --code / --test 时 status 不应变');
});

// ---------------------------------------------------------------------------
// §7 设为 verified 的前置条件
// ---------------------------------------------------------------------------

/**
 * 每一行：备好的证据与测试路径都不足以设为 verified。
 * evidence：null（一条测试记录都没有）/ pass / fail / unlinked（项目里有 pass 记录，但没有挂到这条需求上，需求也没有关联任务）。
 * test    ：null（没登记）/ exists（登记了且文件存在）/ deleted（登记之后文件被删掉）。
 */
const VERIFY_BLOCKED = [
  { name: '既没有证据也没有测试路径', evidence: null, test: null },
  { name: '有 pass 证据但没有登记任何测试路径', evidence: 'pass', test: null },
  { name: '有存在的测试文件但没有任何证据', evidence: null, test: 'exists' },
  { name: '有存在的测试文件但证据只有 fail 记录', evidence: 'fail', test: 'exists' },
  { name: '有存在的测试文件，项目里也有 pass 记录，但没有挂到这条需求上', evidence: 'unlinked', test: 'exists' },
  { name: '有 pass 证据但登记的测试文件已经不存在', evidence: 'pass', test: 'deleted' },
];

for (const c of VERIFY_BLOCKED) {
  test(`§7 设为 verified 的前置条件：${c.name} → 退出码 4（evidence_required），status 不变`, (t) => {
    const ctx = setup(t);
    importManifest(ctx, baseManifest());
    addTask(ctx, 'T1');

    if (c.evidence === 'pass') {
      reqSetOk(ctx, 'A1-01', ['--evidence', recordPass(ctx, 'T1')]);
    } else if (c.evidence === 'unlinked') {
      recordPass(ctx, 'T1');
    } else if (c.evidence === 'fail') {
      const { id } = record(ctx, 'T1', ['--suite', 'unit', '--result', 'fail']);
      // 规格没说 fail 记录能不能挂到需求上：能挂就挂上，不能挂也不影响下面的结论。
      reqSet(ctx, 'A1-01', ['--evidence', id]);
    }
    if (c.test !== null) {
      // 登记时文件是存在的；deleted 的那一行在登记之后再把文件删掉。
      ctx.p.write(TEST_PATH, '// 占位的测试文件\n');
      reqSetOk(ctx, 'A1-01', ['--test', TEST_PATH]);
      if (c.test === 'deleted') ctx.p.rm(TEST_PATH);
    }

    expectError(
      reqSet(ctx, 'A1-01', ['--status', 'verified']),
      4,
      'evidence_required',
      `§7：设为 verified 时必须已有至少一条 pass 证据和至少一个存在的测试文件路径（${c.name}）`,
    );
    assert.equal(reqOf(ctx, 'A1-01').status, 'planned', `§7：被拒绝后 status 应仍为 planned（${c.name}）`);
  });
}

test('§7 设为 verified：补齐 pass 证据（来自真实的 test run）和存在的测试文件之后成功；--evidence 把记录挂到 Req.evidence[]', (t) => {
  const ctx = setup(t);
  importManifest(ctx, baseManifest());
  addTask(ctx, 'T1');
  ctx.p.write(TEST_PATH, '// 占位的测试文件\n');
  const { run } = testRunOk(ctx, 'T1', 'unit', ['emit', '0']);

  expectError(reqSet(ctx, 'A1-01', ['--status', 'verified']), 4, 'evidence_required', '§7：还没有登记证据和测试路径');

  reqSetOk(ctx, 'A1-01', ['--task', 'T1', '--evidence', run.id]);
  assert.ok(
    evidenceIds(reqOf(ctx, 'A1-01').evidence).includes(run.id),
    `§7：req set --evidence ${run.id} 之后 Req.evidence[] 应包含它，实际 ${brief(reqOf(ctx, 'A1-01').evidence)}`,
  );
  expectError(reqSet(ctx, 'A1-01', ['--status', 'verified']), 4, 'evidence_required', '§7：有了 pass 证据，但还没有测试文件路径');

  reqSetOk(ctx, 'A1-01', ['--test', TEST_PATH]);
  reqSetOk(ctx, 'A1-01', ['--status', 'verified'], '§7：已有 pass 证据和存在的测试文件，设为 verified 应成功');

  const a = reqOf(ctx, 'A1-01');
  assert.equal(a.status, 'verified', '§7：前置条件满足后 status 应为 verified');
  assert.equal(a.updated_at, ctx.now, `§1 / §7：设为 verified 之后 updated_at 应为当时的 ENG_NOW（${ctx.now}）`);
  assert.deepEqual(reqIds(ctx, ['--status', 'verified']), ['A1-01'], '§7：req list --status verified 应只有 A1-01');
});

// ---------------------------------------------------------------------------
// §7 req list / req stats
// ---------------------------------------------------------------------------

test('§7 req list：--module、--status 过滤', (t) => {
  const ctx = setup(t);
  importManifest(ctx, bigManifest());

  assert.deepEqual(reqIds(ctx), ['A1-01', 'A1-02', 'B2-01', 'B2-02', 'B2-03'], '§7：req list 不带选项应列出全部需求');
  assert.deepEqual(reqIds(ctx, ['--module', 'A1']), ['A1-01', 'A1-02'], '§7：req list --module A1 只列 A1 模块的需求');
  assert.deepEqual(reqIds(ctx, ['--module', 'B2']), ['B2-01', 'B2-02', 'B2-03'], '§7：req list --module B2 只列 B2 模块的需求');
  assert.deepEqual(reqIds(ctx, ['--status', 'deferred']), ['A1-02'], '§7：req list --status deferred 只列 deferred 的需求');
  assert.deepEqual(
    reqIds(ctx, ['--status', 'planned']),
    ['A1-01', 'B2-01', 'B2-02', 'B2-03'],
    '§7：req list --status planned 只列 planned 的需求',
  );

  reqSetOk(ctx, 'B2-02', ['--status', 'in_progress']);
  assert.deepEqual(reqIds(ctx, ['--status', 'in_progress']), ['B2-02'], '§7：req list --status in_progress 只列 in_progress 的需求');
  assert.deepEqual(
    reqIds(ctx, ['--module', 'B2', '--status', 'planned']),
    ['B2-01', 'B2-03'],
    '§7：--module 与 --status 同时给时两个条件都要满足',
  );
  assert.deepEqual(reqIds(ctx, ['--module', 'A1', '--status', 'in_progress']), [], '§7：没有同时满足两个条件的需求时应为空');
});

test('§7 req stats --json：total、this_round、by_status、by_module，coverage = (verified+accepted)/this_round', (t) => {
  const ctx = setup(t);
  importManifest(ctx, bigManifest());
  addTask(ctx, 'T1');
  const sum = (stats) => Object.values(stats.by_status).reduce((n, x) => n + x, 0);

  let s = statsData(ctx);
  assert.equal(s.total, 5, '§7：total 应为全部需求数 5');
  assert.equal(s.this_round, 4, '§7：this_round 应为 this_round=true 的需求数 4');
  assert.equal(statusCount(s, 'planned'), 4, `§7：刚导入时 by_status.planned 应为 4，实际 ${brief(s.by_status)}`);
  assert.equal(statusCount(s, 'deferred'), 1, `§7：刚导入时 by_status.deferred 应为 1，实际 ${brief(s.by_status)}`);
  assert.equal(statusCount(s, 'verified'), 0, `§7：刚导入时没有 verified 的需求，实际 ${brief(s.by_status)}`);
  assert.equal(statusCount(s, 'accepted'), 0, `§7：刚导入时没有 accepted 的需求，实际 ${brief(s.by_status)}`);
  assert.equal(sum(s), 5, `§7：by_status 各状态计数之和应等于 total，实际 ${brief(s.by_status)}`);
  assertCoverage(s, 0, '刚导入');
  assertModuleStats(s, 'A1', { total: 2, verified: 0, accepted: 0 }, '刚导入');
  assertModuleStats(s, 'B2', { total: 3, verified: 0, accepted: 0 }, '刚导入');

  verifyReq(ctx, 'B2-01', 'T1');
  s = statsData(ctx);
  assert.equal(statusCount(s, 'verified'), 1, `§7：B2-01 设为 verified 后 by_status.verified 应为 1，实际 ${brief(s.by_status)}`);
  assert.equal(statusCount(s, 'planned'), 3, `§7：B2-01 设为 verified 后 by_status.planned 应为 3，实际 ${brief(s.by_status)}`);
  assertCoverage(s, 0.25, 'B2-01 verified');
  assertModuleStats(s, 'B2', { total: 3, verified: 1, accepted: 0 }, 'B2-01 verified');

  verifyReq(ctx, 'B2-02', 'T1');
  reqSetOk(ctx, 'B2-02', ['--status', 'accepted'], '§7：verified 的 B2-02 设为 accepted');
  s = statsData(ctx);
  assert.equal(s.total, 5, '§7：total 不随状态变化，应仍为 5');
  assert.equal(s.this_round, 4, '§7：this_round 不随状态变化，应仍为 4');
  assert.equal(statusCount(s, 'planned'), 2, `§7：by_status.planned 应为 2，实际 ${brief(s.by_status)}`);
  assert.equal(statusCount(s, 'verified'), 1, `§7：by_status.verified 应为 1（B2-01），实际 ${brief(s.by_status)}`);
  assert.equal(statusCount(s, 'accepted'), 1, `§7：by_status.accepted 应为 1（B2-02），实际 ${brief(s.by_status)}`);
  assert.equal(statusCount(s, 'deferred'), 1, `§7：by_status.deferred 应为 1（A1-02），实际 ${brief(s.by_status)}`);
  assert.equal(sum(s), 5, `§7：by_status 各状态计数之和应等于 total，实际 ${brief(s.by_status)}`);
  assertCoverage(s, 0.5, 'B2-01 verified、B2-02 accepted');
  assertModuleStats(s, 'A1', { total: 2, verified: 0, accepted: 0 }, 'B2-01 verified、B2-02 accepted');
  assertModuleStats(s, 'B2', { total: 3, verified: 1, accepted: 1 }, 'B2-01 verified、B2-02 accepted');
});

test('§7 req stats：还没有导入任何需求时 total 与 this_round 都是 0', (t) => {
  const ctx = setup(t);
  const s = statsData(ctx);
  assert.equal(s.total, 0, '§7：没有需求时 total 应为 0');
  assert.equal(s.this_round, 0, '§7：没有需求时 this_round 应为 0');
  assert.deepEqual(reqList(ctx), [], '§7：没有需求时 req list 应为空');
});

// ---------------------------------------------------------------------------
// §7 被拒的输入；文本模式；事件重放
// ---------------------------------------------------------------------------

test('§7 被拒的输入：manifest 不存在 / 不是合法 JSON、没导入过的功能点、不在枚举里的 status —— 退出码非 0，状态不变', (t) => {
  const ctx = setup(t);
  expectRejected(
    ctx.run(['req', 'import', '--manifest', ctx.p.scratch('no-such-manifest.json')]),
    '§7 req import：manifest 文件不存在',
  );
  const broken = ctx.p.write('spec/broken.json', '{"modules":[');
  expectRejected(ctx.run(['req', 'import', '--manifest', broken]), '§7 req import：manifest 不是合法的 JSON');
  expectRejected(ctx.run(['req', 'import']), '§7 req import：缺 --manifest');
  assert.deepEqual(reqList(ctx), [], '§7：导入失败不应产生任何需求');

  importManifest(ctx, baseManifest());
  expectRejected(reqSet(ctx, 'NOPE-99', ['--status', 'planned']), '§7 req set：功能点 NOPE-99 没有导入过');
  expectRejected(
    reqSet(ctx, 'A1-01', ['--status', 'bogus']),
    '§7 req set：status 只能是 planned|in_progress|implemented|verified|accepted|blocked|deferred|dropped',
  );
  assert.deepEqual(reqIds(ctx), ['A1-01', 'A1-02'], '§7：被拒的 req set 不应新增需求');
  assert.equal(reqOf(ctx, 'A1-01').status, 'planned', '§7：被拒的 req set 不应改动 status');
  assert.equal(statsData(ctx).total, 2, '§7：被拒的 req set 之后 total 应仍为 2');
});

test('§1 / §6 / §7：不带 --json 时退出码不变（成功 0；缺证据设 verified 为 4）', (t) => {
  const ctx = setup(t);
  const manifest = writeManifest(ctx, baseManifest());
  const expectCode = (args, code, what) => {
    const res = ctx.runText(args);
    assert.equal(res.code, code, `${what}：不带 --json 时也应退出码 ${code}${describeRun(res)}`);
  };

  expectCode(['req', 'import', '--manifest', manifest], 0, '§7 req import 成功');
  expectCode(['req', 'set', 'A1-01', '--status', 'in_progress'], 0, '§7 req set --status in_progress 成功');
  expectCode(['req', 'set', 'A1-01', '--status', 'verified'], 4, '§7：没有证据和测试路径就设为 verified（evidence_required）');
  expectCode(['req', 'list'], 0, '§7 req list 成功');
  expectCode(['req', 'stats'], 0, '§7 req stats 成功');
  expectCode(['task', 'add', '--id', 'T1', '--title', '文本模式'], 0, '§4.2 task add 成功');
  expectCode(['test', 'record', '--task', 'T1', '--suite', 'unit', '--result', 'pass'], 0, '§6 test record --result pass 成功');
  expectCode(['test', 'list'], 0, '§6 test list 成功');

  assert.equal(reqOf(ctx, 'A1-01').status, 'in_progress', '§7：文本模式下的结果应与 --json 模式一致，A1-01 最终为 in_progress');
  assert.equal(listRuns(ctx).length, 1, '§6：文本模式下记的那条测试记录应在 test list 里');
});

test('§2.1 / §3 测试记录与需求状态都由事件重放得到：删掉 state.json 之后 test list / req list / req stats / 任务证据不变', (t) => {
  const ctx = setup(t);
  importManifest(ctx, baseManifest());
  addTask(ctx, 'T1');
  ctx.p.write(TEST_PATH, '// 占位的测试文件\n');
  ctx.p.write('src/reg.mjs', '// 占位的代码文件\n');
  const { run } = testRunOk(ctx, 'T1', 'unit', ['emit', '0']);
  record(ctx, 'T1', ['--suite', 'manual', '--result', 'fail', '--summary', '手工回归失败']);
  reqSetOk(ctx, 'A1-01', ['--task', 'T1', '--code', 'src/reg.mjs', '--test', TEST_PATH, '--evidence', run.id, '--note', '已联调']);
  reqSetOk(ctx, 'A1-01', ['--status', 'verified'], '§7：已有 pass 证据和存在的测试文件，设为 verified 应成功');

  const observe = () => ({
    runs: byId(listRuns(ctx)),
    reqs: byId(reqList(ctx)),
    stats: statsData(ctx),
    evidence: taskEvidence(ctx, 'T1'),
  });
  const before = observe();
  assert.equal(before.runs.length, 2, `准备阶段：应有两条测试记录，实际 ${brief(before.runs.map((r) => r.id))}`);
  assert.equal(before.reqs.find((r) => r.id === 'A1-01')?.status, 'verified', '准备阶段：A1-01 应为 verified');

  const snapshot = ctx.p.read('.eng/state.json');
  ctx.p.rm('.eng/state.json'); // §3：state.json 缺失 → 读状态时自动从事件重建

  const after = observe();
  assert.deepEqual(after.runs, before.runs, '§2.1 / §6：测试记录应能只靠事件重放恢复（删掉 state.json 后 test list 不变）');
  assert.deepEqual(after.reqs, before.reqs, '§2.1 / §7：需求状态应能只靠事件重放恢复（删掉 state.json 后 req list 不变）');
  assert.deepEqual(after.stats, before.stats, '§2.1 / §7：删掉 state.json 后 req stats 不变');
  assert.deepEqual(after.evidence, before.evidence, '§2.1 / §6：删掉 state.json 后任务的 evidence[] 不变');
  if (ctx.p.exists('.eng/state.json')) {
    assert.equal(ctx.p.read('.eng/state.json'), snapshot, '§2.2：同一事件序列重放出的 state.json 必须逐字节相同');
  }
});
