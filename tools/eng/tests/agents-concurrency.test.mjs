// tools/eng/tests/agents-concurrency.test.mjs
//
// 规格 §3「并发与原子性」与 §5「Agent 与任务锁」的验收测试：
// - agent register / heartbeat / finish / list；
// - 任务锁：task claim 的 Lock、同一 Agent 重复认领（续期，幂等）、task set 把任务移出进行中状态后删锁、task release；
// - 全局写锁 locks/state.lock：用完释放、失效接管、被占用期间不落盘、长时间操作不持锁；快照落后时自动补放；
// - 并发：多个进程同时认领 / 同时写入；写命令在随机时刻被 SIGKILL 之后的自愈。
// 黑盒：只通过命令行与临时项目里 .eng/ 的文件观察行为。
// 唯一依据是 docs/engineering/ENG-STATE-SPEC.md；断言信息里的 “§n” 就是规格的章节号。
//
// 约定：
// - 每个用例自建临时项目（这里都不需要 Git，一律 git:false），结束后清理；所有命令都带 --root <临时目录>。
// - 时间用 ENG_NOW 控制（A(秒) / B(秒) / C(秒)），同一用例里不往回拨。ttl、锁失效都靠拨 ENG_NOW，不等真实时间。
//   只有并发 / 崩溃用例为了“挑一个时刻”才用到真实时间（pause / setTimeout），绝不用它去等被测程序的超时。
// - 规格没写明 --json 形状的命令（agent register / heartbeat / finish、task claim / release / set …）只看退出码和信封，
//   结果一律从 task show（{task, lock}）与快照 state.json 的 agents（§2.2）读回。
// - 认领之前一律先 agent register（规格没说 claim 是否要求 Agent 已登记；先登记对两种实现都成立）。
// - 死锁 / --steal / boot 变化 / recover 的接管流程在 recovery-acceptance.test.mjs 的 R04，这里不重复。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';

import {
  at,
  atSec,
  checkEventChain,
  describeRun,
  expectError,
  makeProject,
  okData,
  pause,
  problemCodes,
  spawnEng,
} from './helpers.mjs';

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/** 会话 A（默认身份：sess-a / boot-1 / tester）在基准时间之后 sec 秒。 */
const A = (sec = 0, extra = {}) => ({ ENG_NOW: atSec(sec), ...extra });

/** 另一个会话 B（同一次开机）在基准时间之后 sec 秒。 */
const B = (sec = 0, extra = {}) => ({ ENG_SESSION: 'sess-b', ENG_ACTOR: 'agent-b', ENG_NOW: atSec(sec), ...extra });

/** 第三个会话 C（同一次开机）在基准时间之后 sec 秒。 */
const C = (sec = 0, extra = {}) => ({ ENG_SESSION: 'sess-c', ENG_ACTOR: 'agent-c', ENG_NOW: atSec(sec), ...extra });

/** 全局写锁（§2 / §3）。 */
const STATE_LOCK = '.eng/locks/state.lock';

/** 任务锁（§2 / §5）。 */
const taskLock = (id) => `.eng/locks/task-${id}.lock`;

/** 三种“进行中”状态（§5）。 */
const IN_PROGRESS_STATES = ['in_progress', 'under_review', 'testing'];

/** Agent 的四种状态（§5）。 */
const AGENT_STATUSES = ['active', 'done', 'failed', 'interrupted'];

/** §4.1 流转表里“从进行中状态走到其它状态”的全部流转（照抄）。走完之后任务锁应删除（§5）。 */
const EXIT_EDGES = [
  ['in_progress', 'interrupted'],
  ['in_progress', 'failed'],
  ['in_progress', 'blocked'],
  ['in_progress', 'ready'],
  ['under_review', 'failed'],
  ['under_review', 'interrupted'],
  ['testing', 'passed'],
  ['testing', 'failed'],
  ['testing', 'interrupted'],
];

/**
 * 认领之后（in_progress）依次走的一条路线，始终留在三种进行中状态之内，
 * 把 §4.1 流转表里这三种状态之间的五条流转都走到。途中任务锁应一直保留（§5）。
 */
const INNER_PATH = ['under_review', 'in_progress', 'testing', 'in_progress', 'under_review', 'testing'];

const WHY_BLOCKED = ['--reason', '等外部条件'];

const pad2 = (n) => String(n).padStart(2, '0');
const brief = (value, n = 800) => JSON.stringify(value ?? null).slice(0, n);
const sorted = (list) => [...(list ?? [])].sort();

/** 建一个独立的临时项目（不需要 Git），用例结束后清理。 */
function setup(t) {
  const p = makeProject({ git: false });
  t.after(() => p.cleanup());
  return p;
}

function addTask(p, id, env, extra = []) {
  return okData(p.run(['task', 'add', '--id', id, '--title', `任务 ${id}`, ...extra], { env }), `§4.2 task add --id ${id}`);
}

function register(p, agent, task, env, extra = []) {
  return okData(
    p.run(['agent', 'register', '--id', agent, '--role', 'dev', '--task', task, ...extra], { env }),
    `§5 agent register --id ${agent} --task ${task}`,
  );
}

/** 只发起认领，返回原始结果（由调用方断言成功或失败）。 */
function claim(p, task, agent, env, extra = []) {
  return p.run(['task', 'claim', task, '--agent', agent, ...extra], { env });
}

/** 登记 Agent 并认领任务，要求成功。 */
function claimOk(p, task, agent, env, extra = []) {
  register(p, agent, task, env);
  return okData(claim(p, task, agent, env, extra), `§5 task claim ${task} --agent ${agent}（任务可认领、没有别人的锁，应成功）`);
}

function heartbeat(p, agent, env, extra = []) {
  return p.run(['agent', 'heartbeat', '--id', agent, ...extra], { env });
}

function finish(p, agent, result, env, extra = []) {
  return p.run(['agent', 'finish', '--id', agent, '--result', result, ...extra], { env });
}

/** 只发起流转，返回原始结果。 */
function setStatus(p, id, status, env, extra = []) {
  return p.run(['task', 'set', id, '--status', status, ...extra], { env });
}

/** 发起流转并要求成功。 */
function setOk(p, id, status, env, extra = []) {
  return okData(setStatus(p, id, status, env, extra), `§4.1 task set ${id} --status ${status}（流转表允许）`);
}

function recordPass(p, task, env) {
  return okData(
    p.run(['test', 'record', '--task', task, '--suite', 'unit', '--result', 'pass'], { env }),
    `§6 test record --task ${task} --suite unit --result pass`,
  );
}

/** task show --json 的 data：{task, lock}（§4.2）。 */
function show(p, id, env) {
  const data = okData(p.run(['task', 'show', id], { env }), `§4.2 task show ${id}`);
  assert.ok(
    data.task !== null && typeof data.task === 'object',
    `§4.2：task show --json 的 data 应为 {task:Task, lock:Lock|null}，实际 ${brief(data)}`,
  );
  return data;
}

/** task list --json 的 tasks（§4.2）。 */
function listTasks(p, env, what = '§4.2 task list') {
  const data = okData(p.run(['task', 'list'], { env }), what);
  assert.ok(Array.isArray(data.tasks), `${what}：--json 的 data 应为 {tasks:[Task]}，实际 ${brief(data)}`);
  return data.tasks;
}

const listIds = (p, env) => listTasks(p, env).map((x) => x.id);

/** next --json 的 data：{ready, resumable}（§4.2）。 */
function nextData(p, env) {
  const data = okData(p.run(['next'], { env }), '§4.2 next');
  assert.ok(
    Array.isArray(data.ready) && Array.isArray(data.resumable),
    `§4.2：next --json 的 data 应为 {ready:[Task], resumable:[Task]}，实际 ${brief(data)}`,
  );
  return data;
}

/** 从快照 state.json 里按 id 找 Agent 记录（§2.2 agents、§5 Agent）。 */
function agentRecord(p, id) {
  const agents = p.readJson('.eng/state.json').agents ?? {};
  return Object.values(agents).find((a) => a && a.id === id) ?? agents[id] ?? null;
}

/** 同上，但要求记录存在。 */
function agentOf(p, id, what) {
  const a = agentRecord(p, id);
  assert.ok(
    a !== null && typeof a === 'object',
    `${what}：快照 state.json 的 agents 里应有 ${id}（§2.2 / §5），实际 ${brief(p.readJson('.eng/state.json').agents)}`,
  );
  return a;
}

/**
 * 在 agent list --json 的 data 里找出所有 Agent 记录。
 * 规格没规定外层形状（数组还是以 id 为键的对象），所以不挑位置：凡是带 id / role / status 的对象都算。
 */
function agentsIn(value, out = []) {
  if (Array.isArray(value)) {
    for (const v of value) agentsIn(v, out);
    return out;
  }
  if (value !== null && typeof value === 'object') {
    if (typeof value.id === 'string' && typeof value.role === 'string' && AGENT_STATUSES.includes(value.status)) {
      out.push(value);
    } else {
      for (const v of Object.values(value)) agentsIn(v, out);
    }
  }
  return out;
}

/** 断言任务锁在：task show 的 lock 归 agent，且 locks/task-<ID>.lock 存在。返回 {task, lock}。 */
function assertLocked(p, id, agent, env, what) {
  const s = show(p, id, env);
  assert.ok(
    s.lock !== null && typeof s.lock === 'object',
    `${what}：task show 的 lock 应是 Lock 对象（§4.2 / §5），实际 ${brief(s.lock)}`,
  );
  assert.equal(s.lock.agent, agent, `${what}：任务锁应归 ${agent}（§5 Lock.agent）`);
  assert.ok(p.exists(taskLock(id)), `${what}：应存在任务锁文件 ${taskLock(id)}（§2 / §5）`);
  return s;
}

