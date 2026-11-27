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
import { execFileSync } from 'node:child_process';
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

/**
 * 用 test record 记一条 pass，返回这条记录的 TR 编号（找不到时为 null）。
 * 规格没写 test record --json 的形状；输出里可能还带着任务以前的证据，编号是顺序递增的，所以取最大的那个。
 */
function recordPass(ctx, task, suite = 'unit') {
  const res = ctx.run(['test', 'record', '--task', task, '--suite', suite, '--result', 'pass']);
  const data = okData(res, `准备阶段：test record --task ${task} --result pass`);
  return sorted(findStrings(data, TR_ID)).at(-1) ?? null;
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
    okData(ctx.run(['req', 'set', fp, '--task', 'T-IP', '--test', file, '--evidence', run.id]), `准备阶段：req set ${fp} --task --test --evidence`);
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

// ---------------------------------------------------------------------------
// §12.1 render
// ---------------------------------------------------------------------------

function render(ctx, env) {
  return okData(ctx.run(['render'], { env }), '§12.1 render');
}

/** 五个生成文件的当前内容（不存在为 null）。 */
function readRendered(ctx) {
  return Object.fromEntries(RENDERED.map((rel) => [rel, ctx.p.exists(rel) ? ctx.p.read(rel) : null]));
}

/** 自动区：恰好一对标记、开始在前；返回 {before, auto, after}（before / after 是两个标记之外的全部内容）。 */
function splitZone(text, file) {
  const starts = text.split(START).length - 1;
  const ends = text.split(END).length - 1;
  assert.equal(starts, 1, `§12.1：${file} 应恰好有一个 ${START}，实际 ${starts} 个`);
  assert.equal(ends, 1, `§12.1：${file} 应恰好有一个 ${END}，实际 ${ends} 个`);
  const i = text.indexOf(START);
  const j = text.indexOf(END);
  assert.ok(i < j, `§12.1：${file} 的 ${START} 应在 ${END} 之前`);
  return { before: text.slice(0, i), auto: text.slice(i + START.length, j), after: text.slice(j + END.length) };
}

/** Markdown 表格的单元格（去掉首尾的 |、空白、包裹用的 ` 与 *）。 */
const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim().replace(/^[`*]+|[`*]+$/g, ''));

/**
 * 把文本切成表格块（连续的以 | 开头的行），返回 [{block, line, cells}]：每个表格行属于第几个块。
 */
function tableLayout(text) {
  const rows = [];
  let block = -1;
  let inTable = false;
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (line.startsWith('|')) {
      if (!inTable) block += 1;
      inTable = true;
      rows.push({ block, line, cells: cellsOf(line) });
    } else {
      inTable = false;
    }
  }
  return rows;
}

/** 第一列是 id 的表格行（规格把 ID / 功能点列为第一列）；必须恰好一行。 */
function rowFor(text, id, file) {
  const hits = tableLayout(text).filter((r) => r.cells[0] === id);
  assert.equal(hits.length, 1, `§12.1：${file} 里应恰好有一行表格的第一列是 ${id}，实际 ${hits.length} 行`);
  return hits[0];
}

/**
 * 一个内容丰富的项目（render 用）：
 * 任务 T-DONE（completed，有证据与检查点）、T-WIP（agent-wip 认领，带分支与 worktree）、T-INT（interrupted）、
 * T-BLK（blocked）、T-NEXT / T-NEXT2（ready）、T-DEP（依赖 T-NEXT，pending）；需求 A1-01（verified）、B2-01（关联 T-WIP）；
 * 阻塞项 B-001（未解决，标题里有 $& 与 $1）、B-002（已解决）；两个检查点。
 */
function buildRich(ctx) {
  okData(ctx.run(['project', 'set', '--phase', '第二阶段-联调']), '准备阶段：project set --phase');
  importReqs(ctx);
  addTask(ctx, 'T-DONE', ['--module', 'A1', '--priority', 'P1', '--kind', 'feature']);
  const run = passTask(ctx, 'T-DONE');
  const cp1 = saveCp(ctx, '交付 T-DONE');
  setStatus(ctx, 'T-DONE', 'completed');

  addTask(ctx, 'T-WIP', ['--module', 'B2', '--priority', 'P0']);
  const wt = ctx.p.scratch('wt-wip');
  fs.mkdirSync(wt, { recursive: true });
  claim(ctx, 'T-WIP', 'agent-wip', ['--branch', 'feat/wip-branch', '--worktree', wt]);

  addTask(ctx, 'T-INT');
  setStatus(ctx, 'T-INT', 'in_progress');
  setStatus(ctx, 'T-INT', 'interrupted');
  addTask(ctx, 'T-BLK');
  okData(ctx.run(['task', 'block', 'T-BLK', '--reason', '等审批']), '准备阶段：task block T-BLK');
  addTask(ctx, 'T-NEXT', ['--priority', 'P1']);
  addTask(ctx, 'T-NEXT2', ['--priority', 'P3']);
  addTask(ctx, 'T-DEP', ['--deps', 'T-NEXT']);

  ctx.p.write('src/a1.mjs', 'export const a1 = 1;\n');
  ctx.p.write('tests/a1.test.mjs', '// A1-01 的测试\n');
  okData(
    ctx.run(['req', 'set', 'A1-01', '--task', 'T-DONE', '--code', 'src/a1.mjs', '--test', 'tests/a1.test.mjs', '--evidence', run.id]),
    '准备阶段：req set A1-01 --task --code --test --evidence',
  );
  okData(ctx.run(['req', 'set', 'A1-01', '--status', 'verified']), '准备阶段：req set A1-01 --status verified');
  okData(ctx.run(['req', 'set', 'B2-01', '--task', 'T-WIP']), '准备阶段：req set B2-01 --task T-WIP');

  okData(ctx.run(['blocker', 'add', '--title', '审批 $& 与 $1 的费用', '--kind', 'owner_approval']), '准备阶段：blocker add（B-001）');
  okData(ctx.run(['blocker', 'add', '--title', '已经解决的凭据问题', '--kind', 'external_credential']), '准备阶段：blocker add（B-002）');
  okData(ctx.run(['blocker', 'resolve', 'B-002', '--resolution', '凭据已到位']), '准备阶段：blocker resolve B-002');
  const cp2 = saveCp(ctx, '联调中途');
  return { run, cp1, cp2, wt };
}

