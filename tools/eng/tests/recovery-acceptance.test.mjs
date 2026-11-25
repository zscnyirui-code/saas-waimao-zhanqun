// tools/eng/tests/recovery-acceptance.test.mjs
//
// 十二个恢复验收场景（R01–R12）。
// 黑盒：只通过命令行、临时项目里 .eng/ 的文件与 Git 状态观察行为。
// 唯一依据是 docs/engineering/ENG-STATE-SPEC.md；断言信息里的 “§n” 就是规格的章节号。
//
// 约定：
// - 每个用例自建临时项目（makeProject），结束后清理；所有命令都带 --root <临时目录>。
// - 时间用 ENG_NOW 推进（at(分钟) / atSec(秒)），不 sleep、不依赖真实时钟。
// - 规格没写明形状的地方（例如列表元素是 ID 还是对象）用 idOf / mentions 做宽松匹配。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  at,
  atSec,
  canonical,
  describeRun,
  eventLines,
  expectError,
  gitIn,
  makeProject,
  okData,
  problemCodes,
  runEng,
  sha256,
} from './helpers.mjs';

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/** 会话 A（默认身份：sess-a / boot-1 / tester）在基准时间之后 min 分钟。 */
const A = (min) => ({ ENG_NOW: at(min) });

/** 另一个会话 B 在基准时间之后 min 分钟。 */
const B = (min, extra = {}) => ({ ENG_SESSION: 'sess-b', ENG_ACTOR: 'agent-b', ENG_NOW: at(min), ...extra });

const CP_ID = /^CP-\d{6}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const DB_VERSION = '0007_add_inquiries';

/** 列表元素可能是 ID 字符串，也可能是带 id / task 的对象。 */
const idOf = (x) => (typeof x === 'string' ? x : (x?.id ?? x?.task ?? null));
const ids = (list) => (Array.isArray(list) ? list.map(idOf) : []);

/** value 序列化后是否出现 needle（用于规格没规定字段名的读回检查）。 */
const mentions = (value, needle) => JSON.stringify(value ?? null).includes(needle);

/** 规格没说 dirty_files 是数量还是列表，两种都接受。 */
const countOf = (v) => (Array.isArray(v) ? v.length : v);

const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj?.[k]]));

/** 取 --json 的 data，但不对退出码做假设（规格没写明该命令发现问题时的退出码）。 */
function dataOf(res, what) {
  assert.ok(
    res.json !== null && typeof res.json === 'object' && res.json.data !== null && typeof res.json.data === 'object',
    `${what}：带 --json 时应输出带 data 的 JSON 文档（§1）${describeRun(res)}`,
  );
  return res.json.data;
}

function addTask(p, id, title, extra = [], env = undefined) {
  return okData(p.run(['task', 'add', '--id', id, '--title', title, ...extra], { env }), `§4.2 task add ${id}`);
}

function registerAgent(p, agent, task, env) {
  return okData(
    p.run(['agent', 'register', '--id', agent, '--role', 'dev', '--task', task], { env }),
    `§5 agent register ${agent}`,
  );
}

/** 只发起认领，返回原始结果（由调用方断言成功或失败）。 */
function claim(p, task, agent, env, extra = []) {
  return p.run(['task', 'claim', task, '--agent', agent, ...extra], { env });
}

/** 登记 Agent 并认领任务，要求成功。 */
function claimOk(p, task, agent, env, extra = []) {
  registerAgent(p, agent, task, env);
  return okData(claim(p, task, agent, env, extra), `§5 task claim ${task} --agent ${agent}`);
}

function showTask(p, id, env) {
  return okData(p.run(['task', 'show', id], { env }), `§4.2 task show ${id}`);
}

function taskIds(p, env) {
  const data = okData(p.run(['task', 'list'], { env }), '§4.2 task list');
  assert.ok(Array.isArray(data.tasks), '§4.2 task list --json 应为 {tasks:[Task]}');
  return data.tasks.map((x) => x.id);
}

function assertTasksPresent(p, expected, env, what) {
  const got = taskIds(p, env);
  for (const id of expected) {
    assert.ok(got.includes(id), `${what}：已有任务 ${id} 应该还在，实际任务列表 ${JSON.stringify(got)}`);
  }
}

/** recover 只要生成了报告就退出码 0（§11）。 */
function recoverOk(p, env, extra = []) {
  return okData(p.run(['recover', ...extra], { env }), `§11 recover ${extra.join(' ')}`.trim());
}

/** 从快照 state.json 里按 id 找 Agent 记录（§2.2 agents、§5 Agent）。 */
function agentRecord(p, id) {
  const agents = p.readJson('.eng/state.json').agents ?? {};
  return Object.values(agents).find((a) => a && a.id === id) ?? agents[id] ?? null;
}

function head(p) {
  return p.git(['rev-parse', 'HEAD']).stdout.trim();
}

/** 解析一个 Git 引用；不存在返回 null。 */
function rev(p, ref) {
  const r = p.git(['rev-parse', '--verify', '--quiet', ref], { check: false });
  return r.code === 0 ? r.stdout.trim() : null;
}

/** git show <ref>:<file> 的内容；不存在返回 null。 */
function showAt(p, ref, file) {
  const r = p.git(['show', `${ref}:${file}`], { check: false });
  return r.code === 0 ? r.stdout : null;
}

function wipRefs(p) {
  return p.git(['for-each-ref', '--format=%(refname)', 'refs/eng/wip']).stdout.split('\n').filter(Boolean);
}

/** .eng/checkpoints/ 下所有清单（按文件名排序）。 */
function listManifests(p) {
  const dir = p.abs('.eng/checkpoints');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => /^CP-\d{6}\.json$/.test(n))
    .sort()
    .map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')));
}

