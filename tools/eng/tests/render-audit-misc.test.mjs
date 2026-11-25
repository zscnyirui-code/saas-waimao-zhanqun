// tools/eng/tests/render-audit-misc.test.mjs
//
// 规格 §8（阻塞项）、§10（audit）、§12（init / project / status / session / env）、§12.1（render），
// 以及 §1 的根目录解析顺序与 --json 失败输出的形状。
// 黑盒：只通过命令行、临时项目里 .eng/ 的文件与 Git 状态观察行为。
// 唯一依据是 docs/engineering/ENG-STATE-SPEC.md；断言信息里的 “§n” 就是规格的章节号。
//
// 约定：
// - 每个用例自建临时项目（setup），结束后清理；除“根目录解析”用例外，所有命令都带 --root <临时目录>。
// - 时间用 ENG_NOW 控制：ctx.run 每执行一条命令把时钟拨快一分钟；{hold:true} 沿用上一条的时间。不 sleep。
// - 规格没写明 --json 形状的命令（blocker list、project show、test record …）不挑字段位置：
//   在输出里按“长得像”的对象收集（见 collectBlockers / findProject）。
// - 规格没写明的输出文案（标题、表头文字、状态的中文名）一律不断言；render 只断言 ID、路径、
//   用户给的文字等“值”出现在哪个文件、哪个区域、哪一行。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  INIT_ARGS,
  PROJECT_ID,
  at,
  checkEventChain,
  describeRun,
  eventLines,
  expectError,
  makeProject,
  okData,
  problemCodes,
  runEng,
  runEngAt,
  snapshotTree,
  treeDiff,
} from './helpers.mjs';

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

const START = '<!-- eng:auto:start -->';
const END = '<!-- eng:auto:end -->';

/** render 生成的五个文件（§12.1），相对 <root>。 */
const RENDERED = ['TASKS.md', 'PROGRESS.md', 'HANDOVER.md', 'BLOCKERS.md', 'docs/TRACEABILITY.md'];
/** 只替换自动区的三个文件（§12.1）。 */
const ZONED = ['PROGRESS.md', 'HANDOVER.md', 'BLOCKERS.md'];
/** 整个文件由工具生成的两个文件（§12.1）。 */
const WHOLE = ['TASKS.md', 'docs/TRACEABILITY.md'];

const TASK_STATUSES = [
  'pending',
  'ready',
  'in_progress',
  'interrupted',
  'under_review',
  'testing',
  'failed',
  'blocked',
  'passed',
  'completed',
];

const BLOCKER_KINDS = ['owner_approval', 'external_credential', 'external_review', 'environment', 'other'];

/** §10 audit 的全部错误码。 */
const AUDIT_CODES = [
  'passed_without_evidence',
  'evidence_log_missing',
  'completed_without_checkpoint',
  'in_progress_without_lock',
  'lock_without_task',
  'agent_active_task_mismatch',
  'req_code_missing',
  'req_test_missing',
  'req_verified_without_evidence',
  'dep_unknown',
  'dep_cycle',
];

const CP_ID = /^CP-\d{6}$/;
const TR_ID = /^TR-\d{6}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** 两个模块、四个功能点（本轮三个）。形状同 evidence-reqs.test.mjs（§7：读 .modules[].function_points[]）。 */
const MANIFEST = () => ({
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
    {
      id: 'B2',
      name: '询盘',
      domain: 'B',
      line: 2,
      function_points: [
        { id: 'B2-01', title: '询盘表单', release: 'R1', this_round: true },
        { id: 'B2-02', title: '询盘分配', release: 'R2', this_round: true },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const brief = (value, n = 600) => JSON.stringify(value ?? null).slice(0, n);
const sorted = (list) => [...(list ?? [])].sort();
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 作为一个完整的“词”出现（两侧不是 ID 字符），避免 CP-000001 误配 CP-0000011 之类。 */
const wordRe = (s) => new RegExp(`(?<![A-Za-z0-9._-])${escapeRe(s)}(?![A-Za-z0-9_-])`);
const hasWord = (text, s) => wordRe(s).test(String(text));

/** 关联字段可能是 ID 字符串，也可能是带 id 的对象，规格没写明，两种都接受。 */
const idOf = (x) => (typeof x === 'string' ? x : (x?.id ?? x?.task ?? null));
const idsOf = (list) => sorted((Array.isArray(list) ? list : []).map(idOf));

/** 在任意 JSON 里按出现顺序收集匹配 re 的字符串。 */
function findStrings(value, re) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') {
      if (re.test(v)) out.push(v);
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x);
    } else if (isObject(v)) {
      for (const x of Object.values(v)) walk(x);
    }
  };
  walk(value);
  return out;
}

/**
 * 建一个独立的临时项目并返回用例上下文。
 * ctx.run(args)    ：带 --json 执行一条命令，先把 ENG_NOW 拨快一分钟；{hold:true} 时沿用上一条命令的时间。
 * ctx.runText(args)：同上，但不带 --json。
 * ctx.now          ：最近一条命令用的 ENG_NOW。
 */
function setup(t, { git = false, init = true } = {}) {
  const p = makeProject({ git, init });
  t.after(() => p.cleanup());
  let minute = 0;
  const ctx = { p, now: at(0) };
  const stepping = (runner) => (args, { env, hold = false, timeout } = {}) => {
    if (!hold) minute += 1;
    ctx.now = at(minute);
    return runner(args, { env: { ENG_NOW: ctx.now, ...env }, timeout });
  };
  ctx.run = stepping(p.run);
  ctx.runText = stepping(p.runText);
  return ctx;
}

function addTask(ctx, id, extra = []) {
  return okData(ctx.run(['task', 'add', '--id', id, '--title', `任务 ${id}`, ...extra]), `§4.2 task add --id ${id}`);
}

function setStatus(ctx, id, status, extra = [], what = `task set ${id} --status ${status}`) {
  return okData(ctx.run(['task', 'set', id, '--status', status, ...extra]), `准备阶段：${what}`);
}