test('§12.1 render：生成 TASKS.md / PROGRESS.md / HANDOVER.md / BLOCKERS.md / docs/TRACEABILITY.md，内容符合各自的规定', (t) => {
  const ctx = setup(t);
  const { run, cp1, cp2, wt } = buildRich(ctx);
  for (const rel of RENDERED) assert.ok(!ctx.p.exists(rel), `测试自身错误：render 之前不应已有 ${rel}`);
  render(ctx);
  const files = readRendered(ctx);
  for (const rel of RENDERED) assert.ok(files[rel] !== null, `§12.1：render 应生成 ${rel}`);

  // TASKS.md：按状态分节，每节一个表格；每个任务一行（第一列 ID）
  const tasks = files['TASKS.md'];
  const status = {
    'T-DONE': 'completed',
    'T-WIP': 'in_progress',
    'T-INT': 'interrupted',
    'T-BLK': 'blocked',
    'T-NEXT': 'ready',
    'T-NEXT2': 'ready',
    'T-DEP': 'pending',
  };
  const rows = Object.fromEntries(Object.keys(status).map((id) => [id, rowFor(tasks, id, 'TASKS.md')]));
  for (const id of Object.keys(status)) {
    assert.ok(rows[id].line.includes(`任务 ${id}`), `§12.1：TASKS.md 里 ${id} 那一行应有标题“任务 ${id}”，实际 ${rows[id].line}`);
  }
  assert.equal(rows['T-NEXT'].block, rows['T-NEXT2'].block, '§12.1：TASKS.md 按状态分节——同为 ready 的 T-NEXT 与 T-NEXT2 应在同一个表格里');
  const distinct = ['T-DONE', 'T-WIP', 'T-INT', 'T-BLK', 'T-NEXT', 'T-DEP'];
  assert.equal(
    new Set(distinct.map((id) => rows[id].block)).size,
    distinct.length,
    `§12.1：TASKS.md 按状态分节——六种不同状态的任务应分在六个不同的表格里，实际 ${brief(distinct.map((id) => [id, rows[id].block]))}`,
  );
  const done = rows['T-DONE'].line;
  assert.ok(hasWord(done, run.id), `§12.1：TASKS.md 的“证据”列——T-DONE 那一行应有 ${run.id}，实际 ${done}`);
  assert.ok(hasWord(done, cp1), `§12.1：TASKS.md 的“检查点”列——T-DONE 那一行应有 ${cp1}，实际 ${done}`);
  assert.ok(hasWord(done, 'A1'), `§12.1：TASKS.md 的“模块”列——T-DONE 那一行应有 A1，实际 ${done}`);
  assert.ok(hasWord(done, 'P1'), `§12.1：TASKS.md 的“优先级”列——T-DONE 那一行应有 P1，实际 ${done}`);
  assert.ok(hasWord(rows['T-WIP'].line, 'agent-wip'), `§12.1：TASKS.md 的“认领者”列——T-WIP 那一行应有 agent-wip，实际 ${rows['T-WIP'].line}`);
  assert.ok(hasWord(rows['T-DEP'].line, 'T-NEXT'), `§12.1：TASKS.md 的“依赖”列——T-DEP 那一行应有 T-NEXT，实际 ${rows['T-DEP'].line}`);

  // 三个自动区文件：文件原本不存在，用模板创建，恰好一对标记
  const progress = splitZone(files['PROGRESS.md'], 'PROGRESS.md').auto;
  for (const id of [cp1, cp2]) assert.ok(hasWord(progress, id), `§12.1：PROGRESS.md 自动区的“最近 10 个检查点”应有 ${id}`);
  assert.ok(hasWord(progress, run.id), `§12.1：PROGRESS.md 自动区的“最近 10 条测试记录”应有 ${run.id}`);

  const handover = splitZone(files['HANDOVER.md'], 'HANDOVER.md').auto;
  const mustHave = [
    ['第二阶段-联调', '当前阶段'],
    ['T-WIP', '进行中的任务'],
    ['T-INT', '中断的任务'],
    ['agent-wip', '进行中任务的 Agent'],
    ['feat/wip-branch', '进行中任务的分支'],
    [wt, '进行中任务的 worktree'],
    ['B-001', '未解决阻塞'],
    [cp2, '最近检查点'],
    ['T-NEXT', '推荐的下一批任务'],
    ['recover', '恢复指令'],
  ];
  for (const [value, what] of mustHave) {
    assert.ok(handover.includes(value), `§12.1：HANDOVER.md 自动区应有“${what}”：${value}\n自动区：${handover.slice(0, 1500)}`);
  }

  const blockers = splitZone(files['BLOCKERS.md'], 'BLOCKERS.md').auto;
  for (const id of ['B-001', 'B-002']) rowFor(blockers, id, 'BLOCKERS.md 自动区');
  assert.ok(blockers.includes('审批 $& 与 $1 的费用'), `§12.1：BLOCKERS.md 自动区应原样写出阻塞项标题“审批 $& 与 $1 的费用”\n自动区：${blockers.slice(0, 1500)}`);
  assert.ok(blockers.includes('已经解决的凭据问题'), '§12.1：BLOCKERS.md 自动区应列出已解决的阻塞项');

  // docs/TRACEABILITY.md：按模块列表，每个功能点一行（第一列功能点）
  const trace = files['docs/TRACEABILITY.md'];
  const fp = Object.fromEntries(['A1-01', 'A1-02', 'B2-01', 'B2-02'].map((id) => [id, rowFor(trace, id, 'docs/TRACEABILITY.md')]));
  const a101 = fp['A1-01'].line;
  for (const [value, col] of [
    ['注册方式', '标题'],
    ['R1', '期'],
    ['T-DONE', '任务'],
    ['src/a1.mjs', '代码'],
    ['tests/a1.test.mjs', '测试'],
    [run.id, '证据'],
  ]) {
    assert.ok(a101.includes(value), `§12.1：docs/TRACEABILITY.md 的“${col}”列——A1-01 那一行应有 ${value}，实际 ${a101}`);
  }
  assert.ok(fp['B2-01'].line.includes('T-WIP'), `§12.1：docs/TRACEABILITY.md 的“任务”列——B2-01 那一行应有 T-WIP，实际 ${fp['B2-01'].line}`);
  assert.equal(fp['A1-01'].block, fp['A1-02'].block, '§12.1：docs/TRACEABILITY.md 按模块列表——A1 的两个功能点应在同一个表格里');
  assert.equal(fp['B2-01'].block, fp['B2-02'].block, '§12.1：docs/TRACEABILITY.md 按模块列表——B2 的两个功能点应在同一个表格里');
  assert.notEqual(fp['A1-01'].block, fp['B2-01'].block, '§12.1：docs/TRACEABILITY.md 按模块列表——A1 与 B2 应分在不同的表格里');
});