function quarantineFiles(p) {
  const dir = p.abs('.eng/quarantine');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

function parsedEvents(p) {
  return eventLines(p.root).map((l) => JSON.parse(l));
}

/** 用户代码视角的 Git 状态：.eng/ 自身的变化不算（eng 的写命令本来就会改它）。 */
function userSnapshot(p) {
  return {
    head: head(p),
    branch: p.git(['symbolic-ref', '--short', 'HEAD']).stdout.trim(),
    porcelain: p.git(['status', '--porcelain=v1', '--untracked-files=all', '--', '.', ':(exclude).eng']).stdout,
    index: p.git(['ls-files', '--stage']).stdout,
  };
}

/** 整个项目目录的状态：只读操作前后必须完全一致。 */
function fullSnapshot(p) {
  return {
    head: head(p),
    branch: p.git(['symbolic-ref', '--short', 'HEAD']).stdout.trim(),
    porcelain: p.git(['status', '--porcelain=v1', '--untracked-files=all']).stdout,
    index: p.git(['ls-files', '--stage']).stdout,
    events: p.read('.eng/events.jsonl'),
    state: p.read('.eng/state.json'),
  };
}

function verifyOk(p, what, env) {
  const d = okData(p.run(['verify'], { env }), `${what}：verify 应通过（§10）`);
  assert.equal(d.ok, true, `${what}：verify 的 ok 应为 true（§10）`);
  assert.deepEqual(d.problems, [], `${what}：verify 的 problems 应为空（§10）`);
  return d;
}

function verifyFails(p, code, what, env) {
  const v = p.run(['verify'], { env });
  assert.equal(v.code, 5, `${what}：verify 有 problems 时应退出码 5（§10）${describeRun(v)}`);
  const codes = problemCodes(v);
  assert.ok(codes.includes(code), `${what}：verify 的 problems 应包含错误码 ${code}（§10），实际 ${JSON.stringify(codes)}${describeRun(v)}`);
  return v;
}

/** figma upsert 的 --json 是带值的选项，所以走 runText（不再追加全局 --json），只看退出码。 */
function upsertFigma(p, kind, id, obj, env) {
  const r = p.runText(['figma', 'upsert', '--kind', kind, '--id', id, '--json', JSON.stringify(obj)], { env });
  assert.equal(r.code, 0, `§12 figma upsert --kind ${kind} --id ${id} 应成功${describeRun(r)}`);
}

function readOrNull(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

/** 列出 .tar.gz 里的条目（去掉开头的 ./ 与结尾的 /）。 */
function tarList(file) {
  const r = spawnSync('tar', ['-tzf', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, `§12.2 ${path.basename(file)} 应是能用 tar 列出的 gzip 包：${r.stderr}`);
  return r.stdout
    .split('\n')
    .map((l) => l.replace(/^\.\//, '').replace(/\/$/, ''))
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// R01 正常结束会话后的恢复
// ---------------------------------------------------------------------------

test('R01 正常结束会话后的恢复：session end 产生检查点，之后 recover 给出就绪队列与 next_actions', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '搭建首页骨架', ['--priority', 'P1']);
  addTask(p, 'T2', '首页接入询盘表单', ['--deps', 'T1']);
  addTask(p, 'T3', '配置站点地图', ['--priority', 'P0']);

  // 会话 A 把 T1 正常做完：认领 → 测试 → 记录证据 → passed → Agent 收尾
  claimOk(p, 'T1', 'A1', A(1));
  okData(p.run(['task', 'set', 'T1', '--status', 'testing'], { env: A(2) }), '§4.1 in_progress → testing');
  okData(
    p.run(['test', 'record', '--task', 'T1', '--suite', 'unit', '--result', 'pass', '--summary', '全部通过'], { env: A(3) }),
    '§6 test record --result pass',
  );
  okData(p.run(['task', 'set', 'T1', '--status', 'passed'], { env: A(4) }), '§4.1 testing → passed（已有 pass 证据）');
  okData(
    p.run(['agent', 'finish', '--id', 'A1', '--result', 'done', '--summary', '首页骨架完成'], { env: A(5) }),
    '§5 agent finish --result done',
  );

  // 会话结束 Hook
  const headBefore = head(p);
  const end = p.run(['session', 'end'], { env: A(6) });
  assert.equal(end.code, 0, `§12 session end 永远退出码 0${describeRun(end)}`);

  const fromSessionEnd = listManifests(p).filter((m) => m.trigger === 'session_end');
  assert.equal(
    fromSessionEnd.length,
    1,
    '§12 session end 应做一次检查点：.eng/checkpoints/ 下应有且只有一份 trigger=session_end 的清单',
  );
  const cp = fromSessionEnd[0];
  assert.match(String(cp.id), CP_ID, '§9 检查点 ID 形如 CP-000001');
  assert.equal(cp.saved_at, at(6), '§9 清单 saved_at 应取当前时间（§1：ENG_NOW 覆盖时钟）');
  assert.equal(cp.session, 'sess-a', '§9 清单 session 应是结束的那个会话（§1：ENG_SESSION）');
  assert.equal(cp.git?.commit_requested, false, '§12 session end 做的是“不提交的检查点”：git.commit_requested 应为 false');
  assert.equal(head(p), headBefore, '§12 session end 不提交：HEAD 不应变化');

  const status = okData(p.run(['status'], { env: A(7) }), '§12 status');
  assert.equal(status.checkpoint_latest?.id, cp.id, '§12 status.checkpoint_latest 应是 session end 刚保存的检查点');

  // 一小时后，新会话的第一条命令
  const rec = recoverOk(p, B(60));
  assert.equal(rec.integrity?.ok, true, '§11 状态文件完好时 integrity.ok 应为 true');
  assert.deepEqual(rec.interrupted, [], '§11 第 4 步：正常结束的会话没有留下“进行中”的任务，interrupted 应为空');

  const ready = ids(rec.queue?.ready);
  assert.ok(ready.includes('T3'), `§11 第 10 步：没有依赖的 T3 应在 queue.ready 里，实际 ${JSON.stringify(ready)}`);
  assert.ok(
    ready.includes('T2'),
    `§4.1 规则 1 + §11 第 10 步：T1 已 passed，依赖它的 T2 应自动就绪并进入 queue.ready，实际 ${JSON.stringify(ready)}`,
  );
  assert.ok(!ready.includes('T1'), '§11 第 10 步：已 passed 的 T1 不应出现在就绪队列里');

  assert.ok(Array.isArray(rec.next_actions), '§11 next_actions 应为数组');
  assert.ok(rec.next_actions.length > 0, '§11 第 10 步：有就绪任务时应给出按顺序的下一步（next_actions 非空）');
  assert.ok(
    rec.next_actions.every((s) => typeof s === 'string' && s.length > 0),
    '§11 next_actions 的每一项应是非空字符串',
  );
  assert.notEqual(rec.checkpoint?.latest ?? null, null, '§11 第 6 步：已有检查点时 checkpoint.latest 不应为 null');
  assert.equal(rec.checkpoint?.ok, true, '§11 第 6 步：最新检查点完好时 checkpoint.ok 应为 true');

  assert.ok(p.exists('.eng/runtime/recovery-report.md'), '§11 每次运行都把给人看的报告写到 runtime/recovery-report.md');
  assert.ok(p.read('.eng/runtime/recovery-report.md').trim().length > 0, '§11 recovery-report.md 不应为空');

  assert.equal(showTask(p, 'T1', B(61)).task?.status, 'passed', '§11 恢复不应改变已通过任务的状态');
});

// ---------------------------------------------------------------------------
// R02 新会话读取项目状态
// ---------------------------------------------------------------------------

test('R02 新会话读取项目状态：换一个 ENG_SESSION，status / next / task show 的内容与之前一致', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  // 会话 A 建立一份有代表性的状态（故意不按 ID 顺序添加）
  addTask(p, 'T7', '页脚与备案信息'); // 默认 P2
  addTask(p, 'T6', '多语言切换', ['--priority', 'P1']);
  addTask(p, 'T5', '产品搜索', ['--priority', 'P1']);
  addTask(p, 'T3', '站点地图', ['--priority', 'P0']);
  addTask(p, 'T1', '首页', ['--priority', 'P1']);
  addTask(p, 'T2', '首页联调', ['--deps', 'T1']);
  addTask(p, 'T4', '域名与备案');
  claimOk(p, 'T1', 'A1', A(1));
  okData(
    p.run(['blocker', 'add', '--title', '等待域名备案', '--kind', 'external_review', '--affects', 'T4'], { env: A(1) }),
    '§8 blocker add',
  );
  okData(p.run(['task', 'block', 'T4', '--reason', '等待域名备案'], { env: A(1) }), '§4.2 task block');
  okData(p.run(['checkpoint', 'save', '--note', '第一天收工'], { env: A(2) }), '§9 checkpoint save');

  // 会话 A 看到的
  const sA = okData(p.run(['status'], { env: A(3) }), '§12 status（会话 A）');
  const nA = okData(p.run(['next'], { env: A(3) }), '§4.2 next（会话 A）');
  const tA = okData(p.run(['task', 'show', 'T1'], { env: A(3) }), '§4.2 task show（会话 A）');

  const STATUS_KEYS = [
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
  for (const k of STATUS_KEYS) assert.ok(Object.hasOwn(sA, k), `§12 status --json 应含字段 ${k}`);
  assert.equal(sA.counts?.in_progress ?? 0, 1, '§12 status.counts：进行中 1 个（T1）');
  assert.equal(sA.counts?.ready ?? 0, 4, '§12 status.counts：就绪 4 个（T3、T5、T6、T7）');
  assert.equal(sA.counts?.pending ?? 0, 1, '§12 status.counts：待定 1 个（T2 依赖未满足，§4.1 规则 1）');
  assert.equal(sA.counts?.blocked ?? 0, 1, '§12 status.counts：阻塞 1 个（T4）');
  assert.deepEqual(ids(sA.in_progress), ['T1'], '§12 status.in_progress 应列出 T1');
  assert.deepEqual(ids(sA.interrupted), [], '§12 status.interrupted 应为空');
  assert.deepEqual(ids(sA.blocked), ['T4'], '§12 status.blocked 应列出 T4');
  assert.deepEqual(ids(sA.blockers_open), ['B-001'], '§8 阻塞项默认自动编号 B-001，§12 status.blockers_open 应列出它');
  assert.match(String(sA.checkpoint_latest?.id), CP_ID, '§12 status.checkpoint_latest.id');
  assert.equal(sA.checkpoint_latest?.saved_at, at(2), '§12 status.checkpoint_latest.saved_at');
  assert.equal(sA.checkpoint_latest?.note, '第一天收工', '§12 status.checkpoint_latest.note');
  assert.equal(sA.git?.available, true, '§12 status.git.available');
  assert.equal(sA.git?.branch, 'main', '§12 status.git.branch');
  assert.equal(sA.git?.head, head(p), '§12 status.git.head');

  assert.deepEqual(
    (nA.ready ?? []).map((x) => x.id),
    ['T3', 'T5', 'T6', 'T7'],
    '§4.2 next：就绪任务按 priority、再按 id 排序；进行中的 T1、依赖未满足的 T2、被阻塞的 T4 不在其中',
  );
  assert.deepEqual(nA.resumable, [], '§4.2 next.resumable 是 interrupted 与 failed 的任务，此时应为空');

  assert.equal(tA.task?.id, 'T1', '§4.2 task show → {task, lock}');
  assert.equal(tA.task?.status, 'in_progress', '§5 claim 之后任务为 in_progress');
  assert.equal(tA.task?.attempts, 1, '§5 claim 之后 attempts+1');
  assert.equal(tA.lock?.agent, 'A1', '§5 Lock.agent');
  assert.equal(tA.lock?.session, 'sess-a', '§5 Lock.session（§1：ENG_SESSION）');
  assert.equal(tA.lock?.boot, 'boot-1', '§5 Lock.boot（§1：ENG_BOOT）');
  assert.equal(tA.lock?.ttl_sec, 1800, '§4.2 task claim 的 --ttl 默认 1800 秒');
  assert.equal(tA.lock?.acquired_at, at(1), '§5 Lock.acquired_at 应取认领时的 ENG_NOW');

  // 新会话：会话启动 Hook 只读、永远退出码 0
  const envB = B(4, { ENG_ACTOR: 'newcomer' });
  const eventsBefore = p.read('.eng/events.jsonl');
  const stateBefore = p.read('.eng/state.json');
  const start = p.runText(['session', 'start'], { env: envB });
  assert.equal(start.code, 0, `§12 session start 永远退出码 0${describeRun(start)}`);
  assert.equal(p.read('.eng/events.jsonl'), eventsBefore, '§12 session start 只读：不应写事件日志');
  assert.equal(p.read('.eng/state.json'), stateBefore, '§12 session start 只读：不应改快照');

  // 新会话看到的内容与会话 A 一致
  const sB = okData(p.run(['status'], { env: envB }), '§12 status（会话 B）');
  const nB = okData(p.run(['next'], { env: envB }), '§4.2 next（会话 B）');
  const tB = okData(p.run(['task', 'show', 'T1'], { env: envB }), '§4.2 task show（会话 B）');
  assert.deepEqual(pick(sB, STATUS_KEYS), pick(sA, STATUS_KEYS), '§0 项目状态独立于会话：换会话后 status 的内容应一致');
  assert.deepEqual(pick(nB, ['ready', 'resumable']), pick(nA, ['ready', 'resumable']), '§0 换会话后 next 的内容应一致');
  assert.deepEqual(pick(tB, ['task', 'lock']), pick(tA, ['task', 'lock']), '§0 换会话后 task show 的内容应一致');
});

// ---------------------------------------------------------------------------
// R03 模拟上下文丢失
// ---------------------------------------------------------------------------

const RECOVER_TOP_KEYS = [
  'integrity',
  'git',
  'interrupted',
  'active_foreign',
  'audit',
  'checkpoint',
  'env',
  'services',
  'db',
  'figma',
  'blockers',
  'queue',
  'next_actions',
];

/** recover --json 的 data 形状（§11 的 JSON 示例）。 */
function assertRecoverShape(d, { git = true } = {}) {
  for (const k of RECOVER_TOP_KEYS) {
    assert.ok(Object.hasOwn(d, k), `§11 recover --json 的 data 缺少顶层字段 ${k}，实际有 ${JSON.stringify(Object.keys(d))}`);
  }
  assert.equal(typeof d.integrity?.ok, 'boolean', '§11 integrity.ok 应为布尔');
  assert.ok(Array.isArray(d.integrity?.repaired), '§11 integrity.repaired 应为数组');
  assert.ok(Array.isArray(d.integrity?.problems), '§11 integrity.problems 应为数组');

  assert.equal(typeof d.git?.available, 'boolean', '§11 git.available 应为布尔');
  if (git) {
    for (const k of ['head', 'branch', 'dirty', 'changed_count', 'changed_files', 'worktrees', 'in_progress_op', 'wip_snapshot']) {
      assert.ok(Object.hasOwn(d.git, k), `§11 git 应含字段 ${k}`);
    }
    assert.ok(Array.isArray(d.git.changed_files), '§11 git.changed_files 应为数组');
    assert.ok(Array.isArray(d.git.worktrees), '§11 git.worktrees 应为数组');
    for (const k of ['created', 'ref', 'error']) {
      assert.ok(Object.hasOwn(d.git.wip_snapshot ?? {}, k), `§11 git.wip_snapshot 应含字段 ${k}`);
    }
  }

  assert.ok(Array.isArray(d.interrupted), '§11 interrupted 应为数组');
  assert.ok(Array.isArray(d.active_foreign), '§11 active_foreign 应为数组');
  assert.equal(typeof d.audit?.ok, 'boolean', '§11 audit.ok 应为布尔');
  assert.ok(Array.isArray(d.audit?.problems), '§11 audit.problems 应为数组');
  for (const k of ['latest', 'ok', 'problems', 'drift']) {
    assert.ok(Object.hasOwn(d.checkpoint ?? {}, k), `§11 checkpoint 应含字段 ${k}`);
  }
  assert.ok(Array.isArray(d.env?.diffs), '§11 env.diffs 应为数组');
  assert.ok(Array.isArray(d.env?.missing), '§11 env.missing 应为数组');
  assert.equal(typeof d.services?.fresh, 'boolean', '§11 services.fresh 应为布尔');
  assert.ok(Array.isArray(d.services?.services), '§11 services.services 应为数组');
  assert.ok(d.db !== null && typeof d.db === 'object' && !Array.isArray(d.db), '§11 db 应为对象');
  assert.ok(Array.isArray(d.figma?.files), '§11 figma.files 应为数组');
  assert.ok(d.figma?.counts !== null && typeof d.figma?.counts === 'object', '§11 figma.counts 应为对象');
  assert.equal(d.figma?.reverify_required, true, '§11 第 9 步：figma.reverify_required 必须为 true');
  assert.ok(Array.isArray(d.blockers?.open), '§11 blockers.open 应为数组');
  assert.ok(Array.isArray(d.queue?.ready), '§11 queue.ready 应为数组');
  assert.ok(Array.isArray(d.queue?.resumable), '§11 queue.resumable 应为数组');
  assert.ok(
    Array.isArray(d.next_actions) && d.next_actions.every((s) => typeof s === 'string'),
    '§11 next_actions 应为字符串数组',
  );
}

/** 一份内容比较全的状态：进行中的任务、就绪与待定任务、阻塞项、数据库、Figma、环境快照、已提交的检查点。 */
function seedRich(p) {
  addTask(p, 'T1', '实现产品列表页', ['--priority', 'P1']);
  addTask(p, 'T2', '实现询盘表单');
  addTask(p, 'T3', '产品列表页联调', ['--deps', 'T1']);
  claimOk(p, 'T1', 'A1', A(1));
  okData(
    p.run(['blocker', 'add', '--title', '等待支付网关密钥', '--kind', 'external_credential', '--needs', '业主提供密钥'], { env: A(1) }),
    '§8 blocker add',
  );
  okData(p.run(['db', 'set', '--migration-version', DB_VERSION, '--migrated-at', at(1)], { env: A(1) }), '§12 db set');
  upsertFigma(p, 'file', 'F-main', { name: '外贸站群设计稿', status: 'in_review' }, A(1));
  okData(p.run(['env', 'snapshot'], { env: A(1) }), '§12 env snapshot');
  const saved = okData(
    p.run(['checkpoint', 'save', '--note', '上下文丢失前的检查点', '--commit'], { env: A(2) }),
    '§9 checkpoint save --commit',
  );
  okData(p.run(['agent', 'heartbeat', '--id', 'A1'], { env: A(3) }), '§5 agent heartbeat');
  return saved;
}

test('R03 模拟上下文丢失：只凭 .eng/ 与 Git，recover --json 的 data 含 §11 列出的全部顶层字段', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  seedRich(p);
  p.rm('.eng/runtime'); // 瞬时目录也没了
  const headNow = head(p);

  // 全新的会话与操作者：除了 --root 什么都不知道
  const lost = { ENG_SESSION: 'sess-lost', ENG_ACTOR: 'fresh-claude', ENG_NOW: at(8) };
  const d = recoverOk(p, lost);
  assertRecoverShape(d);

  assert.equal(d.git.available, true, '§11 第 2 步：项目是 Git 仓库，git.available 应为 true');
  assert.equal(d.git.head, headNow, '§11 第 2 步：git.head 应是当前 HEAD');
  assert.equal(d.git.branch, 'main', '§11 第 2 步：git.branch 应是当前分支');
  assert.equal(d.git.in_progress_op, null, '§11 第 2 步：没有进行到一半的合并 / 变基时 in_progress_op 为 null');

  // A1 的锁还活着（同一次开机，心跳在 300 秒前，ttl 1800 秒）：不碰，单独列出
  const foreign = d.active_foreign.find((x) => x?.task === 'T1');
  assert.ok(foreign, `§11 第 4 步：别的会话持有的活锁应单独列在 active_foreign，实际 ${JSON.stringify(d.active_foreign)}`);
  assert.equal(foreign.agent, 'A1', '§11 active_foreign[].agent');
  assert.equal(foreign.session, 'sess-a', '§11 active_foreign[].session');
  assert.equal(foreign.heartbeat_age_sec, 300, '§11 active_foreign[].heartbeat_age_sec = 当前时间 − heartbeat_at（§5 heartbeat 刷新任务锁）');
  assert.ok(!ids(d.interrupted).includes('T1'), '§11 第 4 步：活锁上的任务不应被标为 interrupted');
  assert.equal(showTask(p, 'T1', lost).task?.status, 'in_progress', '§11 第 4 步：别的会话持有的活锁一律不碰');

  // 其余内容都能从磁盘上的状态读回来
  const ready = ids(d.queue.ready);
  assert.ok(ready.includes('T2'), `§11 第 10 步：就绪的 T2 应在 queue.ready，实际 ${JSON.stringify(ready)}`);
  assert.ok(!ready.includes('T1'), '§11 第 10 步：进行中的 T1 不应在 queue.ready');
  assert.ok(!ready.includes('T3'), '§4.1 规则 1：依赖未满足的 T3 不应在 queue.ready');
  assert.ok(ids(d.blockers.open).includes('B-001'), '§11 blockers.open 应列出未解决的阻塞项 B-001');
  assert.ok(mentions(d.db, DB_VERSION), `§11 db 应带回 db set 记录的迁移版本，实际 ${JSON.stringify(d.db)}`);
  assert.equal(
    d.figma.files.filter((f) => idOf(f) === 'F-main' || mentions(f, 'F-main')).length,
    1,
    `§11 第 9 步：figma.files 应列出记录的文件 F-main，实际 ${JSON.stringify(d.figma.files)}`,
  );
  assert.equal(d.services.fresh, false, '§11 第 8 步：没有 runtime/services.json 时 services.fresh=false');
  assert.notEqual(d.checkpoint.latest, null, '§11 第 6 步：已有检查点时 checkpoint.latest 不应为 null');
  assert.ok(d.next_actions.length > 0, '§11 第 10 步：应给出按顺序的下一步');
  assert.ok(p.exists('.eng/runtime/recovery-report.md'), '§11 每次运行都把报告写到 runtime/recovery-report.md');
});

test('R03 模拟上下文丢失：连 locks/ 与 runtime/ 也没有（相当于重新克隆）时，进行中的任务按 no_lock 标为 interrupted', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  seedRich(p);
  p.rm('.eng/runtime');
  p.rm('.eng/locks'); // §2：locks/ 不入库，换一份工作副本就没有了

  const lost = { ENG_SESSION: 'sess-lost', ENG_ACTOR: 'fresh-claude', ENG_NOW: at(8) };
  const d = recoverOk(p, lost);
  assertRecoverShape(d);

  const hit = d.interrupted.find((x) => x?.task === 'T1');
  assert.ok(hit, `§11 第 4 步：处于“进行中”但没有任务锁的 T1 应列入 interrupted，实际 ${JSON.stringify(d.interrupted)}`);
  assert.equal(hit.reason, 'no_lock', '§11 interrupted[].reason：没有任务锁时为 no_lock');
  assert.equal(hit.prev_agent, 'A1', '§11 interrupted[].prev_agent 应是原来的认领者');
  assert.equal(hit.title, '实现产品列表页', '§11 interrupted[].title 应是任务标题');
  assert.deepEqual(d.active_foreign, [], '§11 没有任何锁时 active_foreign 应为空');

  assert.equal(showTask(p, 'T1', lost).task?.status, 'interrupted', '§11 第 4 步：把中断的任务改为 interrupted（§4.1 规则 5：不许标成完成）');
  assert.equal(agentRecord(p, 'A1')?.status, 'interrupted', '§11 第 4 步：对应的 Agent 记为 interrupted');
  assert.ok(ids(d.queue.resumable).includes('T1'), '§11 第 10 步：被中断的 T1 应出现在 queue.resumable（§4.2 resumable = interrupted 与 failed）');
  assert.ok(ids(d.queue.ready).includes('T2'), '§11 第 10 步：就绪的 T2 应在 queue.ready');
});

test('R03 模拟上下文丢失：项目不是 Git 仓库时 recover 仍给出完整报告（git.available=false）', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);

  addTask(p, 'T1', '实现产品列表页');
  addTask(p, 'T2', '产品列表页联调', ['--deps', 'T1']);

  const d = recoverOk(p, { ENG_SESSION: 'sess-lost', ENG_NOW: at(8) });
  assertRecoverShape(d, { git: false });
  assert.equal(d.git.available, false, '§11 第 2 步 / §9：没有 Git 仓库时 git.available=false，其余照常');
  assert.ok(ids(d.queue.ready).includes('T1'), '§11 第 10 步：没有依赖的 T1 应在 queue.ready');
  assert.ok(!ids(d.queue.ready).includes('T2'), '§4.1 规则 1：依赖未满足的 T2 不应在 queue.ready');
  assert.ok(p.exists('.eng/runtime/recovery-report.md'), '§11 每次运行都把报告写到 runtime/recovery-report.md');
});