/** task show --json → {task, lock}（§4.2）。读命令不拨时钟。 */
function showTask(ctx, id) {
  const data = okData(ctx.run(['task', 'show', id], { hold: true }), `§4.2 task show ${id}`);
  assert.ok(isObject(data.task), `§4.2：task show --json 的 data 应为 {task:Task, lock:Lock|null}，实际 ${brief(data)}`);
  return data.task;
}

/**
 * 用 test run 跑一条一定成功的命令，留下 pass 证据与 evidence/ 日志（§6）。
 * 返回 TestRun（§6：--json → {run:TestRun}）。
 */
function runPass(ctx, task, suite = 'unit') {
  const res = ctx.run(['test', 'run', '--task', task, '--suite', suite, '--', process.execPath, '-e', 'process.exit(0)']);
  const data = okData(res, `准备阶段：test run --task ${task}（命令成功）`);
  assert.ok(isObject(data.run), `§6：test run --json 的 data 应为 {run:TestRun}${describeRun(res)}`);
  assert.match(String(data.run.id), TR_ID, `§6：TestRun.id 应形如 TR-000001${describeRun(res)}`);
  assert.equal(data.run.result, 'pass', `§6：命令成功时 TestRun.result 应为 pass${describeRun(res)}`);
  return data.run;
}

/** 用 test record 记一条 pass，返回输出里出现的 TR 编号（找不到时为 null）。 */
function recordPass(ctx, task, suite = 'unit') {
  const res = ctx.run(['test', 'record', '--task', task, '--suite', suite, '--result', 'pass']);
  const data = okData(res, `准备阶段：test record --task ${task} --result pass`);
  return findStrings(data, TR_ID)[0] ?? null;
}

/** 保存一个检查点，返回 CP-…（§9：--json → {checkpoint:{id,…},…}）。 */
function saveCp(ctx, note = '测试检查点', extra = ['--no-git']) {
  const res = ctx.run(['checkpoint', 'save', '--note', note, ...extra]);
  const data = okData(res, `准备阶段：checkpoint save --note ${note}`);
  const id = data.checkpoint?.id;
  assert.match(String(id), CP_ID, `§9：checkpoint save --json 应为 {checkpoint:{id:"CP-000001",…},…}${describeRun(res)}`);
  return id;
}

/** 把一个 ready 的任务走到 passed（in_progress → test run 留证据 → testing → passed），返回 TestRun。 */
function passTask(ctx, id) {
  setStatus(ctx, id, 'in_progress');
  const run = runPass(ctx, id);
  setStatus(ctx, id, 'testing');
  setStatus(ctx, id, 'passed');
  return run;
}

/** 写 manifest 并 req import（§7）。 */
function importReqs(ctx, manifest = MANIFEST()) {
  const file = ctx.p.write('spec/manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  return okData(ctx.run(['req', 'import', '--manifest', file]), '准备阶段：req import --manifest spec/manifest.json');
}

/** 登记 Agent 并认领任务（§5），ttl 给足，避免后面拨时钟时锁变死锁。 */
function claim(ctx, task, agent, registerExtra = []) {
  okData(
    ctx.run(['agent', 'register', '--id', agent, '--role', 'dev', '--task', task, ...registerExtra]),
    `准备阶段：agent register --id ${agent} --task ${task}`,
  );
  return okData(
    ctx.run(['task', 'claim', task, '--agent', agent, '--ttl', '86400']),
    `准备阶段：task claim ${task} --agent ${agent}`,
  );
}

/** 在输出里收集“长得像阻塞项”的对象：字符串 id、字符串 title、kind 属于 §8 的五种之一。按 id 去重。 */
function collectBlockers(value) {
  const found = new Map();
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (!isObject(v)) return;
    if (typeof v.id === 'string' && typeof v.title === 'string' && BLOCKER_KINDS.includes(v.kind)) {
      if (!found.has(v.id)) found.set(v.id, v);
      return;
    }
    for (const x of Object.values(v)) walk(x);
  };
  walk(value);
  return found;
}

/** 在输出里找项目对象（带 project_id 的对象；data 本身或 data.project 都接受）。 */
function findProject(value) {
  let hit = null;
  const walk = (v) => {
    if (hit) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (!isObject(v)) return;
    if (typeof v.project_id === 'string') {
      hit = v;
      return;
    }
    for (const x of Object.values(v)) walk(x);
  };
  walk(value);
  return hit;
}