test('§12.1 render：状态不变时重复运行逐字节无差异（换时间、换会话与操作者也一样），文件里不写当前时间', (t) => {
  const ctx = setup(t);
  buildRich(ctx);
  const t1 = '2026-01-01T05:00:00.000Z'; // 仍在认领的 ttl 之内
  const t2 = '2026-01-01T09:30:00.000Z';
  const t3 = '2031-05-05T05:05:05.000Z'; // 远在 ttl 之后
  render(ctx, { ENG_NOW: t1 });
  const first = readRendered(ctx);
  for (const rel of RENDERED) assert.ok(first[rel] !== null, `§12.1：render 应生成 ${rel}`);

  render(ctx, { ENG_NOW: t2, ENG_SESSION: 'sess-other', ENG_ACTOR: 'someone-else' });
  const second = readRendered(ctx);
  for (const rel of RENDERED) {
    assert.equal(second[rel], first[rel], `§12.1：状态不变时重复 render，${rel} 应逐字节相同（换了 ENG_NOW / ENG_SESSION / ENG_ACTOR）`);
  }

  render(ctx, { ENG_NOW: t3, ENG_SESSION: 'sess-third', ENG_ACTOR: 'third' });
  const third = readRendered(ctx);
  for (const rel of RENDERED) {
    assert.equal(third[rel], first[rel], `§12.1：状态不变时 render 不得依赖当前时间，${rel} 在多年之后再生成也应逐字节相同`);
  }
  // 状态里的时间都在 2026-01-01T00:xx；render 时的 05:00、09:30、2031 年都不该出现在文件里。
  for (const rel of RENDERED) {
    for (const stamp of [t1, t2]) {
      assert.ok(!first[rel].includes(stamp.slice(0, 16)), `§12.1：${rel} 不应写入 render 时的当前时间 ${stamp}`);
    }
    assert.ok(!third[rel].includes('2031-05-05'), `§12.1：${rel} 不应写入 render 时的当前时间 ${t3}`);
  }
});

test('§12.1 render：状态变化后再 render，生成的内容随之更新', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T-A');
  render(ctx);
  const first = readRendered(ctx);
  assert.ok(!hasWord(first['TASKS.md'], 'T-LATE'), '测试自身错误：T-LATE 还没加');
  addTask(ctx, 'T-LATE');
  okData(ctx.run(['blocker', 'add', '--title', '新出现的阻塞', '--kind', 'environment']), '准备阶段：blocker add');
  render(ctx);
  const second = readRendered(ctx);
  rowFor(second['TASKS.md'], 'T-LATE', 'TASKS.md');
  rowFor(splitZone(second['BLOCKERS.md'], 'BLOCKERS.md').auto, 'B-001', 'BLOCKERS.md 自动区');
  assert.notEqual(second['TASKS.md'], first['TASKS.md'], '§12.1：加了任务之后 TASKS.md 应变化');
});