/** 断言任务锁已删除：task show 的 lock 为 null，且 locks/task-<ID>.lock 不存在。返回 {task, lock}。 */
function assertUnlocked(p, id, env, what) {
  const s = show(p, id, env);
  assert.equal(s.lock ?? null, null, `${what}：task show 的 lock 应为 null（§4.2 / §5），实际 ${brief(s.lock)}`);
  assert.ok(!p.exists(taskLock(id)), `${what}：任务锁文件 ${taskLock(id)} 应已删除（§2 / §5）`);
  return s;
}

/** 断言命令被拒绝，但不对退出码与错误码做假设（规格没写明的那几处用）。 */
function expectRejected(res, what) {
  assert.notEqual(res.code, 0, `${what}：应被拒绝（退出码非 0）${describeRun(res)}`);
  assert.ok(
    res.json !== null && typeof res.json === 'object' && res.json.ok === false && typeof res.json.error?.code === 'string',
    `${what}：失败时 stdout 应输出 {"ok":false,"error":{"code","message"}}（§1）${describeRun(res)}`,
  );
}

/** verify 是否通过：退出码 0、ok=true、problems 为空（§10；warnings 不算）。 */
function verifyPasses(res) {
  const d = res.json?.data;
  return res.code === 0 && res.json?.ok === true && d?.ok === true && Array.isArray(d.problems) && d.problems.length === 0;
}

function verifyOk(p, env, what) {
  const res = p.run(['verify'], { env });
  const d = okData(res, `${what}：verify 应通过（§10）`);
  assert.equal(d.ok, true, `${what}：verify 的 ok 应为 true（§10）${describeRun(res)}`);
  assert.deepEqual(d.problems, [], `${what}：verify 的 problems 应为空（§10）${describeRun(res)}`);
  return d;
}

/**
 * 不借助被测程序，独立按 §2.1 核对事件日志；withState 时再与快照的 seq / head（§2.2）对上。
 * 返回 {chain, state}。
 */
function assertLogIntact(p, what, { withState = true } = {}) {
  const chain = checkEventChain(p.root);
  assert.deepEqual(
    chain.problems,
    [],
    `${what}：事件日志应是完好的哈希链（§2.1：每行一个 JSON、seq 从 1 连续递增、prev 衔接、hash 可重算）`,
  );
  if (!withState) return { chain, state: null };
  const state = p.readJson('.eng/state.json');
  assert.equal(state.seq, chain.count, `${what}：state.json 的 seq 应等于最后一条事件的 seq（§2.2）`);
  assert.equal(state.head, chain.head, `${what}：state.json 的 head 应等于最后一条事件的 hash（§2.2）`);
  return { chain, state };
}

/** 并发用例里把每个进程的结果列成一行，接在断言信息后面。 */
function resultTable(names, results) {
  const rows = results.map((res, i) => {
    const parts = [`${names[i]}: 退出码 ${res.code}`];
    if (res.signal) parts.push(`信号 ${res.signal}`);
    if (res.timedOut) parts.push('超过保险时限被测试杀掉');
    if (res.json?.ok === false) parts.push(`错误码 ${res.json.error?.code}`);
    return parts.join('，');
  });
  return `\n  各进程的结果：\n    ${rows.join('\n    ')}`;
}