/** 读 .eng/ 里的文件（相对 .eng/），不存在时返回 null。 */
function readEng(ctx, rel) {
  const file = path.join(ctx.p.root, '.eng', rel);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

// ---------------------------------------------------------------------------
// §12 init / project
// ---------------------------------------------------------------------------

test('§12 init：新目录里创建 .eng/project.json（字段与取值）、events.jsonl、state.json；data.created 不为 false', (t) => {
  const ctx = setup(t, { git: false, init: false });
  const now = '2026-03-04T05:06:07.000Z';
  const res = ctx.run(
    [
      'init',
      '--project-id', 'p-one',
      '--name', '外贸样板站',
      '--baseline-version', 'V9.1',
      '--baseline-file', 'docs/baseline.md',
      '--arch-version', 'A9',
      '--phase', '启动',
    ],
    { env: { ENG_NOW: now } },
  );
  const data = okData(res, '§12 init（首次）');
  assert.notEqual(data.created, false, `§12：首次 init 不应报告 created=false（那是“已初始化”的回答）${describeRun(res)}`);

  for (const rel of ['project.json', 'events.jsonl', 'state.json']) {
    assert.ok(ctx.p.exists(`.eng/${rel}`), `§2：init 之后应有 .eng/${rel}`);
  }
  const proj = ctx.p.readJson('.eng/project.json');
  assert.equal(proj.schema, 1, `§2：project.json 的 schema 应为 1，实际 ${brief(proj)}`);
  assert.equal(proj.project_id, 'p-one', '§2 / §12：project.json 的 project_id 应来自 --project-id');
  assert.equal(proj.name, '外贸样板站', '§2 / §12：project.json 的 name 应来自 --name');
  assert.match(String(proj.created_at), ISO_UTC, '§1 / §2：created_at 应为 ISO 8601 UTC');
  assert.equal(proj.created_at, now, '§1：时钟由 ENG_NOW 覆盖，created_at 应等于 init 时的 ENG_NOW');
  assert.equal(proj.baseline?.version, 'V9.1', '§2：baseline.version 应来自 --baseline-version');
  assert.equal(proj.baseline?.file, 'docs/baseline.md', '§2：baseline.file 应来自 --baseline-file');
  assert.equal(proj.architecture?.version, 'A9', '§2：architecture.version 应来自 --arch-version');
  assert.equal(proj.phase, '启动', '§2：phase 应来自 --phase');

  const chain = checkEventChain(ctx.p.root);
  assert.deepEqual(chain.problems, [], `§2.1：init 写出的事件日志应是完好的哈希链：${chain.problems.join('；')}`);
});

test('§12 init：已初始化时再次执行（参数相同或不同）不改动任何状态文件，退出码 0，data.created=false', (t) => {
  const ctx = setup(t, { git: false, init: true });
  const before = snapshotTree(path.join(ctx.p.root, '.eng'));
  const projectBefore = ctx.p.read('.eng/project.json');

  const same = ctx.run(INIT_ARGS);
  const d1 = okData(same, '§12 init（已初始化，参数相同）');
  assert.equal(d1.created, false, `§12：已初始化时 data.created 应为 false${describeRun(same)}`);

  const other = ctx.run(['init', '--project-id', 'another-id', '--name', '另一个名字', '--phase', '别的阶段']);
  const d2 = okData(other, '§12 init（已初始化，参数不同）');
  assert.equal(d2.created, false, `§12：已初始化时 data.created 应为 false（参数不同也一样）${describeRun(other)}`);

  assert.equal(ctx.p.read('.eng/project.json'), projectBefore, '§12：已初始化时 init 不得改动 project.json');
  const after = snapshotTree(path.join(ctx.p.root, '.eng'));
  assert.deepEqual(after, before, `§12：已初始化时 init “不改动”，.eng/ 下的文件应完全不变：\n${treeDiff(before, after)}`);
  assert.equal(ctx.p.readJson('.eng/project.json').project_id, PROJECT_ID, '§12：project_id 仍是最初的值');
});

test('§12 project set / project show：各选项写入 project.json 对应字段，show 能读回；只改给出的字段', (t) => {
  const ctx = setup(t, { git: false });
  const original = ctx.p.readJson('.eng/project.json');
  const dest = ctx.p.scratch('backups-dest');

  const res = ctx.run([
    'project', 'set',
    '--phase', '联调',
    '--baseline-version', 'V4.4',
    '--baseline-file', 'docs/base.md',
    '--arch-version', 'A2',
    '--arch-doc', 'docs/ARCHITECTURE.md',
    '--backup-dest', dest,
    '--db-dump-cmd', 'pg_dump --format=custom demo',
    '--backup-keep', '5',
  ]);
  okData(res, '§12 project set（全部选项）');

  const proj = ctx.p.readJson('.eng/project.json');
  assert.equal(proj.phase, '联调', '§12：project set --phase 应写入 project.json 的 phase');
  assert.equal(proj.baseline?.version, 'V4.4', '§12：--baseline-version → baseline.version');
  assert.equal(proj.baseline?.file, 'docs/base.md', '§12：--baseline-file → baseline.file');
  assert.equal(proj.architecture?.version, 'A2', '§12：--arch-version → architecture.version');
  assert.equal(proj.architecture?.doc, 'docs/ARCHITECTURE.md', '§12：--arch-doc → architecture.doc');
  assert.equal(proj.backup?.dest, dest, '§12：--backup-dest → backup.dest');
  assert.equal(proj.backup?.db_dump_cmd, 'pg_dump --format=custom demo', '§12：--db-dump-cmd → backup.db_dump_cmd');
  assert.equal(Number(proj.backup?.keep), 5, '§12：--backup-keep → backup.keep');
  assert.equal(proj.schema, 1, '§2：project.json 的 schema 仍为 1');
  assert.equal(proj.project_id, original.project_id, '§12：project set 不改 project_id');
  assert.equal(proj.name, original.name, '§12：project set 不改 name');
  assert.equal(proj.created_at, original.created_at, '§12：project set 不改 created_at');

  const shown = ctx.run(['project', 'show'], { hold: true });
  const shownProject = findProject(okData(shown, '§12 project show'));
  assert.ok(shownProject, `§12：project show --json 应给出项目（带 project_id 的对象）${describeRun(shown)}`);
  assert.equal(shownProject.project_id, PROJECT_ID, '§12：project show 的 project_id');
  assert.equal(shownProject.phase, '联调', '§12：project show 应读回 project set 写入的 phase');
  assert.equal(shownProject.baseline?.version, 'V4.4', '§12：project show 应读回 baseline.version');
  assert.equal(shownProject.architecture?.doc, 'docs/ARCHITECTURE.md', '§12：project show 应读回 architecture.doc');
  assert.equal(shownProject.backup?.dest, dest, '§12：project show 应读回 backup.dest');

  okData(ctx.run(['project', 'set', '--phase', '验收']), '§12 project set --phase（只改一个字段）');
  const proj2 = ctx.p.readJson('.eng/project.json');
  assert.equal(proj2.phase, '验收', '§12：project set --phase 应只把 phase 改成新值');
  assert.equal(proj2.baseline?.version, 'V4.4', '§12：没给出的字段（baseline.version）保持不变');
  assert.equal(proj2.baseline?.file, 'docs/base.md', '§12：没给出的字段（baseline.file）保持不变');
  assert.equal(proj2.architecture?.version, 'A2', '§12：没给出的字段（architecture.version）保持不变');
  assert.equal(proj2.backup?.db_dump_cmd, 'pg_dump --format=custom demo', '§12：没给出的字段（backup.db_dump_cmd）保持不变');
  assert.equal(Number(proj2.backup?.keep), 5, '§12：没给出的字段（backup.keep）保持不变');
});

// ---------------------------------------------------------------------------
// §12 status
// ---------------------------------------------------------------------------

/** status --json 的 data，并检查 §12 列出的顶层字段都在。读命令不拨时钟。 */
function statusData(ctx) {
  const res = ctx.run(['status'], { hold: true });
  const s = okData(res, '§12 status');
  const keys = [
    'project',
    'counts',
    'in_progress',
    'interrupted',
    'blocked',
    'blockers_open',
    'checkpoint_latest',
    'git',
    'requirements',
  ];
  for (const k of keys) {
    assert.ok(Object.hasOwn(s, k), `§12：status --json 的 data 应含字段 ${k}，实际键 ${Object.keys(s).join(', ')}${describeRun(res)}`);
  }
  assert.ok(isObject(s.counts), `§12：status.counts 应为 {<status>:n}，实际 ${brief(s.counts)}`);
  for (const k of ['in_progress', 'interrupted', 'blocked', 'blockers_open']) {
    assert.ok(Array.isArray(s[k]), `§12：status.${k} 应为数组，实际 ${brief(s[k])}`);
  }
  assert.ok(isObject(s.git), `§12：status.git 应为 {available,head,branch,dirty,changed_count}，实际 ${brief(s.git)}`);
  assert.ok(isObject(s.requirements), `§12：status.requirements 应为 {this_round,verified,accepted,coverage}，实际 ${brief(s.requirements)}`);
  return s;
}

const projectIdOf = (x) => (typeof x === 'string' ? x : (x?.project_id ?? null));

test('§12 status --json：刚初始化的非 Git 项目——计数全 0、列表为空、checkpoint_latest=null、git.available=false', (t) => {
  const ctx = setup(t, { git: false });
  const s = statusData(ctx);
  assert.equal(projectIdOf(s.project), PROJECT_ID, `§12：status.project 应是本项目（project_id=${PROJECT_ID}），实际 ${brief(s.project)}`);
  for (const st of TASK_STATUSES) {
    assert.equal(s.counts[st] ?? 0, 0, `§12：没有任务时 counts.${st} 应为 0（或不出现），实际 ${brief(s.counts)}`);
  }
  assert.deepEqual(s.in_progress, [], '§12：没有任务时 in_progress 为空');
  assert.deepEqual(s.interrupted, [], '§12：没有任务时 interrupted 为空');
  assert.deepEqual(s.blocked, [], '§12：没有任务时 blocked 为空');
  assert.deepEqual(s.blockers_open, [], '§12：没有阻塞项时 blockers_open 为空');
  assert.equal(s.checkpoint_latest, null, `§12：还没有检查点时 checkpoint_latest 应为 null，实际 ${brief(s.checkpoint_latest)}`);
  assert.equal(s.git.available, false, `§12：不是 Git 仓库时 git.available 应为 false，实际 ${brief(s.git)}`);
  assert.equal(s.requirements.this_round ?? 0, 0, '§12：没有需求时 requirements.this_round 为 0');
  assert.equal(s.requirements.verified ?? 0, 0, '§12：没有需求时 requirements.verified 为 0');
  assert.equal(s.requirements.accepted ?? 0, 0, '§12：没有需求时 requirements.accepted 为 0');
});

test('§12 status --json：各状态计数、进行中 / 中断 / 阻塞的任务、未解决阻塞、最近检查点、Git 概况、需求覆盖率', (t) => {
  const ctx = setup(t, { git: true });
  const manifest = MANIFEST();
  manifest.modules[1].function_points.push({ id: 'B2-03', title: '询盘提醒', release: 'R2', this_round: true });
  importReqs(ctx, manifest); // 本轮 4 个：A1-01、B2-01、B2-02、B2-03

  addTask(ctx, 'T-IP');
  addTask(ctx, 'T-INT');
  addTask(ctx, 'T-BLK');
  addTask(ctx, 'T-RDY');
  addTask(ctx, 'T-PEND', ['--deps', 'T-RDY']);
  setStatus(ctx, 'T-IP', 'in_progress');
  setStatus(ctx, 'T-INT', 'in_progress');
  setStatus(ctx, 'T-INT', 'interrupted');
  okData(ctx.run(['task', 'block', 'T-BLK', '--reason', '等审批']), '准备阶段：task block T-BLK');

  const run = runPass(ctx, 'T-IP');
  ctx.p.write('tests/a1.test.mjs', '// A1-01 的测试\n');
  ctx.p.write('tests/b2.test.mjs', '// B2-01 的测试\n');
  for (const [fp, file] of [['A1-01', 'tests/a1.test.mjs'], ['B2-01', 'tests/b2.test.mjs']]) {
    okData(ctx.run(['req', 'set', fp, '--test', file, '--evidence', run.id]), `准备阶段：req set ${fp} --test --evidence`);
    okData(ctx.run(['req', 'set', fp, '--status', 'verified']), `准备阶段：req set ${fp} --status verified`);
  }

  okData(ctx.run(['blocker', 'add', '--title', '等所有者批准', '--kind', 'owner_approval']), '准备阶段：blocker add（B-001）');
  okData(ctx.run(['blocker', 'add', '--title', '等外部凭据', '--kind', 'external_credential']), '准备阶段：blocker add（B-002）');
  okData(ctx.run(['blocker', 'resolve', 'B-001', '--resolution', '已批准']), '准备阶段：blocker resolve B-001');

  saveCp(ctx, '第一个检查点');
  const cp2 = saveCp(ctx, '最近的检查点');
  const cpTime = ctx.now;

  // 把一切提交掉，再只改一个已跟踪文件：dirty=true、changed_count=1 在任何计数口径下都成立。
  ctx.p.write('.gitignore', '.eng/runtime/\n.eng/locks/\n.eng/quarantine/\n');
  const head = ctx.p.commitAll('提交当前状态');
  ctx.p.write('README.md', '# 改过的 README\n');

  const s = statusData(ctx);
  assert.equal(projectIdOf(s.project), PROJECT_ID, `§12：status.project 应是本项目，实际 ${brief(s.project)}`);

  const expected = { in_progress: 1, interrupted: 1, blocked: 1, ready: 1, pending: 1 };
  for (const st of TASK_STATUSES) {
    assert.equal(
      s.counts[st] ?? 0,
      expected[st] ?? 0,
      `§12：counts.${st} 应为 ${expected[st] ?? 0}，实际 counts=${brief(s.counts)}`,
    );
  }
  assert.deepEqual(idsOf(s.in_progress), ['T-IP'], `§12：in_progress 应列出 T-IP，实际 ${brief(s.in_progress)}`);
  assert.deepEqual(idsOf(s.interrupted), ['T-INT'], `§12：interrupted 应列出 T-INT，实际 ${brief(s.interrupted)}`);
  assert.deepEqual(idsOf(s.blocked), ['T-BLK'], `§12：blocked 应列出 T-BLK，实际 ${brief(s.blocked)}`);
  assert.deepEqual(idsOf(s.blockers_open), ['B-002'], `§12：blockers_open 只列未解决的 B-002，实际 ${brief(s.blockers_open)}`);

  assert.ok(isObject(s.checkpoint_latest), `§12：有检查点时 checkpoint_latest 应为 {id,saved_at,note}，实际 ${brief(s.checkpoint_latest)}`);
  assert.equal(s.checkpoint_latest.id, cp2, '§12：checkpoint_latest.id 应为最近保存的检查点');
  assert.equal(s.checkpoint_latest.saved_at, cpTime, '§12：checkpoint_latest.saved_at 应为保存时的时间（ENG_NOW）');
  assert.equal(s.checkpoint_latest.note, '最近的检查点', '§12：checkpoint_latest.note 应为保存时的 --note');

  assert.equal(s.git.available, true, `§12：Git 仓库里 git.available 应为 true，实际 ${brief(s.git)}`);
  assert.equal(s.git.head, head, '§12：git.head 应为当前 HEAD 的提交哈希');
  assert.equal(s.git.branch, 'main', '§12：git.branch 应为当前分支 main');
  assert.equal(s.git.dirty, true, '§12：改了已跟踪文件后 git.dirty 应为 true');
  assert.equal(s.git.changed_count, 1, `§12：只改了 README.md 一个文件，git.changed_count 应为 1，实际 ${brief(s.git)}`);

  assert.equal(s.requirements.this_round, 4, `§12：requirements.this_round 应为 4，实际 ${brief(s.requirements)}`);
  assert.equal(s.requirements.verified, 2, `§12：requirements.verified 应为 2，实际 ${brief(s.requirements)}`);
  assert.equal(s.requirements.accepted ?? 0, 0, `§12：requirements.accepted 应为 0，实际 ${brief(s.requirements)}`);
  assert.ok(
    typeof s.requirements.coverage === 'number' && Math.abs(s.requirements.coverage - 0.5) < 1e-9,
    `§12 / §7：requirements.coverage 应为 (verified+accepted)/this_round = 0.5，实际 ${brief(s.requirements.coverage)}`,
  );
});

// ---------------------------------------------------------------------------
// §8 阻塞项
// ---------------------------------------------------------------------------

/** blocker list [--open] 的结果：Map(id → 阻塞项)。读命令不拨时钟。 */
function listBlockers(ctx, extra = []) {
  const res = ctx.run(['blocker', 'list', ...extra], { hold: true });
  return collectBlockers(okData(res, `§8 blocker list ${extra.join(' ')}`.trim()));
}

test('§8 blocker add / resolve / list：自动编号 B-001 起，--id 照用；list 列全部，--open 只列未解决；resolution 记录在案', (t) => {
  const ctx = setup(t);
  // 规格没说 --affects 是否必须指向已存在的任务；先建好，用例就不依赖这一点。
  addTask(ctx, 'T-1');
  addTask(ctx, 'T-2');
  okData(
    ctx.run([
      'blocker', 'add',
      '--title', '需要所有者批准云服务预算',
      '--kind', 'owner_approval',
      '--detail', '每月两百元的托管费用',
      '--needs', '所有者在 BLOCKERS.md 里批准',
      '--affects', 'T-1,T-2',
    ]),
    '§8 blocker add（全部选项）',
  );
  okData(ctx.run(['blocker', 'add', '--title', '等支付沙盒凭据', '--kind', 'external_credential']), '§8 blocker add（第二个）');
  okData(
    ctx.run(['blocker', 'add', '--title', '自定义编号的阻塞', '--kind', 'other', '--id', 'B-ext-1']),
    '§8 blocker add --id B-ext-1',
  );

  const all = listBlockers(ctx);
  assert.deepEqual(
    sorted([...all.keys()]),
    ['B-001', 'B-002', 'B-ext-1'],
    `§8：ID 默认自动编号 B-001、B-002，--id 指定的照用；blocker list 应列出全部，实际 ${brief([...all.keys()])}`,
  );
  const b1 = all.get('B-001');
  assert.equal(b1.title, '需要所有者批准云服务预算', '§8：B-001 的 title 应来自 --title');
  assert.equal(b1.kind, 'owner_approval', '§8：B-001 的 kind 应来自 --kind');
  const b1Text = JSON.stringify(b1);
  for (const v of ['每月两百元的托管费用', '所有者在 BLOCKERS.md 里批准', 'T-1', 'T-2']) {
    assert.ok(b1Text.includes(v), `§8：--detail / --needs / --affects 的值“${v}”应记录在 B-001 上，实际 ${brief(b1)}`);
  }
  assert.equal(all.get('B-002').kind, 'external_credential', '§8：B-002 的 kind 应来自 --kind');
  assert.equal(all.get('B-ext-1').title, '自定义编号的阻塞', '§8：--id 指定的阻塞项按给定 ID 记录');

  okData(ctx.run(['blocker', 'resolve', 'B-001', '--resolution', '所有者已批准，每月上限两百元']), '§8 blocker resolve B-001');

  const open = listBlockers(ctx, ['--open']);
  assert.deepEqual(
    sorted([...open.keys()]),
    ['B-002', 'B-ext-1'],
    `§8：blocker list --open 只列未解决的阻塞项（B-001 已解决），实际 ${brief([...open.keys()])}`,
  );
  const all2 = listBlockers(ctx);
  assert.deepEqual(
    sorted([...all2.keys()]),
    ['B-001', 'B-002', 'B-ext-1'],
    `§8：不带 --open 时 blocker list 列出全部（含已解决），实际 ${brief([...all2.keys()])}`,
  );
  assert.ok(
    JSON.stringify(all2.get('B-001')).includes('所有者已批准，每月上限两百元'),
    `§8：blocker resolve --resolution 的文字应记录在 B-001 上，实际 ${brief(all2.get('B-001'))}`,
  );
});

test('§8 blocker add：五种 kind 都接受；不在列表里的 kind 被拒绝且不落盘；resolve 不存在的 ID 报错', (t) => {
  const ctx = setup(t);
  for (const kind of BLOCKER_KINDS) {
    okData(ctx.run(['blocker', 'add', '--title', `类型 ${kind}`, '--kind', kind]), `§8 blocker add --kind ${kind}`);
  }
  const all = listBlockers(ctx);
  assert.equal(all.size, 5, `§8：五种 kind 各加一个，应有 5 个阻塞项，实际 ${brief([...all.keys()])}`);
  assert.deepEqual(sorted([...all.values()].map((b) => b.kind)), sorted(BLOCKER_KINDS), '§8：五种 kind 都应原样记录');

  const eventsBefore = eventLines(ctx.p.root).length;
  const bad = ctx.run(['blocker', 'add', '--title', '非法类型', '--kind', 'not_a_kind']);
  assert.notEqual(bad.code, 0, `§8：--kind 只能是 owner_approval|external_credential|external_review|environment|other${describeRun(bad)}`);
  assert.equal(bad.json?.ok, false, `§1：失败时 --json 输出 {"ok":false,"error":{…}}${describeRun(bad)}`);
  assert.equal(listBlockers(ctx).size, 5, '§8：被拒绝的 blocker add 不应留下阻塞项');
  assert.equal(eventLines(ctx.p.root).length, eventsBefore, '§8 / §2.1：被拒绝的 blocker add 不应追加事件');

  const missing = ctx.run(['blocker', 'resolve', 'B-404', '--resolution', '不存在']);
  assert.notEqual(missing.code, 0, `§8：resolve 不存在的阻塞项应失败${describeRun(missing)}`);
  assert.equal(missing.json?.ok, false, `§1：失败时 --json 输出 {"ok":false,"error":{…}}${describeRun(missing)}`);
});

// ---------------------------------------------------------------------------
// §10 audit
// ---------------------------------------------------------------------------

/**
 * 执行 audit --json，返回 {res, codes, problems}。
 * 规格没写“校验未通过”时外层信封长什么样，所以 problems 不挑位置：凡是名为 problems 的数组里的对象都收。
 */
function audit(ctx) {
  const res = ctx.run(['audit'], { hold: true });
  assert.ok(isObject(res.json), `§1：audit --json 的 stdout 应只有一个 JSON 文档${describeRun(res)}`);
  const problems = [];
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (!isObject(v)) return;
    for (const [k, val] of Object.entries(v)) {
      if (k === 'problems' && Array.isArray(val)) {
        for (const p of val) if (isObject(p)) problems.push(p);
      }
      walk(val);
    }
  };
  walk(res.json);
  return { res, codes: problemCodes(res), problems };
}