test('§12.1 render：PROGRESS / HANDOVER / BLOCKERS 只替换两个标记之间的内容，标记之外的人工内容逐字节保留', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T-A');
  okData(ctx.run(['blocker', 'add', '--title', '审批 $& 与 $1 的费用', '--kind', 'owner_approval']), '准备阶段：blocker add（B-001）');
  const before = {};
  const after = {};
  for (const rel of ZONED) {
    before[rel] = `# ${rel} 的人工标题\n\n人工前言：$& $1 $$ $\` 这些字符都要原样保留。\n\n`;
    after[rel] = `\n\n## 人工附录\n\n- 这一段在结束标记之后，同样要原样保留。\n`;
    ctx.p.write(rel, `${before[rel]}${START}\n旧的自动内容 OLD-AUTO-MARK\n${END}${after[rel]}`);
  }

  render(ctx);
  for (const rel of ZONED) {
    const text = ctx.p.read(rel);
    const z = splitZone(text, rel);
    assert.equal(z.before, before[rel], `§12.1：${rel} 开始标记之前的人工内容应原样保留`);
    assert.equal(z.after, after[rel], `§12.1：${rel} 结束标记之后的人工内容应原样保留`);
    assert.ok(!text.includes('OLD-AUTO-MARK'), `§12.1：${rel} 两个标记之间的旧内容应被替换掉`);
  }
  const auto1 = splitZone(ctx.p.read('BLOCKERS.md'), 'BLOCKERS.md').auto;
  rowFor(auto1, 'B-001', 'BLOCKERS.md 自动区');
  assert.ok(auto1.includes('审批 $& 与 $1 的费用'), `§12.1：自动区里的阻塞项标题应原样写出（含 $& 与 $1）\n自动区：${auto1.slice(0, 1500)}`);

  const snap = readRendered(ctx);
  render(ctx);
  assert.deepEqual(readRendered(ctx), snap, '§12.1：状态不变时再 render，三个文件（含人工内容）应逐字节相同');

  okData(ctx.run(['blocker', 'add', '--title', '第二个阻塞', '--kind', 'other']), '准备阶段：blocker add（B-002）');
  render(ctx);
  for (const rel of ZONED) {
    const z = splitZone(ctx.p.read(rel), rel);
    assert.equal(z.before, before[rel], `§12.1：状态变化后再 render，${rel} 开始标记之前的人工内容仍原样保留`);
    assert.equal(z.after, after[rel], `§12.1：状态变化后再 render，${rel} 结束标记之后的人工内容仍原样保留`);
  }
  rowFor(splitZone(ctx.p.read('BLOCKERS.md'), 'BLOCKERS.md').auto, 'B-002', 'BLOCKERS.md 自动区（状态变化后）');
});

test('§12.1 render：标记缺失时在文件末尾追加自动区，原有内容原样保留；再跑一次不会重复追加', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T-A');
  okData(ctx.run(['blocker', 'add', '--title', '一个阻塞', '--kind', 'other']), '准备阶段：blocker add');
  const original = {};
  for (const rel of ZONED) {
    original[rel] = `# ${rel}（人工维护，没有自动区标记）\n\n人工内容第一段。\n\n人工内容第二段：$& 也要保留。\n`;
    ctx.p.write(rel, original[rel]);
  }
  render(ctx);
  for (const rel of ZONED) {
    const text = ctx.p.read(rel);
    assert.ok(text.startsWith(original[rel]), `§12.1：${rel} 标记缺失时，原有内容应原样保留在前面（自动区追加在末尾）\n实际：${text.slice(0, 600)}`);
    const z = splitZone(text, rel);
    assert.equal(z.after.trim(), '', `§12.1：${rel} 的自动区应追加在文件末尾，结束标记之后不应再有别的内容`);
  }
  rowFor(splitZone(ctx.p.read('BLOCKERS.md'), 'BLOCKERS.md').auto, 'B-001', 'BLOCKERS.md 追加的自动区');

  const snap = readRendered(ctx);
  render(ctx);
  assert.deepEqual(readRendered(ctx), snap, '§12.1：追加过自动区之后再 render，不应再追加第二个自动区（文件逐字节相同）');
});

test('§12.1 render：TASKS.md 与 docs/TRACEABILITY.md 整个由工具生成，人工改动会被覆盖', (t) => {
  const ctx = setup(t);
  importReqs(ctx);
  addTask(ctx, 'T-A');
  render(ctx);
  const first = readRendered(ctx);
  for (const rel of WHOLE) {
    assert.ok(first[rel] !== null, `§12.1：render 应生成 ${rel}`);
    ctx.p.write(rel, `人工加在开头的一行 HUMAN-EDIT\n${first[rel]}\n人工加在末尾的一行 HUMAN-EDIT\n`);
  }
  render(ctx);
  for (const rel of WHOLE) {
    assert.equal(ctx.p.read(rel), first[rel], `§12.1：${rel} 整个文件由工具生成，再 render 应覆盖人工改动、回到生成的内容`);
  }
});