// ---------------------------------------------------------------------------
// R04 Agent 中断后的任务接管
// ---------------------------------------------------------------------------

/** A 认领后“死亡”，新会话 recover 把任务标为 interrupted，B 接管。 */
function deathAndTakeover(t, { claimExtra = [], deadEnv, recoverExtra = [], reason }) {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现产品列表页', ['--priority', 'P1']);
  claimOk(p, 'T1', 'A1', A(0), claimExtra);
  assert.equal(showTask(p, 'T1', A(0)).task?.status, 'in_progress', '§5 claim 成功后任务应为 in_progress');

  const rec = recoverOk(p, deadEnv, recoverExtra);
  const hit = (rec.interrupted ?? []).find((x) => x?.task === 'T1');
  assert.ok(hit, `§11 第 4 步：持有者已死的进行中任务应列入 interrupted，实际 ${JSON.stringify(rec.interrupted)}`);
  assert.equal(hit.reason, reason, `§11 interrupted[].reason 应为 ${reason}`);
  assert.equal(hit.prev_agent, 'A1', '§11 interrupted[].prev_agent 应是原持有者');
  assert.equal(hit.title, '实现产品列表页', '§11 interrupted[].title');
  assert.ok(!ids(rec.active_foreign).includes('T1'), '§11 死锁上的任务不应再列在 active_foreign');
  assert.ok(ids(rec.queue?.resumable).includes('T1'), '§11 第 10 步：被中断的任务应出现在 queue.resumable');

  const after = showTask(p, 'T1', deadEnv);
  assert.equal(
    after.task?.status,
    'interrupted',
    '§4.1 规则 5 / §11 第 4 步：Agent 异常退出时任务只能变为 interrupted，不许标成完成',
  );
  assert.equal(agentRecord(p, 'A1')?.status, 'interrupted', '§11 第 4 步：对应的 Agent 记为 interrupted');

  // B 接管
  registerAgent(p, 'B1', 'T1', deadEnv);
  okData(claim(p, 'T1', 'B1', deadEnv), '§5 interrupted 的任务可以被新的 Agent 认领');
  const taken = showTask(p, 'T1', deadEnv);
  assert.equal(taken.task?.status, 'in_progress', '§5 B 认领成功后任务回到 in_progress');
  assert.equal(taken.lock?.agent, 'B1', '§5 任务锁归 B1');
  assert.equal(taken.lock?.session, 'sess-b', '§5 任务锁的 session 是 B 的会话');
  assert.equal(taken.task?.attempts, 2, '§4 attempts 是进入 in_progress 的次数：A 一次、B 一次');
}

test('R04 Agent 中断后的任务接管：A 的心跳超过 ttl，recover 标为 interrupted（stale_lock），B 认领成功', (t) => {
  deathAndTakeover(t, { claimExtra: ['--ttl', '60'], deadEnv: B(5), reason: 'stale_lock' });
});

test('R04 Agent 中断后的任务接管：ENG_BOOT 改变（重启过），recover 标为 interrupted（stale_lock），B 认领成功', (t) => {
  deathAndTakeover(t, { deadEnv: B(1, { ENG_BOOT: 'boot-2' }), reason: 'stale_lock' });
});

test('R04 Agent 中断后的任务接管：recover --assume-dead <session>，标为 interrupted（assume_dead），B 认领成功', (t) => {
  deathAndTakeover(t, { deadEnv: B(2), recoverExtra: ['--assume-dead', 'sess-a'], reason: 'assume_dead' });
});

test('R04 Agent 中断后的任务接管：--assume-dead 只命中指定会话，all 命中全部；没命中的活锁不碰', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现产品列表页');
  addTask(p, 'T2', '实现产品详情页');
  claimOk(p, 'T1', 'A1', A(0)); // 会话 sess-a
  claimOk(p, 'T2', 'A2', { ENG_SESSION: 'sess-c', ENG_NOW: at(0) }); // 会话 sess-c

  // 两把锁都活着：普通 recover 不碰，单独列出
  const plain = recoverOk(p, B(2));
  assert.deepEqual(ids(plain.interrupted), [], '§11 第 4 步：别的会话持有的活锁一律不碰');
  assert.deepEqual(ids(plain.active_foreign).sort(), ['T1', 'T2'], '§11 第 4 步：活锁单独列在 active_foreign');
  const foreignT1 = plain.active_foreign.find((x) => x?.task === 'T1');
  assert.equal(foreignT1?.agent, 'A1', '§11 active_foreign[].agent');
  assert.equal(foreignT1?.session, 'sess-a', '§11 active_foreign[].session');

  // --assume-dead 指向不相干的会话：仍然不碰
  const miss = recoverOk(p, B(3), ['--assume-dead', 'sess-zzz']);
  assert.deepEqual(ids(miss.interrupted), [], '§11 --assume-dead 只命中锁的 session 与之相同的任务');

  // --assume-dead sess-a：只中断 sess-a 的 T1
  const hitA = recoverOk(p, B(4), ['--assume-dead', 'sess-a']);
  const t1 = hitA.interrupted.find((x) => x?.task === 'T1');
  assert.ok(t1, `§11 --assume-dead sess-a 应中断 sess-a 持有的 T1，实际 ${JSON.stringify(hitA.interrupted)}`);
  assert.equal(t1.reason, 'assume_dead', '§11 interrupted[].reason 应为 assume_dead');
  assert.equal(t1.prev_agent, 'A1', '§11 interrupted[].prev_agent');
  assert.ok(!ids(hitA.interrupted).includes('T2'), '§11 --assume-dead sess-a 不应波及 sess-c 的 T2');
  assert.ok(ids(hitA.active_foreign).includes('T2'), '§11 sess-c 的活锁仍列在 active_foreign');
  assert.equal(showTask(p, 'T1', B(4)).task?.status, 'interrupted', '§11 第 4 步：T1 改为 interrupted');
  assert.equal(showTask(p, 'T2', B(4)).task?.status, 'in_progress', '§11 第 4 步：T2 不受影响');
  assert.equal(agentRecord(p, 'A1')?.status, 'interrupted', '§11 第 4 步：A1 记为 interrupted');
  assert.equal(agentRecord(p, 'A2')?.status, 'active', '§11 第 4 步：A2 不受影响，仍是 active');

  // --assume-dead all：剩下的 T2 也中断
  const hitAll = recoverOk(p, B(5), ['--assume-dead', 'all']);
  const t2 = hitAll.interrupted.find((x) => x?.task === 'T2');
  assert.ok(t2, `§11 --assume-dead all 应中断所有会话持有的进行中任务，实际 ${JSON.stringify(hitAll.interrupted)}`);
  assert.equal(t2.reason, 'assume_dead', '§11 interrupted[].reason 应为 assume_dead');
  assert.equal(showTask(p, 'T2', B(5)).task?.status, 'interrupted', '§11 第 4 步：T2 改为 interrupted');
  assert.equal(agentRecord(p, 'A2')?.status, 'interrupted', '§11 第 4 步：A2 记为 interrupted');
});

test('R04 Agent 中断后的任务接管：活锁不可被抢（locked，带 --steal 也不行），recover 也不碰', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现产品列表页');
  claimOk(p, 'T1', 'A1', A(0));

  // 10 分钟后（ttl 1800 秒以内，同一次开机）B 想抢
  registerAgent(p, 'B1', 'T1', B(10));
  expectError(claim(p, 'T1', 'B1', B(10)), 4, 'locked', '§5 活锁属于别的 Agent 时 claim 应退出码 4、错误码 locked');
  expectError(claim(p, 'T1', 'B1', B(10), ['--steal']), 4, 'locked', '§5 活锁带 --steal 也不行（退出码 4、错误码 locked）');

  const s = showTask(p, 'T1', B(10));
  assert.equal(s.task?.status, 'in_progress', '§5 抢锁失败后任务状态不变');
  assert.equal(s.lock?.agent, 'A1', '§5 抢锁失败后任务锁仍归 A1');
  assert.equal(s.task?.attempts, 1, '§5 抢锁失败不应增加 attempts');

  const rec = recoverOk(p, B(11));
  assert.ok(ids(rec.active_foreign).includes('T1'), '§11 第 4 步：别的会话持有的活锁单独列出');
  assert.ok(!ids(rec.interrupted).includes('T1'), '§11 第 4 步：别的会话持有的活锁一律不碰');
  assert.equal(showTask(p, 'T1', B(11)).task?.status, 'in_progress', '§11 recover 之后 T1 仍是 in_progress');

  // 原持有者重复 claim 等于续期
  okData(claim(p, 'T1', 'A1', A(12)), '§5 同一个 Agent 重复 claim 等于续期，幂等');
  assert.equal(showTask(p, 'T1', A(12)).task?.attempts, 1, '§5 续期不应增加 attempts');
});

/** 死锁：不带 --steal 报 stale_lock；带 --steal 先记 interrupted 再由新 Agent 认领。 */
function staleLockSteal(t, { claimExtra = [], deadEnv }) {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现产品列表页');
  claimOk(p, 'T1', 'A1', A(0), claimExtra);

  registerAgent(p, 'B1', 'T1', deadEnv);
  expectError(claim(p, 'T1', 'B1', deadEnv), 4, 'stale_lock', '§5 死锁不带 --steal 应退出码 4、错误码 stale_lock');
  const still = showTask(p, 'T1', deadEnv);
  assert.equal(still.task?.status, 'in_progress', '§5 stale_lock 报错后任务状态不变');
  assert.equal(still.lock?.agent, 'A1', '§5 stale_lock 报错后任务锁不变');

  const before = eventLines(p.root).length;
  okData(claim(p, 'T1', 'B1', deadEnv, ['--steal']), '§5 死锁带 --steal 应认领成功');
  const s = showTask(p, 'T1', deadEnv);
  assert.equal(s.task?.status, 'in_progress', '§5 --steal 成功后任务由新 Agent 进行中');
  assert.equal(s.lock?.agent, 'B1', '§5 --steal 成功后任务锁归 B1');
  assert.equal(s.lock?.session, 'sess-b', '§5 --steal 成功后任务锁的 session 是 B 的会话');
  assert.equal(s.task?.attempts, 2, '§4 attempts 是进入 in_progress 的次数：A 一次、B 一次');

  const appended = eventLines(p.root)
    .slice(before)
    .map((l) => JSON.parse(l));
  assert.ok(appended.length >= 1, '§2.1 --steal 改变了状态，必须有事件');
  assert.ok(
    appended.some((e) => mentions(e.data, 'A1')),
    `§5 --steal：先把任务记为 interrupted，事件里写明原持有者（A1）；新增事件 ${JSON.stringify(appended.map((e) => ({ type: e.type, data: e.data })))}`,
  );
}