/**
 * 断言 audit 退出码 5，并报告了错误码 code；problems 元素形如 {code,subject,detail}。
 * hints：每一项是一个字符串，或一组“任一即可”的候选字符串——该错误码的问题里（subject / detail）应提到它。
 */
function expectAuditProblem(ctx, code, hints, what) {
  const a = audit(ctx);
  assert.equal(a.res.code, 5, `§10：audit 发现问题时退出码应为 5（${what}）${describeRun(a.res)}`);
  const hits = a.problems.filter((p) => p.code === code);
  assert.ok(hits.length > 0, `§10：${what}，audit 应报告 ${code}；实际报告的错误码 ${brief(a.codes)}${describeRun(a.res)}`);
  for (const p of hits) {
    assert.ok(
      Object.hasOwn(p, 'subject') && Object.hasOwn(p, 'detail'),
      `§10：audit --json 的 problems 元素应为 {code,subject,detail}，实际 ${brief(p)}`,
    );
  }
  for (const hint of [].concat(hints ?? []).map((h) => [].concat(h))) {
    assert.ok(
      hits.some((p) => hint.some((s) => JSON.stringify(p).includes(s))),
      `§10：${code} 的问题应指明涉及的对象（${hint.join(' 或 ')}），实际 ${brief(hits)}`,
    );
  }
  return a;
}