/** 并发起的进程都应自己正常结束（没有被信号杀掉，也没有挂到保险时限）。 */
function assertAllExited(names, results, what) {
  for (const [i, res] of results.entries()) {
    assert.ok(
      res.spawnError === null && res.signal === null && !res.timedOut,
      `${what}：每个进程都应自己正常结束（${names[i]}）${describeRun(res)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// 自检
// ---------------------------------------------------------------------------

test('自检：照抄的“移出进行中状态”的流转共 9 条，都从进行中状态出发、落在进行中状态之外；锁保留路线始终在进行中状态之内', () => {
  assert.equal(EXIT_EDGES.length, 9, '§4.1 流转表：in_progress 有 4 条、under_review 有 2 条、testing 有 3 条流转通向进行中状态之外');
  assert.equal(new Set(EXIT_EDGES.map((e) => e.join('→'))).size, EXIT_EDGES.length, '测试自身错误：EXIT_EDGES 有重复');
  for (const [from, to] of EXIT_EDGES) {
    assert.ok(IN_PROGRESS_STATES.includes(from), `测试自身错误：${from} 不是进行中状态`);
    assert.ok(!IN_PROGRESS_STATES.includes(to), `测试自身错误：${to} 仍是进行中状态`);
  }
  for (const s of INNER_PATH) assert.ok(IN_PROGRESS_STATES.includes(s), `测试自身错误：${s} 不是进行中状态`);
  const inner = new Set();
  let from = 'in_progress';
  for (const to of INNER_PATH) {
    inner.add(`${from}→${to}`);
    from = to;
  }
  assert.equal(inner.size, 5, '§4.1 流转表：三种进行中状态之间的流转共 5 条，INNER_PATH 应全部走到');
});

// ---------------------------------------------------------------------------
// §5 agent register
// ---------------------------------------------------------------------------

test('§5 agent register：登记后 Agent 为 active，各选项落到 Agent 字段上', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));

  const worktree = p.scratch('wt-t1');
  const env = A(10, { ENG_SESSION: 'sess-reg', ENG_BOOT: 'boot-reg' });
  okData(
    p.run(
      [
        'agent', 'register',
        '--id', 'impl-1',
        '--role', 'implementer',
        '--task', 'T1',
        '--branch', 'feat/t1',
        '--worktree', worktree,
        '--files', 'src/a/**,src/b/*.ts',
        '--expects', '产品列表页的实现与单测',
        '--accept', 'pnpm test 全部通过',
      ],
      { env },
    ),
    '§5 agent register（带全部选项）',
  );

  const a = agentOf(p, 'impl-1', '§5 agent register 之后');
  assert.equal(a.id, 'impl-1', '§5 Agent.id 应是 --id');
  assert.equal(a.role, 'implementer', '§5 Agent.role 应是 --role');
  assert.equal(a.task, 'T1', '§5 Agent.task 应是 --task');
  assert.equal(a.session, 'sess-reg', '§5 Agent.session 应是登记时的会话（§1：ENG_SESSION）');
  assert.equal(String(a.boot), 'boot-reg', '§5 Agent.boot 应是登记时的开机标识（§1：ENG_BOOT）');
  assert.equal(a.branch, 'feat/t1', '§5 Agent.branch 应是 --branch');
  assert.equal(a.worktree, worktree, '§5 Agent.worktree 应是 --worktree');
  assert.deepEqual(a.files, ['src/a/**', 'src/b/*.ts'], '§5 --files <glob,glob> 应按逗号拆成 Agent.files[]');
  assert.equal(a.expects, '产品列表页的实现与单测', '§5 Agent.expects 应是 --expects');
  assert.equal(a.accept, 'pnpm test 全部通过', '§5 Agent.accept 应是 --accept');
  assert.equal(a.status, 'active', '§5 刚登记的 Agent 的 status 应为 active');
  assert.equal(a.registered_at, atSec(10), '§5 Agent.registered_at 应是登记时间（§1：ENG_NOW）');
  assert.equal(a.heartbeat_at, atSec(10), '§5 刚登记时 Agent.heartbeat_at 应是登记时间');
  assert.ok(a.finished_at === undefined || a.finished_at === null, `§5 还没 finish 的 Agent 不应有 finished_at，实际 ${brief(a.finished_at)}`);

  okData(p.run(['agent', 'register', '--id', 'rev-1', '--role', 'reviewer', '--task', 'T1'], { env: A(20) }), '§5 agent register（只带必填项）');
  const b = agentOf(p, 'rev-1', '§5 agent register（只带必填项）之后');
  assert.equal(b.role, 'reviewer', '§5 Agent.role 应是 --role');
  assert.equal(b.task, 'T1', '§5 Agent.task 应是 --task');
  assert.equal(b.session, 'sess-a', '§5 Agent.session 应是登记时的会话（§1：ENG_SESSION）');
  assert.equal(b.status, 'active', '§5 刚登记的 Agent 的 status 应为 active');
  assert.deepEqual(b.files, [], '§5 Agent.files[]：没给 --files 时应为空数组');
  assert.equal(b.registered_at, atSec(20), '§5 Agent.registered_at 应是登记时间');

  assert.equal(agentOf(p, 'impl-1', '登记第二个 Agent 之后').status, 'active', '§5 登记别的 Agent 不应影响已有 Agent');
});

// ---------------------------------------------------------------------------
// §5 agent heartbeat
// ---------------------------------------------------------------------------

test('§5 agent heartbeat：刷新 Agent 与它名下任务锁的 heartbeat_at，锁按新的心跳算活（now - heartbeat_at ≤ ttl_sec）', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0), ['--ttl', '60']);

  const before = assertLocked(p, 'T1', 'A1', A(0), '§5 认领之后').lock;
  assert.equal(before.acquired_at, atSec(0), '§5 Lock.acquired_at 应是认领时间');
  assert.equal(before.heartbeat_at, atSec(0), '§5 刚认领时 Lock.heartbeat_at 应是认领时间');
  assert.equal(before.ttl_sec, 60, '§4.2 --ttl 60 应写入 Lock.ttl_sec');

  okData(heartbeat(p, 'A1', A(50), ['--note', '还在跑单测']), '§5 agent heartbeat --id A1 --note …');

  const a = agentOf(p, 'A1', '§5 agent heartbeat 之后');
  assert.equal(a.heartbeat_at, atSec(50), '§5 heartbeat 应刷新该 Agent 的 heartbeat_at');
  assert.equal(a.status, 'active', '§5 heartbeat 不改 Agent 的 status');
  assert.equal(a.registered_at, atSec(0), '§5 heartbeat 不改 Agent.registered_at');

  const after = assertLocked(p, 'T1', 'A1', A(50), '§5 agent heartbeat 之后').lock;
  assert.equal(after.heartbeat_at, atSec(50), '§5 heartbeat 应刷新它名下任务锁的 heartbeat_at');
  assert.equal(after.acquired_at, atSec(0), '§5 heartbeat 只刷新 heartbeat_at，Lock.acquired_at 不变');
  assert.equal(after.ttl_sec, 60, '§5 heartbeat 不改 Lock.ttl_sec');

  // 别的 Agent 来认领。没有 50 秒时的那次心跳，这把 ttl 60 秒的锁在 61 秒时就死了。
  register(p, 'B1', 'T1', B(100));
  expectError(claim(p, 'T1', 'B1', B(100)), 4, 'locked', '§5 心跳之后 50 秒（≤ ttl 60）仍是活锁，别的 Agent claim');
  expectError(
    claim(p, 'T1', 'B1', B(110)),
    4,
    'locked',
    '§5 活锁的条件是 now - heartbeat_at ≤ ttl_sec：心跳之后恰好 60 秒（等于 ttl）仍是活锁，别的 Agent claim',
  );
  expectError(claim(p, 'T1', 'B1', B(111)), 4, 'stale_lock', '§5 心跳之后 61 秒（> ttl 60）锁已死，不带 --steal 的 claim');

  const s = show(p, 'T1', B(111));
  assert.equal(s.task.status, 'in_progress', '§5 认领失败不改任务状态');
  assert.equal(s.task.attempts, 1, '§5 认领失败不增加 attempts');
});

test('§5 agent heartbeat：一个 Agent 名下有多把任务锁时全部刷新，别的 Agent 和它的锁不动', (t) => {
  const p = setup(t);
  for (const id of ['T1', 'T2', 'T3']) addTask(p, id, A(0));

  claimOk(p, 'T1', 'A1', A(0), ['--ttl', '60']);
  okData(
    claim(p, 'T2', 'A1', A(0), ['--ttl', '60']),
    '§5 task claim T2 --agent A1：claim 的前提只有任务状态（ready）与任务锁；A1 已持有 T1 的锁不妨碍它再认领 T2（规格说的是“它名下所有任务锁”）',
  );
  claimOk(p, 'T3', 'B1', B(0), ['--ttl', '60']);

  okData(heartbeat(p, 'A1', A(40)), '§5 agent heartbeat --id A1');

  assert.equal(
    assertLocked(p, 'T1', 'A1', A(40), '§5 A1 心跳之后的 T1').lock.heartbeat_at,
    atSec(40),
    '§5 heartbeat 应刷新该 Agent 名下所有任务锁的 heartbeat_at（T1）',
  );
  assert.equal(
    assertLocked(p, 'T2', 'A1', A(40), '§5 A1 心跳之后的 T2').lock.heartbeat_at,
    atSec(40),
    '§5 heartbeat 应刷新该 Agent 名下所有任务锁的 heartbeat_at（T2）',
  );
  assert.equal(
    assertLocked(p, 'T3', 'B1', A(40), '§5 A1 心跳之后 B1 的 T3').lock.heartbeat_at,
    atSec(0),
    '§5 A1 的 heartbeat 不应刷新别的 Agent（B1）的任务锁',
  );
  assert.equal(agentOf(p, 'A1', '§5 A1 心跳之后').heartbeat_at, atSec(40), '§5 heartbeat 应刷新该 Agent 的 heartbeat_at');
  assert.equal(agentOf(p, 'B1', '§5 A1 心跳之后').heartbeat_at, atSec(0), '§5 A1 的 heartbeat 不应刷新别的 Agent（B1）的 heartbeat_at');

  // 行为上：70 秒时 A1 的两把锁还活着（70 - 40 = 30 ≤ 60），B1 的锁已死（70 - 0 > 60）。
  for (const [agent, task] of [['C1', 'T1'], ['C2', 'T2'], ['C3', 'T3']]) register(p, agent, task, C(70));
  expectError(claim(p, 'T1', 'C1', C(70)), 4, 'locked', '§5 A1 心跳之后 30 秒，T1 的锁仍是活锁，别的 Agent claim');
  expectError(claim(p, 'T2', 'C2', C(70)), 4, 'locked', '§5 A1 心跳之后 30 秒，T2 的锁仍是活锁，别的 Agent claim');
  expectError(claim(p, 'T3', 'C3', C(70)), 4, 'stale_lock', '§5 B1 没有心跳，70 秒时 T3 的锁（ttl 60）已死，不带 --steal 的 claim');
});

// ---------------------------------------------------------------------------
// §5 agent finish
// ---------------------------------------------------------------------------

test('§5 agent finish --result done：Agent 记为 done（带 finished_at / summary），任务状态不变', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0));

  okData(finish(p, 'A1', 'done', A(300), ['--summary', '列表页与单测已完成']), '§5 agent finish --id A1 --result done --summary …');

  const a = agentOf(p, 'A1', '§5 agent finish --result done 之后');
  assert.equal(a.status, 'done', '§5 finish --result done 之后 Agent.status 应为 done');
  assert.equal(a.finished_at, atSec(300), '§5 Agent.finished_at 应是 finish 的时间（§1：ENG_NOW）');
  assert.equal(a.summary, '列表页与单测已完成', '§5 Agent.summary 应是 --summary');

  const s = show(p, 'T1', A(300));
  assert.equal(
    s.task.status,
    'in_progress',
    '§5：done 不改任务状态（任务状态由 task set 管）；§4.1 规则 5：Agent 退出不许把它的任务标成完成',
  );
  assert.equal(s.task.attempts, 1, '§5 finish 不改 attempts');
});

test('§5 agent finish --result failed：名下仍在进行中的任务变 interrupted 并删锁；别的 Agent 的任务不受影响，任务可被新 Agent 直接认领', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  claimOk(p, 'T1', 'A1', A(0));
  claimOk(p, 'T2', 'B1', B(0));
  assertLocked(p, 'T1', 'A1', A(0), '§5 认领之后的 T1');

  okData(finish(p, 'A1', 'failed', A(60), ['--summary', '依赖装不上']), '§5 agent finish --id A1 --result failed --summary …');

  const a = agentOf(p, 'A1', '§5 agent finish --result failed 之后');
  assert.equal(a.status, 'failed', '§5 finish --result failed 之后 Agent.status 应为 failed');
  assert.equal(a.finished_at, atSec(60), '§5 Agent.finished_at 应是 finish 的时间');
  assert.equal(a.summary, '依赖装不上', '§5 Agent.summary 应是 --summary');

  const s1 = assertUnlocked(p, 'T1', A(60), '§5 agent finish --result failed 之后，它名下的 T1');
  assert.equal(
    s1.task.status,
    'interrupted',
    '§5：failed 会把它名下仍在进行中的任务变为 interrupted（§4.1 规则 5：只能变 interrupted / ready，不许标成完成）',
  );

  const s2 = assertLocked(p, 'T2', 'B1', A(60), '§5 A1 finish 之后，别的 Agent（B1）的 T2');
  assert.equal(s2.task.status, 'in_progress', '§5 A1 的 finish 不应影响别的 Agent 的任务');
  assert.equal(agentOf(p, 'B1', '§5 A1 finish 之后').status, 'active', '§5 A1 的 finish 不应影响别的 Agent 的状态');

  const next = nextData(p, A(60));
  assert.ok(
    next.resumable.some((x) => x?.id === 'T1'),
    `§4.2 next：resumable 是 interrupted 与 failed 的任务，应包含被中断的 T1，实际 ${brief(next.resumable.map((x) => x?.id))}`,
  );

  // 锁已删，新的 Agent 不需要 --steal 就能认领。
  claimOk(p, 'T1', 'C1', C(120));
  const s3 = assertLocked(p, 'T1', 'C1', C(120), '§5 新 Agent（C1）认领被中断的 T1 之后');
  assert.equal(s3.task.status, 'in_progress', '§5 interrupted 的任务被认领后回到 in_progress');
  assert.equal(s3.task.attempts, 2, '§4 attempts 是进入 in_progress 的次数：A1 一次、C1 一次');
  assert.equal(s3.lock.session, 'sess-c', '§5 Lock.session 应是新认领者的会话');
});

test('§5 agent finish --result failed / interrupted：under_review、testing 也算进行中，同样变 interrupted 并删锁', (t) => {
  const p = setup(t);
  const cases = [
    { task: 'TI', agent: 'I1', via: [], result: 'interrupted' },
    { task: 'TU', agent: 'U1', via: ['under_review'], result: 'interrupted' },
    { task: 'TV', agent: 'V1', via: ['testing'], result: 'failed' },
    { task: 'TW', agent: 'W1', via: ['under_review'], result: 'failed' },
    { task: 'TX', agent: 'X1', via: ['testing'], result: 'interrupted' },
  ];

  let sec = 0;
  for (const c of cases) {
    const state = c.via.at(-1) ?? 'in_progress';
    const what = `§5 任务处于 ${state} 时 agent finish --result ${c.result}`;
    sec += 10;
    addTask(p, c.task, A(sec));
    claimOk(p, c.task, c.agent, A(sec));
    for (const status of c.via) {
      sec += 10;
      setOk(p, c.task, status, A(sec));
    }
    const held = assertLocked(p, c.task, c.agent, A(sec), `${what}：准备阶段（进行中状态下锁应保留）`);
    assert.equal(held.task.status, state, `${what}：准备阶段任务应为 ${state}`);

    sec += 10;
    okData(finish(p, c.agent, c.result, A(sec)), `${what}（${c.agent}）`);

    assert.equal(agentOf(p, c.agent, what).status, c.result, `${what}：Agent.status 应为 ${c.result}`);
    const s = assertUnlocked(p, c.task, A(sec), `${what} 之后`);
    assert.equal(s.task.status, 'interrupted', `${what}：名下仍在“进行中”（in_progress / under_review / testing）的任务应变为 interrupted`);
  }

  // 互不影响：各任务最终都是 interrupted，没有哪个被后面的 finish 改掉。
  const statuses = Object.fromEntries(listTasks(p, A(sec)).map((x) => [x.id, x.status]));
  assert.deepEqual(
    statuses,
    Object.fromEntries(cases.map((c) => [c.task, 'interrupted'])),
    '§5 每个 Agent 的 finish 只影响它自己名下的任务',
  );
});

test('§5 agent finish --result failed：名下有多个进行中的任务时全部变 interrupted 并删锁，别的 Agent 的任务不动', (t) => {
  const p = setup(t);
  for (const id of ['T1', 'T2', 'T3']) addTask(p, id, A(0));

  claimOk(p, 'T1', 'A1', A(0));
  okData(
    claim(p, 'T2', 'A1', A(0)),
    '§5 task claim T2 --agent A1：claim 的前提只有任务状态（ready）与任务锁；A1 已持有 T1 的锁不妨碍它再认领 T2',
  );
  setOk(p, 'T2', 'testing', A(10));
  claimOk(p, 'T3', 'B1', B(10));
  assertLocked(p, 'T1', 'A1', A(10), '准备阶段：A1 名下的 T1（in_progress）');
  assertLocked(p, 'T2', 'A1', A(10), '准备阶段：A1 名下的 T2（testing）');

  okData(finish(p, 'A1', 'failed', A(20)), '§5 agent finish --id A1 --result failed');

  for (const id of ['T1', 'T2']) {
    const s = assertUnlocked(p, id, A(20), `§5 agent finish --result failed 之后，A1 名下的 ${id}`);
    assert.equal(s.task.status, 'interrupted', `§5：failed 会把它名下仍在进行中的任务都变为 interrupted（${id}）`);
  }
  const s3 = assertLocked(p, 'T3', 'B1', A(20), '§5 A1 finish 之后，别的 Agent（B1）的 T3');
  assert.equal(s3.task.status, 'in_progress', '§5 A1 的 finish 不应影响别的 Agent 的任务');
  assert.equal(agentOf(p, 'A1', '§5 agent finish 之后').status, 'failed', '§5 Agent.status 应为 failed');
});

test('§5 agent finish --result failed / interrupted：已经被 task set 移出进行中状态的任务保持原状态', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));

  claimOk(p, 'T1', 'A1', A(0));
  setOk(p, 'T1', 'failed', A(10));
  okData(finish(p, 'A1', 'failed', A(20)), '§5 agent finish --id A1 --result failed');
  assert.equal(
    show(p, 'T1', A(20)).task.status,
    'failed',
    '§5：只有“仍在进行中”的任务才会被改为 interrupted；T1 已被 task set 设为 failed，应保持 failed',
  );
  assert.equal(agentOf(p, 'A1', '§5 agent finish 之后').status, 'failed', '§5 Agent.status 应为 failed');

  claimOk(p, 'T2', 'A2', A(30));
  recordPass(p, 'T2', A(40));
  setOk(p, 'T2', 'testing', A(50));
  setOk(p, 'T2', 'passed', A(60));
  okData(finish(p, 'A2', 'interrupted', A(70)), '§5 agent finish --id A2 --result interrupted');
  assert.equal(
    show(p, 'T2', A(70)).task.status,
    'passed',
    '§5：只有“仍在进行中”的任务才会被改为 interrupted；T2 已是 passed，应保持 passed',
  );
  assert.equal(agentOf(p, 'A2', '§5 agent finish 之后').status, 'interrupted', '§5 Agent.status 应为 interrupted');
});

test('§5 agent finish：--result 只接受 done|failed|interrupted，其它值被拒绝，Agent 与任务都不变', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0));

  for (const bad of ['completed', 'passed', 'active']) {
    expectRejected(finish(p, 'A1', bad, A(10)), `§5 agent finish --result ${bad}（取值只能是 done|failed|interrupted）`);
  }

  const a = agentOf(p, 'A1', '§5 非法的 --result 被拒之后');
  assert.equal(a.status, 'active', '§5 非法的 --result 被拒之后 Agent 仍应是 active');
  assert.ok(a.finished_at === undefined || a.finished_at === null, '§5 非法的 --result 被拒之后不应写 finished_at');
  const s = assertLocked(p, 'T1', 'A1', A(10), '§5 非法的 --result 被拒之后');
  assert.equal(s.task.status, 'in_progress', '§5 / §4.1 规则 5：非法的 --result 被拒之后任务状态不变（更不许被标成完成）');
});

// ---------------------------------------------------------------------------
// §5 agent list
// ---------------------------------------------------------------------------

test('§5 agent list：列出全部 Agent；--active 只列 status=active 的', (t) => {
  const p = setup(t);
  const plan = [
    { agent: 'ag-active', task: 'T1', result: null, status: 'active' },
    { agent: 'ag-done', task: 'T2', result: 'done', status: 'done' },
    { agent: 'ag-failed', task: 'T3', result: 'failed', status: 'failed' },
    { agent: 'ag-intr', task: 'T4', result: 'interrupted', status: 'interrupted' },
  ];
  for (const x of plan) {
    addTask(p, x.task, A(0));
    register(p, x.agent, x.task, A(0));
  }
  for (const x of plan) {
    if (x.result !== null) okData(finish(p, x.agent, x.result, A(10)), `§5 agent finish --id ${x.agent} --result ${x.result}`);
  }

  const allRes = p.run(['agent', 'list'], { env: A(20) });
  const all = agentsIn(okData(allRes, '§5 agent list'));
  assert.deepEqual(
    Object.fromEntries(sorted(all.map((a) => a.id)).map((id) => [id, all.find((a) => a.id === id).status])),
    Object.fromEntries(sorted(plan.map((x) => x.agent)).map((id) => [id, plan.find((x) => x.agent === id).status])),
    `§5 agent list 应列出全部 Agent 及其 status${describeRun(allRes)}`,
  );
  const listed = all.find((a) => a.id === 'ag-active');
  assert.equal(listed.task, 'T1', '§5 agent list 里的 Agent.task');
  assert.equal(listed.session, 'sess-a', '§5 agent list 里的 Agent.session');

  const activeRes = p.run(['agent', 'list', '--active'], { env: A(20) });
  const active = agentsIn(okData(activeRes, '§5 agent list --active'));
  assert.deepEqual(
    sorted(new Set(active.map((a) => a.id))),
    ['ag-active'],
    `§5 agent list --active 只应列出 status=active 的 Agent${describeRun(activeRes)}`,
  );

  const text = p.runText(['agent', 'list'], { env: A(20) });
  assert.equal(text.code, 0, `§1 / §5 agent list 不带 --json 时也应退出码 0${describeRun(text)}`);
});

// ---------------------------------------------------------------------------
// §5 task claim 与任务锁
// ---------------------------------------------------------------------------

test('§5 task claim：成功后任务 in_progress、attempts+1、写 in_progress_since，并创建 locks/task-<ID>.lock；Lock 字段齐全', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  assert.ok(!p.exists(taskLock('T1')), '§5 认领之前不应有任务锁文件');
  assert.equal(show(p, 'T1', A(0)).lock ?? null, null, '§4.2 / §5 认领之前 task show 的 lock 应为 null');

  claimOk(p, 'T2', 'A2', A(10), ['--ttl', '90']);
  const s2 = assertLocked(p, 'T2', 'A2', A(10), '§5 task claim T2 --ttl 90 之后');
  assert.equal(s2.lock.ttl_sec, 90, '§4.2 --ttl <秒> 应写入 Lock.ttl_sec');
  assert.ok(!p.exists(taskLock('T1')), '§5 任务锁按任务划分：认领 T2 不应产生 T1 的锁文件');

  const env = A(30, { ENG_SESSION: 'sess-claim', ENG_BOOT: 'boot-claim' });
  claimOk(p, 'T1', 'A1', env);
  const s1 = assertLocked(p, 'T1', 'A1', env, '§5 task claim T1 之后');
  assert.equal(s1.task.status, 'in_progress', '§5 claim 成功后任务状态应变 in_progress');
  assert.equal(s1.task.attempts, 1, '§5 claim 成功后 attempts+1');
  assert.equal(s1.task.in_progress_since, atSec(30), '§5 claim 成功后写 in_progress_since（认领时间）');
  assert.equal(s1.lock.task, 'T1', '§5 Lock.task');
  assert.equal(s1.lock.agent, 'A1', '§5 Lock.agent');
  assert.equal(s1.lock.session, 'sess-claim', '§5 Lock.session 应是认领时的会话（§1：ENG_SESSION）');
  assert.equal(String(s1.lock.boot), 'boot-claim', '§5 Lock.boot 应是认领时的开机标识（§1：ENG_BOOT）');
  assert.equal(s1.lock.acquired_at, atSec(30), '§5 Lock.acquired_at 应是认领时间');
  assert.equal(s1.lock.heartbeat_at, atSec(30), '§5 刚认领时 Lock.heartbeat_at 应是认领时间');
  assert.equal(s1.lock.ttl_sec, 1800, '§4.2 --ttl 默认 1800 秒');
  assert.ok(p.exists(taskLock('T2')), '§5 认领 T1 不应动 T2 的锁文件');
});

test('§5 task claim：interrupted 与 failed 的任务可以认领；依赖未满足的 pending、blocked 的任务不能认领', (t) => {
  const p = setup(t);

  addTask(p, 'TI', A(0));
  setOk(p, 'TI', 'in_progress', A(1));
  setOk(p, 'TI', 'interrupted', A(2));
  claimOk(p, 'TI', 'A1', A(10));
  const si = assertLocked(p, 'TI', 'A1', A(10), '§5 认领 interrupted 的任务之后');
  assert.equal(si.task.status, 'in_progress', '§5 interrupted 的任务认领后应为 in_progress');
  assert.equal(si.task.attempts, 2, '§4 attempts 是进入 in_progress 的次数：task set 一次、claim 一次');
  assert.equal(si.task.in_progress_since, atSec(10), '§5 claim 写 in_progress_since（最近一次进入 in_progress 的时间）');

  addTask(p, 'TF', A(20));
  setOk(p, 'TF', 'in_progress', A(21));
  setOk(p, 'TF', 'failed', A(22));
  claimOk(p, 'TF', 'A2', A(30));
  const sf = assertLocked(p, 'TF', 'A2', A(30), '§5 认领 failed 的任务之后');
  assert.equal(sf.task.status, 'in_progress', '§5 failed 的任务认领后应为 in_progress');
  assert.equal(sf.task.attempts, 2, '§4 attempts 是进入 in_progress 的次数：task set 一次、claim 一次');

  addTask(p, 'GATE', A(40));
  addTask(p, 'TP', A(40), ['--deps', 'GATE']);
  assert.equal(show(p, 'TP', A(40)).task.status, 'pending', '准备阶段：依赖 GATE 还没 passed，TP 应为 pending（§4.1 规则 1）');
  register(p, 'A3', 'TP', A(41));
  expectRejected(claim(p, 'TP', 'A3', A(42)), '§5 task claim：任务须为 ready、interrupted 或 failed；依赖未满足的 pending 任务');
  const sp = assertUnlocked(p, 'TP', A(42), '§5 认领 pending 任务被拒之后');
  assert.equal(sp.task.status, 'pending', '§5 认领被拒之后任务状态不变');
  assert.equal(sp.task.attempts, 0, '§5 认领被拒之后 attempts 不变');

  addTask(p, 'TB', A(50));
  okData(p.run(['task', 'block', 'TB', ...WHY_BLOCKED], { env: A(51) }), '§4.2 task block TB');
  register(p, 'A4', 'TB', A(52));
  expectRejected(claim(p, 'TB', 'A4', A(53)), '§5 task claim：任务须为 ready、interrupted 或 failed；blocked 的任务');
  const sb = assertUnlocked(p, 'TB', A(53), '§5 认领 blocked 任务被拒之后');
  assert.equal(sb.task.status, 'blocked', '§5 认领被拒之后任务状态不变');
  assert.equal(sb.task.attempts, 0, '§5 认领被拒之后 attempts 不变');
});

test('§5 同一个 Agent 重复 claim 等于续期，幂等：attempts 与 in_progress_since 不变，锁的心跳刷新', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0), ['--ttl', '60']);
  const first = assertLocked(p, 'T1', 'A1', A(0), '§5 第一次认领之后');
  assert.equal(first.task.attempts, 1, '§5 第一次认领后 attempts 为 1');

  for (const round of [1, 2]) {
    okData(claim(p, 'T1', 'A1', A(50), ['--ttl', '60']), `§5 同一个 Agent 第 ${round + 1} 次 claim（等于续期，应成功）`);
    const s = assertLocked(p, 'T1', 'A1', A(50), `§5 同一个 Agent 第 ${round + 1} 次 claim 之后`);
    assert.equal(s.task.status, 'in_progress', '§5 续期不改任务状态');
    assert.equal(s.task.attempts, 1, '§5 续期是幂等的：没有再次进入 in_progress，attempts 仍为 1');
    assert.equal(s.task.in_progress_since, atSec(0), '§5 续期是幂等的：in_progress_since 仍是第一次认领的时间');
    assert.equal(s.lock.heartbeat_at, atSec(50), '§5 续期应刷新任务锁的 heartbeat_at');
    assert.equal(s.lock.ttl_sec, 60, '§5 续期时带同样的 --ttl 60，Lock.ttl_sec 仍为 60');
    assert.equal(s.lock.session, 'sess-a', '§5 续期后 Lock.session 仍是持有者的会话');
  }
  assert.equal(
    listTasks(p, A(50)).filter((x) => x.id === 'T1' && x.status === 'in_progress').length,
    1,
    '§5 续期之后任务列表里 T1 仍只有一条、状态 in_progress',
  );

  // 行为上：没有 50 秒时的续期，这把 ttl 60 秒的锁在 61 秒时就死了。
  register(p, 'B1', 'T1', B(100));
  expectError(claim(p, 'T1', 'B1', B(100)), 4, 'locked', '§5 续期之后 50 秒（≤ ttl 60）仍是活锁，别的 Agent claim');
  expectError(claim(p, 'T1', 'B1', B(111)), 4, 'stale_lock', '§5 续期之后 61 秒（> ttl 60）锁已死，不带 --steal 的 claim');
  assert.equal(show(p, 'T1', B(111)).task.attempts, 1, '§5 别人认领失败不增加 attempts');
});

test('§5 在三种进行中状态之间流转（in_progress / under_review / testing）时任务锁保留', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0));

  let sec = 0;
  let from = 'in_progress';
  for (const to of INNER_PATH) {
    sec += 10;
    setOk(p, 'T1', to, A(sec));
    const s = assertLocked(p, 'T1', 'A1', A(sec), `§5 task set ${from} → ${to} 之后（仍是进行中状态，任务锁不应删除）`);
    assert.equal(s.task.status, to, `§4.1 流转表：${from} → ${to} 之后 status 应为 ${to}`);
    from = to;
  }
});

for (const [from, to] of EXIT_EDGES) {
  test(`§5 task set 把任务从 ${from} 移到 ${to}（移出进行中状态）后任务锁消失`, (t) => {
    const p = setup(t);
    addTask(p, 'T1', A(0));
    claimOk(p, 'T1', 'A1', A(0));
    if (to === 'passed') recordPass(p, 'T1', A(5)); // §4.1 规则 2：passed 要有不早于 in_progress_since 的 pass 证据
    if (from !== 'in_progress') setOk(p, 'T1', from, A(10));

    const held = assertLocked(p, 'T1', 'A1', A(10), `准备阶段：任务处于 ${from}（进行中状态）时`);
    assert.equal(held.task.status, from, `准备阶段：任务应为 ${from}`);

    setOk(p, 'T1', to, A(20), to === 'blocked' ? WHY_BLOCKED : []);

    const s = assertUnlocked(p, 'T1', A(20), `§5 task set 把任务从 ${from} 移到 ${to}（移出进行中状态）之后`);
    assert.equal(s.task.status, to, `§4.1 流转表：${from} → ${to} 之后 status 应为 ${to}`);
  });
}

test('§4.2 / §5 task release：默认变 interrupted，--to ready 变 ready；释放后任务锁不在，别的 Agent 可以直接认领', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  claimOk(p, 'T1', 'A1', A(0));
  claimOk(p, 'T2', 'A2', A(0));

  okData(p.run(['task', 'release', 'T1', '--agent', 'A1', '--reason', '换人接手'], { env: A(60) }), '§4.2 task release T1 --agent A1 --reason …');
  const s1 = assertUnlocked(p, 'T1', A(60), '§4.2 task release 之后的 T1（释放即放开任务锁）');
  assert.equal(s1.task.status, 'interrupted', '§4.2 task release 默认 --to interrupted');

  okData(p.run(['task', 'release', 'T2', '--agent', 'A2', '--to', 'ready'], { env: A(60) }), '§4.2 task release T2 --agent A2 --to ready');
  const s2 = assertUnlocked(p, 'T2', A(60), '§4.2 task release --to ready 之后的 T2（释放即放开任务锁）');
  assert.equal(s2.task.status, 'ready', '§4.2 task release --to ready 之后任务应为 ready');

  const next = nextData(p, A(60));
  assert.ok(next.ready.some((x) => x?.id === 'T2'), `§4.2 next：释放为 ready 的 T2 应在 ready 里，实际 ${brief(next.ready.map((x) => x?.id))}`);
  assert.ok(
    next.resumable.some((x) => x?.id === 'T1'),
    `§4.2 next：释放为 interrupted 的 T1 应在 resumable 里，实际 ${brief(next.resumable.map((x) => x?.id))}`,
  );

  // 一分钟后别的 Agent 直接认领。原来的锁若还留着，按默认 ttl 1800 秒仍是活锁，这里就会被 locked 挡住。
  claimOk(p, 'T1', 'B1', B(120));
  claimOk(p, 'T2', 'B2', B(120));
  for (const [task, agent] of [['T1', 'B1'], ['T2', 'B2']]) {
    const s = assertLocked(p, task, agent, B(120), `§5 释放之后 ${agent} 认领 ${task}`);
    assert.equal(s.task.status, 'in_progress', `§5 ${task} 被重新认领后应为 in_progress`);
    assert.equal(s.task.attempts, 2, `§4 attempts 是进入 in_progress 的次数：原持有者一次、${agent} 一次`);
  }
});

// ---------------------------------------------------------------------------
// §3 全局写锁 locks/state.lock
// ---------------------------------------------------------------------------

test('§3 全局写锁：写命令结束后（成功或出错）locks/state.lock 都已释放', (t) => {
  const p = setup(t);
  const free = (after) =>
    assert.ok(!p.exists(STATE_LOCK), `§3：命令结束（含异常）必须释放全局写锁；${after}之后 ${STATE_LOCK} 不应存在`);

  free('init ');
  addTask(p, 'T1', A(0));
  free('task add（成功）');
  expectError(p.run(['task', 'add', '--id', 'T1', '--title', '重复的 ID'], { env: A(1) }), 4, 'exists', '§4.2 task add：ID 已存在');
  free('task add（exists，退出码 4）');
  expectError(setStatus(p, 'T1', 'testing', A(2)), 4, 'invalid_transition', '§4.1 规则 4：ready → testing 不合法');
  free('task set（invalid_transition，退出码 4）');
  expectError(p.run(['task', 'dep', 'add', 'T1', 'NOPE'], { env: A(3) }), 1, 'dep_unknown', '§4.2 task dep add：依赖不存在');
  free('task dep add（dep_unknown，退出码 1）');

  claimOk(p, 'T1', 'A1', A(4));
  free('agent register 与 task claim（成功）');
  register(p, 'B1', 'T1', B(5));
  expectError(claim(p, 'T1', 'B1', B(5)), 4, 'locked', '§5 活锁属于别的 Agent 时 claim');
  free('task claim（locked，退出码 4）');
  okData(heartbeat(p, 'A1', A(6)), '§5 agent heartbeat');
  free('agent heartbeat（成功）');
  okData(finish(p, 'A1', 'interrupted', A(7)), '§5 agent finish');
  free('agent finish（成功）');
});

test('§3 全局写锁：at 超过 30 秒的 state.lock 视为失效，写命令删掉重拿后照常完成并释放', (t) => {
  const p = setup(t);
  addTask(p, 'T0', A(0));

  const deadPid = spawnSync(process.execPath, ['-e', '']).pid; // 一个已经退出的进程
  const cases = [
    { id: 'S1', pid: deadPid, lockAt: 100, now: 131, how: '持有者进程已经不在了' },
    { id: 'S2', pid: process.pid, lockAt: 200, now: 231, how: '持有者进程还活着；规格只看 at，没有附加“进程已死”的条件' },
  ];
  for (const c of cases) {
    // 时间按 ENG_NOW 计（§1：ENG_NOW 覆盖当前时间）：锁的 at 是 lockAt 秒，命令在 now 秒执行，相差 31 秒。
    const what = `§3：state.lock 的 at 距当前时间（ENG_NOW）已过去 31 秒（超过 30 秒，${c.how}），应视为失效、删掉重拿`;
    p.write(STATE_LOCK, JSON.stringify({ pid: c.pid, session: 'sess-gone', actor: 'gone-agent', at: atSec(c.lockAt) }));
    const res = p.run(['task', 'add', '--id', c.id, '--title', '接管失效的全局写锁'], { env: A(c.now), timeout: 60_000 });
    okData(res, `${what}；task add --id ${c.id}`);
    assert.ok(listIds(p, A(c.now)).includes(c.id), `${what}；之后任务 ${c.id} 应已加入`);
    assert.ok(!p.exists(STATE_LOCK), `${what}；命令结束后全局写锁应已释放（${STATE_LOCK} 不应存在）`);
  }

  verifyOk(p, A(300), '§3 接管失效的全局写锁之后');
  assertLogIntact(p, '§3 接管失效的全局写锁之后');
});

test('§3 全局写锁：锁被占用期间别的写命令不落盘（退避重试），锁释放后才完成', async (t) => {
  const p = setup(t);
  addTask(p, 'T0', A(0));

  const eventsBefore = p.read('.eng/events.jsonl');
  const stateBefore = p.read('.eng/state.json');
  // 一把“刚拿到”的锁：at 与下面那条命令的 ENG_NOW 相同（距今 0 秒，不会失效），pid 是活的进程。
  const held = JSON.stringify({ pid: process.pid, session: 'sess-holder', actor: 'holder', at: atSec(10) });
  p.write(STATE_LOCK, held);

  const h = spawnEng(p.root, ['task', 'add', '--id', 'W1', '--title', '等全局写锁的写命令'], { json: true, env: A(10), timeout: 60_000 });
  try {
    await pause(800); // 给子进程留出启动并走到“拿锁”的时间；远小于规格的 10 秒等待上限，不是在等超时
    if (h.exited()) {
      const early = await h.done;
      assert.fail(`§3：拿不到全局写锁应抖动退避重试（最多等 10 秒），而不是不到 1 秒就结束${describeRun(early)}`);
    }
    assert.equal(p.read('.eng/events.jsonl'), eventsBefore, '§3：没拿到全局写锁之前不许追加事件');
    assert.equal(p.read('.eng/state.json'), stateBefore, '§3：没拿到全局写锁之前不许写快照');
    assert.equal(
      p.exists(STATE_LOCK) ? p.read(STATE_LOCK) : null,
      held,
      '§3：别人持有的、没有失效的 state.lock（at 距今 0 秒）不许删除或改写',
    );

    p.rm(STATE_LOCK); // 持有者释放
    const res = await h.done;
    okData(res, '§3：全局写锁释放后，等待中的写命令应拿到锁并完成');
  } finally {
    h.kill('SIGKILL');
    await h.done;
  }

  assert.ok(listIds(p, A(10)).includes('W1'), '§3：拿到锁之后写入应已落盘（任务 W1 在列表里）');
  assert.ok(!p.exists(STATE_LOCK), `§3：命令结束后全局写锁应已释放（${STATE_LOCK} 不应存在）`);
  verifyOk(p, A(11), '§3 等锁的写命令完成之后');
  assertLogIntact(p, '§3 等锁的写命令完成之后');
});

test('§3 / §6 长时间操作不许持锁：test run 执行命令期间 locks/state.lock 不存在', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));

  // 被 test run 执行的探针：把“此刻全局写锁在不在”写到临时项目之外的文件里。
  const probe = p.scratch('probe.mjs');
  const out = p.scratch('probe.json');
  fs.writeFileSync(
    probe,
    [
      "import fs from 'node:fs';",
      'const [lock, out] = process.argv.slice(2);',
      'fs.writeFileSync(out, JSON.stringify({ lock_existed: fs.existsSync(lock) }));',
      '',
    ].join('\n'),
  );

  const res = p.run(
    ['test', 'run', '--task', 'T1', '--suite', 'lock-probe', '--', process.execPath, probe, p.abs(STATE_LOCK), out],
    { env: A(10) },
  );
  const data = okData(res, '§6 test run：命令成功时退出码 0');
  assert.ok(fs.existsSync(out), `§6 test run 应真的执行了 -- 之后的命令${describeRun(res)}`);
  assert.equal(
    JSON.parse(fs.readFileSync(out, 'utf8')).lock_existed,
    false,
    '§3：长时间操作（跑测试）不许持锁；§6：test run 不持全局锁执行命令——命令运行期间 locks/state.lock 不应存在',
  );
  assert.equal(data.run?.result, 'pass', `§6 test run --json 应为 {run:TestRun}，命令成功时 result=pass${describeRun(res)}`);
  assert.ok(!p.exists(STATE_LOCK), `§3：test run 结束后全局写锁应已释放（${STATE_LOCK} 不应存在）`);
});

// ---------------------------------------------------------------------------
// §3 崩溃后的状态：快照落后
// ---------------------------------------------------------------------------

test('§3 崩溃后的状态：事件已追加而快照没写（快照落后）——verify 只给 state_behind 警告且不改文件，读状态时自动补放', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  const behind = p.read('.eng/state.json');
  addTask(p, 'T2', A(10));
  const eventsText = p.read('.eng/events.jsonl');
  const count = checkEventChain(p.root).count;
  assert.ok(
    JSON.parse(behind).seq < count,
    `准备阶段：第一条 task add 之后的快照 seq（${JSON.parse(behind).seq}）应小于现在的事件条数（${count}）（§2.2：seq 是已应用到的最后一个 seq）`,
  );

  // 模拟：T2 的事件已经追加，快照还没来得及写进程就没了。
  p.write('.eng/state.json', behind);

  const res = p.run(['verify'], { env: A(20) });
  const v = okData(res, '§3 / §10：快照落后不算错误，verify 应退出码 0');
  assert.equal(v.ok, true, `§10：state_behind 只是警告，verify 的 ok 应为 true${describeRun(res)}`);
  assert.deepEqual(v.problems, [], `§10：state_behind 只是警告，不应出现在 problems 里${describeRun(res)}`);
  assert.ok(
    Array.isArray(v.warnings) && v.warnings.some((w) => w?.code === 'state_behind'),
    `§10：快照落后时 verify 的 warnings 应包含 state_behind，实际 ${brief(v.warnings)}`,
  );
  assert.equal(p.read('.eng/state.json'), behind, '§10：verify 不修改任何文件，state.json 应保持原样');
  assert.equal(p.read('.eng/events.jsonl'), eventsText, '§10：verify 不修改任何文件，events.jsonl 应保持原样');

  assert.deepEqual(
    sorted(listIds(p, A(20))),
    ['T1', 'T2'],
    '§3：读状态时发现 state.seq < 最后事件 seq，应自动补放缺的事件（task list 应看得到 T2），不算错误',
  );
  assert.equal(show(p, 'T2', A(20)).task.status, 'ready', '§3：补放之后 T2 的内容应与事件一致（没有依赖，ready）');

  addTask(p, 'T3', A(30));
  assert.deepEqual(sorted(listIds(p, A(30))), ['T1', 'T2', 'T3'], '§3：快照落后时写命令照常进行，之前的事件一条不丢');
  assertLogIntact(p, '§3 快照落后之后再执行一条写命令（快照应补到最新）');

  const v2 = verifyOk(p, A(40), '§3 快照落后之后再执行一条写命令');
  assert.ok(
    !(v2.warnings ?? []).some((w) => w?.code === 'state_behind'),
    `§10：写命令之后快照已是最新，不应再有 state_behind 警告，实际 ${brief(v2.warnings)}`,
  );
});

// ---------------------------------------------------------------------------
// §3 / §5 并发
// ---------------------------------------------------------------------------

test('§5 并发：8 个进程同时 claim 同一个任务，恰好一个成功（退出码 0），其余 7 个退出码 4（locked）', async (t) => {
  const p = setup(t);
  const N = 8;
  const ROUNDS = 3; // 同样的比拼做三遍（每遍换新的任务和 Agent），多给竞态一些露头的机会

  for (let round = 1; round <= ROUNDS; round += 1) {
    const base = round * 100;
    const task = `RACE-${round}`;
    const what = `§5 第 ${round} 遍：${N} 个进程同时 task claim ${task}`;
    addTask(p, task, A(base));

    const racers = Array.from({ length: N }, (_, i) => {
      const agent = `r${round}-w${i + 1}`;
      return { agent, env: { ENG_NOW: atSec(base + 10), ENG_SESSION: `sess-r${round}-w${i + 1}`, ENG_ACTOR: agent } };
    });
    for (const r of racers) register(p, r.agent, task, { ...r.env, ENG_NOW: atSec(base + 5) });

    const results = await Promise.all(
      racers.map((r) => spawnEng(p.root, ['task', 'claim', task, '--agent', r.agent], { json: true, env: r.env, timeout: 60_000 }).done),
    );
    const names = racers.map((r) => r.agent);
    const where = resultTable(names, results);
    assertAllExited(names, results, what);

    const winners = results.map((res, i) => (res.code === 0 ? i : -1)).filter((i) => i !== -1);
    assert.equal(winners.length, 1, `${what}：应恰好一个成功（退出码 0），实际 ${winners.length} 个${where}`);
    const losers = results.filter((res) => res.code !== 0);
    assert.deepEqual(
      losers.map((res) => res.code),
      Array(N - 1).fill(4),
      `${what}：其余 ${N - 1} 个应退出码 4（冲突）${where}`,
    );
    okData(results[winners[0]], `${what}：抢到的那个进程`);
    for (const res of losers) expectError(res, 4, 'locked', `${what}：没抢到的进程（此时活锁属于别的 Agent）`);

    const winner = racers[winners[0]];
    const s = assertLocked(p, task, winner.agent, winner.env, `${what} 之后（锁应归抢到的那个 Agent）`);
    assert.equal(s.task.status, 'in_progress', `${what} 之后任务应为 in_progress`);
    assert.equal(s.task.attempts, 1, `${what}：只有一个进程进入了 in_progress，attempts 应为 1（§4）${where}`);
    assert.equal(s.lock.session, winner.env.ENG_SESSION, `${what}：Lock.session 应是抢到的那个进程的会话`);
    assert.ok(!p.exists(STATE_LOCK), `${what} 之后全局写锁应已释放（§3）`);
  }

  verifyOk(p, A(1000), `§5 ${ROUNDS} 遍并发认领之后`);
  assertLogIntact(p, `§5 ${ROUNDS} 遍并发认领之后`);
});

test('§3 并发：10 个进程同时各加一个不同的任务，全部成功；之后 verify 通过且任务数为 10', async (t) => {
  const p = setup(t);
  const N = 10;
  const ids = Array.from({ length: N }, (_, i) => `C-${pad2(i + 1)}`);
  const what = `§3 ${N} 个进程同时 task add`;

  const results = await Promise.all(
    ids.map(
      (id, i) =>
        spawnEng(p.root, ['task', 'add', '--id', id, '--title', `并发任务 ${id}`, '--priority', i % 2 === 0 ? 'P1' : 'P2'], {
          json: true,
          env: A(10, { ENG_SESSION: `sess-c${i + 1}`, ENG_ACTOR: `adder-${i + 1}` }),
          timeout: 60_000,
        }).done,
    ),
  );
  const where = resultTable(ids, results);
  assertAllExited(ids, results, what);
  for (const [i, res] of results.entries()) {
    okData(res, `${what}：${ids[i]}（拿不到全局写锁应退避重试、最多等 10 秒，${N} 条短写入都应成功）${where}`);
  }

  const v = verifyOk(p, A(20), `${what} 之后`);
  const tasks = listTasks(p, A(20));
  assert.equal(tasks.length, N, `${what} 之后任务数应为 ${N}，实际 ${tasks.length}：${brief(tasks.map((x) => x.id))}`);
  assert.deepEqual(sorted(tasks.map((x) => x.id)), ids, `${what} 之后任务列表应恰好是这 ${N} 个任务`);
  for (const task of tasks) {
    assert.equal(task.status, 'ready', `§4.1 规则 1：没有依赖的新任务加入后立即是 ready（${task.id}）`);
    assert.equal(task.title, `并发任务 ${task.id}`, `${what}：各自的内容不应串（${task.id} 的标题）`);
  }

  const { chain, state } = assertLogIntact(p, `${what} 之后`);
  assert.ok(chain.count >= N, `${what} 之后事件日志至少应有 ${N} 条事件，实际 ${chain.count}`);
  assert.equal(v.events, chain.count, '§10：verify 的 events 应是事件条数');
  assert.equal(v.head, chain.head, '§10：verify 的 head 应是最后一条事件的 hash');
  assert.deepEqual(
    sorted(Object.values(state.tasks ?? {}).map((x) => x?.id)),
    ids,
    `§2.2：${what} 之后快照 state.json 的 tasks 应恰好是这 ${N} 个任务`,
  );
  assert.ok(!p.exists(STATE_LOCK), `${what} 之后全局写锁应已释放（§3）`);
});

test('§5 并发：6 个 Agent 同时认领各自不同的任务，互不妨碍，全部成功', async (t) => {
  const p = setup(t);
  const N = 6;
  const pairs = Array.from({ length: N }, (_, i) => ({
    task: `P-${i + 1}`,
    agent: `solo-${i + 1}`,
    env: A(10, { ENG_SESSION: `sess-p${i + 1}`, ENG_ACTOR: `solo-${i + 1}` }),
  }));
  for (const x of pairs) {
    addTask(p, x.task, A(0));
    register(p, x.agent, x.task, { ...x.env, ENG_NOW: atSec(5) });
  }
  const what = `§5 ${N} 个 Agent 同时认领各自的任务`;

  const results = await Promise.all(
    pairs.map((x) => spawnEng(p.root, ['task', 'claim', x.task, '--agent', x.agent], { json: true, env: x.env, timeout: 60_000 }).done),
  );
  const names = pairs.map((x) => `${x.agent}→${x.task}`);
  const where = resultTable(names, results);
  assertAllExited(names, results, what);
  for (const [i, res] of results.entries()) {
    okData(res, `${what}：${names[i]}（任务锁按任务划分；全局写锁只需短暂等待，都应成功）${where}`);
  }

  for (const x of pairs) {
    const s = assertLocked(p, x.task, x.agent, x.env, `${what} 之后的 ${x.task}`);
    assert.equal(s.task.status, 'in_progress', `${what} 之后 ${x.task} 应为 in_progress`);
    assert.equal(s.task.attempts, 1, `${what} 之后 ${x.task} 的 attempts 应为 1`);
    assert.equal(s.lock.session, x.env.ENG_SESSION, `${what} 之后 ${x.task} 的 Lock.session 应是认领者的会话`);
  }
  assert.ok(!p.exists(STATE_LOCK), `${what} 之后全局写锁应已释放（§3）`);
  verifyOk(p, A(20), `${what} 之后`);
  assertLogIntact(p, `${what} 之后`);
});

test('§3 并发：写命令进行时，并发的读命令不报错；写入一条不丢', async (t) => {
  const p = setup(t);
  addTask(p, 'BASE', A(0));

  const W = 6;
  const writes = Array.from({ length: W }, (_, i) => `M-${pad2(i + 1)}`);
  const reads = [['task', 'list'], ['task', 'show', 'BASE'], ['next']];
  const jobs = [];
  for (let i = 0; i < W; i += 1) {
    jobs.push({
      kind: 'write',
      name: `task add ${writes[i]}`,
      h: spawnEng(p.root, ['task', 'add', '--id', writes[i], '--title', `并发写入 ${writes[i]}`], {
        json: true,
        env: A(10, { ENG_SESSION: `sess-m${i + 1}` }),
        timeout: 60_000,
      }),
    });
    const args = reads[i % reads.length];
    jobs.push({
      kind: 'read',
      name: args.join(' '),
      args,
      h: spawnEng(p.root, args, { json: true, env: A(10, { ENG_SESSION: `sess-reader-${i + 1}` }), timeout: 60_000 }),
    });
  }
  const results = await Promise.all(jobs.map((j) => j.h.done));
  const names = jobs.map((j) => j.name);
  const where = resultTable(names, results);
  assertAllExited(names, results, '§3 读写并发');

  const known = new Set(['BASE', ...writes]);
  for (const [i, res] of results.entries()) {
    const job = jobs[i];
    if (job.kind === 'write') {
      okData(res, `§3 读写并发：${job.name}（等全局写锁，应成功）${where}`);
      continue;
    }
    const data = okData(
      res,
      `§3 读写并发：${job.name}（快照是原子替换的；快照落后时自动补放，不算错误——读命令应照常成功）${where}`,
    );
    if (job.args[0] === 'task' && job.args[1] === 'list') {
      const seen = (data.tasks ?? []).map((x) => x.id);
      assert.ok(seen.includes('BASE'), `§3 读写并发：task list 应始终看得到之前已有的任务 BASE，实际 ${brief(seen)}`);
      assert.deepEqual(seen.filter((id) => !known.has(id)), [], `§3 读写并发：task list 不应读出不存在的任务，实际 ${brief(seen)}`);
    } else if (job.args[0] === 'task' && job.args[1] === 'show') {
      assert.equal(data.task?.id, 'BASE', `§3 读写并发：task show BASE 应读到 BASE，实际 ${brief(data.task)}`);
    }
  }

  assert.deepEqual(sorted(listIds(p, A(20))), sorted(known), '§3 读写并发之后：并发写入的任务应全部都在，一条不丢');
  verifyOk(p, A(20), '§3 读写并发之后');
  // 这里只核对日志本身：规格没说读命令补放之后要不要把快照写回，快照是否最新不在本用例的断言范围内。
  assertLogIntact(p, '§3 读写并发之后', { withState: false });
});

// ---------------------------------------------------------------------------
// §3 崩溃：写命令在随机时刻被 SIGKILL
// ---------------------------------------------------------------------------

/** 轮数：默认 20，至少 15；想多跑几轮可以设环境变量 ENG_TEST_CRASH_ROUNDS。 */
const CRASH_ROUNDS = Math.max(15, Math.floor(Number(process.env.ENG_TEST_CRASH_ROUNDS)) || 20);

/** 每轮连续写入条数的上限（只是保险：正常情况下一轮写不了几条就被杀了）。 */
const MAX_WRITES_PER_ROUND = 40;

test(
  `§3 崩溃：连续写入的进程在随机时刻被 SIGKILL（${CRASH_ROUNDS} 轮）——每轮之后 verify 通过，或经一次写命令自愈 / repair 后通过，且已经以退出码 0 返回的写入一条不少`,
  async (t) => {
    const p = setup(t);

    // eng 一条命令一个进程，所以“连续写入”就是一条接一条地起写命令（task add），SIGKILL 落在当时正在跑的那一条上。
    //
    // 逻辑时钟：每条命令比上一条晚一分钟。被杀的进程如果留下了 state.lock，它的 at 对后面的命令来说已经超过 30 秒
    // （§3：视为失效，删掉重拿），所以不需要等真实时间。真实时间只用来挑下手的时刻。
    let tick = 0;
    const nextEnv = (extra = {}) => ({ ENG_NOW: at((tick += 1)), ...extra });

    const titleOf = (id) => `崩溃用例的写入 ${id}`;
    const attempted = new Set(); // 发起过的全部写入（任务 ID）
    const acked = new Set(); // 已经以退出码 0 返回的写入
    const log = []; // 每轮的现场，断言失败时附在信息后面
    const recent = () => `\n  最近几轮的现场：${JSON.stringify(log.slice(-4))}`;

    /** 命令因为等不到全局写锁而失败时，在断言信息里说明这把锁为什么应该已经失效。 */
    const lockHint = (res) =>
      res.json?.error?.code === 'state_locked'
        ? '\n  提示：此时没有任何进程在写。被杀的进程留下的 state.lock，其 at 按 ENG_NOW 计已过去至少 1 分钟（超过 30 秒），' +
          '应视为失效、删掉重拿（§1：ENG_NOW 覆盖当前时间；§3）。'
        : '';

    const startWrite = (id, extra) => {
      attempted.add(id);
      return spawnEng(p.root, ['task', 'add', '--id', id, '--title', titleOf(id)], { json: true, env: nextEnv(extra), timeout: 60_000 });
    };

    /** 已确认的写入都还在、内容没变；任务列表里也没有凭空多出来的东西。返回 id → title。 */
    const checkAcked = (label) => {
      const res = p.run(['task', 'list'], { env: nextEnv() });
      const data = okData(res, `§3 / §4.2 ${label}，task list 应照常成功（快照落后时自动补放，不算错误）${lockHint(res)}`);
      assert.ok(Array.isArray(data.tasks), `§4.2：task list --json 的 data 应为 {tasks:[Task]}，实际 ${brief(data)}`);
      const titles = new Map(data.tasks.map((x) => [x.id, x.title]));
      const missing = [...acked].filter((id) => !titles.has(id));
      assert.deepEqual(
        missing,
        [],
        `§3：${label}，已经以退出码 0 返回的写入都应该还在（事件追加并 fsync 之后才算完成），丢了 ${missing.length} 条${recent()}`,
      );
      const garbled = [...acked].filter((id) => titles.get(id) !== titleOf(id));
      assert.deepEqual(garbled, [], `§3：${label}，已经以退出码 0 返回的写入内容不应改变${recent()}`);
      const unknown = [...titles.keys()].filter((id) => !attempted.has(id));
      assert.deepEqual(unknown, [], `§3：${label}，任务列表里不应出现没有发起过的写入${recent()}`);
      return titles;
    };

    /** verify 通过；或经一次写命令自愈后通过；或经 repair 后通过。返回走的是哪一条路。 */
    const settle = (tag, label) => {
      const v1 = p.run(['verify'], { env: nextEnv() });
      if (verifyPasses(v1)) return { via: 'verify', problems: [] };
      const problems = problemCodes(v1);

      const healId = `HEAL-${tag}`;
      attempted.add(healId);
      const w = p.run(['task', 'add', '--id', healId, '--title', titleOf(healId)], { env: nextEnv() });
      if (w.code === 0) acked.add(healId);
      const v2 = p.run(['verify'], { env: nextEnv() });
      if (verifyPasses(v2)) return { via: 'write', problems };

      const rep = p.run(['repair'], { env: nextEnv() });
      const v3 = p.run(['verify'], { env: nextEnv() });
      assert.ok(
        verifyPasses(v3),
        [
          `§3 / §10：${label}，verify 应通过，或经一次写命令自愈后通过，或经 repair 后通过。`,
          `  崩溃后的第一次 verify：${describeRun(v1)}`,
          `  用来自愈的写命令：${describeRun(w)}${lockHint(w)}`,
          `  它之后的 verify：${describeRun(v2)}`,
          `  repair：${describeRun(rep)}`,
          `  repair 之后的 verify：${describeRun(v3)}${recent()}`,
        ].join('\n'),
      );
      return { via: 'repair', problems };
    };

    // 先量一下一条写命令大概要多久，用来挑“随机时刻”。
    const samples = [];
    for (let i = 1; i <= 3; i += 1) {
      const id = `CAL-${i}`;
      const started = Date.now();
      okData(await startWrite(id).done, `§4.2 task add --id ${id}（崩溃用例的准备阶段）`);
      samples.push(Date.now() - started);
      acked.add(id);
    }
    const typical = Math.max(20, [...samples].sort((a, b) => a - b)[1]); // 三次里的中位数

    const stats = { killed: 0, lock_left: 0, landed: 0, via: { verify: 0, write: 0, repair: 0 } };

    for (let round = 1; round <= CRASH_ROUNDS; round += 1) {
      // 挑时刻（相对本轮“连续写入”开始）：奇数轮在第一条写命令的生命期里分层取点，从刚启动到收尾都覆盖到；
      // 偶数轮在大约两条半写命令的时长里均匀取点，杀到的可能是第一条，也可能是后面的。
      const fraction = (round - 1 + Math.random()) / CRASH_ROUNDS;
      const delay = Math.round(round % 2 === 1 ? typical * (0.2 + 1.1 * fraction) : typical * 2.5 * Math.random());
      const entry = { round, delay_ms: delay, acked: [], killed: null };
      log.push(entry);
      const unharmed = (res, which) =>
        assert.ok(
          res.code === 0 && !res.timedOut,
          `§3：第 ${round} 轮里没有被杀的写命令（${which}）应以退出码 0 完成——前面的崩溃留下的东西应由写命令自己处理掉` +
            `（失效的 state.lock 删掉重拿、半行截掉、落后的快照补放）${describeRun(res)}${lockHint(res)}${recent()}`,
        );

      // 每轮先来一条不打断的写命令：上一轮被杀之后，紧接着的写命令必须能照常完成。
      const anchor = `A${pad2(round)}`;
      unharmed(await startWrite(anchor, { ENG_SESSION: `sess-crash-${round}` }).done, anchor);
      acked.add(anchor);
      entry.acked.push(anchor);

      // 然后连续写入，到了挑好的时刻就把正在跑的那一条 SIGKILL。
      let killAt = Date.now() + delay;
      for (let i = 0; i < MAX_WRITES_PER_ROUND; i += 1) {
        const id = `K${pad2(round)}-${pad2(i)}`;
        const h = startWrite(id, { ENG_SESSION: `sess-crash-${round}` });
        const timer = setTimeout(() => h.kill('SIGKILL'), Math.max(0, killAt - Date.now()));
        const res = await h.done;
        clearTimeout(timer);

        if (res.signal === 'SIGKILL' && !res.timedOut) {
          entry.killed = id;
          break;
        }
        unharmed(res, id);
        acked.add(id);
        entry.acked.push(id);
        // 时刻到了却没杀到（这一条刚好先结束了）：在下一条写命令的生命期里重新挑一个时刻。
        if (Date.now() >= killAt) killAt = Date.now() + Math.round(Math.random() * typical);
      }
      assert.ok(entry.killed !== null, `测试自身：第 ${round} 轮连续写了 ${MAX_WRITES_PER_ROUND} 条都没能杀到进程${recent()}`);
      stats.killed += 1;

      entry.lock_left = p.exists(STATE_LOCK);
      if (entry.lock_left) stats.lock_left += 1;

      const settled = settle(pad2(round), `第 ${round} 轮 SIGKILL 之后`);
      entry.via = settled.via;
      if (settled.problems.length > 0) entry.problems = settled.problems;
      stats.via[settled.via] += 1;

      const titles = checkAcked(`第 ${round} 轮 SIGKILL 之后`);
      if (titles.has(entry.killed)) {
        entry.killed_write_landed = true; // 被杀的那条其实已经落盘了，只是没来得及返回：允许
        stats.landed += 1;
      }
    }

    // 收尾：再来一条没被打断的写命令，它必须成功；之后状态完全正常。
    attempted.add('FINAL');
    const last = p.run(['task', 'add', '--id', 'FINAL', '--title', titleOf('FINAL')], { env: nextEnv() });
    okData(last, `§3：${CRASH_ROUNDS} 轮 SIGKILL 之后再执行一条写命令（崩溃留下的东西应由它自愈）${lockHint(last)}${recent()}`);
    acked.add('FINAL');
    assert.ok(
      !p.exists(STATE_LOCK),
      `§3：这条写命令结束后全局写锁应已释放（被杀的进程留下的失效锁也应已被删掉重拿），${STATE_LOCK} 不应存在`,
    );

    const v = verifyOk(p, nextEnv(), `§3 ${CRASH_ROUNDS} 轮 SIGKILL 并再写一条之后`);
    const { chain } = assertLogIntact(p, `§3 ${CRASH_ROUNDS} 轮 SIGKILL 并再写一条之后`);
    assert.equal(v.events, chain.count, '§10：verify 的 events 应是事件条数');
    assert.equal(v.head, chain.head, '§10：verify 的 head 应是最后一条事件的 hash');
    checkAcked(`${CRASH_ROUNDS} 轮 SIGKILL 并再写一条之后`);

    assert.ok(stats.killed >= 15, `测试自身：至少应有 15 轮真的杀到了进程，实际 ${stats.killed} 轮`);
    t.diagnostic(
      `崩溃用例：${stats.killed} 轮 SIGKILL（一条写命令约 ${typical} ms）；确认写入 ${acked.size} 条；` +
        `被杀时留下 state.lock ${stats.lock_left} 次；被杀的写入其实已落盘 ${stats.landed} 次；` +
        `verify 直接通过 ${stats.via.verify} 次、经写命令自愈 ${stats.via.write} 次、经 repair ${stats.via.repair} 次`,
    );
  },
);