test('R04 Agent 中断后的任务接管：死锁（超过 ttl）不带 --steal 报 stale_lock，带 --steal 成功', (t) => {
  staleLockSteal(t, { claimExtra: ['--ttl', '60'], deadEnv: B(5) });
});

test('R04 Agent 中断后的任务接管：死锁（boot 不同）不带 --steal 报 stale_lock，带 --steal 成功', (t) => {
  staleLockSteal(t, { deadEnv: B(1, { ENG_BOOT: 'boot-2' }) });
});

test('R04 Agent 中断后的任务接管：数字型 boot 相差不超过 2 视为同一次开机（锁仍是活的）', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  const bootA = { ENG_NOW: at(0), ENG_BOOT: '29450000' };
  addTask(p, 'T1', '实现产品列表页', [], bootA);
  claimOk(p, 'T1', 'A1', bootA);

  const near = B(1, { ENG_BOOT: '29450002' });
  registerAgent(p, 'B1', 'T1', near);
  expectError(claim(p, 'T1', 'B1', near), 4, 'locked', '§1 两个数字型 boot 相差不超过 2 视为同一次开机 → §5 活锁，错误码 locked');

  const far = B(1, { ENG_BOOT: '29450003' });
  expectError(claim(p, 'T1', 'B1', far), 4, 'stale_lock', '§1 数字型 boot 相差超过 2 视为重启过 → §5 死锁，错误码 stale_lock');
});

// ---------------------------------------------------------------------------
// R05 存在未提交代码时的安全恢复
// ---------------------------------------------------------------------------

test('R05 存在未提交代码时的安全恢复：recover 不改文件、不动索引 / HEAD / 分支，并把未提交内容保全到 refs/eng/wip/CP-…', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现首页');
  p.write('src/app.js', 'export const version = 1;\n');
  p.write('docs/notes.md', '# 备忘\n');
  p.commitAll('baseline：业务文件与 .eng 一起入库');

  // 未提交的工作：已修改、未跟踪、已暂存、已删除
  const files = {
    'src/app.js': 'export const version = 2; // 未提交的修改\n',
    'src/new-feature.js': 'export const draft = "未跟踪的新文件";\n',
    'src/staged.js': 'export const staged = true;\n',
    '文档/草稿.md': '# 还没提交的草稿\n',
  };
  for (const [rel, text] of Object.entries(files)) p.write(rel, text);
  p.git(['add', 'src/staged.js']);
  p.rm('docs/notes.md');

  const before = userSnapshot(p);
  assert.notEqual(before.porcelain, '', '测试前置条件：工作区应有未提交改动');

  const rec = recoverOk(p, B(5));

  // 报告里的 Git 概况
  assert.equal(rec.git?.available, true, '§11 第 2 步：git.available');
  assert.equal(rec.git.head, before.head, '§11 第 2 步：git.head 应是当前 HEAD');
  assert.equal(rec.git.branch, 'main', '§11 第 2 步：git.branch 应是当前分支');
  assert.equal(rec.git.dirty, true, '§11 第 2 步：有未提交文件时 git.dirty=true');
  assert.ok(rec.git.changed_count >= 5, `§11 第 2 步：git.changed_count 应不少于 5 个未提交文件，实际 ${rec.git.changed_count}`);
  assert.ok(
    mentions(rec.git.changed_files, 'src/app.js') && mentions(rec.git.changed_files, 'src/new-feature.js'),
    `§11 第 2 步：git.changed_files 应列出已修改与未跟踪的文件，实际 ${JSON.stringify(rec.git.changed_files)}`,
  );

  // 工作区原样不变
  for (const [rel, text] of Object.entries(files)) {
    assert.equal(p.read(rel), text, `§11 第 3 步“不提交、不清理、不重置”：${rel} 的内容不应变化`);
  }
  assert.ok(!p.exists('docs/notes.md'), '§11 第 3 步“不重置”：工作区里已删除的文件不应被还原');
  const after = userSnapshot(p);
  assert.equal(after.porcelain, before.porcelain, '§11 第 3 步：recover 前后 git status --porcelain（.eng/ 之外）应完全一致');
  assert.equal(after.index, before.index, '§9 --wip 不动索引：recover 前后 git ls-files --stage 应完全一致');
  assert.equal(after.head, before.head, '§11 第 3 步“不提交”：HEAD 不应变化');
  assert.equal(after.branch, before.branch, '§9 --wip 不动分支');

  // 未提交内容保全在隐藏 ref 里
  const wip = rec.git.wip_snapshot;
  assert.equal(wip?.created, true, `§11 第 3 步：有未提交改动且没带 --no-wip 时应做 WIP 快照，实际 ${JSON.stringify(wip)}`);
  assert.equal(wip.error, null, '§11 git.wip_snapshot.error 成功时为 null');
  assert.match(String(wip.ref), /^refs\/eng\/wip\/CP-\d{6}$/, '§9 --wip 的 ref 形如 refs/eng/wip/CP-000001');
  const commit = rev(p, `${wip.ref}^{commit}`);
  assert.ok(commit, `§9 ${wip.ref} 应能解析到一个提交`);
  assert.deepEqual(wipRefs(p), [wip.ref], '§11 第 3 步：recover 只做一次 WIP 快照');
  assert.equal(rev(p, `${commit}^`), before.head, '§9 --wip：commit-tree 的父提交是 HEAD');
  for (const [rel, text] of Object.entries(files)) {
    assert.equal(showAt(p, wip.ref, rel), text, `§9 --wip 用 git add -A 取快照：git show ${wip.ref}:${rel} 应是未提交的内容`);
  }
  assert.equal(showAt(p, wip.ref, 'docs/notes.md'), null, '§9 --wip 用 git add -A 取快照：工作区里已删除的文件不应在快照里');

  // 对应的检查点清单
  const cpId = String(wip.ref).split('/').pop();
  assert.ok(p.exists(`.eng/checkpoints/${cpId}.json`), `§9 应有对应的清单 .eng/checkpoints/${cpId}.json`);
  const mf = p.readJson(`.eng/checkpoints/${cpId}.json`);
  assert.equal(mf.trigger, 'recover', '§11 第 3 步：checkpoint save --wip --trigger recover');
  assert.equal(mf.git?.wip_requested, true, '§9 清单 git.wip_requested');
  assert.equal(mf.git?.wip_ref, wip.ref, '§9 清单 git.wip_ref');
  assert.equal(mf.git?.base_head, before.head, '§9 清单 git.base_head 是保存前的 HEAD');
  assert.equal(mf.git?.dirty, true, '§9 清单 git.dirty');
});

test('R05 存在未提交代码时的安全恢复：--dry-run 只报告不执行，--no-wip 不做快照', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现首页');
  p.write('src/app.js', 'export const version = 1;\n');
  p.commitAll('baseline');
  claimOk(p, 'T1', 'A1', A(0), ['--ttl', '60']);
  const dirty = 'export const version = 2; // 未提交\n';
  p.write('src/app.js', dirty);
  const before = userSnapshot(p);

  // --dry-run：第 3、4 步只报告不执行
  const dry = recoverOk(p, B(5), ['--dry-run']);
  assert.ok(ids(dry.interrupted).includes('T1'), `§11 --dry-run 仍要报告会被中断的任务，实际 ${JSON.stringify(dry.interrupted)}`);
  assert.equal(showTask(p, 'T1', B(5)).task?.status, 'in_progress', '§11 --dry-run 时第 4 步只报告不执行：任务状态不变');
  assert.equal(agentRecord(p, 'A1')?.status, 'active', '§11 --dry-run 时第 4 步只报告不执行：Agent 状态不变');
  assert.equal(dry.git?.wip_snapshot?.created, false, '§11 --dry-run 时第 3 步只报告不执行：不创建 WIP 快照');
  assert.deepEqual(wipRefs(p), [], '§11 --dry-run 不应创建 refs/eng/wip/*');
  assert.deepEqual(userSnapshot(p), before, '§11 --dry-run 不改动工作区、索引、HEAD、分支');

  // --no-wip：不做快照，第 4 步照常
  const noWip = recoverOk(p, B(6), ['--no-wip']);
  assert.equal(noWip.git?.wip_snapshot?.created, false, '§11 带 --no-wip 时不做 WIP 快照');
  assert.deepEqual(wipRefs(p), [], '§11 --no-wip 不应创建 refs/eng/wip/*');
  assert.ok(ids(noWip.interrupted).includes('T1'), '§11 --no-wip 不影响第 4 步：死锁上的任务照常中断');
  assert.equal(showTask(p, 'T1', B(6)).task?.status, 'interrupted', '§11 第 4 步：T1 改为 interrupted');
  assert.deepEqual(userSnapshot(p), before, '§11 --no-wip 同样不改动工作区、索引、HEAD、分支');
  assert.equal(p.read('src/app.js'), dirty, '§11 未提交的内容原样保留');
});

test('R05 存在未提交代码时的安全恢复：合并进行到一半时 recover 如实报告 in_progress_op=merge，且不破坏合并现场', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现首页');
  p.write('src/app.js', 'export const version = "base";\n');
  p.commitAll('baseline');

  // 两个分支改同一行，合并到一半停在冲突上
  p.git(['checkout', '-q', '-b', 'feature']);
  p.write('src/app.js', 'export const version = "feature";\n');
  p.commitAll('feature 分支的改动');
  p.git(['checkout', '-q', 'main']);
  p.write('src/app.js', 'export const version = "main";\n');
  p.commitAll('main 分支的改动');
  const merge = p.git(['merge', 'feature'], { check: false });
  assert.notEqual(merge.code, 0, '测试前置条件：合并应停在冲突上');
  assert.ok(p.exists('.git/MERGE_HEAD'), '测试前置条件：.git/MERGE_HEAD 应存在');

  const conflicted = p.read('src/app.js');
  const mergeHead = p.read('.git/MERGE_HEAD');
  const before = userSnapshot(p);

  const rec = recoverOk(p, B(5));
  assert.equal(rec.git?.in_progress_op, 'merge', '§11 第 2 步 / §9：.git 里有 MERGE_HEAD 时 in_progress_op 应为 merge');
  assert.equal(rec.git?.dirty, true, '§11 第 2 步：合并冲突中的工作区是脏的');

  // 不提交、不清理、不重置：合并现场原样保留
  assert.ok(p.exists('.git/MERGE_HEAD'), '§11 第 3 步“不清理、不重置”：进行到一半的合并不应被中止');
  assert.equal(p.read('.git/MERGE_HEAD'), mergeHead, '§11 第 3 步：MERGE_HEAD 不应变化');
  assert.equal(p.read('src/app.js'), conflicted, '§11 第 3 步：带冲突标记的文件内容不应变化');
  assert.deepEqual(userSnapshot(p), before, '§11 第 3 步 / §9 --wip：不动索引（含未合并条目）、不动工作区、不动分支与 HEAD');
});

// ---------------------------------------------------------------------------
// R06 本地服务停止后的恢复
// ---------------------------------------------------------------------------

/** 模拟开发服务写的心跳文件（规格只规定了 updated_at）。 */
function writeServices(p, updatedAt) {
  p.write(
    '.eng/runtime/services.json',
    `${JSON.stringify(
      {
        updated_at: updatedAt,
        services: [{ name: 'web', pid: 43210, port: 5173, url: 'http://127.0.0.1:5173', status: 'running' }],
      },
      null,
      2,
    )}\n`,
  );
}

const servicesAt = (p, seconds) => recoverOk(p, { ENG_SESSION: 'sess-b', ENG_NOW: atSec(seconds) }).services;

test('R06 本地服务停止后的恢复：runtime/services.json 缺失时 services.fresh=false', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现首页');
  assert.ok(!p.exists('.eng/runtime/services.json'), '测试前置条件：没有服务心跳文件');

  const services = servicesAt(p, 60);
  assert.equal(services?.fresh, false, '§11 第 8 步：没有 runtime/services.json 时 services.fresh=false');
  assert.ok(Array.isArray(services?.services), '§11 services.services 应为数组');
});

test('R06 本地服务停止后的恢复：updated_at 过期（超过 15 秒）时 services.fresh=false', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现首页');
  writeServices(p, atSec(600));

  assert.equal(servicesAt(p, 616)?.fresh, false, '§11 第 8 步：updated_at 在 16 秒前，不算新鲜');
  assert.equal(servicesAt(p, 600 + 3600)?.fresh, false, '§11 第 8 步：updated_at 在一小时前，不算新鲜');
});