/**
 * 一个“状态记录与真实情况一致”的项目：
 * - T-OK：in_progress → test run（留日志）→ testing → passed → 存检查点 → completed；
 * - T-RUN：Agent agent-run 登记并认领，进行中且有任务锁；
 * - T-READY（就绪）、T-PEND（依赖 T-READY，待定）；
 * - 需求 A1-01：关联 T-OK，代码 src/ok.mjs、测试 tests/ok.test.mjs 都存在，带 pass 证据，verified。
 */
function buildHealthy(ctx) {
  importReqs(ctx);
  addTask(ctx, 'T-OK', ['--module', 'A1']);
  const run = passTask(ctx, 'T-OK');
  const cp = saveCp(ctx, '交付 T-OK');
  setStatus(ctx, 'T-OK', 'completed');
  addTask(ctx, 'T-RUN');
  claim(ctx, 'T-RUN', 'agent-run');
  addTask(ctx, 'T-READY');
  addTask(ctx, 'T-PEND', ['--deps', 'T-READY']);
  ctx.p.write('src/ok.mjs', 'export const ok = 1;\n');
  ctx.p.write('tests/ok.test.mjs', '// A1-01 的测试\n');
  okData(
    ctx.run(['req', 'set', 'A1-01', '--task', 'T-OK', '--code', 'src/ok.mjs', '--test', 'tests/ok.test.mjs', '--evidence', run.id]),
    '准备阶段：req set A1-01 --task --code --test --evidence',
  );
  okData(ctx.run(['req', 'set', 'A1-01', '--status', 'verified']), '准备阶段：req set A1-01 --status verified');
  return { run, cp };
}