test('§12.1 render：PROGRESS.md 自动区只列最近 10 个检查点、最近 10 条测试记录', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T-A');
  setStatus(ctx, 'T-A', 'in_progress');
  const trs = [];
  for (let i = 1; i <= 11; i += 1) trs.push(recordPass(ctx, 'T-A') ?? `TR-${String(i).padStart(6, '0')}`);
  assert.equal(new Set(trs).size, 11, `测试自身错误：应有 11 条不同的测试记录，实际 ${brief(trs)}`);
  const cps = [];
  for (let i = 1; i <= 11; i += 1) cps.push(saveCp(ctx, `第 ${i} 个检查点`));
  render(ctx);
  const auto = splitZone(ctx.p.read('PROGRESS.md'), 'PROGRESS.md').auto;
  for (const id of cps.slice(1)) assert.ok(hasWord(auto, id), `§12.1：PROGRESS.md 自动区应列出最近 10 个检查点之一 ${id}`);
  assert.ok(!hasWord(auto, cps[0]), `§12.1：PROGRESS.md 自动区只列最近 10 个检查点，最早的 ${cps[0]} 不应出现`);
  for (const id of trs.slice(1)) assert.ok(hasWord(auto, id), `§12.1：PROGRESS.md 自动区应列出最近 10 条测试记录之一 ${id}`);
  assert.ok(!hasWord(auto, trs[0]), `§12.1：PROGRESS.md 自动区只列最近 10 条测试记录，最早的 ${trs[0]} 不应出现`);
});

// ---------------------------------------------------------------------------
// §12 session start / session end
// ---------------------------------------------------------------------------

/**
 * 执行 session start（不带 --json，它是给 Hook 用的文本输出），断言：退出码 0、stdout 有内容、
 * 临时目录下（项目、.eng、.git、scratch）任何文件都没有被新建、删除或改动。
 * ignore：比较快照时忽略的行前缀（只用于 Git 自己会顺手刷新的 .git/index）。
 */
function expectSessionStartReadOnly(ctx, what, { root = ctx.p.root, timeout = 30_000, ignore = [] } = {}) {
  const keep = (list) => list.filter((line) => !ignore.some((prefix) => line.startsWith(prefix)));
  const before = keep(snapshotTree(ctx.p.base));
  const res = runEng(root, ['session', 'start'], { env: { ENG_NOW: ctx.now }, timeout });
  assert.equal(res.signal, null, `§12：session start 应很快返回（规格：1 秒内），不应等锁或挂住（${what}）${describeRun(res)}`);
  assert.equal(res.code, 0, `§12：session start 永远退出码 0（${what}）${describeRun(res)}`);
  assert.ok(res.stdout.trim().length > 0, `§12：session start 应打印一段简短的状态与“先走恢复流程”的提示（${what}）${describeRun(res)}`);
  const after = keep(snapshotTree(ctx.p.base));
  assert.deepEqual(after, before, `§12：session start 只读，不得新建、删除或改动任何文件（${what}）：\n${treeDiff(before, after)}`);
  return res;
}

/** 至少 3 行事件的项目（中段损坏的用例需要“中段”）。 */
function withEvents(ctx) {
  addTask(ctx, 'T-1');
  addTask(ctx, 'T-2');
  addTask(ctx, 'T-3');
  const n = eventLines(ctx.p.root).length;
  assert.ok(n >= 3, `测试自身错误：应至少有 3 行事件，实际 ${n}`);
}

/** 改坏事件日志的第 2 行（仍是合法 JSON，但 ts 变了，哈希对不上）：中段哈希链断裂（§3）。 */
function breakChain(p) {
  const file = p.abs('.eng/events.jsonl');
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const e = JSON.parse(lines[1]);
  e.ts = '1999-01-01T00:00:00.000Z';
  lines[1] = JSON.stringify(e);
  fs.writeFileSync(file, lines.join('\n'));
}

test('§12 session start：正常的 Git 项目里退出码 0，打印中文状态与提示，不改动任何文件', (t) => {
  const ctx = setup(t, { git: true });
  withEvents(ctx);
  setStatus(ctx, 'T-1', 'in_progress');
  ctx.p.write('uncommitted.txt', '未提交的改动\n');
  const res = expectSessionStartReadOnly(ctx, '正常项目', { ignore: ['f proj/.git/index '] });
  assert.match(res.stdout, /[一-鿿]/, `§12：session start 打印的是一段中文状态${describeRun(res)}`);
  assert.deepEqual(
    ctx.p.git(['for-each-ref', '--format=%(refname)', 'refs/eng/', 'refs/tags/']).stdout.trim(),
    '',
    '§12：session start 只读，不应创建任何 refs/eng/* 或标签',
  );
});

const BROKEN_STATES = [
  ['.eng 不存在（未初始化）', (p) => p.rm('.eng')],
  ['events.jsonl 中段被改坏（哈希链断裂）', (p) => breakChain(p)],
  ['events.jsonl 末尾有半行', (p) => fs.appendFileSync(p.abs('.eng/events.jsonl'), '{"seq":999,"ts":"2026-01-0')],
  ['events.jsonl 被删除', (p) => p.rm('.eng/events.jsonl')],
  ['state.json 不是合法 JSON', (p) => p.write('.eng/state.json', '{"schema":1, 这里坏了')],
  ['state.json 被删除', (p) => p.rm('.eng/state.json')],
  ['project.json 不是合法 JSON', (p) => p.write('.eng/project.json', '{坏掉的 project.json')],
  ['.eng 是一个普通文件而不是目录', (p) => {
    p.rm('.eng');
    p.write('.eng', '这不是目录\n');
  }],
  ['locks/state.lock 正被别的会话占着（锁是新鲜的）', (p, now) => {
    p.write('.eng/locks/state.lock', `${JSON.stringify({ pid: 999999, session: 'sess-other', actor: 'other', at: now })}\n`);
  }],
];

for (const [what, breakIt] of BROKEN_STATES) {
  test(`§12 session start：${what}时仍退出码 0、打印提示、不改动任何文件`, (t) => {
    const ctx = setup(t);
    withEvents(ctx);
    breakIt(ctx.p, ctx.now);
    // 全局写锁最多等 10 秒（§3）；session start 只读、1 秒内返回，8 秒的保险足够区分。
    expectSessionStartReadOnly(ctx, what, { timeout: 8_000 });
  });
}