test('R06 本地服务停止后的恢复：updated_at 在 15 秒内时 services.fresh=true，心跳停止后变回 false', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '实现首页');
  writeServices(p, atSec(600));

  assert.equal(servicesAt(p, 603)?.fresh, true, '§11 第 8 步：updated_at 在 3 秒前，算新鲜');
  assert.equal(servicesAt(p, 614)?.fresh, true, '§11 第 8 步：updated_at 在 14 秒前，算新鲜');
  // 服务停了：心跳不再更新，时间继续走
  assert.equal(servicesAt(p, 616)?.fresh, false, '§11 第 8 步：服务停止后（16 秒没有心跳）不再新鲜');
  // 服务重新起来
  writeServices(p, atSec(900));
  assert.equal(servicesAt(p, 905)?.fresh, true, '§11 第 8 步：心跳恢复后重新算新鲜');
});

// ---------------------------------------------------------------------------
// R07 开发环境丢失后的恢复
// ---------------------------------------------------------------------------

test('R07 开发环境丢失后的恢复：有 package.json 且 node_modules 被删时，env check 与 recover.env 的 missing 能报告', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  okData(p.run(['env', 'snapshot'], { env: A(1) }), '§12 env snapshot');

  // 没有 package.json：不检查 node_modules
  const noPkg = dataOf(p.run(['env', 'check'], { env: A(2) }), '§12 env check');
  assert.ok(Array.isArray(noPkg.missing), '§12 env check --json → {diffs, missing}：missing 应为数组');
  assert.ok(Array.isArray(noPkg.diffs), '§12 env check --json → {diffs, missing}：diffs 应为数组');
  assert.ok(!mentions(noPkg.missing, 'node_modules'), '§12 missing 只在存在 package.json 时检查 node_modules');

  // 有 package.json 且依赖装好了：不缺
  p.write('package.json', `${JSON.stringify({ name: 'demo-site', private: true, version: '0.0.0' }, null, 2)}\n`);
  p.write('node_modules/demo-dep/package.json', '{"name":"demo-dep","version":"1.0.0"}\n');
  const installed = dataOf(p.run(['env', 'check'], { env: A(3) }), '§12 env check');
  assert.ok(!mentions(installed.missing, 'node_modules'), '§12 node_modules 存在时不应报缺失');

  // 开发环境丢失：node_modules 被删
  p.rm('node_modules');
  const lost = dataOf(p.run(['env', 'check'], { env: A(4) }), '§12 env check（node_modules 被删后）');
  assert.ok(
    mentions(lost.missing, 'node_modules'),
    `§12 存在 package.json 而 node_modules 不在时，env check 的 missing 应报告 node_modules，实际 ${JSON.stringify(lost.missing)}`,
  );

  const rec = recoverOk(p, B(5));
  assert.ok(
    mentions(rec.env?.missing, 'node_modules'),
    `§11 第 7 步：recover.env.missing 应报告 node_modules，实际 ${JSON.stringify(rec.env?.missing)}`,
  );
  assert.ok(Array.isArray(rec.env?.diffs), '§11 recover.env.diffs 应为数组');
});

test(
  'R07 开发环境丢失后的恢复：工具版本与上次 env snapshot 不同时，env check 与 recover.env 的 diffs 能报告',
  { skip: process.platform === 'win32' ? '这个用例用 shell 脚本冒充 pnpm，Windows 上跳过' : false },
  (t) => {
    const p = makeProject();
    t.after(p.cleanup);

    // 在 PATH 最前面放一个假的 pnpm，用它模拟“环境变了”
    const bin = p.scratch('fakebin');
    fs.mkdirSync(bin);
    const setPnpm = (version) => {
      const file = path.join(bin, 'pnpm');
      fs.writeFileSync(file, `#!/bin/sh\necho "${version}"\n`);
      fs.chmodSync(file, 0o755);
    };
    const withPath = (env) => ({ ...env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });

    setPnpm('9.9.9');
    okData(p.run(['env', 'snapshot'], { env: withPath(A(1)) }), '§12 env snapshot');
    const same = dataOf(p.run(['env', 'check'], { env: withPath(A(2)) }), '§12 env check');
    assert.ok(
      !(same.diffs ?? []).some((d) => d?.tool === 'pnpm'),
      `§12 环境没变时 env check 的 diffs 不应包含 pnpm，实际 ${JSON.stringify(same.diffs)}`,
    );

    setPnpm('10.1.2');
    const changed = dataOf(p.run(['env', 'check'], { env: withPath(A(3)) }), '§12 env check（pnpm 版本变化后）');
    const diff = (changed.diffs ?? []).find((d) => d?.tool === 'pnpm');
    assert.ok(diff, `§12 env check --json → diffs:[{tool,was,now}] 应报告 pnpm 的版本变化，实际 ${JSON.stringify(changed.diffs)}`);
    assert.ok(String(diff.was).includes('9.9.9'), `§12 diffs[].was 应是快照里的版本，实际 ${diff.was}`);
    assert.ok(String(diff.now).includes('10.1.2'), `§12 diffs[].now 应是当前版本，实际 ${diff.now}`);

    const rec = recoverOk(p, withPath(B(4)));
    const recDiff = (rec.env?.diffs ?? []).find((d) => d?.tool === 'pnpm');
    assert.ok(recDiff, `§11 第 7 步：recover.env.diffs 应列出与上次 env snapshot 的差异，实际 ${JSON.stringify(rec.env?.diffs)}`);
    assert.ok(String(recDiff.was).includes('9.9.9') && String(recDiff.now).includes('10.1.2'), '§11 recover.env.diffs[] 的 was / now');
  },
);

// ---------------------------------------------------------------------------
// R08 数据库迁移状态检查
// ---------------------------------------------------------------------------

test('R08 数据库迁移状态检查：db set 之后 db show 与 recover.db 能读回，之后保存的检查点清单里带上 db', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '询盘表迁移');
  const migratedAt = at(1);
  const backupAt = at(2);
  okData(
    p.run(
      ['db', 'set', '--migration-version', DB_VERSION, '--migrated-at', migratedAt, '--backup-at', backupAt, '--note', '询盘表迁移完成'],
      { env: A(3) },
    ),
    '§12 db set',
  );

  const show = okData(p.run(['db', 'show'], { env: A(4) }), '§12 db show');
  for (const [label, value] of [
    ['--migration-version', DB_VERSION],
    ['--migrated-at', migratedAt],
    ['--backup-at', backupAt],
    ['--note', '询盘表迁移完成'],
  ]) {
    assert.ok(mentions(show, value), `§12 db show 应能读回 db set 的 ${label}（${value}），实际 ${JSON.stringify(show)}`);
  }
  assert.ok(mentions(p.readJson('.eng/state.json').db, DB_VERSION), '§2.2 快照 state.json 的 db 应记录迁移版本');

  // 新会话恢复时能看到数据库迁移状态
  const rec = recoverOk(p, B(10));
  assert.ok(mentions(rec.db, DB_VERSION), `§11 recover.db 应带回迁移版本，实际 ${JSON.stringify(rec.db)}`);
  assert.ok(mentions(rec.db, migratedAt), `§11 recover.db 应带回迁移时间，实际 ${JSON.stringify(rec.db)}`);
  assert.ok(mentions(rec.db, backupAt), `§11 recover.db 应带回备份时间，实际 ${JSON.stringify(rec.db)}`);

  // 之后保存的检查点清单带上 db
  const saved = okData(p.run(['checkpoint', 'save', '--note', '迁移之后'], { env: B(11) }), '§9 checkpoint save');
  assert.match(String(saved.checkpoint?.id), CP_ID, '§9 checkpoint save --json → {checkpoint:<清单>,…}');
  assert.ok(mentions(saved.checkpoint.db, DB_VERSION), `§9 清单的 db 应带上数据库迁移状态，实际 ${JSON.stringify(saved.checkpoint.db)}`);
  const onDisk = p.readJson(`.eng/checkpoints/${saved.checkpoint.id}.json`);
  assert.ok(mentions(onDisk.db, DB_VERSION), '§9 写到 .eng/checkpoints/ 的清单同样带上 db');
});

// ---------------------------------------------------------------------------
// R09 损坏状态文件的恢复
// ---------------------------------------------------------------------------

const SEEDED = ['T1', 'T2', 'T3'];
const TORN = '{"seq":999,"ts":"2026-01-01T00:0';

function seedTasks(p) {
  addTask(p, 'T1', '实现产品列表页', ['--priority', 'P1'], A(1));
  addTask(p, 'T2', '产品列表页联调', ['--deps', 'T1'], A(1));
  addTask(p, 'T3', '实现询盘表单', [], A(1));
}

/** 把事件日志的第 index 行改坏：内容变了但 hash 没变，哈希链在这里断开。返回总行数。 */
function corruptEventLine(p, index) {
  const lines = eventLines(p.root);
  assert.ok(lines.length > index, `测试前置条件：事件日志至少要有 ${index + 1} 行，实际 ${lines.length} 行`);
  const ev = JSON.parse(lines[index]);
  ev.data = { ...(ev.data ?? {}), tampered_by_test: true };
  lines[index] = JSON.stringify(ev);
  p.write('.eng/events.jsonl', `${lines.join('\n')}\n`);
  return lines.length;
}

function assertLogWellFormed(p, what) {
  const text = p.read('.eng/events.jsonl');
  assert.ok(text.endsWith('\n'), `${what}：事件日志应以完整的一行结尾`);
  assert.ok(!text.includes(TORN), `${what}：半行应已被截掉`);
  for (const line of text.split('\n').filter(Boolean)) {
    assert.doesNotThrow(() => JSON.parse(line), `${what}：事件日志的每一行都应是完整的 JSON`);
  }
}

test('R09 损坏状态文件的恢复：state.json 被截断成非法 JSON → verify 报 state_unparseable，读状态时自愈', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  seedTasks(p);

  const good = p.read('.eng/state.json');
  const events = p.read('.eng/events.jsonl');
  const bad = good.slice(0, Math.floor(good.length / 2));
  assert.throws(() => JSON.parse(bad), '测试前置条件：截断后的 state.json 应是非法 JSON');
  p.write('.eng/state.json', bad);

  verifyFails(p, 'state_unparseable', '§10 state.json 解析失败', A(2));
  assert.equal(p.read('.eng/state.json'), bad, '§10 verify 不修改任何文件（state.json）');
  assert.equal(p.read('.eng/events.jsonl'), events, '§10 verify 不修改任何文件（events.jsonl）');
  assert.deepEqual(quarantineFiles(p), [], '§10 verify 不修改任何文件（不应产生 quarantine/）');

  // 任何读状态的命令都会从事件重建快照
  assertTasksPresent(p, SEEDED, A(3), '§3 state.json 解析失败时读状态自动从事件重建');
  assert.ok(quarantineFiles(p).length >= 1, '§3 自动重建时坏的 state.json 应移到 quarantine/');
  verifyOk(p, '§3 自愈之后', A(4));
  if (p.read('.eng/events.jsonl') === events) {
    assert.equal(p.read('.eng/state.json'), good, '§2.2 同一事件序列重放出的 state.json 必须逐字节相同');
  }
});

test('R09 损坏状态文件的恢复：state.json 被删除 → verify 报 state_missing，repair 重建快照', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  seedTasks(p);

  const good = p.read('.eng/state.json');
  const events = p.read('.eng/events.jsonl');
  p.rm('.eng/state.json');

  verifyFails(p, 'state_missing', '§10 state.json 缺失', A(2));
  assert.ok(!p.exists('.eng/state.json'), '§10 verify 不修改任何文件（不应替你重建 state.json）');
  assert.equal(p.read('.eng/events.jsonl'), events, '§10 verify 不修改任何文件（events.jsonl）');

  const rep = okData(p.run(['repair'], { env: A(3) }), '§10 repair');
  assert.ok(Array.isArray(rep.actions) && rep.actions.length > 0, `§10 repair --json → {actions:[…]}：重建快照应记在 actions 里，实际 ${JSON.stringify(rep.actions)}`);
  assert.ok(p.exists('.eng/state.json'), '§10 repair 应重建快照');
  verifyOk(p, '§10 repair 之后', A(4));
  assertTasksPresent(p, SEEDED, A(4), '§10 repair 之后');
  if (p.read('.eng/events.jsonl') === events) {
    assert.equal(p.read('.eng/state.json'), good, '§2.2 同一事件序列重放出的 state.json 必须逐字节相同');
  }
});

test('R09 损坏状态文件的恢复：events.jsonl 末尾有半行 → verify 只报 torn_tail，写命令隔离原文件、截掉半行后继续', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  seedTasks(p);

  const before = p.read('.eng/events.jsonl');
  assert.ok(before.endsWith('\n'), '§3 追加的是整行：完好的事件日志应以换行结尾');
  fs.appendFileSync(p.abs('.eng/events.jsonl'), TORN);

  verifyFails(p, 'torn_tail', '§10 日志最后一行是半行', A(2));
  assert.equal(p.read('.eng/events.jsonl'), before + TORN, '§3 verify 只报告 torn_tail，不修改日志');
  assert.deepEqual(quarantineFiles(p), [], '§10 verify 不修改任何文件（不应产生 quarantine/）');

  // 下一条写命令：先复制原文件到 quarantine/，截掉半行再继续
  addTask(p, 'T9', '半行之后新增的任务', [], A(3));
  assert.ok(quarantineFiles(p).length >= 1, '§3 写命令遇到半行时先把原文件复制到 quarantine/');
  assertLogWellFormed(p, '§3 写命令截掉半行之后');
  assert.ok(p.read('.eng/events.jsonl').startsWith(before), '§2 事件日志只增不改：原有的完整事件应原样保留');
  verifyOk(p, '§3 写命令自愈之后', A(4));
  assertTasksPresent(p, [...SEEDED, 'T9'], A(4), '§3 写命令自愈之后');
});