test('§10 audit：状态记录与真实情况一致时 --json 为 {ok:true, problems:[]}，退出码 0', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  const a = audit(ctx);
  const data = okData(a.res, '§10 audit（一致的状态）');
  assert.equal(data.ok, true, `§10：一致的状态下 audit 的 data.ok 应为 true，实际 ${brief(data)}`);
  assert.deepEqual(data.problems, [], `§10：一致的状态下 audit 不应报告问题，实际 ${brief(data.problems)}`);
});

test('§10 audit：evidence_log_missing——测试记录指向的日志文件被删', (t) => {
  const ctx = setup(t);
  const { run } = buildHealthy(ctx);
  const candidates = [path.join('.eng', String(run.log)), String(run.log)];
  const logRel = candidates.find((rel) => ctx.p.exists(rel));
  assert.ok(logRel, `§6：test run 应把输出尾部写入 evidence/（TestRun.log=${run.log}）`);
  ctx.p.rm(logRel);
  expectAuditProblem(ctx, 'evidence_log_missing', [run.id], `删掉 ${run.id} 的证据日志之后`);
});

test('§10 audit：completed_without_checkpoint——completed 任务关联的检查点文件被删', (t) => {
  const ctx = setup(t);
  const { cp } = buildHealthy(ctx);
  assert.equal(idOf(showTask(ctx, 'T-OK').checkpoint), cp, `§4.1 规则 3：T-OK 变 completed 时应自动关联检查点 ${cp}`);
  assert.ok(ctx.p.exists(`.eng/checkpoints/${cp}.json`), `§2：应有 .eng/checkpoints/${cp}.json`);
  ctx.p.rm(`.eng/checkpoints/${cp}.json`);
  expectAuditProblem(ctx, 'completed_without_checkpoint', ['T-OK'], `删掉 T-OK 关联的检查点文件 ${cp}.json 之后`);
});