test('§12 session start：.eng 中段损坏时别的命令退出码 3，session start 仍退出码 0', (t) => {
  const ctx = setup(t);
  withEvents(ctx);
  breakChain(ctx.p);
  const status = ctx.run(['status'], { hold: true });
  assert.equal(status.code, 3, `§3：日志中段哈希链断裂时其它命令拒绝执行，退出码 3（确认状态真的坏了）${describeRun(status)}`);
  expectSessionStartReadOnly(ctx, '中段损坏，其它命令都拒绝执行');
});

test('§12 session start：--root 指向不存在的目录时退出码 0，且不创建该目录', (t) => {
  const ctx = setup(t);
  const missing = ctx.p.scratch('no-such-root');
  expectSessionStartReadOnly(ctx, '--root 指向不存在的目录', { root: missing });
  assert.ok(!fs.existsSync(missing), '§12：session start 只读，不应创建 --root 指向的目录');
});

/** .eng/checkpoints/ 下的清单文件名（按编号排序）。 */
function checkpointFiles(ctx) {
  const dir = ctx.p.abs('.eng/checkpoints');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^CP-\d{6}\.json$/.test(f)).sort() : [];
}

test('§12 session end：做一次不提交的检查点（trigger=session_end），退出码 0；HEAD、分支、标签都不动', (t) => {
  const ctx = setup(t, { git: true });
  withEvents(ctx);
  setStatus(ctx, 'T-1', 'in_progress');
  ctx.p.write('work.txt', '会话结束时还没提交的工作\n');
  const head = ctx.p.git(['rev-parse', 'HEAD']).stdout.trim();
  const branch = ctx.p.git(['symbolic-ref', '--short', 'HEAD']).stdout.trim();
  assert.deepEqual(checkpointFiles(ctx), [], '测试自身错误：session end 之前不应已有检查点');

  const res = ctx.runText(['session', 'end']);
  assert.equal(res.code, 0, `§12：session end 永远退出码 0${describeRun(res)}`);
  const files = checkpointFiles(ctx);
  assert.equal(files.length, 1, `§12：session end 应做一次检查点（.eng/checkpoints/ 下多一个清单），实际 ${brief(files)}`);
  const cp = ctx.p.readJson(`.eng/checkpoints/${files[0]}`);
  assert.equal(cp.trigger, 'session_end', `§12：session end 的检查点 trigger 应为 session_end，实际 ${brief(cp.trigger)}`);
  assert.notEqual(cp.git?.commit_requested, true, '§12：session end 做的是不提交的检查点（commit_requested 不为 true）');

  assert.equal(ctx.p.git(['rev-parse', 'HEAD']).stdout.trim(), head, '§12：session end 不提交，HEAD 不变');
  assert.equal(ctx.p.git(['symbolic-ref', '--short', 'HEAD']).stdout.trim(), branch, '§12：session end 不切换分支');
  assert.equal(ctx.p.git(['tag', '-l']).stdout.trim(), '', '§12：session end 不打 cp/ 标签');
  assert.equal(ctx.p.read('work.txt'), '会话结束时还没提交的工作\n', '§12：session end 不改动工作区文件');

  const s = statusData(ctx);
  assert.equal(s.checkpoint_latest?.id, cp.id, `§12：session end 的检查点应成为最近检查点，实际 ${brief(s.checkpoint_latest)}`);
});

test('§12 session end：未初始化、日志中段损坏、根目录不存在时也退出码 0', (t) => {
  const fresh = setup(t, { git: false, init: false });
  const r1 = fresh.runText(['session', 'end']);
  assert.equal(r1.code, 0, `§12：session end 永远退出码 0（未初始化）${describeRun(r1)}`);

  const broken = setup(t);
  withEvents(broken);
  breakChain(broken.p);
  const r2 = broken.runText(['session', 'end']);
  assert.equal(r2.code, 0, `§12：session end 永远退出码 0（日志中段损坏）${describeRun(r2)}`);

  const missing = broken.p.scratch('no-such-root');
  const r3 = runEng(missing, ['session', 'end'], { env: { ENG_NOW: at(500) } });
  assert.equal(r3.code, 0, `§12：session end 永远退出码 0（--root 指向不存在的目录）${describeRun(r3)}`);
});

// ---------------------------------------------------------------------------
// §12 env snapshot / env check
// ---------------------------------------------------------------------------

/** env check --json → {diffs:[{tool,was,now}], missing:[…]}（§12）。读命令不拨时钟。 */
function envCheck(ctx, env) {
  const res = ctx.run(['env', 'check'], { hold: true, env });
  const data = okData(res, '§12 env check');
  assert.ok(
    Array.isArray(data.diffs) && Array.isArray(data.missing),
    `§12：env check --json 应为 {diffs:[{tool,was,now}], missing:[…]}${describeRun(res)}`,
  );
  return data;
}