test('R09 损坏状态文件的恢复：events.jsonl 末尾有半行 → repair 截掉半行', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  seedTasks(p);

  const before = p.read('.eng/events.jsonl');
  fs.appendFileSync(p.abs('.eng/events.jsonl'), TORN);
  verifyFails(p, 'torn_tail', '§10 日志最后一行是半行', A(2));

  const rep = okData(p.run(['repair'], { env: A(3) }), '§10 repair');
  assert.ok(Array.isArray(rep.actions) && rep.actions.length > 0, `§10 repair --json → {actions:[…]}：截掉半行应记在 actions 里，实际 ${JSON.stringify(rep.actions)}`);
  assertLogWellFormed(p, '§10 repair 截掉半行之后');
  assert.ok(p.read('.eng/events.jsonl').startsWith(before), '§2 事件日志只增不改：原有的完整事件应原样保留');
  verifyOk(p, '§10 repair 之后', A(4));
  assertTasksPresent(p, SEEDED, A(4), '§10 repair 之后');
});

test('R09 损坏状态文件的恢复：快照被删且日志末尾有半行时，recover 第 1 步自愈并记下做了什么', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  seedTasks(p);

  p.rm('.eng/state.json');
  fs.appendFileSync(p.abs('.eng/events.jsonl'), TORN);

  const rec = recoverOk(p, B(5));
  assert.ok(
    Array.isArray(rec.integrity?.repaired) && rec.integrity.repaired.length > 0,
    `§11 第 1 步：能自愈的自愈（半行、快照）并记下做了什么，integrity.repaired 不应为空，实际 ${JSON.stringify(rec.integrity)}`,
  );
  assertLogWellFormed(p, '§11 recover 自愈之后');
  verifyOk(p, '§11 recover 自愈之后', B(6));
  assertTasksPresent(p, SEEDED, B(6), '§11 recover 自愈之后');
});

/** 做过 checkpoint save --commit 之后，把事件日志中段的一行改坏。返回提交里那份日志的事件条数。 */
function seedMidChainCorruption(p) {
  seedTasks(p);
  const saved = okData(
    p.run(['checkpoint', 'save', '--note', '损坏之前的检查点', '--commit'], { env: A(2) }),
    '§9 checkpoint save --commit',
  );
  assert.equal(saved.git_written, true, '§9 --commit 应写入 Git（后面的修复要从 Git 里取完好的日志）');
  const committed = p.git(['show', 'HEAD:.eng/events.jsonl'], { check: false });
  assert.equal(committed.code, 0, '§9 --commit 用 git add -A 提交，§2 入库的 .eng/events.jsonl 应在提交里');
  const committedCount = committed.stdout.split('\n').filter(Boolean).length;
  addTask(p, 'T4', '提交之后才加的任务', [], A(3));

  const total = corruptEventLine(p, 1);
  assert.ok(total >= 3 && committedCount >= 2, `测试前置条件：被改坏的第 2 行应在日志中段且在已提交的范围内（共 ${total} 行，已提交 ${committedCount} 行）`);
  return committedCount;
}

test('R09 损坏状态文件的恢复：events.jsonl 中段被改坏 → verify 报 chain_broken，其它命令退出码 3，repair 从 Git 里完好的日志恢复', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  const committedCount = seedMidChainCorruption(p);

  verifyFails(p, 'chain_broken', '§10 日志中段哈希链断裂', A(4));
  for (const args of [['task', 'list'], ['status'], ['task', 'add', '--id', 'TX', '--title', '不应被写入']]) {
    const r = p.run(args, { env: A(4) });
    assert.equal(r.code, 3, `§3 日志中段哈希链断裂时所有命令拒绝执行并退出码 3（eng ${args.join(' ')}）${describeRun(r)}`);
  }

  const rep = okData(p.run(['repair'], { env: A(5) }), '§10 repair');
  assert.ok(Array.isArray(rep.actions) && rep.actions.length > 0, '§10 repair --json → {actions:[…]} 应记下做了什么');
  assert.ok(Object.hasOwn(rep, 'restored_from'), '§10 repair --json 应含 restored_from');
  assert.ok(
    rep.restored_from !== null && rep.restored_from !== '',
    `§10 中段损坏时 repair 应从一份完好的日志恢复并在 restored_from 里写明来源，实际 ${JSON.stringify(rep.restored_from)}`,
  );
  assert.ok(Object.hasOwn(rep, 'lost_after_seq'), '§10 repair --json 应含 lost_after_seq');
  assert.equal(
    rep.lost_after_seq,
    committedCount,
    `§10 恢复到 Git 里那份日志的最后一个 seq（${committedCount}），其后的事件丢失：lost_after_seq 应为 ${committedCount}`,
  );

  assert.equal(parsedEvents(p).at(-1)?.type, 'repair.restored', '§10 恢复后追加一条 repair.restored 事件');
  assert.ok(quarantineFiles(p).length >= 1, '§10 日志中段损坏时把坏文件移入 quarantine/');
  verifyOk(p, '§10 repair 之后', A(6));
  assertTasksPresent(p, SEEDED, A(6), '§10 repair 之后（提交里已有的任务）');
});

test('R09 损坏状态文件的恢复：events.jsonl 中段被改坏时 recover 调用同样的修复逻辑，不必先手工 repair', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  seedMidChainCorruption(p);

  const rec = recoverOk(p, B(5));
  assert.ok(
    Array.isArray(rec.integrity?.repaired) && rec.integrity.repaired.length > 0,
    `§11 第 1 步：需要 repair 的调用同样的逻辑并记下做了什么，integrity.repaired 不应为空，实际 ${JSON.stringify(rec.integrity)}`,
  );
  assert.ok(
    parsedEvents(p).some((e) => e.type === 'repair.restored'),
    '§10/§11 恢复日志后应追加一条 repair.restored 事件',
  );
  verifyOk(p, '§11 recover 修复之后', B(6));
  assertTasksPresent(p, SEEDED, B(6), '§11 recover 修复之后（提交里已有的任务）');
});

test('R09 损坏状态文件的恢复：中段损坏且没有任何完好副本时 repair / recover 退出码 3，repair --from <完好副本> 可恢复', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  seedTasks(p);

  const intact = p.read('.eng/events.jsonl');
  const copy = p.scratch('events-good-copy.jsonl');
  fs.writeFileSync(copy, intact);

  // 改坏第一行：没有 Git、没有检查点标签，也没有任何完好的前缀可用
  const total = corruptEventLine(p, 0);
  assert.ok(total >= 2, '测试前置条件：日志至少两行，第一行不是末尾');

  verifyFails(p, 'chain_broken', '§10 日志哈希链断裂', A(2));

  const rep = p.run(['repair'], { env: A(3) });
  assert.equal(rep.code, 3, `§10 repair 修不好时退出码 3${describeRun(rep)}`);
  const rec = p.run(['recover'], { env: B(4) });
  assert.equal(rec.code, 3, `§11 状态损坏且修不好时 recover 退出码 3${describeRun(rec)}`);

  const fixed = okData(p.run(['repair', '--from', copy], { env: A(5) }), '§10 repair --from <完好的日志>');
  assert.ok(
    Object.hasOwn(fixed, 'restored_from') && fixed.restored_from !== null && fixed.restored_from !== '',
    `§10 repair --from 应在 restored_from 里写明来源，实际 ${JSON.stringify(fixed.restored_from)}`,
  );
  assert.ok(Object.hasOwn(fixed, 'lost_after_seq'), '§10 repair --json 应含 lost_after_seq');
  assert.equal(parsedEvents(p).at(-1)?.type, 'repair.restored', '§10 恢复后追加一条 repair.restored 事件');
  assert.ok(quarantineFiles(p).length >= 1, '§10 日志中段损坏时把坏文件移入 quarantine/');
  verifyOk(p, '§10 repair --from 之后', A(6));
  assertTasksPresent(p, SEEDED, A(6), '§10 repair --from 之后');
});

// ---------------------------------------------------------------------------
// R10 Git 检查点恢复
// ---------------------------------------------------------------------------

test('R10 Git 检查点恢复：checkpoint save --commit 后继续改文件，verify 通过并给出 drift，restore 到新目录且不动当前工作区', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '首页');
  p.write('src/a.txt', 'a-v1\n');
  p.write('src/b.txt', 'b-v1\n');
  const baseHead = head(p);

  const saved = okData(p.run(['checkpoint', 'save', '--note', '里程碑一', '--commit'], { env: A(1) }), '§9 checkpoint save --commit');
  const cp = saved.checkpoint;
  assert.ok(cp !== null && typeof cp === 'object', '§9 checkpoint save --json → {checkpoint:<清单>, git_written, commit, wip_commit}');
  const id = String(cp.id);
  assert.match(id, CP_ID, '§9 检查点 ID 形如 CP-000001');
  assert.equal(saved.git_written, true, '§9 Git 写入成功时 git_written=true');
  assert.equal(cp.note, '里程碑一', '§9 清单 note');
  assert.equal(cp.saved_at, at(1), '§9 清单 saved_at 应取 ENG_NOW');
  assert.equal(cp.git?.available, true, '§9 清单 git.available');
  assert.equal(cp.git?.base_head, baseHead, '§9 清单 git.base_head 是保存前的 HEAD');
  assert.equal(cp.git?.commit_requested, true, '§9 清单 git.commit_requested');
  assert.equal(cp.git?.tag, `cp/${id}`, '§9 清单 git.tag 形如 cp/CP-000001');
  assert.equal(cp.git?.write_error, null, '§9 Git 写入成功时 git.write_error 为 null');

  // 清单文件与它自身的哈希
  assert.ok(p.exists(`.eng/checkpoints/${id}.json`), `§2 清单写在 .eng/checkpoints/${id}.json`);
  const { sha256: recorded, ...rest } = p.readJson(`.eng/checkpoints/${id}.json`);
  assert.equal(recorded, sha256(canonical(rest)), '§9 清单的 sha256 = 去掉本字段后的 canonical 内容的 sha256（canonical 见 §2.1）');

  // 提交与标签
  const tagCommit = rev(p, `refs/tags/cp/${id}^{commit}`);
  assert.ok(tagCommit, `§9 --commit 应打标签 cp/${id}`);
  assert.match(String(saved.commit), HEX40, '§9 --json 的 commit 是用标签解析出的提交');
  assert.equal(saved.commit, tagCommit, '§9 --json 的 commit 应等于标签 cp/<ID> 指向的提交');
  assert.equal(saved.wip_commit, null, '§9 没带 --wip 时 wip_commit 为 null');
  assert.equal(head(p), tagCommit, '§9 --commit 在当前分支上提交：HEAD 即标签指向的提交');
  assert.notEqual(tagCommit, baseHead, '§9 有改动时 --commit 应产生新的提交');
  assert.equal(
    p.git(['log', '-1', '--format=%s', tagCommit]).stdout.trim(),
    `checkpoint(${id}): 里程碑一`,
    '§9 提交信息形如 checkpoint(CP-000001): <note>',
  );
  assert.equal(showAt(p, `cp/${id}`, 'src/a.txt'), 'a-v1\n', '§9 --commit 用 git add -A：未跟踪的文件也在检查点提交里');

  // 刚保存：没有漂移的提交
  const v0 = okData(p.run(['checkpoint', 'verify', id], { env: A(2) }), '§9 checkpoint verify');
  assert.equal(v0.id, id, '§9 checkpoint verify --json → {id, ok, problems, drift}');
  assert.equal(v0.ok, true, '§9 完好的检查点 verify 应通过');
  assert.deepEqual(v0.problems, [], '§9 完好的检查点 problems 为空');
  assert.equal(v0.drift?.commits_since, 0, '§9 drift.commits_since：检查点之后还没有新提交');

  // 继续改：一个新提交，加上未提交的修改与新文件
  p.write('src/b.txt', 'b-v2\n');
  p.git(['add', 'src/b.txt']);
  p.git(['commit', '-q', '-m', '检查点之后的提交']);
  p.write('src/a.txt', 'a-v2 未提交\n');
  p.write('src/c.txt', 'c 检查点之后的新文件\n');

  const v1 = okData(p.run(['checkpoint', 'verify', id], { env: A(3) }), '§9 checkpoint verify（继续改文件之后）');
  assert.equal(v1.ok, true, '§9 检查点之后继续改文件不算校验失败');
  assert.ok(v1.drift !== null && typeof v1.drift === 'object', '§9 verify 应给出漂移 {commits_since, dirty_files}');
  assert.equal(v1.drift.commits_since, 1, '§9 drift.commits_since：检查点之后有 1 个新提交');
  assert.ok(Object.hasOwn(v1.drift, 'dirty_files'), '§9 drift 应含 dirty_files');
  assert.ok(countOf(v1.drift.dirty_files) >= 2, `§9 drift.dirty_files 应反映未提交的文件（至少 src/a.txt 与 src/c.txt），实际 ${JSON.stringify(v1.drift.dirty_files)}`);
  const vLatest = okData(p.run(['checkpoint', 'verify', '--latest'], { env: A(3) }), '§9 checkpoint verify --latest');
  assert.equal(vLatest.id, id, '§9 --latest 校验最新的检查点');
  assert.equal(vLatest.ok, true, '§9 --latest 校验通过');

  // 恢复到新目录
  const to = p.scratch('restored-checkpoint');
  const before = fullSnapshot(p);
  okData(p.run(['checkpoint', 'restore', id, '--to', to], { env: B(5) }), '§9 checkpoint restore');
  assert.equal(readOrNull(path.join(to, 'src/a.txt')), 'a-v1\n', '§9 restore 释放的是检查点当时的内容（src/a.txt）');
  assert.equal(readOrNull(path.join(to, 'src/b.txt')), 'b-v1\n', '§9 restore 释放的是检查点当时的内容（src/b.txt）');
  assert.ok(fs.existsSync(path.join(to, 'README.md')), '§9 restore 释放检查点里的全部文件（README.md）');
  assert.ok(!fs.existsSync(path.join(to, 'src/c.txt')), '§9 检查点之后才有的文件不应出现在恢复目录里');
  assert.ok(
    fs.existsSync(path.join(to, '.eng', 'checkpoints', `${id}.json`)),
    '§9 顺序是先写清单文件和事件、再做 Git 操作：检查点提交里应包含它自己的清单',
  );

  // 当前工作区不被改动
  assert.deepEqual(fullSnapshot(p), before, '§9 restore 是只读操作，绝不改动当前工作区（Git 状态与 .eng/ 状态文件都不变）');
  assert.equal(p.read('src/a.txt'), 'a-v2 未提交\n', '§9 restore 不改动当前工作区的文件');
  assert.equal(p.read('src/c.txt'), 'c 检查点之后的新文件\n', '§9 restore 不改动当前工作区的文件');

  // --to 必须不存在或为空目录
  const occupied = p.scratch('occupied');
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, 'keep.txt'), '已有内容\n');
  const refused = p.run(['checkpoint', 'restore', id, '--to', occupied], { env: B(6) });
  assert.notEqual(refused.code, 0, `§9 restore 的 --to 必须不存在或为空目录，非空目录应被拒绝${describeRun(refused)}`);
  assert.deepEqual(fs.readdirSync(occupied), ['keep.txt'], '§9 被拒绝的 restore 不应往目标目录里写东西');
  assert.equal(fs.readFileSync(path.join(occupied, 'keep.txt'), 'utf8'), '已有内容\n', '§9 被拒绝的 restore 不应改动目标目录里已有的文件');
});