test('§10 audit：in_progress_without_lock——进行中任务的锁文件被删', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  assert.ok(ctx.p.exists('.eng/locks/task-T-RUN.lock'), '§5：task claim 应创建 locks/task-T-RUN.lock');
  ctx.p.rm('.eng/locks/task-T-RUN.lock');
  expectAuditProblem(ctx, 'in_progress_without_lock', ['T-RUN'], '删掉进行中任务 T-RUN 的锁文件之后');
});

test('§10 audit：lock_without_task——手工造的锁文件指向不存在的任务、或不在进行中的任务', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  const lock = (task) =>
    `${JSON.stringify({
      task,
      agent: 'agent-ghost',
      session: 'sess-a',
      boot: 'boot-1',
      acquired_at: ctx.now,
      heartbeat_at: ctx.now,
      ttl_sec: 86400,
    })}\n`;
  ctx.p.write('.eng/locks/task-T-GHOST.lock', lock('T-GHOST'));
  ctx.p.write('.eng/locks/task-T-READY.lock', lock('T-READY'));
  expectAuditProblem(
    ctx,
    'lock_without_task',
    ['T-GHOST', 'T-READY'],
    '手工造了 task-T-GHOST.lock（任务不存在）与 task-T-READY.lock（任务就绪、不在进行中）之后',
  );
});

test('§10 audit：agent_active_task_mismatch——Agent 是 active，但它的任务不在进行中', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  okData(
    ctx.run(['agent', 'register', '--id', 'agent-idle', '--role', 'dev', '--task', 'T-READY']),
    '准备阶段：agent register --id agent-idle --task T-READY（只登记、不认领）',
  );
  expectAuditProblem(ctx, 'agent_active_task_mismatch', [['agent-idle', 'T-READY']], 'agent-idle 是 active 而它的任务 T-READY 只是就绪');
});

test('§10 audit：passed_without_evidence——任务被 --force 强行标成 passed，没有任何 pass 证据', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  addTask(ctx, 'T-FAKE');
  setStatus(ctx, 'T-FAKE', 'in_progress');
  setStatus(ctx, 'T-FAKE', 'testing');
  okData(
    ctx.run(['task', 'set', 'T-FAKE', '--status', 'passed', '--force', '--reason', '测试：绕过证据要求']),
    '准备阶段：§4.1 规则 4 用 --force --reason 强行流转到 passed（没有证据）',
  );
  expectAuditProblem(ctx, 'passed_without_evidence', ['T-FAKE'], 'T-FAKE 被强行标成 passed 而没有任何 pass 证据');
});

test('§10 audit：passed_without_evidence——唯一的 pass 证据早于最近一次进入 in_progress（不是有效证据）', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  addTask(ctx, 'T-OLD');
  passTask(ctx, 'T-OLD'); // 第一轮：有效证据，正常 passed
  setStatus(ctx, 'T-OLD', 'in_progress', ['--reason', '回归发现问题，重开']); // in_progress_since 晚于那条证据
  setStatus(ctx, 'T-OLD', 'testing');
  okData(
    ctx.run(['task', 'set', 'T-OLD', '--status', 'passed', '--force', '--reason', '测试：拿旧证据充数']),
    '准备阶段：§4.1 规则 4 用 --force --reason 强行流转到 passed（只有重开之前的旧证据）',
  );
  expectAuditProblem(
    ctx,
    'passed_without_evidence',
    ['T-OLD'],
    'T-OLD 的 pass 证据早于最近一次 in_progress_since（§4.1 规则 2 意义下不是有效证据）',
  );
});