test('§12 env snapshot：第一次执行把环境记进状态（写事件）；内容没变时再执行不写事件，env check 无差异', (t) => {
  const ctx = setup(t);
  const n0 = eventLines(ctx.p.root).length;
  okData(ctx.run(['env', 'snapshot']), '§12 env snapshot（第一次）');
  const n1 = eventLines(ctx.p.root).length;
  assert.ok(n1 > n0, `§12 / §2.1：第一次 env snapshot 要把环境记进状态，状态只由事件得到，应追加事件（${n0} → ${n1}）`);
  const events1 = ctx.p.read('.eng/events.jsonl');
  const state1 = ctx.p.read('.eng/state.json');

  // 换一个时间、会话与操作者再执行：环境本身没变
  okData(
    ctx.run(['env', 'snapshot'], { env: { ENG_SESSION: 'sess-b', ENG_ACTOR: 'someone-else' } }),
    '§12 env snapshot（第二次，环境没变）',
  );
  assert.equal(ctx.p.read('.eng/events.jsonl'), events1, '§12：env snapshot 内容没变时不写事件（events.jsonl 应逐字节不变）');
  assert.equal(ctx.p.read('.eng/state.json'), state1, '§12：env snapshot 内容没变时状态快照也不变');

  const check = envCheck(ctx);
  assert.deepEqual(check.diffs, [], `§12：环境与快照一致时 env check 的 diffs 应为空，实际 ${brief(check.diffs)}`);
});

test('§12 env snapshot / env check：工具版本变了——snapshot 写新事件，env check 报出 {tool, was, now}', (t) => {
  const ctx = setup(t);
  const fakeBin = ctx.p.scratch('fake-bin');
  fs.mkdirSync(fakeBin);
  const fake = path.join(fakeBin, 'sqlite3');
  fs.writeFileSync(fake, '#!/bin/sh\necho "9.99.1 2099-01-01 00:00:00 fake-build"\n', { mode: 0o755 });
  const probe = runFake(fake);
  if (!probe.includes('9.99.1')) {
    t.skip('当前环境不能执行临时目录里的脚本，无法伪造工具版本');
    return;
  }
  const fakePath = `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`;

  okData(ctx.run(['env', 'snapshot']), '准备阶段：env snapshot（真实环境）');
  const n1 = eventLines(ctx.p.root).length;
  okData(ctx.run(['env', 'snapshot'], { env: { PATH: fakePath } }), '§12 env snapshot（sqlite3 换成了假版本 9.99.1）');
  const n2 = eventLines(ctx.p.root).length;
  assert.ok(n2 > n1, `§12：环境内容变了（sqlite3 版本不同），env snapshot 应写事件（${n1} → ${n2}）`);

  const check = envCheck(ctx); // 用真实 PATH 检查：sqlite3 与快照里记的 9.99.1 不同
  const diff = check.diffs.find((d) => d?.tool === 'sqlite3');
  assert.ok(diff, `§12：env check 的 diffs 应有 {tool:"sqlite3", was, now}，实际 ${brief(check.diffs)}`);
  assert.ok(Object.hasOwn(diff, 'was') && Object.hasOwn(diff, 'now'), `§12：diffs 元素应为 {tool, was, now}，实际 ${brief(diff)}`);
  assert.ok(String(diff.was).includes('9.99.1'), `§12：diffs 里 sqlite3 的 was 应是快照记下的 9.99.1，实际 ${brief(diff)}`);
  assert.ok(!String(diff.now).includes('9.99.1'), `§12：diffs 里 sqlite3 的 now 应是当前的版本（不是 9.99.1），实际 ${brief(diff)}`);

  const same = envCheck(ctx, { PATH: fakePath });
  assert.ok(
    !same.diffs.some((d) => d?.tool === 'sqlite3'),
    `§12：当前环境与快照一致（同样是假的 9.99.1）时，diffs 不应有 sqlite3，实际 ${brief(same.diffs)}`,
  );
});