test('R10 Git 检查点恢复：--wip 检查点不动索引 / 工作区 / 分支，restore 取回当时未提交的内容', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '首页');
  p.write('src/a.txt', 'a-v1\n');
  p.commitAll('baseline');

  p.write('src/a.txt', 'a-wip 未提交\n');
  p.write('src/draft.txt', '草稿\n');
  p.write('src/staged.txt', '已暂存\n');
  p.git(['add', 'src/staged.txt']);
  const before = userSnapshot(p);

  const saved = okData(p.run(['checkpoint', 'save', '--note', '临时保全', '--wip'], { env: A(1) }), '§9 checkpoint save --wip');
  const id = String(saved.checkpoint?.id);
  assert.match(id, CP_ID, '§9 检查点 ID 形如 CP-000001');
  assert.equal(saved.git_written, true, '§9 Git 写入成功时 git_written=true');
  assert.equal(saved.commit, null, '§9 没带 --commit 时 commit 为 null');
  assert.equal(saved.checkpoint.git?.commit_requested, false, '§9 清单 git.commit_requested');
  assert.equal(saved.checkpoint.git?.wip_requested, true, '§9 清单 git.wip_requested');
  assert.equal(saved.checkpoint.git?.wip_ref, `refs/eng/wip/${id}`, '§9 清单 git.wip_ref 形如 refs/eng/wip/CP-000001');

  const wip = rev(p, `refs/eng/wip/${id}`);
  assert.ok(wip, `§9 --wip 应创建 refs/eng/wip/${id}`);
  assert.equal(saved.wip_commit, wip, '§9 --json 的 wip_commit 应等于 refs/eng/wip/<ID> 指向的提交');
  assert.equal(rev(p, `${wip}^`), before.head, '§9 --wip：commit-tree 的父提交是 HEAD');
  assert.deepEqual(userSnapshot(p), before, '§9 --wip 不动索引、不动工作区、不动分支');
  assert.equal(showAt(p, wip, 'src/a.txt'), 'a-wip 未提交\n', '§9 --wip 快照包含已修改的文件');
  assert.equal(showAt(p, wip, 'src/draft.txt'), '草稿\n', '§9 --wip 快照包含未跟踪的文件');
  assert.equal(showAt(p, wip, 'src/staged.txt'), '已暂存\n', '§9 --wip 快照包含已暂存的文件');

  // 继续改
  p.write('src/a.txt', 'a-later\n');
  p.rm('src/draft.txt');

  const v = okData(p.run(['checkpoint', 'verify', id], { env: A(2) }), '§9 checkpoint verify（WIP 检查点）');
  assert.equal(v.ok, true, '§9 WIP ref 能解析到存在的对象时 verify 通过');

  const to = p.scratch('restored-wip');
  okData(p.run(['checkpoint', 'restore', id, '--to', to], { env: B(3) }), '§9 checkpoint restore（优先 WIP ref）');
  assert.equal(readOrNull(path.join(to, 'src/a.txt')), 'a-wip 未提交\n', '§9 restore 优先用 WIP ref：取回保存时未提交的修改');
  assert.equal(readOrNull(path.join(to, 'src/draft.txt')), '草稿\n', '§9 restore 优先用 WIP ref：取回保存时未跟踪的文件');
  assert.equal(p.read('src/a.txt'), 'a-later\n', '§9 restore 绝不改动当前工作区');
  assert.ok(!p.exists('src/draft.txt'), '§9 restore 绝不改动当前工作区（已删除的文件不会被放回来）');

  // WIP ref 丢了：校验不过
  p.git(['update-ref', '-d', `refs/eng/wip/${id}`]);
  const bad = p.run(['checkpoint', 'verify', id], { env: A(4) });
  assert.equal(bad.code, 5, `§9 清单要求过 WIP 而 ref 解析不到时 checkpoint verify 退出码 5${describeRun(bad)}`);
  assert.ok(
    problemCodes(bad).includes('checkpoint_wip_missing'),
    `§9 错误码应为 checkpoint_wip_missing，实际 ${JSON.stringify(problemCodes(bad))}`,
  );
});

test('R10 Git 检查点恢复：检查点被破坏时 checkpoint verify 退出码 5，recover 如实报告但不因此失败', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '首页');
  p.write('src/a.txt', 'a-v1\n');
  const saved = okData(p.run(['checkpoint', 'save', '--note', '里程碑', '--commit'], { env: A(1) }), '§9 checkpoint save --commit');
  const id = String(saved.checkpoint?.id);
  assert.match(id, CP_ID, '§9 检查点 ID 形如 CP-000001');
  const tagCommit = rev(p, `refs/tags/cp/${id}^{commit}`);
  assert.ok(tagCommit, `§9 --commit 应打标签 cp/${id}`);

  // 标签被删
  p.git(['tag', '-d', `cp/${id}`]);
  const noTag = p.run(['checkpoint', 'verify', id], { env: A(2) });
  assert.equal(noTag.code, 5, `§9 清单要求过提交而标签解析不到时 checkpoint verify 退出码 5${describeRun(noTag)}`);
  assert.ok(
    problemCodes(noTag).includes('checkpoint_tag_missing'),
    `§9 错误码应为 checkpoint_tag_missing，实际 ${JSON.stringify(problemCodes(noTag))}`,
  );

  // recover 第 6 步校验最新检查点：如实报告，但本身不失败
  const rec = recoverOk(p, B(3), ['--no-wip']);
  assert.equal(idOf(rec.checkpoint?.latest), id, '§11 第 6 步：校验的是最新的检查点（带 --no-wip，没有新建检查点）');
  assert.equal(rec.checkpoint?.ok, false, '§11 第 6 步：最新检查点校验不过时 checkpoint.ok=false');
  assert.ok(
    (rec.checkpoint?.problems ?? []).some((x) => x?.code === 'checkpoint_tag_missing'),
    `§11 checkpoint.problems 应包含 checkpoint_tag_missing，实际 ${JSON.stringify(rec.checkpoint?.problems)}`,
  );

  // 把标签补回去：恢复完好
  p.git(['tag', `cp/${id}`, tagCommit]);
  const restored = okData(p.run(['checkpoint', 'verify', id], { env: A(4) }), '§9 checkpoint verify（标签补回之后）');
  assert.equal(restored.ok, true, '§9 标签能解析到存在的对象时 verify 通过');

  // 清单内容被改
  const file = `.eng/checkpoints/${id}.json`;
  const mf = p.readJson(file);
  mf.note = '被改过的备注';
  p.write(file, `${JSON.stringify(mf, null, 2)}\n`);
  const badHash = p.run(['checkpoint', 'verify', id], { env: A(5) });
  assert.equal(badHash.code, 5, `§9 清单内容与 sha256 对不上时 checkpoint verify 退出码 5${describeRun(badHash)}`);
  assert.ok(
    problemCodes(badHash).includes('checkpoint_hash_mismatch'),
    `§9 错误码应为 checkpoint_hash_mismatch，实际 ${JSON.stringify(problemCodes(badHash))}`,
  );
  verifyFails(p, 'checkpoint_hash_mismatch', '§10 verify 也核对检查点清单的哈希', A(5));

  // 清单文件丢失
  p.rm(file);
  const noFile = p.run(['checkpoint', 'verify', id], { env: A(6) });
  assert.equal(noFile.code, 5, `§9 清单文件丢失时 checkpoint verify 退出码 5${describeRun(noFile)}`);
  assert.ok(
    problemCodes(noFile).includes('checkpoint_file_missing'),
    `§9 错误码应为 checkpoint_file_missing，实际 ${JSON.stringify(problemCodes(noFile))}`,
  );
  verifyFails(p, 'checkpoint_file_missing', '§10 verify 也检查检查点清单文件是否存在', A(6));
});

// ---------------------------------------------------------------------------
// R11 本地备份恢复
// ---------------------------------------------------------------------------

const APP_COMMITTED = 'export const version = 1;\n';
const APP_UNCOMMITTED = 'export const version = 2; // 未提交\n';
const UNTRACKED = 'export const draft = true;\n';

/**
 * 备份前的项目：有提交与 cp/ 标签、有 WIP ref、有未提交的修改与未跟踪文件、有任务锁与服务心跳、
 * 还有几份密钥文件（在 WIP 快照之后才创建，保证它们不在任何 Git 对象里）。
 */
function seedBackupProject(p) {
  addTask(p, 'T1', '产品详情页');
  addTask(p, 'T2', '询盘邮件通知', ['--deps', 'T1']);
  p.write('src/app.js', APP_COMMITTED);
  const cp1 = okData(p.run(['checkpoint', 'save', '--note', '备份前基线', '--commit'], { env: A(1) }), '§9 checkpoint save --commit');
  assert.equal(cp1.git_written, true, '§9 --commit 应写入 Git');

  claimOk(p, 'T1', 'A1', A(2)); // 产生任务锁：locks/ 不应进备份
  p.write('src/app.js', APP_UNCOMMITTED);
  p.write('src/untracked.js', UNTRACKED);
  const cp2 = okData(p.run(['checkpoint', 'save', '--note', '未提交内容保全', '--wip'], { env: A(3) }), '§9 checkpoint save --wip');
  assert.equal(cp2.git_written, true, '§9 --wip 应写入 Git');

  p.write('.env', 'PAYMENT_SECRET=do-not-backup\n');
  p.write('.env.production', 'DB_PASSWORD=do-not-backup\n');
  p.write('.env.example', 'PAYMENT_SECRET=\n');
  p.write('certs/server.pem', '-----BEGIN FAKE PRIVATE KEY-----\ndo-not-backup\n');
  writeServices(p, at(3)); // runtime/ 不应进备份

  return {
    cp1: String(cp1.checkpoint.id),
    cp2: String(cp2.checkpoint.id),
    tagCommit: cp1.commit,
    wipCommit: cp2.wip_commit,
    head: head(p),
  };
}

/** backup create，并返回 <dest>/<project_id>/BK-<YYYYMMDD-HHMMSS>/ 的路径。 */
function createBackup(p, dest, env) {
  okData(p.run(['backup', 'create', '--dest', dest, '--label', 'nightly'], { env }), '§12.2 backup create');
  const projDir = path.join(dest, 'test-proj');
  assert.ok(fs.existsSync(projDir), '§12.2 备份生成在 <dest>/<project_id>/ 之下');
  const names = fs.readdirSync(projDir).filter((n) => /^BK-\d{8}-\d{6}$/.test(n));
  assert.equal(names.length, 1, `§12.2 备份目录名形如 BK-<YYYYMMDD-HHMMSS>，实际目录 ${JSON.stringify(fs.readdirSync(projDir))}`);
  return path.join(projDir, names[0]);
}