test('§10 audit：req_code_missing / req_test_missing——需求引用的代码、测试路径被删', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);

  ctx.p.rm('src/ok.mjs');
  const a1 = expectAuditProblem(ctx, 'req_code_missing', [['A1-01', 'src/ok.mjs']], '删掉 A1-01 引用的代码 src/ok.mjs 之后');
  assert.ok(
    !a1.codes.includes('req_test_missing'),
    `§10：测试文件 tests/ok.test.mjs 还在，不应报告 req_test_missing，实际 ${brief(a1.codes)}`,
  );

  ctx.p.rm('tests/ok.test.mjs');
  const a2 = expectAuditProblem(ctx, 'req_test_missing', [['A1-01', 'tests/ok.test.mjs']], '再删掉 A1-01 引用的测试 tests/ok.test.mjs 之后');
  assert.ok(a2.codes.includes('req_code_missing'), `§10：代码文件仍然缺失，应继续报告 req_code_missing，实际 ${brief(a2.codes)}`);
});

/** 在快照的一个集合（tasks / requirements …）里按键或按 id 找记录。 */
function recordIn(collection, id) {
  if (!isObject(collection)) return null;
  if (isObject(collection[id])) return collection[id];
  return Object.values(collection).find((r) => isObject(r) && r.id === id) ?? null;
}

/**
 * 模拟“记录被手工改坏 / 旧版本遗留”的不一致：直接改 .eng/state.json 里的记录，seq 与 head 保持不变。
 * §3：只有快照缺失、解析失败、seq 比日志大、head 对不上时才从事件重建；否则读状态就用快照。
 * 只在正常命令造不出这种记录时使用（实现对某些输入的校验比规格写的更严，规格对此未作规定）。
 */
function tamperState(ctx, t, why, mutate) {
  t.diagnostic(`正常命令造不出该记录（${why}），改用直接修改 state.json 的方式模拟`);
  const state = ctx.p.readJson('.eng/state.json');
  const { seq, head } = state;
  mutate(state);
  assert.equal(state.seq, seq, '测试自身错误：不许改快照的 seq');
  assert.equal(state.head, head, '测试自身错误：不许改快照的 head');
  ctx.p.write('.eng/state.json', `${JSON.stringify(state, null, 2)}\n`);
}

function mustFind(collection, id, where) {
  const rec = recordIn(collection, id);
  assert.ok(rec, `§2.2：快照的 ${where} 里应能找到 ${id}（按键或按 id），实际键 ${brief(Object.keys(collection ?? {}))}`);
  return rec;
}

test('§10 audit：req_verified_without_evidence——accepted 的需求没有任何 pass 证据', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  // §7 只对“设为 verified”规定了证据要求，accepted 没写；实现若也拒绝，就改快照模拟这条记录。
  const res = ctx.run(['req', 'set', 'B2-01', '--status', 'accepted']);
  if (res.code !== 0) {
    tamperState(ctx, t, 'req set --status accepted 被要求证据', (s) => {
      mustFind(s.requirements, 'B2-01', 'requirements').status = 'accepted';
    });
  }
  expectAuditProblem(ctx, 'req_verified_without_evidence', ['B2-01'], 'B2-01 是 accepted 却没有 pass 证据');
});

test('§10 audit：req_verified_without_evidence——verified 的需求的证据记录被抹掉', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  // 正常命令只能给需求追加证据、不能删；只能模拟记录被改坏。
  tamperState(ctx, t, 'Req.evidence 只能追加', (s) => {
    mustFind(s.requirements, 'A1-01', 'requirements').evidence = [];
  });
  expectAuditProblem(ctx, 'req_verified_without_evidence', ['A1-01'], 'A1-01 是 verified 却没有任何证据');
});

test('§10 audit：dep_unknown——任务的依赖指向不存在的任务', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  // §4.2 只对 task dep add 规定了 dep_unknown；task add --deps 是否校验规格没写。实现若拒绝，就改快照模拟。
  const res = ctx.run(['task', 'add', '--id', 'T-DANGLING', '--title', '依赖一个不存在的任务', '--deps', 'T-NOWHERE']);
  let owner = 'T-DANGLING';
  if (res.code !== 0) {
    tamperState(ctx, t, 'task add --deps 拒绝不存在的依赖', (s) => {
      mustFind(s.tasks, 'T-PEND', 'tasks').deps = ['T-NOWHERE'];
    });
    owner = 'T-PEND';
  }
  expectAuditProblem(ctx, 'dep_unknown', [[owner, 'T-NOWHERE']], `${owner} 依赖不存在的 T-NOWHERE`);
});

test('§10 audit：dep_cycle——两个任务互相依赖', (t) => {
  const ctx = setup(t);
  buildHealthy(ctx);
  // 先试正常命令（task add 的前向依赖）；实现若在 task add 时就校验，就改快照让 T-READY 与 T-PEND 互相依赖。
  const a = ctx.run(['task', 'add', '--id', 'T-CYC-A', '--title', '环 A', '--deps', 'T-CYC-B']);
  const b = a.code === 0 ? ctx.run(['task', 'add', '--id', 'T-CYC-B', '--title', '环 B', '--deps', 'T-CYC-A']) : null;
  let pair = ['T-CYC-A', 'T-CYC-B'];
  if (a.code !== 0 || b?.code !== 0) {
    tamperState(ctx, t, 'task add --deps 拒绝不存在的依赖或成环', (s) => {
      mustFind(s.tasks, 'T-READY', 'tasks').deps = ['T-PEND']; // T-PEND 本来就依赖 T-READY
    });
    pair = ['T-READY', 'T-PEND'];
  }
  expectAuditProblem(ctx, 'dep_cycle', [pair], `${pair.join(' 与 ')} 互相依赖`);
});

test('自检：本文件的 audit 用例覆盖了 §10 的全部 11 个错误码', () => {
  const covered = [
    'passed_without_evidence',
    'evidence_log_missing',
    'completed_without_checkpoint',
    'in_progress_without_lock',
    'lock_without_task',
    'agent_active_task_mismatch',
    'req_code_missing',
    'req_test_missing',
    'req_verified_without_evidence',
    'dep_unknown',
    'dep_cycle',
  ];
  assert.deepEqual(sorted(covered), sorted(AUDIT_CODES), '测试自身错误：§10 audit 的错误码没有全部覆盖');
});