/** 直接执行伪造的工具脚本，返回它的输出（执行失败返回空字符串）。 */
function runFake(file) {
  try {
    return execFileSync(file, ['--version'], { encoding: 'utf8', timeout: 10_000 });
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// §1 根目录解析
// ---------------------------------------------------------------------------

/** 在某个根目录里 task show <id>（带 --root），返回是否找到。 */
const taskExistsIn = (root, id) => runEng(root, ['task', 'show', id], { json: true }).code === 0;

test('§1 根目录解析：在 git worktree 里（根目录或子目录）不带 --root 执行，读写的都是主工作区的 .eng', (t) => {
  const ctx = setup(t, { git: true });
  addTask(ctx, 'T-MAIN');
  const wt = ctx.p.scratch('wt-feature');
  ctx.p.git(['worktree', 'add', '-q', '-b', 'feature-x', wt]);
  const sub = path.join(wt, 'deep', 'dir');
  fs.mkdirSync(sub, { recursive: true });

  const r1 = runEngAt(wt, ['task', 'add', '--id', 'WT-1', '--title', '来自 worktree 根目录'], { json: true, env: { ENG_NOW: at(100) } });
  okData(r1, '§1：在 worktree 根目录里不带 --root 执行 task add');
  const r2 = runEngAt(sub, ['task', 'add', '--id', 'WT-2', '--title', '来自 worktree 子目录'], { json: true, env: { ENG_NOW: at(101) } });
  okData(r2, '§1：在 worktree 的子目录里不带 --root 执行 task add');

  assert.ok(!fs.existsSync(path.join(wt, '.eng')), '§1：根目录取 Git 主工作区，不应在 worktree 里另建 .eng');
  assert.ok(taskExistsIn(ctx.p.root, 'WT-1'), '§1：worktree 里加的 WT-1 应写进主工作区的 .eng');
  assert.ok(taskExistsIn(ctx.p.root, 'WT-2'), '§1：worktree 子目录里加的 WT-2 应写进主工作区的 .eng');
  const chain = checkEventChain(ctx.p.root);
  assert.deepEqual(chain.problems, [], `§2.1：主工作区的事件日志仍是完好的哈希链：${chain.problems.join('；')}`);

  const shown = runEngAt(sub, ['task', 'show', 'T-MAIN'], { json: true, env: { ENG_NOW: at(102) } });
  const data = okData(shown, '§1：在 worktree 里不带 --root 读主工作区里的任务');
  assert.equal(data.task?.id, 'T-MAIN', `§1：worktree 里读到的应是主工作区的状态${describeRun(shown)}`);
});

test('§1 根目录解析顺序：--root ＞ ENG_ROOT ＞ Git 主工作区 ＞ 当前目录', (t) => {
  const ctx = setup(t, { git: true });
  const main = ctx.p.root;
  const other = ctx.p.scratch('other-root');
  fs.mkdirSync(other);
  okData(runEng(other, INIT_ARGS, { json: true }), '准备阶段：在另一个目录 init');
  const sub = ctx.p.abs('src/inner');
  fs.mkdirSync(sub, { recursive: true });

  okData(runEngAt(sub, ['task', 'add', '--id', 'BY-GIT', '--title', '靠 Git 找根'], { json: true }), '§1：Git 仓库子目录里不带 --root、没有 ENG_ROOT');
  okData(
    runEngAt(sub, ['task', 'add', '--id', 'BY-ENV', '--title', '靠 ENG_ROOT 找根'], { json: true, env: { ENG_ROOT: other } }),
    '§1：Git 仓库子目录里带 ENG_ROOT',
  );
  okData(
    runEngAt(sub, ['task', 'add', '--id', 'BY-ARG', '--title', '靠 --root 找根', '--root', main], { json: true, env: { ENG_ROOT: other } }),
    '§1：同时有 --root 与 ENG_ROOT',
  );

  assert.ok(taskExistsIn(main, 'BY-GIT') && !taskExistsIn(other, 'BY-GIT'), '§1：没有 --root / ENG_ROOT 时取 Git 主工作区根');
  assert.ok(taskExistsIn(other, 'BY-ENV') && !taskExistsIn(main, 'BY-ENV'), '§1：ENG_ROOT 优先于 Git 主工作区');
  assert.ok(taskExistsIn(main, 'BY-ARG') && !taskExistsIn(other, 'BY-ARG'), '§1：--root 优先于 ENG_ROOT');

  const plain = ctx.p.scratch('plain-dir');
  fs.mkdirSync(plain);
  okData(runEngAt(plain, ['init', '--project-id', 'plain', '--name', '普通目录'], { json: true }), '§1：不在 Git 仓库里、没有 --root / ENG_ROOT 时 init');
  assert.ok(fs.existsSync(path.join(plain, '.eng', 'project.json')), '§1：最后才取当前目录，状态目录是 <当前目录>/.eng');
});

// ---------------------------------------------------------------------------
// §1 --json 失败输出与退出码
// ---------------------------------------------------------------------------

function assertErrorShape(res, what) {
  assert.ok(isObject(res.json), `§1：带 --json 时 stdout 只输出一个 JSON 文档（${what}）${describeRun(res)}`);
  assert.equal(res.json.ok, false, `§1：失败时输出 {"ok":false,…}（${what}）${describeRun(res)}`);
  assert.ok(isObject(res.json.error), `§1：失败时输出 {"ok":false,"error":{"code","message"}}（${what}）${describeRun(res)}`);
  assert.ok(
    typeof res.json.error.code === 'string' && res.json.error.code.length > 0,
    `§1：error.code 应为非空字符串（${what}）${describeRun(res)}`,
  );
  assert.ok(
    typeof res.json.error.message === 'string' && res.json.error.message.length > 0,
    `§1：error.message 应为非空字符串（${what}）${describeRun(res)}`,
  );
}

test('§1 --json 失败输出：stdout 只有一个 {ok:false,error:{code,message}}；用法错误退出码 2 且不改状态', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'DUP');
  const before = snapshotTree(path.join(ctx.p.root, '.eng'));
  const usage = [
    [['no-such-command'], '未知命令'],
    [['task', 'no-such-subcommand'], '未知子命令'],
    [['task', 'add', '--title', '缺少 --id'], 'task add 缺少必填的 --id'],
    [['blocker', 'add', '--kind', 'other'], 'blocker add 缺少必填的 --title'],
  ];
  for (const [args, what] of usage) {
    const res = ctx.run(args, { hold: true });
    assert.equal(res.code, 2, `§1：用法错误（${what}）退出码应为 2${describeRun(res)}`);
    assertErrorShape(res, what);
  }
  const after = snapshotTree(path.join(ctx.p.root, '.eng'));
  assert.deepEqual(
    after.filter((l) => !l.includes(' locks')),
    before.filter((l) => !l.includes(' locks')),
    `§1：用法错误不应改动状态文件：\n${treeDiff(before, after)}`,
  );

  const text = ctx.runText(['no-such-command'], { hold: true });
  assert.equal(text.code, 2, `§1：不带 --json 时用法错误同样退出码 2${describeRun(text)}`);

  const dup = ctx.run(['task', 'add', '--id', 'DUP', '--title', '重复的任务']);
  expectError(dup, 4, 'exists', '§4.2 task add 已存在的 ID（非用法错误的失败）');
  assertErrorShape(dup, 'task add 已存在的 ID');
});