test('R11 本地备份恢复：backup create → verify 通过 → 篡改后 verify 退出码 5 → 用未篡改的备份 restore 到新目录', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  const seed = seedBackupProject(p);
  const bk = createBackup(p, p.scratch('backups'), A(30));

  // 备份记录写入状态
  assert.ok(
    parsedEvents(p).some((e) => e.type === 'backup.created'),
    '§12.2 备份记录写入状态（事件 backup.created）',
  );
  assert.ok(Object.keys(p.readJson('.eng/state.json').backups ?? {}).length >= 1, '§2.2 / §12.2 快照的 backups 应有这次备份的记录');

  // 完好的备份通过校验
  const good = okData(p.run(['backup', 'verify', bk], { env: A(31) }), '§12.2 backup verify（完好的备份）');
  assert.equal(good.ok, true, '§12.2 backup verify --json → {ok, problems}：完好时 ok=true');
  assert.deepEqual(good.problems, [], '§12.2 完好的备份 problems 为空');

  // 篡改副本里的一个文件
  const tampered = p.scratch('backup-tampered-file');
  fs.cpSync(bk, tampered, { recursive: true });
  fs.appendFileSync(path.join(tampered, 'worktree.tar.gz'), 'tampered-by-test');
  const bad = p.run(['backup', 'verify', tampered], { env: A(32) });
  assert.equal(bad.code, 5, `§12.2 备份里的文件被篡改后 backup verify 应退出码 5（逐个文件重算哈希）${describeRun(bad)}`);

  // 篡改清单本身
  const tampered2 = p.scratch('backup-tampered-manifest');
  fs.cpSync(bk, tampered2, { recursive: true });
  const manifestFile = path.join(tampered2, 'MANIFEST.json');
  const mf = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  mf.label = '被改过的标签';
  fs.writeFileSync(manifestFile, `${JSON.stringify(mf, null, 2)}\n`);
  const bad2 = p.run(['backup', 'verify', tampered2], { env: A(33) });
  assert.equal(bad2.code, 5, `§12.2 MANIFEST.json 被改后 backup verify 应退出码 5（核对清单自身的哈希）${describeRun(bad2)}`);

  // 用未篡改的备份恢复到新目录
  const to = p.scratch('restored');
  const before = fullSnapshot(p);
  const res = okData(p.run(['backup', 'restore', bk, '--to', to], { env: B(40) }), '§12.2 backup restore');
  assert.equal(res.verify_ok, true, '§12.2 restore 最后在新目录里跑 verify：verify_ok 应为 true');
  assert.deepEqual(res.problems, [], '§12.2 restore --json 的 problems 应为空');
  assert.equal(res.git_head, seed.head, '§12.2 restore --json 的 git_head 应是备份时的 HEAD');
  assert.ok(fs.existsSync(to), '§12.2 restore 应创建 --to 指定的目录');
  assert.equal(fs.realpathSync(String(res.restored_to)), fs.realpathSync(to), '§12.2 restore --json 的 restored_to 应是 --to 指定的目录');

  // Git 提交、cp/ 标签、refs/eng/* 都在
  const g = (args) => gitIn(to, args, { check: false }).stdout.trim();
  assert.equal(g(['rev-parse', 'HEAD']), seed.head, '§12.2 git clone repo.bundle：恢复目录的 HEAD 应是备份时的提交');
  assert.equal(
    g(['rev-parse', '--verify', '--quiet', `refs/tags/cp/${seed.cp1}^{commit}`]),
    seed.tagCommit,
    '§12.2 restore 要把 bundle 里的标签取回：cp/<ID> 应在且指向原来的提交',
  );
  assert.equal(
    g(['rev-parse', '--verify', '--quiet', `refs/eng/wip/${seed.cp2}`]),
    seed.wipCommit,
    '§12.2 restore 要把 bundle 里的 refs/eng/* 取回：refs/eng/wip/<ID> 应在且指向原来的提交',
  );

  // 未提交的工作在；密钥不在，.env.example 在
  assert.equal(readOrNull(path.join(to, 'src/app.js')), APP_UNCOMMITTED, '§12.2 解开 worktree.tar.gz：已修改未提交的文件应是备份时的内容');
  assert.equal(readOrNull(path.join(to, 'src/untracked.js')), UNTRACKED, '§12.2 解开 worktree.tar.gz：未跟踪的文件应在');
  assert.equal(readOrNull(path.join(to, '.env.example')), 'PAYMENT_SECRET=\n', '§12.2 .env.example 不算密钥，应在备份里');
  assert.equal(readOrNull(path.join(to, '.env')), null, '§12.2 密钥不进备份：.env 不应出现在恢复目录里');
  assert.equal(readOrNull(path.join(to, '.env.production')), null, '§12.2 密钥不进备份：.env.* 不应出现在恢复目录里');
  assert.equal(readOrNull(path.join(to, 'certs/server.pem')), null, '§12.2 密钥不进备份：*.pem 不应出现在恢复目录里');

  // 新目录里的状态完好
  const v = okData(runEng(to, ['verify'], { json: true, env: B(41) }), '§12.2 恢复出的目录里 verify 应通过');
  assert.equal(v.ok, true, '§12.2 恢复出的目录里 verify 的 ok 应为 true');
  const restoredTasks = okData(runEng(to, ['task', 'list'], { json: true, env: B(41) }), '§4.2 恢复出的目录里 task list').tasks.map((x) => x.id);
  for (const id of ['T1', 'T2']) {
    assert.ok(restoredTasks.includes(id), `§12.2 解开 eng-state.tar.gz：任务 ${id} 应在恢复出的状态里，实际 ${JSON.stringify(restoredTasks)}`);
  }

  // 原项目目录没有被写过
  assert.deepEqual(fullSnapshot(p), before, '§12.2 restore 绝不写原项目目录（Git 状态与 .eng/ 状态文件都不变）');

  // --to 不能是 <root> 或其上级
  for (const target of [p.root, p.base]) {
    const r = p.run(['backup', 'restore', bk, '--to', target], { env: B(42) });
    assert.notEqual(r.code, 0, `§12.2 restore 的 --to 必须不存在或为空，且不能是 <root> 或其上级（${target}）${describeRun(r)}`);
  }
  assert.deepEqual(fullSnapshot(p), before, '§12.2 被拒绝的 restore 同样不应写原项目目录');
});

test('R11 本地备份恢复：备份目录的组成符合 §12.2，密钥文件不进备份而 .env.example 在', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  const seed = seedBackupProject(p);
  assert.ok(
    p.exists('.eng/locks') && fs.readdirSync(p.abs('.eng/locks')).length > 0,
    '§5 测试前置条件：认领之后 .eng/locks/ 下应有任务锁文件',
  );
  const bk = createBackup(p, p.scratch('backups'), A(30));

  for (const f of ['repo.bundle', 'worktree.tar.gz', 'eng-state.tar.gz', 'MANIFEST.json']) {
    assert.ok(fs.existsSync(path.join(bk, f)), `§12.2 备份目录里应有 ${f}`);
  }
  assert.ok(fs.existsSync(path.join(bk, 'db', 'SKIPPED.txt')), '§12.2 没配 backup.db_dump_cmd 时写 db/SKIPPED.txt 说明原因');

  // MANIFEST.json
  const mf = JSON.parse(fs.readFileSync(path.join(bk, 'MANIFEST.json'), 'utf8'));
  assert.equal(mf.schema, 1, '§12.2 MANIFEST.schema');
  assert.equal(mf.project_id, 'test-proj', '§12.2 MANIFEST.project_id');
  assert.equal(mf.label, 'nightly', '§12.2 MANIFEST.label 来自 --label');
  assert.equal(mf.git_head, seed.head, '§12.2 MANIFEST.git_head 应是备份时的 HEAD');
  assert.equal(mf.created_at, at(30), '§12.2 MANIFEST.created_at 应取 ENG_NOW（§1）');
  assert.ok(typeof mf.sha256 === 'string' && mf.sha256.length > 0, '§12.2 MANIFEST 应带自身的 sha256');
  assert.ok(Array.isArray(mf.files) && mf.files.length > 0, '§12.2 MANIFEST.files 应为非空数组');
  const listed = new Map(mf.files.map((f) => [String(f.path), f]));
  for (const name of ['repo.bundle', 'worktree.tar.gz', 'eng-state.tar.gz']) {
    const entry = listed.get(name);
    assert.ok(entry, `§12.2 MANIFEST.files 应列出 ${name}，实际 ${JSON.stringify([...listed.keys()])}`);
    const buf = fs.readFileSync(path.join(bk, name));
    assert.equal(entry.size, buf.length, `§12.2 MANIFEST.files[].size 应是 ${name} 的字节数`);
    assert.equal(entry.sha256, sha256(buf), `§12.2 MANIFEST.files[].sha256 应是 ${name} 的 sha256`);
  }

  // 排除掉的密钥路径列在 excluded_secrets
  assert.ok(Array.isArray(mf.excluded_secrets), '§12.2 MANIFEST.excluded_secrets 应为数组');
  const excluded = mf.excluded_secrets.map((s) => String(s).replace(/^\.\//, ''));
  const isListed = (rel) => excluded.some((e) => e === rel || e.endsWith(`/${rel}`));
  for (const secret of ['.env', '.env.production', 'certs/server.pem']) {
    assert.ok(isListed(secret), `§12.2 被排除的密钥路径应列在 excluded_secrets：缺 ${secret}，实际 ${JSON.stringify(excluded)}`);
  }
  assert.ok(!isListed('.env.example'), '§12.2 .env.example 不算密钥，不应列在 excluded_secrets');

  // worktree.tar.gz：未提交的工作在，密钥不在
  const base = (e) => path.posix.basename(e);
  const wt = tarList(path.join(bk, 'worktree.tar.gz'));
  for (const secret of ['.env', '.env.production', 'server.pem']) {
    assert.ok(!wt.some((e) => base(e) === secret), `§12.2 密钥不进备份：worktree.tar.gz 里不应有 ${secret}，实际条目 ${JSON.stringify(wt)}`);
  }
  assert.ok(wt.some((e) => base(e) === '.env.example'), `§12.2 .env.example 应在 worktree.tar.gz 里，实际条目 ${JSON.stringify(wt)}`);
  for (const rel of ['src/app.js', 'src/untracked.js']) {
    assert.ok(
      wt.some((e) => e === rel || e.endsWith(`/${rel}`)),
      `§12.2 worktree.tar.gz 应包含已修改或未跟踪且未被忽略的文件 ${rel}，实际条目 ${JSON.stringify(wt)}`,
    );
  }

  // eng-state.tar.gz：.eng/ 的入库部分，不含 runtime、locks、quarantine
  const st = tarList(path.join(bk, 'eng-state.tar.gz'));
  assert.ok(st.some((e) => base(e) === 'events.jsonl'), `§12.2 eng-state.tar.gz 应包含事件日志，实际条目 ${JSON.stringify(st)}`);
  assert.ok(
    !st.some((e) => /(^|\/)(runtime|locks|quarantine)(\/|$)/.test(e)),
    `§12.2 eng-state.tar.gz 不含 runtime、locks、quarantine，实际条目 ${JSON.stringify(st)}`,
  );
});

// ---------------------------------------------------------------------------
// R12 Figma 设计状态重新识别
// ---------------------------------------------------------------------------

test('R12 Figma 设计状态重新识别：upsert 文件 / 页面 / 组件后 figma show 与 recover.figma 能列出并带 reverify_required=true，重复 upsert 不产生重复', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  upsertFigma(p, 'file', 'F-main', { name: '外贸站群设计稿', key: 'FIGMAKEY123', status: 'in_review' }, A(1));
  upsertFigma(p, 'page', 'P-home', { file: 'F-main', name: '首页', status: 'approved' }, A(1));
  upsertFigma(p, 'page', 'P-product', { file: 'F-main', name: '产品页', status: 'draft' }, A(1));
  upsertFigma(p, 'component', 'C-button', { file: 'F-main', name: '主按钮', status: 'approved' }, A(1));

  // 重复 upsert 同一个 id：更新而不是新增
  upsertFigma(p, 'file', 'F-main', { name: '外贸站群设计稿-第二版', key: 'FIGMAKEY123', status: 'approved' }, A(2));
  upsertFigma(p, 'page', 'P-home', { file: 'F-main', name: '首页', status: 'approved' }, A(2));
  upsertFigma(p, 'component', 'C-button', { file: 'F-main', name: '主按钮', status: 'changed' }, A(2));

  const show = okData(p.run(['figma', 'show'], { env: A(3) }), '§12 figma show');
  for (const id of ['F-main', 'P-home', 'P-product', 'C-button']) {
    assert.ok(mentions(show, id), `§12 figma show 应列出 ${id}，实际 ${JSON.stringify(show)}`);
  }
  assert.ok(mentions(show, '外贸站群设计稿-第二版'), '§12 figma upsert 同一 id 是更新：figma show 应给出最新内容');
  if (Object.hasOwn(show, 'reverify_required')) {
    assert.equal(show.reverify_required, true, '§11 第 9 步：Figma 记录必须回到真实 Figma 核对，reverify_required 只能是 true');
  }

  // 快照里每个 id 只有一条
  const figma = p.readJson('.eng/state.json').figma ?? {};
  assert.equal(Object.keys(figma.files ?? {}).length, 1, `§2.2 重复 upsert 同一 id 不产生重复：figma.files 应只有 1 条，实际 ${JSON.stringify(figma.files)}`);
  assert.equal(Object.keys(figma.pages ?? {}).length, 2, `§2.2 重复 upsert 同一 id 不产生重复：figma.pages 应只有 2 条，实际 ${JSON.stringify(figma.pages)}`);
  assert.equal(Object.keys(figma.components ?? {}).length, 1, `§2.2 重复 upsert 同一 id 不产生重复：figma.components 应只有 1 条，实际 ${JSON.stringify(figma.components)}`);

  // 新会话恢复：重新识别设计状态
  const rec = recoverOk(p, B(10));
  assert.equal(rec.figma?.reverify_required, true, '§11 第 9 步：recover.figma.reverify_required 必须为 true（不能只信记录）');
  assert.ok(Array.isArray(rec.figma?.files), '§11 recover.figma.files 应为数组');
  assert.equal(
    rec.figma.files.filter((f) => idOf(f) === 'F-main' || mentions(f, 'F-main')).length,
    1,
    `§11 第 9 步：recover.figma.files 应列出记录的文件 F-main，且只列一次，实际 ${JSON.stringify(rec.figma.files)}`,
  );
  assert.ok(
    rec.figma.counts !== null && typeof rec.figma.counts === 'object',
    '§11 第 9 步：recover.figma.counts 给出各状态计数（对象）',
  );
});
