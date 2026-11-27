// tools/eng/tests/r1-a-locks-tasks.test.mjs
//
// 第一轮独立审查（.eng/runtime/review/eng-tooling-r1.json）A 组的回归测试：锁、任务、恢复与校验。
// 覆盖的发现：#1 #2 #11 #15 #18 #23；低级 L1、L2（第一条）、L5、L13、L20、L24、L25。
// 测试名里带发现编号，便于对照。期望值来自 docs/engineering/ENG-STATE-SPEC.md（“§n”）、审查发现与总控的决定。
//
// 约定：
// - 黑盒：只通过命令行与临时项目里 .eng/ 的文件观察行为；每个用例自建临时项目（helpers.makeProject），结束后清理。
//   绝不读写真实项目的 .eng/ 与 .git/。
// - 时间用 ENG_NOW 推进（atSec(秒)），同一用例里不往回拨；ttl、锁失效一律靠拨 ENG_NOW。
//   真实时间只在并发 / 冻结用例里用来“挑时刻”，从不用它去等被测程序的超时。
// - 冻结用例：把被测进程必然会读的某个文件换成 FIFO（命名管道），进程读到那里就停住，测试决定何时放行。
//   这样“谁在什么时刻持有什么锁”是确定的，不靠偶然的调度。
// - 总控决定 6(a)：任何 eng 命令都会续上“锁文件里会话等于当前会话”的任务锁。所以凡是要让某把锁保持过期的用例，
//   持有者所在的会话之后不再执行任何命令；只读的核对一律直接读 .eng/ 下的文件。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';

import {
  atSec,
  canonical,
  checkEventChain,
  describeRun,
  eventLines,
  expectError,
  makeProject,
  okData,
  pause,
  problemCodes,
  sha256,
  spawnEng,
} from './helpers.mjs';

// ---------------------------------------------------------------------------
// 身份、路径与常量
// ---------------------------------------------------------------------------

/** 会话 A（默认身份：sess-a / boot-1 / tester）在基准时间之后 sec 秒。 */
const A = (sec = 0, extra = {}) => ({ ENG_NOW: atSec(sec), ...extra });

/** 会话 B（同一次开机）。 */
const B = (sec = 0, extra = {}) => ({ ENG_SESSION: 'sess-b', ENG_ACTOR: 'agent-b', ENG_NOW: atSec(sec), ...extra });

/** 会话 C（同一次开机）。 */
const C = (sec = 0, extra = {}) => ({ ENG_SESSION: 'sess-c', ENG_ACTOR: 'agent-c', ENG_NOW: atSec(sec), ...extra });

/**
 * 真实会话的身份来源（§1）：不设 ENG_SESSION / ENG_ACTOR，只有 CLAUDE_CODE_SESSION_ID。
 * 会话 Hook 与 Claude 会话里直接跑的命令就是这样（L13）。
 */
const REAL = (sid, sec = 0, extra = {}) => ({
  ENG_SESSION: undefined,
  ENG_ACTOR: undefined,
  CLAUDE_CODE_SESSION_ID: sid,
  ENG_NOW: atSec(sec),
  ...extra,
});

const STATE_LOCK = '.eng/locks/state.lock';
const taskLockRel = (id) => `.eng/locks/task-${id}.lock`;
const REPORT = '.eng/runtime/recovery-report.md';
const ACTIVE = ['in_progress', 'under_review', 'testing'];
const ZERO = '0'.repeat(64);

const brief = (value, n = 900) => JSON.stringify(value ?? null).slice(0, n);
const idOf = (x) => (typeof x === 'string' ? x : (x?.id ?? x?.task ?? null));
const ids = (list) => (Array.isArray(list) ? list.map(idOf) : []);
const pad3 = (n) => String(n).padStart(3, '0');

/** 一个已经退出的进程号（当作“持锁进程已经不在了”）。 */
const DEAD_PID = spawnSync(process.execPath, ['-e', '']).pid;

// ---------------------------------------------------------------------------
// 项目与命令
// ---------------------------------------------------------------------------

function setup(t, { git = false } = {}) {
  const p = makeProject({ git });
  t.after(() => p.cleanup());
  return p;
}

function addTask(p, id, env, extra = []) {
  return okData(p.run(['task', 'add', '--id', id, '--title', `任务 ${id}`, ...extra], { env }), `准备阶段：task add --id ${id}`);
}

function register(p, agent, task, env) {
  return okData(
    p.run(['agent', 'register', '--id', agent, '--role', 'dev', '--task', task], { env }),
    `准备阶段：agent register --id ${agent} --task ${task}`,
  );
}

function claim(p, task, agent, env, extra = []) {
  return p.run(['task', 'claim', task, '--agent', agent, ...extra], { env });
}

function claimOk(p, task, agent, env, extra = []) {
  register(p, agent, task, env);
  return okData(claim(p, task, agent, env, extra), `准备阶段：task claim ${task} --agent ${agent}`);
}

function setStatus(p, id, status, env, extra = []) {
  return p.run(['task', 'set', id, '--status', status, ...extra], { env });
}

function setOk(p, id, status, env, extra = []) {
  return okData(setStatus(p, id, status, env, extra), `准备阶段：task set ${id} --status ${status}`);
}

function record(p, task, result, env) {
  const res = p.run(['test', 'record', '--task', task, '--suite', 'unit', '--result', result], { env });
  const data = okData(res, `准备阶段：test record --task ${task} --result ${result}`);
  assert.match(String(data.run?.id), /^TR-\d{6}$/, `§6：test record --json 应为 {run:TestRun}${describeRun(res)}`);
  return data.run;
}

function recoverOk(p, env, extra = []) {
  return okData(p.run(['recover', ...extra], { env }), `§11 recover ${extra.join(' ')}`.trim());
}

/** 直接读快照（不经命令，免得触发“本会话续期”）。 */
function stateOf(p) {
  return p.readJson('.eng/state.json');
}

function taskOf(p, id) {
  const tasks = stateOf(p).tasks ?? {};
  return Object.hasOwn(tasks, id) ? tasks[id] : null;
}

function agentOf(p, id) {
  const agents = stateOf(p).agents ?? {};
  return Object.hasOwn(agents, id) ? agents[id] : null;
}

/** task.evidence[] 里的测试记录 ID。 */
const evidenceIds = (task) => (Array.isArray(task?.evidence) ? task.evidence.map(idOf) : []);

function readJsonOrNull(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function events(p) {
  return eventLines(p.root).map((l) => JSON.parse(l));
}

/** 事件日志按 §2.1 独立核对，并与快照的 seq / head 对上。 */
function assertLogIntact(p, what) {
  const chain = checkEventChain(p.root);
  assert.deepEqual(chain.problems, [], `${what}：事件日志应是完好的哈希链（§2.1：seq 连续、prev 衔接、hash 可重算）`);
  const st = stateOf(p);
  assert.equal(st.seq, chain.count, `${what}：state.json 的 seq 应等于最后一条事件的 seq（§2.2）`);
  assert.equal(st.head, chain.head, `${what}：state.json 的 head 应等于最后一条事件的 hash（§2.2）`);
  return chain;
}

function verifyOk(p, env, what) {
  const res = p.run(['verify'], { env });
  const d = okData(res, `${what}：verify 应通过（§10）`);
  assert.equal(d.ok, true, `${what}：verify 的 ok 应为 true${describeRun(res)}`);
  assert.deepEqual(d.problems, [], `${what}：verify 的 problems 应为空${describeRun(res)}`);
  return d;
}

/** JSON 输出里凡是名为 problems 的数组，把其中的对象都收出来（不挑位置：信封形状由实现决定）。 */
function problemObjects(res) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (v === null || typeof v !== 'object') return;
    for (const [k, val] of Object.entries(v)) {
      if (k === 'problems' && Array.isArray(val)) for (const x of val) if (x && typeof x === 'object') out.push(x);
      walk(val);
    }
  };
  walk(res.json);
  return out;
}

/** 断言命令被拒绝：退出码非 0，信封 {ok:false,error:{code}}（§1）。 */
function expectRejected(res, what) {
  assert.notEqual(res.code, 0, `${what}：应被拒绝（退出码非 0）${describeRun(res)}`);
  assert.ok(
    res.json !== null && typeof res.json === 'object' && res.json.ok === false && typeof res.json.error?.code === 'string',
    `${what}：失败时 stdout 应输出 {"ok":false,"error":{"code","message"}}（§1）${describeRun(res)}`,
  );
}

/**
 * #11 的拒绝：错误码 evidence_mismatch。总控决定 3 写的是“退出码沿用 CLI 现有的校验失败码”，
 * 没写死是 4（evidence_required 那一类）还是 5（§1 的“校验未通过”），这里两者都接受（见 spec_questions）。
 */
function expectEvidenceMismatch(res, what) {
  assert.ok([4, 5].includes(res.code), `${what}：应被拒绝，退出码沿用校验失败码（4 或 5），实际 ${res.code}${describeRun(res)}`);
  assert.equal(res.json?.ok, false, `${what}：失败时信封 ok 应为 false（§1）${describeRun(res)}`);
  assert.equal(res.json?.error?.code, 'evidence_mismatch', `${what}：错误码应为 evidence_mismatch（总控决定 3）${describeRun(res)}`);
}

// ---------------------------------------------------------------------------
// 手工造事件（模拟旧版本留下的状态；哈希按 §2.1 重算）
// ---------------------------------------------------------------------------

function hashOf(prev, body) {
  return sha256(`${prev}\n${canonical({ seq: body.seq, ts: body.ts, type: body.type, actor: body.actor, session: body.session, data: body.data })}`);
}

/** 按顺序重写整条链：每条事件保留 seq/ts/type/actor/session/data，prev/hash 按 §2.1 重算。 */
function rechain(list) {
  let prev = ZERO;
  return list.map((e) => {
    const body = { seq: e.seq, ts: e.ts, type: e.type, actor: e.actor, session: e.session, data: e.data };
    const hash = hashOf(prev, body);
    const out = { ...body, prev, hash };
    prev = hash;
    return out;
  });
}

function writeLog(p, list) {
  p.write('.eng/events.jsonl', `${list.map((e) => JSON.stringify(e)).join('\n')}\n`);
}

/** 在日志末尾追加几条事件（哈希接上原链）。快照因此落后，下一条命令读状态时自动补放（§3）。 */
function appendEvents(p, items) {
  const list = events(p);
  let { seq, hash: prev } = list[list.length - 1];
  const lines = [];
  for (const it of items) {
    seq += 1;
    const body = { seq, ts: it.ts, type: it.type, actor: it.actor ?? 'tester', session: it.session ?? 'sess-a', data: it.data };
    const hash = hashOf(prev, body);
    lines.push(JSON.stringify({ ...body, prev, hash }));
    prev = hash;
  }
  fs.appendFileSync(p.abs('.eng/events.jsonl'), `${lines.join('\n')}\n`);
}

// ---------------------------------------------------------------------------
// FIFO（冻结用例）
// ---------------------------------------------------------------------------

function mkfifo(file) {
  const r = spawnSync('mkfifo', [file], { encoding: 'utf8' });
  assert.equal(r.status, 0, `测试准备失败：mkfifo ${file}：${r.stderr ?? r.error}`);
}

/**
 * 等到某个进程以读方式打开了 FIFO（它此刻正停在“读这个文件”这一步），返回写端 fd；
 * 进程先结束或超时则返回 null。写端一直开着，读的一方就一直等，直到测试写入内容并关闭写端。
 */
async function attachWriter(fifo, handle, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (handle.exited()) return null;
    try {
      return fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
    } catch (e) {
      if (e.code !== 'ENXIO') throw e;
    }
    await pause(5);
  }
  return null;
}

function closeQuietly(fd) {
  if (fd === null || fd === undefined) return;
  try {
    fs.closeSync(fd);
  } catch {
    // 已关闭
  }
}

/** 往（非阻塞打开的）FIFO 写端写完整段内容：管道满了（EAGAIN）就稍等再写，直到全部写完。 */
async function writeAll(fd, text) {
  const buf = Buffer.from(text);
  let off = 0;
  const deadline = Date.now() + 15_000;
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off, buf.length - off);
    } catch (e) {
      if (e.code !== 'EAGAIN' || Date.now() > deadline) throw e;
      await pause(2);
    }
  }
}

// ===========================================================================
// #11 / L2（第一条）：证据必须属于本任务
// ===========================================================================

test('#11 L2 task set --status passed --evidence <别的任务的测试记录>：拒绝（evidence_mismatch），状态不变、记录不挂到本任务', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  setOk(p, 'T1', 'in_progress', A(10));
  setOk(p, 'T2', 'in_progress', A(10));
  const own = record(p, 'T1', 'fail', A(20)); // 本任务自己唯一的一次测试是失败的
  const foreign = record(p, 'T2', 'pass', A(20)); // 别的任务的通过记录
  setOk(p, 'T1', 'testing', A(30));

  const before = eventLines(p.root).length;
  const res = setStatus(p, 'T1', 'passed', A(40), ['--evidence', foreign.id]);
  expectEvidenceMismatch(res, `#11：T1 用 T2 的记录 ${foreign.id} 当证据标 passed（§4.1 规则 2：记录必须关联到该任务）`);

  const t1 = taskOf(p, 'T1');
  assert.equal(t1.status, 'testing', '#11：被拒绝后 T1 应仍为 testing');
  assert.ok(!evidenceIds(t1).includes(foreign.id), `#11：别的任务的记录不许挂到 T1 的 evidence[] 上，实际 ${brief(t1.evidence)}`);
  assert.ok(evidenceIds(t1).includes(own.id), '#11：T1 自己的记录仍在 evidence[] 里');
  assert.equal(eventLines(p.root).length, before, '#11：被拒绝的命令不应追加任何事件');
});

test('#11 即使本任务已有有效证据，--evidence 指向别的任务的记录也拒绝且不挂上去；不带 --evidence 仍可凭自己的证据 passed', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  setOk(p, 'T1', 'in_progress', A(10));
  setOk(p, 'T2', 'in_progress', A(10));
  const own = record(p, 'T1', 'pass', A(20));
  const foreign = record(p, 'T2', 'pass', A(20));
  setOk(p, 'T1', 'testing', A(30));

  const res = setStatus(p, 'T1', 'passed', A(40), ['--evidence', foreign.id]);
  expectEvidenceMismatch(res, `#11：--evidence ${foreign.id} 属于 T2（总控决定 3：只接受 task 字段等于本任务的记录）`);
  assert.equal(taskOf(p, 'T1').status, 'testing', '#11：被拒绝后 T1 应仍为 testing');
  assert.ok(!evidenceIds(taskOf(p, 'T1')).includes(foreign.id), '#11：别的任务的记录不许挂到 T1 上');

  okData(setStatus(p, 'T1', 'passed', A(50)), '#11：不带 --evidence 时，T1 凭自己的 pass 记录应能 passed（§4.1 规则 2）');
  const t1 = taskOf(p, 'T1');
  assert.equal(t1.status, 'passed');
  assert.ok(evidenceIds(t1).includes(own.id), '#11：T1 自己的证据仍在');
  assert.ok(!evidenceIds(t1).includes(foreign.id), `#11：passed 之后 T1 的 evidence[] 里也不应有 T2 的记录，实际 ${brief(t1.evidence)}`);
});

test('#11 先在别的流转里用 --evidence 挂上别的任务的记录，再标 passed：别的任务的记录不算本任务的证据', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  setOk(p, 'T1', 'in_progress', A(10));
  setOk(p, 'T2', 'in_progress', A(10));
  const foreign = record(p, 'T2', 'pass', A(20)); // T1 自己一条记录都没有

  // 第一步：进入 testing 时顺带 --evidence 别的任务的记录。实现可以拒绝它，也可以放行；拒绝时改为不带 --evidence 流转。
  const step = setStatus(p, 'T1', 'testing', A(30), ['--evidence', foreign.id]);
  if (step.code !== 0) setOk(p, 'T1', 'testing', A(31));
  assert.equal(taskOf(p, 'T1').status, 'testing', '准备阶段：T1 应已进入 testing');

  const res = setStatus(p, 'T1', 'passed', A(40));
  assert.ok([4, 5].includes(res.code), `#11：T1 没有任何属于自己的 pass 记录，标 passed 应被拒绝（§4.1 规则 2），实际退出码 ${res.code}${describeRun(res)}`);
  assert.ok(
    ['evidence_required', 'evidence_mismatch'].includes(res.json?.error?.code),
    `#11：错误码应为 evidence_required（或 evidence_mismatch），实际 ${res.json?.error?.code}${describeRun(res)}`,
  );
  assert.equal(taskOf(p, 'T1').status, 'testing', '#11：被拒绝后 T1 应仍为 testing');
});

test('#11 audit：任务上挂着别的任务的测试记录（旧版本留下的状态）时列为问题', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  setOk(p, 'T1', 'in_progress', A(10));
  setOk(p, 'T2', 'in_progress', A(10));
  const foreign = record(p, 'T2', 'pass', A(20));
  setOk(p, 'T1', 'testing', A(30));
  // 旧版本放行过的那条事件：T1 借用 T2 的记录变成 passed。T1 离开进行中状态，锁也一并去掉，免得混进别的问题。
  appendEvents(p, [{ ts: atSec(40), type: 'task.status', data: { id: 'T1', to: 'passed', evidence: foreign.id } }]);
  p.rm(taskLockRel('T1'));

  const res = p.run(['audit'], { env: A(50) });
  assert.equal(res.code, 5, `#11：audit 应核对挂在任务上的每条证据属于该任务，不属于的列为问题，退出码 5（§10）${describeRun(res)}`);
  const hits = problemObjects(res).filter((x) => x.subject === 'T1');
  assert.ok(hits.length > 0, `#11：audit 的 problems 里应有 subject=T1 的一条（借用了 T2 的 ${foreign.id}），实际 ${brief(problemObjects(res))}`);
});

test('#11 --force 强行 passed 且只挂了别的任务的证据：之后 audit 必须报出该任务', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  setOk(p, 'T1', 'in_progress', A(10));
  setOk(p, 'T2', 'in_progress', A(10));
  const foreign = record(p, 'T2', 'pass', A(20));
  setOk(p, 'T1', 'testing', A(30));

  // --force 跳过规则 2 是规格允许的；这里不规定这条命令本身成功与否，只要求结果不能骗过 audit。
  setStatus(p, 'T1', 'passed', A(40), ['--force', '--reason', '测试：强行通过', '--evidence', foreign.id]);
  const t1 = taskOf(p, 'T1');
  if (t1.status === 'passed' || t1.status === 'completed') {
    const res = p.run(['audit'], { env: A(50) });
    assert.equal(res.code, 5, `#11：T1 被强行标成 ${t1.status}，没有一条属于自己的 pass 证据，audit 应退出码 5${describeRun(res)}`);
    const hits = problemObjects(res).filter((x) => x.subject === 'T1');
    assert.ok(hits.length > 0, `#11：audit 应报出 T1（只挂了别的任务的 ${foreign.id}），实际 ${brief(problemObjects(res))}`);
  } else {
    assert.equal(t1.status, 'testing', '#11：被拒绝时 T1 应仍为 testing');
  }
});

// ===========================================================================
// L13：多 Agent 语义
// ===========================================================================

test('L13 A07 别的 Agent 不能 release 我的任务：退出码 4（locked），锁与状态都不动', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0));
  register(p, 'B1', 'T1', B(10));
  const lockBefore = p.read(taskLockRel('T1'));

  for (const to of ['interrupted', 'ready']) {
    const res = p.run(['task', 'release', 'T1', '--agent', 'B1', '--to', to], { env: B(20) });
    expectError(res, 4, 'locked', `L13：B1 释放 A1 持有的 T1（--to ${to}）`);
  }
  const t1 = taskOf(p, 'T1');
  assert.equal(t1.status, 'in_progress', 'L13：被拒绝后 T1 应仍为 in_progress');
  assert.equal(t1.claimed_by, 'A1', 'L13：T1 仍归 A1');
  assert.equal(p.read(taskLockRel('T1')), lockBefore, 'L13：A1 的任务锁文件应原样保留');
});

test('L13 A08 next 不含被活锁占用的就绪任务；已经失效的锁不算占用', (t) => {
  const p = setup(t);
  for (const id of ['T1', 'T2', 'T3']) addTask(p, id, A(0));
  const lock = (task, hb, ttl) => ({ task, agent: `X-${task}`, session: 'sess-x', boot: 'boot-1', acquired_at: hb, heartbeat_at: hb, ttl_sec: ttl });
  p.write(taskLockRel('T2'), JSON.stringify(lock('T2', atSec(100), 1800), null, 2)); // 活锁（别的会话，心跳 60 秒前）
  p.write(taskLockRel('T3'), JSON.stringify(lock('T3', atSec(0), 60), null, 2)); // 死锁（超过 ttl）

  const d = okData(p.run(['next'], { env: A(160) }), '§4.2 next');
  const ready = ids(d.ready);
  assert.ok(ready.includes('T1'), `§4.2：没有锁的 T1 应在 next.ready，实际 ${brief(ready)}`);
  assert.ok(!ready.includes('T2'), `§4.2 / L13：被活锁占用的 T2 不应出现在 next.ready，实际 ${brief(ready)}`);
  assert.ok(ready.includes('T3'), `§4.2 / §5：T3 的锁已失效（超过 ttl），不算占用，应在 next.ready，实际 ${brief(ready)}`);
});

test('L13 A24 依赖被重开后，interrupted 的下游不能认领（invalid_transition）', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0), ['--deps', 'T1']);
  setOk(p, 'T1', 'in_progress', A(10));
  record(p, 'T1', 'pass', A(20));
  setOk(p, 'T1', 'testing', A(30));
  setOk(p, 'T1', 'passed', A(40));
  claimOk(p, 'T2', 'A2', A(50));
  okData(p.run(['task', 'release', 'T2', '--agent', 'A2'], { env: A(60) }), '准备阶段：task release T2（默认变 interrupted）');
  setOk(p, 'T1', 'in_progress', A(70), ['--reason', '回归发现问题，重开']);
  assert.equal(taskOf(p, 'T2').status, 'interrupted', '准备阶段：T2 应为 interrupted');

  register(p, 'A3', 'T2', A(80));
  expectError(claim(p, 'T2', 'A3', A(80)), 4, 'invalid_transition', 'L13：T2 的依赖 T1 已被重开（不再 passed），认领 T2');
  assert.equal(taskOf(p, 'T2').status, 'interrupted', 'L13：被拒绝后 T2 应仍为 interrupted');
});

test('L13 A10 --actor 优先于 ENG_ACTOR（§1）', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  okData(p.run(['task', 'note', 'T1', '--text', '谁写的', '--actor', 'alice'], { env: A(10, { ENG_ACTOR: 'tester' }) }), 'task note --actor alice');
  const last = events(p).at(-1);
  assert.equal(last.actor, 'alice', `§1：操作者 --actor ＞ ENG_ACTOR，事件的 actor 应为 alice，实际 ${last.actor}`);
  assert.equal(taskOf(p, 'T1').notes.at(-1)?.actor, 'alice', '§4：note 的 actor 应为 alice');
});

test('L13 A11 只设 CLAUDE_CODE_SESSION_ID：actor=session:<前 8 位>、session=完整 ID；两个这样的会话在 recover 里互为 active_foreign', (t) => {
  const p = setup(t);
  const SX = '0a1b2c3d-1111-4111-8111-111111111111';
  const SY = '9f8e7d6c-2222-4222-8222-222222222222';
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  claimOk(p, 'T1', 'ax', REAL(SX, 10));
  const ev = events(p).at(-1);
  assert.equal(ev.actor, `session:${SX.slice(0, 8)}`, `§1：没有 --actor / ENG_ACTOR 时 actor 为 session:<CLAUDE_CODE_SESSION_ID 前 8 位>，实际 ${ev.actor}`);
  assert.equal(ev.session, SX, `§1：没有 ENG_SESSION 时 session 为完整的 CLAUDE_CODE_SESSION_ID，实际 ${ev.session}`);
  assert.equal(p.readJson(taskLockRel('T1')).session, SX, '§5：Lock.session 应为完整的会话 ID');
  claimOk(p, 'T2', 'ay', REAL(SY, 10));

  const dx = recoverOk(p, REAL(SX, 60));
  const fx = dx.active_foreign.find((x) => x?.task === 'T2');
  assert.ok(fx, `§11 第 4 步：会话 X 的 recover 应把会话 Y 持有的 T2 列在 active_foreign，实际 ${brief(dx.active_foreign)}`);
  assert.equal(fx.session, SY, '§11：active_foreign[].session 应为 Y 的完整会话 ID');
  assert.ok(!ids(dx.active_foreign).includes('T1'), '§11：自己会话持有的 T1 不算别的会话');
  assert.deepEqual(ids(dx.interrupted), [], '§11：两把锁都活着，不应中断任何任务');

  const dy = recoverOk(p, REAL(SY, 70));
  const fy = dy.active_foreign.find((x) => x?.task === 'T1');
  assert.ok(fy, `§11：会话 Y 的 recover 应把会话 X 持有的 T1 列在 active_foreign，实际 ${brief(dy.active_foreign)}`);
  assert.equal(fy.session, SX, '§11：active_foreign[].session 应为 X 的完整会话 ID');
  assert.ok(!ids(dy.active_foreign).includes('T2'), '§11：自己会话持有的 T2 不算别的会话');
  assert.equal(taskOf(p, 'T1').status, 'in_progress');
  assert.equal(taskOf(p, 'T2').status, 'in_progress');
});

// ===========================================================================
// #18：规格写明的完整性与崩溃恢复行为（发现里列出的变异各有一个能杀死它的用例）
// ===========================================================================

function quarantineCount(p) {
  const dir = p.abs('.eng/quarantine');
  return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
}

test('#18 A03 seq 不连续但 prev/hash 按 §2.1 重算过：verify 报 seq_gap，写命令退出码 3 且不追加', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(10));
  addTask(p, 'T3', A(20));
  const list = events(p);
  assert.ok(list.length >= 4, `准备阶段：应至少有 4 条事件，实际 ${list.length}`);
  // 第 3 条起 seq 整体加 1（1,2,4,5…），哈希链按规格重算：链本身自洽，只有 seq 断了
  writeLog(p, rechain(list.map((e, i) => ({ ...e, seq: i < 2 ? e.seq : e.seq + 1 }))));
  const logText = p.read('.eng/events.jsonl');

  const v = p.run(['verify'], { env: A(30) });
  assert.equal(v.code, 5, `§10：日志 seq 不连续时 verify 退出码 5${describeRun(v)}`);
  assert.ok(problemCodes(v).includes('seq_gap'), `§3 / §10：seq 不连续应报 seq_gap，实际 ${brief(problemCodes(v))}${describeRun(v)}`);

  const w = p.run(['task', 'add', '--id', 'T9', '--title', '不该写进去'], { env: A(40) });
  assert.equal(w.code, 3, `§3：日志 seq 不连续时所有命令拒绝执行，退出码 3${describeRun(w)}`);
  assert.equal(p.read('.eng/events.jsonl'), logText, '§3：拒绝执行时不许追加事件');
});

test('#18 A05 内容为空的 state.lock 存在超过 2 秒即视为失效：写命令接管后很快完成', (t) => {
  const p = setup(t);
  addTask(p, 'T0', A(0));
  // 持有者在“建锁文件”和“写入内容”之间被杀：文件是空的，读不出 at
  p.write(STATE_LOCK, '');
  const old = new Date(Date.now() - 3_000);
  fs.utimesSync(p.abs(STATE_LOCK), old, old);

  const started = Date.now();
  const res = p.run(['task', 'add', '--id', 'T1', '--title', '接管内容不完整的锁'], { env: A(10), timeout: 30_000 });
  const ms = Date.now() - started;
  okData(res, '§3：文件存在超过 2 秒仍读不出 at 的 state.lock 视为失效，写命令应删掉重拿并完成');
  assert.ok(ms < 8_000, `§3：不应等满 10 秒的锁等待上限（实际用了 ${ms} ms）`);
  assert.ok(!p.exists(STATE_LOCK), '§3：命令结束后全局写锁应已释放');
  assert.equal(taskOf(p, 'T1')?.status, 'ready', '§3：写入应已落盘');
});

test('#18 A23 最后一整行（以换行结尾）哈希不对：verify 报 chain_broken 而不是 torn_tail，写命令退出码 3', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(10));
  const lines = p.read('.eng/events.jsonl').split('\n').filter(Boolean);
  const last = JSON.parse(lines[lines.length - 1]);
  last.data = { ...last.data, title: '被改过的标题' }; // 内容变了、哈希没重算，行尾的换行还在
  lines[lines.length - 1] = JSON.stringify(last);
  p.write('.eng/events.jsonl', `${lines.join('\n')}\n`);
  const logText = p.read('.eng/events.jsonl');

  const v = p.run(['verify'], { env: A(20) });
  assert.equal(v.code, 5, `§10：verify 退出码 5${describeRun(v)}`);
  const codes = problemCodes(v);
  assert.ok(codes.includes('chain_broken'), `§3：完整的一行（以换行结尾）哈希不对是链断裂，不是写到一半的半行，应报 chain_broken，实际 ${brief(codes)}`);
  assert.ok(!codes.includes('torn_tail'), `§3：以换行结尾的行不是半行，不应报 torn_tail，实际 ${brief(codes)}`);

  const w = p.run(['task', 'add', '--id', 'T9', '--title', '不该写进去'], { env: A(30) });
  assert.equal(w.code, 3, `§3：哈希链断裂时写命令拒绝执行，退出码 3（不能当半行截掉）${describeRun(w)}`);
  assert.equal(p.read('.eng/events.jsonl'), logText, '§3：已确认的事件一条都不能被截掉');
});

test('#18 A21 B33 快照 seq 相同但 head 不同：读命令、写命令都从事件重建，坏快照移进 quarantine', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(10));
  const tamper = () => {
    const st = stateOf(p);
    st.head = 'f'.repeat(64);
    st.tasks.FAKE = { ...st.tasks.T1, id: 'FAKE', title: '快照里塞进来的假任务' };
    p.write('.eng/state.json', `${JSON.stringify(st, null, 2)}\n`);
  };

  // 读路径
  tamper();
  const q0 = quarantineCount(p);
  const list = okData(p.run(['task', 'list'], { env: A(20) }), '§3 task list（快照 head 对不上）');
  assert.ok(!list.tasks.map((x) => x.id).includes('FAKE'), `§3：head 对不上时应从事件重建，不能用这份快照，实际任务 ${brief(list.tasks.map((x) => x.id))}`);
  assert.ok(!Object.hasOwn(stateOf(p).tasks, 'FAKE'), '§3：重建后落盘的 state.json 里不应还有假任务');
  assert.equal(stateOf(p).head, checkEventChain(p.root).head, '§3：重建后 state.json 的 head 应等于最后一条事件的 hash');
  assert.ok(quarantineCount(p) > q0, '§3：读路径重建时坏快照应移到 quarantine/');

  // 写路径
  tamper();
  const q1 = quarantineCount(p);
  addTask(p, 'T3', A(30));
  const st = stateOf(p);
  assert.ok(Object.hasOwn(st.tasks, 'T3') && !Object.hasOwn(st.tasks, 'FAKE'), `§3：写命令应在重建后的状态上执行，实际任务 ${brief(Object.keys(st.tasks))}`);
  assert.ok(quarantineCount(p) > q1, '§3：写路径重建快照时坏快照同样应移到 quarantine/');
  assertLogIntact(p, '§3 写路径重建之后');
});

test('#18 A12 repair 取最长的完好副本：损坏文件的完好前缀比 HEAD 里的日志长时从前缀恢复', (t) => {
  const p = setup(t, { git: true });
  addTask(p, 'T1', A(0));
  p.commitAll('提交时日志里有 2 条事件');
  for (const [i, id] of ['T2', 'T3', 'T4', 'T5', 'T6'].entries()) addTask(p, id, A(10 + i));
  const lines = p.read('.eng/events.jsonl').split('\n').filter(Boolean);
  assert.equal(lines.length, 7, '准备阶段：应有 7 条事件');
  const e6 = JSON.parse(lines[5]);
  e6.ts = '1999-01-01T00:00:00.000Z'; // 改坏第 6 行：完好前缀 5 条，比 HEAD 里的 2 条长
  lines[5] = JSON.stringify(e6);
  p.write('.eng/events.jsonl', `${lines.join('\n')}\n`);

  const d = okData(p.run(['repair'], { env: A(30) }), '§10 repair');
  assert.equal(d.lost_after_seq, 5, `§10：应取哈希链完整且最长的一份（损坏文件自身 5 条的前缀，而不是 HEAD 里的 2 条），lost_after_seq 应为 5，实际 ${d.lost_after_seq}（restored_from=${d.restored_from}）`);
  const tasks = Object.keys(stateOf(p).tasks).sort();
  for (const id of ['T1', 'T2', 'T3', 'T4']) assert.ok(tasks.includes(id), `§10：前缀里的 ${id} 应恢复回来，实际 ${brief(tasks)}`);
  verifyOk(p, A(40), '§10 repair 之后');
});

test('#18 B28 repair 会看 cp/* 标签里的副本：HEAD 里提交的是坏日志时从标签恢复，restored_from 指向它', (t) => {
  const p = setup(t, { git: true });
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(10));
  okData(p.run(['checkpoint', 'save', '--note', '好的检查点', '--commit'], { env: A(20) }), '准备阶段：checkpoint save --commit');
  const tagged = p.git(['show', 'cp/CP-000001:.eng/events.jsonl']).stdout.split('\n').filter(Boolean).length;
  assert.ok(tagged >= 4, `准备阶段：cp/CP-000001 里的日志应至少有 4 条事件，实际 ${tagged}`);

  // 改坏第 2 行（完好前缀只剩 1 条），并把这份坏日志提交到 HEAD
  const lines = p.read('.eng/events.jsonl').split('\n').filter(Boolean);
  const e2 = JSON.parse(lines[1]);
  e2.ts = '1999-01-01T00:00:00.000Z';
  lines[1] = JSON.stringify(e2);
  p.write('.eng/events.jsonl', `${lines.join('\n')}\n`);
  p.commitAll('不小心提交了一份坏日志');

  const d = okData(p.run(['repair'], { env: A(30) }), '§10 repair');
  assert.ok(String(d.restored_from).includes('cp/CP-000001'), `§10：HEAD 里的日志坏了，应从最近的 cp/* 标签里的副本恢复，restored_from 应指向 cp/CP-000001，实际 ${d.restored_from}`);
  assert.equal(d.lost_after_seq, tagged, `§10：恢复出的条数应等于标签里那份日志的条数（${tagged}），实际 ${d.lost_after_seq}`);
  const tasks = Object.keys(stateOf(p).tasks);
  assert.ok(tasks.includes('T1') && tasks.includes('T2'), `§10：标签里的 T1、T2 应恢复回来，实际 ${brief(tasks)}`);
  verifyOk(p, A(40), '§10 repair 之后');
});

test('#18 A68 repair 不接受零条事件的候选：--from 空文件、损坏文件也没有完好前缀时退出码 3，不做恢复', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(10));
  const lines = p.read('.eng/events.jsonl').split('\n').filter(Boolean);
  const e1 = JSON.parse(lines[0]);
  e1.ts = '1999-01-01T00:00:00.000Z'; // 第 1 行就坏：没有完好的前缀
  lines[0] = JSON.stringify(e1);
  p.write('.eng/events.jsonl', `${lines.join('\n')}\n`);
  const logText = p.read('.eng/events.jsonl');
  const empty = p.scratch('empty-events.jsonl');
  fs.writeFileSync(empty, '');

  const r = p.run(['repair', '--from', empty], { env: A(20) });
  assert.equal(r.code, 3, `§10：只能恢复出零条事件时不做任何恢复，退出码 3${describeRun(r)}`);
  assert.equal(p.read('.eng/events.jsonl'), logText, '§10：不做恢复时事件日志不应被换成空的');
  const v = p.run(['verify'], { env: A(30) });
  assert.ok(problemCodes(v).includes('chain_broken'), `§10：repair 失败后日志仍是坏的，verify 应继续报 chain_broken${describeRun(v)}`);
});

// ===========================================================================
// #23：任务锁按会话自动续期（总控决定 6）
// ===========================================================================

/** 断言锁被续上：heartbeat_at 等于 now，其余字段（task/agent/session/ttl_sec/acquired_at）不变。 */
function assertRenewed(p, id, before, now, what) {
  const after = readJsonOrNull(p.abs(taskLockRel(id)));
  assert.ok(after, `${what}：任务锁文件 ${taskLockRel(id)} 应仍在`);
  assert.equal(after.heartbeat_at, now, `${what}：锁的 heartbeat_at 应被续到当前时间 ${now}（总控决定 6(a)），实际 ${after.heartbeat_at}`);
  for (const k of ['task', 'agent', 'session', 'ttl_sec', 'acquired_at']) {
    assert.deepEqual(after[k], before[k], `${what}：续期只刷新心跳，锁的 ${k} 不应变化`);
  }
  return after;
}

test('#23 (a) 本会话执行任何 eng 命令都会续上本会话任务锁的心跳（已过 ttl 也续）：只改锁文件，不写事件、不改任务；别的会话的锁不动', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  claimOk(p, 'T1', 'A1', A(0), ['--ttl', '60']); // 会话 sess-a
  claimOk(p, 'T2', 'C1', C(0), ['--ttl', '60']); // 会话 sess-c
  const lockA = p.readJson(taskLockRel('T1'));
  const lockCText = p.read(taskLockRel('T2'));
  const eventsBefore = p.read('.eng/events.jsonl');
  const t1Before = taskOf(p, 'T1');

  // 10 分钟后（远超 ttl 60 秒），会话 A 只执行一条只读命令
  okData(p.run(['status'], { env: A(600) }), '§12 status');
  assertRenewed(p, 'T1', lockA, atSec(600), '#23 会话 A 执行 status 之后');
  assert.equal(p.read('.eng/events.jsonl'), eventsBefore, '#23：续期只改锁文件，不写事件');
  const t1 = taskOf(p, 'T1');
  for (const k of ['status', 'attempts', 'in_progress_since', 'claimed_by']) {
    assert.deepEqual(t1[k], t1Before[k], `#23：续期不改任务状态（${k}）`);
  }
  assert.equal(p.read(taskLockRel('T2')), lockCText, '#23：锁文件里的会话不是当前会话（sess-c）的锁不续、不动');

  // 续上之后是活锁：别的会话认领被拒（locked），而不是 stale_lock
  register(p, 'B1', 'T1', B(610));
  expectError(claim(p, 'T1', 'B1', B(610)), 4, 'locked', '#23：A 的锁刚被续期（心跳 10 秒前，ttl 60），B 认领 T1');
  expectError(claim(p, 'T2', 'B1', B(610)), 4, 'stale_lock', '#23：C 的锁没人续，已超过 ttl，B 认领 T2 不带 --steal');
});

test('#23 (a) 会话 Hook 调用的 session start 与 checkpoint save --if-changed 也续期本会话的锁', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0), ['--ttl', '60']);
  okData(p.run(['checkpoint', 'save', '--if-changed', '--note', 'Stop Hook'], { env: A(0) }), '准备阶段：checkpoint save --if-changed');
  const lock0 = p.readJson(taskLockRel('T1'));

  // 5 分钟后：会话启动 Hook
  const eventsBefore = p.read('.eng/events.jsonl');
  const ss = p.runText(['session', 'start'], { env: A(300), timeout: 30_000 });
  assert.equal(ss.code, 0, `§12：session start 永远退出码 0${describeRun(ss)}`);
  assertRenewed(p, 'T1', lock0, atSec(300), '#23 session start 之后');
  assert.equal(p.read('.eng/events.jsonl'), eventsBefore, '#23：session start 续期不写事件');

  // 10 分钟后：Stop Hook 的 checkpoint save --if-changed（状态没变，沿用上一个检查点）
  const lock1 = p.readJson(taskLockRel('T1'));
  const eventsBefore2 = p.read('.eng/events.jsonl');
  const cs = okData(p.run(['checkpoint', 'save', '--if-changed', '--note', 'Stop Hook'], { env: A(600) }), '§9 checkpoint save --if-changed');
  assertRenewed(p, 'T1', lock1, atSec(600), '#23 checkpoint save --if-changed 之后');
  if (cs.skipped === true) assert.equal(p.read('.eng/events.jsonl'), eventsBefore2, '#23：没有变化时（skipped）续期也不写事件');
  assert.equal(taskOf(p, 'T1').status, 'in_progress', '#23：续期不改任务状态');
});

test('#23 (b) recover 不把本会话持有的锁判失效：不标 interrupted，续期后在报告里列为“本会话持有”', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0), ['--ttl', '60']);
  const lock0 = p.readJson(taskLockRel('T1'));

  // 同一会话，10 分钟后（锁早已超过 ttl）——比如上下文压缩之后按 project-recovery 技能跑 recover
  const d = recoverOk(p, A(600));
  assert.ok(!ids(d.interrupted).includes('T1'), `#23：本会话持有的锁不判失效，T1 不应列入 interrupted，实际 ${brief(d.interrupted)}`);
  assert.ok(!ids(d.active_foreign).includes('T1'), '#23：本会话持有的锁不算别的会话（不进 active_foreign）');
  const t1 = taskOf(p, 'T1');
  assert.equal(t1.status, 'in_progress', '#23：T1 应仍为 in_progress');
  assert.equal(t1.attempts, 1, '#23：没有被打断、重新认领，attempts 不变');
  assert.equal(agentOf(p, 'A1')?.status, 'active', '#23：本会话的 Agent 不应被记为 interrupted');
  assertRenewed(p, 'T1', lock0, atSec(600), '#23 recover 之后');
  const report = p.read(REPORT);
  assert.ok(report.includes('本会话持有'), `#23：恢复报告里应把这把锁列为“本会话持有”，实际报告：\n${report.slice(0, 1500)}`);
  assert.ok(report.includes('T1'), '#23：“本会话持有”里应列出 T1');

  register(p, 'B1', 'T1', B(610));
  expectError(claim(p, 'T1', 'B1', B(610)), 4, 'locked', '#23：recover 续期之后 T1 是活锁，别的会话认领');
});

test('#23 (b) 显式 --assume-dead <本会话> 时，本会话持有的锁按失效处理', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0)); // 默认 ttl 1800 秒，锁是活的
  const d = recoverOk(p, A(60), ['--assume-dead', 'sess-a']);
  const hit = d.interrupted.find((x) => x?.task === 'T1');
  assert.ok(hit, `#23：显式 --assume-dead sess-a 时本会话的锁按失效处理，T1 应列入 interrupted，实际 ${brief(d.interrupted)}`);
  assert.equal(hit.reason, 'assume_dead', '§11：interrupted[].reason 应为 assume_dead');
  assert.equal(taskOf(p, 'T1').status, 'interrupted', '§11 第 4 步：T1 改为 interrupted');
  assert.equal(agentOf(p, 'A1')?.status, 'interrupted', '§11 第 4 步：对应的 Agent 记为 interrupted');
});

test('#23 L13 只设 CLAUDE_CODE_SESSION_ID（真实会话的身份来源）时同样按会话自动续期', (t) => {
  const p = setup(t);
  const SID = 'c0ffee11-3333-4333-8333-333333333333';
  const OTHER = 'deadbeef-4444-4444-8444-444444444444';
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'lead', REAL(SID, 0), ['--ttl', '60']);
  const lock0 = p.readJson(taskLockRel('T1'));
  assert.equal(lock0.session, SID, '§5：Lock.session 应为完整的 CLAUDE_CODE_SESSION_ID');

  okData(p.run(['next'], { env: REAL(SID, 600) }), '§4.2 next（同一真实会话，10 分钟后）');
  assertRenewed(p, 'T1', lock0, atSec(600), '#23 真实会话执行 next 之后');

  register(p, 'other', 'T1', REAL(OTHER, 610));
  expectError(claim(p, 'T1', 'other', REAL(OTHER, 610)), 4, 'locked', '#23：续期之后另一个真实会话认领 T1');
});

// ===========================================================================
// L1：ID 是 Object.prototype 上的名字（constructor、toString、__proto__ 都符合 §1 的 ID 字符集）
// ===========================================================================

const PROTO_NAMES = ['constructor', 'toString', 'hasOwnProperty', 'valueOf'];

/** 事件日志里有没有引用原型链名字的事件（被拒绝的命令不许留下垃圾事件）。 */
function protoEvents(p) {
  const names = new Set([...PROTO_NAMES, '__proto__']);
  return events(p).filter((e) => Object.values(e.data ?? {}).some((v) => (typeof v === 'string' && names.has(v)) || (Array.isArray(v) && v.some((x) => names.has(x)))));
}

test('L1 用原型链上的名字查任务：task show / note / claim / block 一律报 not_found（退出码 1），不命中原型、不留事件', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  const before = eventLines(p.root).length;
  for (const id of PROTO_NAMES) {
    expectError(p.run(['task', 'show', id], { env: A(10) }), 1, 'not_found', `L1：task show ${id}（没有这个任务）`);
  }
  expectError(p.run(['task', 'note', 'toString', '--text', 'x'], { env: A(20) }), 1, 'not_found', 'L1：task note toString');
  expectError(p.run(['task', 'block', 'valueOf', '--reason', 'x'], { env: A(20) }), 1, 'not_found', 'L1：task block valueOf');
  expectError(claim(p, 'constructor', 'A1', A(20)), 1, 'not_found', 'L1：task claim constructor');

  // __proto__ 在 JSON 与对象上有特殊含义，实现可以把它当作不存在，也可以当作不合法的 ID 拒绝；总之不能命中原型
  const proto = p.run(['task', 'show', '__proto__'], { env: A(30) });
  expectRejected(proto, 'L1：task show __proto__');
  assert.ok(['not_found', 'invalid_id'].includes(proto.json.error.code), `L1：task show __proto__ 应报 not_found（或 invalid_id），实际 ${proto.json.error.code}${describeRun(proto)}`);

  assert.equal(eventLines(p.root).length, before, 'L1：被拒绝的命令不应追加任何事件');
});

test('L1 task add --id constructor / toString：按普通 ID 处理（不报 exists），之后能查到、能流转', (t) => {
  const p = setup(t);
  for (const id of ['constructor', 'toString']) {
    const res = p.run(['task', 'add', '--id', id, '--title', `名叫 ${id} 的任务`], { env: A(0) });
    okData(res, `L1：task add --id ${id}（§1 的 ID 字符集允许；不能因为命中原型而报 exists）`);
    const s = okData(p.run(['task', 'show', id], { env: A(10) }), `L1：task show ${id}`);
    assert.equal(s.task?.id, id, `L1：task show ${id} 应读回这个任务${describeRun(res)}`);
    assert.equal(s.task?.status, 'ready', 'L1：没有依赖的新任务是 ready');
  }
  const list = okData(p.run(['task', 'list'], { env: A(20) }), 'task list');
  assert.deepEqual(list.tasks.map((x) => x.id).sort(), ['constructor', 'toString'], 'L1：task list 应列出这两个任务');
  okData(setStatus(p, 'constructor', 'in_progress', A(30)), 'L1：名叫 constructor 的任务能正常流转');
  verifyOk(p, A(40), 'L1 之后');
});

test('L1 依赖、父任务、检查点、测试记录、Agent 指向原型链上的名字：一律当作不存在', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));

  // 依赖、父任务
  expectError(p.run(['task', 'add', '--id', 'T3', '--title', 'x', '--deps', 'toString'], { env: A(10) }), 1, 'dep_unknown', 'L1：task add --deps toString');
  assert.equal(taskOf(p, 'T3'), null, 'L1：被拒绝的 task add 不应留下任务');
  expectError(p.run(['task', 'dep', 'add', 'T2', 'constructor'], { env: A(10) }), 1, 'dep_unknown', 'L1：task dep add T2 constructor（§4.2：依赖不存在 → dep_unknown）');
  assert.deepEqual(taskOf(p, 'T2').deps, [], 'L1：T2 的依赖不应变化');
  expectError(p.run(['task', 'add', '--id', 'T4', '--title', 'x', '--parent', 'constructor'], { env: A(10) }), 1, 'not_found', 'L1：task add --parent constructor');
  assert.equal(taskOf(p, 'T4'), null, 'L1：被拒绝的 task add 不应留下任务');

  // 检查点：T1 走到 passed
  setOk(p, 'T1', 'in_progress', A(20));
  record(p, 'T1', 'pass', A(21));
  setOk(p, 'T1', 'testing', A(22));
  setOk(p, 'T1', 'passed', A(23));
  for (const cp of ['constructor', 'toString']) {
    expectError(setStatus(p, 'T1', 'completed', A(30), ['--checkpoint', cp]), 4, 'checkpoint_required', `L1：task set --status completed --checkpoint ${cp}（§4.1 规则 3：检查点必须存在）`);
  }
  assert.equal(taskOf(p, 'T1').status, 'passed', 'L1：被拒绝后 T1 应仍为 passed');

  // 测试记录：T2 有自己的有效证据，--evidence 却给一个原型链上的名字
  setOk(p, 'T2', 'in_progress', A(40));
  record(p, 'T2', 'pass', A(41));
  setOk(p, 'T2', 'testing', A(42));
  const ev = setStatus(p, 'T2', 'passed', A(43), ['--evidence', 'toString']);
  expectRejected(ev, 'L1：task set --evidence toString（没有这条测试记录）');
  assert.ok(['not_found', 'evidence_mismatch'].includes(ev.json.error.code), `L1：--evidence toString 应报 not_found（或 evidence_mismatch），实际 ${ev.json.error.code}${describeRun(ev)}`);
  assert.equal(taskOf(p, 'T2').status, 'testing', 'L1：被拒绝后 T2 应仍为 testing');
  assert.ok(!evidenceIds(taskOf(p, 'T2')).includes('toString'), 'L1：不存在的“测试记录”不许挂到任务上');

  // Agent
  expectError(p.run(['agent', 'heartbeat', '--id', 'toString'], { env: A(50) }), 1, 'not_found', 'L1：agent heartbeat --id toString');
  expectError(p.run(['agent', 'finish', '--id', 'constructor', '--result', 'done'], { env: A(50) }), 1, 'not_found', 'L1：agent finish --id constructor');
  expectError(p.run(['agent', 'register', '--id', 'AX', '--role', 'dev', '--task', 'constructor'], { env: A(50) }), 1, 'not_found', 'L1：agent register --task constructor');

  assert.deepEqual(protoEvents(p).map((e) => `${e.type} ${brief(e.data, 200)}`), [], 'L1：被拒绝的命令不许留下引用原型链名字的事件');
});

test('L1 audit：依赖指向 constructor（旧版本留下的状态）时报 dep_unknown', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  appendEvents(p, [{ ts: atSec(10), type: 'task.dep_added', data: { id: 'T2', dep: 'constructor' } }]);
  const res = p.run(['audit'], { env: A(20) });
  assert.equal(res.code, 5, `L1 / §10：依赖指向不存在的任务时 audit 应退出码 5${describeRun(res)}`);
  const hit = problemObjects(res).find((x) => x.code === 'dep_unknown' && x.subject === 'T2');
  assert.ok(hit, `L1 / §10：audit 应报 dep_unknown（subject=T2，依赖 constructor 不存在），实际 ${brief(problemObjects(res))}`);
});

// ===========================================================================
// L5 / L20 / L24：recover --dry-run 的报告、project.json 缺失或损坏、校验类命令的信封
// ===========================================================================

const parses = (text) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

test('L5 L24 recover --dry-run 也把报告写到 runtime/recovery-report.md，并注明是演练', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0), ['--ttl', '60']);
  p.rm(REPORT);

  const d = recoverOk(p, B(600), ['--dry-run']);
  assert.ok(ids(d.interrupted).includes('T1'), `§11：--dry-run 仍要报告会被中断的任务，实际 ${brief(d.interrupted)}`);
  assert.equal(taskOf(p, 'T1').status, 'in_progress', '§11：--dry-run 时第 4 步只报告不执行');
  assert.ok(p.exists(REPORT), '§11 / L5：每次运行（含 --dry-run）都把给人看的报告写到 runtime/recovery-report.md');
  const report = p.read(REPORT);
  assert.match(report, /演练|dry.?run/i, `总控决定 8：--dry-run 的报告要注明是演练、未做改动，实际报告：\n${report.slice(0, 1200)}`);
});

test('L20 project.json 被截成半个 JSON：verify 报出来（退出码 5，错误码以 project_ 开头）', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  const good = p.read('.eng/project.json');
  p.write('.eng/project.json', good.slice(0, Math.floor(good.length / 2)));
  const v = p.run(['verify'], { env: A(10) });
  assert.equal(v.code, 5, `L20 / 总控决定 8：project.json 损坏时 verify 要报出来（退出码 5），不能报完好${describeRun(v)}`);
  const codes = problemCodes(v);
  assert.ok(codes.some((c) => c.startsWith('project_')), `L20：problems 里应有 project.json 的问题（例如 project_unparseable），实际 ${brief(codes)}`);
});

test('L20 L5 project.json 损坏（已入库）：recover 不崩溃并在报告里说明；repair 从 Git 取回入库的版本', (t) => {
  const p = setup(t, { git: true });
  addTask(p, 'T1', A(0));
  p.commitAll('project.json 与 .eng 一起入库');
  const good = p.read('.eng/project.json');
  p.write('.eng/project.json', good.slice(0, Math.floor(good.length / 2)));
  p.rm(REPORT);

  const rec = p.run(['recover'], { env: B(60) });
  const d = okData(rec, 'L20 / 总控决定 8：project.json 损坏时 recover 不崩溃（报告生成了就退出码 0）');
  assert.ok(p.exists(REPORT), 'L20：recover 应照常写出恢复报告');
  assert.ok(p.read(REPORT).includes('project.json'), `L20：恢复报告里应说明 project.json 的问题或修复情况，实际报告：\n${p.read(REPORT).slice(0, 1500)}`);
  if (!parses(p.read('.eng/project.json'))) {
    // recover 没有顺手修好：报告里要列为问题并给出修复指引
    const codes = (d.integrity?.problems ?? []).map((x) => x?.code ?? x);
    assert.ok(codes.some((c) => String(c).startsWith('project_')), `L20：recover 的 integrity.problems 应列出 project.json 的问题，实际 ${brief(d.integrity)}`);
    assert.ok(d.next_actions.some((s) => s.includes('project.json') || s.includes('repair')), `L20：next_actions 应给出修复指引，实际 ${brief(d.next_actions)}`);
  }

  okData(p.run(['repair'], { env: B(70) }), '总控决定 8：repair 能从入库的历史恢复 project.json 就恢复');
  assert.equal(p.read('.eng/project.json'), good, 'L20：repair 之后 project.json 应是 Git 里入库的那份');
  verifyOk(p, B(80), 'L20 repair 之后');
});

test('L5 project.json 缺失（已入库）：repair 从 Git 取回，不建议也不需要重新 init', (t) => {
  const p = setup(t, { git: true });
  addTask(p, 'T1', A(0));
  p.commitAll('入库');
  const good = p.read('.eng/project.json');
  p.rm('.eng/project.json');

  okData(p.run(['repair'], { env: B(60) }), 'L5 / 总控决定 8：project.json 缺失但已入库时，repair 应从 Git 取回');
  assert.equal(p.read('.eng/project.json'), good, 'L5：取回的应是入库的那份（原来的阶段、基线、备份配置都在）');
  assert.ok(Object.hasOwn(stateOf(p).tasks, 'T1'), 'L5：状态里的任务不受影响');
  verifyOk(p, B(70), 'L5 repair 之后');
});

test('L5 L20 project.json 缺失且无从恢复（不是 Git 仓库）：recover 不崩溃、报告里写明；repair 退出码 3 并写明手工步骤', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  p.rm('.eng/project.json');
  p.rm(REPORT);

  const rec = p.run(['recover'], { env: B(60) });
  assert.ok([0, 3].includes(rec.code), `L5 / 总控决定 8：recover 不崩溃——生成报告退出码 0，或按“状态损坏且修不好”退出码 3；不能是一般错误${describeRun(rec)}`);
  assert.ok(p.exists(REPORT), 'L5 / 总控决定 8：recover 要在报告里把 project.json 缺失列为问题');
  assert.ok(p.read(REPORT).includes('project.json'), `L5：报告里应写明 project.json 的问题与手工修复步骤，实际报告：\n${p.read(REPORT).slice(0, 1500)}`);
  assert.ok(!p.exists('.eng/project.json'), 'L5：recover 不许凭空新建一份 project.json（等于 init，会丢掉原来的阶段、基线、备份配置）');

  const r = p.run(['repair'], { env: B(70) });
  assert.equal(r.code, 3, `L5 / §1：无从恢复时 repair 退出码 3（状态损坏且未修复）${describeRun(r)}`);
  assert.ok(JSON.stringify(r.json ?? {}).includes('project.json'), `L5：repair 的输出应写明 project.json 的手工修复步骤${describeRun(r)}`);
});

test('L24 校验类命令发现问题时 --json 外层信封 ok:false（verify / audit / checkpoint verify），problems 仍可读', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0));
  const cp = okData(p.run(['checkpoint', 'save', '--note', '要被篡改的检查点', '--no-git'], { env: A(10) }), '准备阶段：checkpoint save');
  const id = cp.checkpoint.id;

  // audit：进行中的任务没有锁
  p.rm(taskLockRel('T1'));
  const au = p.run(['audit'], { env: B(20) });
  assert.equal(au.code, 5, `§10：audit 有问题时退出码 5${describeRun(au)}`);
  assert.equal(au.json?.ok, false, `L24 / 总控决定 8：audit 失败时外层信封 ok 必须为 false（§1）${describeRun(au)}`);
  assert.ok(problemCodes(au).includes('in_progress_without_lock'), `L24：problems 仍应可读（in_progress_without_lock），实际 ${brief(problemCodes(au))}`);

  // checkpoint verify / verify：清单被篡改
  const mf = p.readJson(`.eng/checkpoints/${id}.json`);
  mf.note = '被篡改的备注';
  p.write(`.eng/checkpoints/${id}.json`, `${JSON.stringify(mf, null, 2)}\n`);
  const cv = p.run(['checkpoint', 'verify', id], { env: B(30) });
  assert.equal(cv.code, 5, `§9：checkpoint verify 不过时退出码 5${describeRun(cv)}`);
  assert.equal(cv.json?.ok, false, `L24 / 总控决定 8：checkpoint verify 失败时外层信封 ok 必须为 false${describeRun(cv)}`);
  assert.ok(problemCodes(cv).includes('checkpoint_hash_mismatch'), `L24：problems 仍应可读，实际 ${brief(problemCodes(cv))}`);

  const v = p.run(['verify'], { env: B(40) });
  assert.equal(v.code, 5, `§10：verify 有问题时退出码 5${describeRun(v)}`);
  assert.equal(v.json?.ok, false, `L24 / 总控决定 8：verify 失败时外层信封 ok 必须为 false${describeRun(v)}`);
  assert.ok(problemCodes(v).includes('checkpoint_hash_mismatch'), `L24：problems 仍应可读，实际 ${brief(problemCodes(v))}`);
});

// ===========================================================================
// #2：recover 判断“有没有未提交改动、要不要做 WIP 快照”必须用完整的改动列表
// ===========================================================================

test('#2 recover：.eng/ 下攒了 60 个未跟踪文件、代码改动只有新建文件时，仍要做 WIP 快照；下一步里写明完整的未提交文件数', (t) => {
  const p = setup(t, { git: true });
  addTask(p, 'T1', A(0));
  p.write('src/keep.js', 'export const keep = 1;\n');
  p.commitAll('baseline：业务文件与 .eng 一起入库');

  // 模拟 Stop Hook 每回合存检查点、每次 test run 留证据日志：.eng/ 下的未跟踪文件排在 git status 的最前面
  for (let i = 0; i < 60; i += 1) p.write(`.eng/evidence/stale-${pad3(i)}.log`, `第 ${i} 份旧日志\n`);
  // 真正的代码改动：三个新建（未跟踪）的文件，路径都排在 .eng/ 之后
  const fresh = {
    'src/a.ts': 'export const a = "未提交的新文件";\n',
    'src/b/c.ts': 'export const c = 3;\n',
    'tools/new-script.mjs': 'console.log("新脚本");\n',
  };
  for (const [rel, text] of Object.entries(fresh)) p.write(rel, text);

  const d = recoverOk(p, B(60));
  assert.ok(d.git.changed_count >= 63, `§11 第 2 步：changed_count 应是完整的未提交文件数（至少 63），实际 ${d.git.changed_count}`);
  const wip = d.git.wip_snapshot;
  assert.equal(
    wip?.created,
    true,
    `#2 / §11 第 3 步：工作区有 .eng/ 之外的未提交改动（${Object.keys(fresh).join('、')}），应做 WIP 快照——不能因为给人看的列表截断在 50 条而漏判，实际 ${brief(wip)}`,
  );
  assert.match(String(wip.ref), /^refs\/eng\/wip\/CP-\d{6}$/, '§9：WIP 快照的 ref 形如 refs/eng/wip/CP-000001');
  for (const [rel, text] of Object.entries(fresh)) {
    const shown = p.git(['show', `${wip.ref}:${rel}`], { check: false });
    assert.equal(shown.code === 0 ? shown.stdout : null, text, `§9：WIP 快照里应有未提交的 ${rel}`);
  }
  const hint = d.next_actions.find((s) => s.includes('未提交'));
  assert.ok(hint, `#2：next_actions 里应有“未提交”的提示，实际 ${brief(d.next_actions)}`);
  assert.match(hint, /(?<!\d)3(?!\d)/, `#2 / 总控决定 2：提示里的数量应是 .eng/ 之外完整的未提交文件数 3，实际：${hint}`);
  const report = p.read(REPORT);
  assert.ok(report.includes(String(d.git.changed_count)), `总控决定 2：给人看的报告可以截断列表，但要写出总数 ${d.git.changed_count}`);
});

// ===========================================================================
// #15：任务锁文件的创建、续期、删除与对应事件在同一个全局写锁临界区里；release 只删自己的锁
// ===========================================================================

/**
 * 全局写锁空闲的一刻，看快照与任务锁是否一致：快照里 id 处于进行中，任务锁就必须是一份属于它的有效锁文件。
 * 一致（或此刻有人持全局写锁、看不准）返回 null，不一致返回说明。
 */
function activeWithoutLock(p, id) {
  if (fs.existsSync(p.abs(STATE_LOCK))) return null;
  const st = readJsonOrNull(p.abs('.eng/state.json'));
  const task = st?.tasks && Object.hasOwn(st.tasks, id) ? st.tasks[id] : null;
  if (!task || !ACTIVE.includes(task.status)) return null;
  let kind = '不存在';
  let ok = false;
  try {
    const ls = fs.lstatSync(p.abs(taskLockRel(id)));
    if (ls.isFIFO()) kind = '还是测试放的 FIFO（新锁还没写）';
    else if (ls.isFile()) {
      ok = readJsonOrNull(p.abs(taskLockRel(id)))?.task === id;
      kind = ok ? '有效' : '不是有效的锁文件';
    } else kind = '不是普通文件';
  } catch {
    // 不存在
  }
  if (fs.existsSync(p.abs(STATE_LOCK))) return null; // 采样途中又有人拿了全局写锁：这次不算
  return ok ? null : `全局写锁空闲，state.json 里 ${id} 已是 ${task.status}，任务锁却${kind}`;
}

test('#15 task set 进入进行中：任务锁与状态变更在同一个临界区里完成——全局写锁一释放，进行中的任务就已有锁', async (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  // 任务锁的路径先放一个 FIFO：进程要读旧锁时会停在那里，正好看清这一步在临界区之内还是之外
  const fifo = p.abs(taskLockRel('T1'));
  mkfifo(fifo);

  const h = spawnEng(p.root, ['task', 'set', 'T1', '--status', 'in_progress'], { json: true, env: A(10), timeout: 60_000 });
  const violations = [];
  const note = (v) => {
    if (v && !violations.includes(v)) violations.push(v);
  };
  let frozen = 0;
  try {
    const started = Date.now();
    while (!h.exited() && Date.now() - started < 30_000) {
      note(activeWithoutLock(p, 'T1'));
      // 进程停在 FIFO 上时（能以非阻塞方式打开写端，说明有读者在等），先在它停着的这一刻采样，再关写端给它 EOF 放行
      let fd = null;
      try {
        if (fs.lstatSync(fifo).isFIFO()) fd = fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
      } catch {
        fd = null; // 没有读者（ENXIO），或者路径已被换成普通文件
      }
      if (fd !== null) {
        frozen += 1;
        note(activeWithoutLock(p, 'T1'));
        closeQuietly(fd);
      }
      await pause(5);
    }
  } finally {
    h.kill('SIGKILL');
  }
  const res = await h.done;
  t.diagnostic(`进程在 FIFO 上停住并被放行 ${frozen} 次`);
  assert.deepEqual(violations, [], '#15 / 总控决定 4：任务锁的创建要和 task.status 事件在同一个全局写锁临界区里——不许出现“全局写锁已释放、任务已进行中、锁却还没写”的时刻');
  okData(res, '#15：task set T1 --status in_progress 最终应成功');
  assert.equal(taskOf(p, 'T1').status, 'in_progress');
  const lock = readJsonOrNull(p.abs(taskLockRel('T1')));
  assert.equal(lock?.task, 'T1', '§5：进入进行中之后应有任务锁');
  assert.ok(fs.lstatSync(p.abs(taskLockRel('T1'))).isFile(), '§5：任务锁应是普通文件');
});

test('#15 task release 只删自己持有的那把锁：锁文件已归别的 Agent 时，不论 release 成功与否都不许删掉它', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0));
  // “释放与认领交错”留下的现场：状态里 T1 仍记在 A1 名下，锁文件却已是 B1 刚写下的活锁
  const foreign = {
    task: 'T1',
    agent: 'B1',
    session: 'sess-b',
    boot: 'boot-1',
    acquired_at: atSec(20),
    heartbeat_at: atSec(20),
    ttl_sec: 1800,
  };
  const text = JSON.stringify(foreign, null, 2);
  p.write(taskLockRel('T1'), text);

  p.run(['task', 'release', 'T1', '--agent', 'A1', '--to', 'ready'], { env: A(30) });
  assert.ok(p.exists(taskLockRel('T1')), '#15 / 总控决定 4：release 只删自己持有的那把锁，B1 的锁文件不许被删');
  assert.equal(p.read(taskLockRel('T1')), text, '#15：B1 的锁文件应原样保留（它的会话不是当前会话，也不续期）');
});

test('#15 并发：release 与多个 claim 同时发起（多轮）——每轮之后进行中的任务一定有锁、锁归 claimed_by；日志完好', async (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'H0', A(0));
  let holder = { agent: 'H0', env: (sec) => A(sec) };
  const ROUNDS = 6;
  const K = 4;

  for (let round = 1; round <= ROUNDS; round += 1) {
    const base = round * 100;
    const claimers = Array.from({ length: K }, (_, i) => {
      const agent = `r${round}-c${i + 1}`;
      return { agent, env: { ENG_SESSION: `sess-r${round}-c${i + 1}`, ENG_ACTOR: agent, ENG_NOW: atSec(base + 10) } };
    });
    const jobs = [
      spawnEng(p.root, ['task', 'release', 'T1', '--agent', holder.agent, '--to', 'ready'], { json: true, env: holder.env(base + 10), timeout: 60_000 }),
      ...claimers.map((c) => spawnEng(p.root, ['task', 'claim', 'T1', '--agent', c.agent], { json: true, env: c.env, timeout: 60_000 })),
    ];
    const results = await Promise.all(jobs.map((j) => j.done));
    const what = `#15 第 ${round} 轮`;
    for (const r of results) assert.ok(r.signal === null && !r.timedOut, `${what}：每个进程都应自己正常结束${describeRun(r)}`);
    const wins = results.slice(1).filter((r) => r.code === 0).length;
    assert.ok(wins <= 1, `${what}：同一时刻最多一个 claim 成功，实际 ${wins} 个`);

    const t1 = taskOf(p, 'T1');
    const lock = readJsonOrNull(p.abs(taskLockRel('T1')));
    if (ACTIVE.includes(t1.status)) {
      assert.ok(lock, `${what}：T1 是 ${t1.status}，却没有任务锁（锁被误删）`);
      assert.equal(lock.agent, t1.claimed_by, `${what}：任务锁应归 claimed_by（${t1.claimed_by}），实际 ${lock.agent}`);
    } else {
      assert.equal(lock, null, `${what}：T1 是 ${t1.status}，不应留着任务锁`);
    }
    assertLogIntact(p, what);

    // 下一轮的准备：T1 回到“有人持有”的进行中
    if (ACTIVE.includes(t1.status)) {
      const c = claimers.find((x) => x.agent === t1.claimed_by);
      holder = { agent: c.agent, env: (sec) => ({ ...c.env, ENG_NOW: atSec(sec) }) };
    } else {
      okData(claim(p, 'T1', 'H0', A(base + 50)), `${what} 之后：H0 重新认领`);
      holder = { agent: 'H0', env: (sec) => A(sec) };
    }
  }
  const au = p.run(['audit'], { env: A(ROUNDS * 100 + 90) });
  const lockProblems = problemObjects(au).filter((x) => ['in_progress_without_lock', 'lock_without_task'].includes(x.code));
  assert.deepEqual(lockProblems, [], `#15：多轮之后 audit 不应有任务锁相关的问题${describeRun(au)}`);
});

// ===========================================================================
// #1 / L25：全局写锁的失效接管与释放必须保证互斥
// ===========================================================================

/** 每个进程的结果列成一行，接在断言信息后面。 */
function resultTable(names, results) {
  return `\n  各进程的结果：\n    ${results
    .map((r, i) => `${names[i]}: 退出码 ${r.code}${r.signal ? `，信号 ${r.signal}` : ''}${r.timedOut ? '，超时被杀' : ''}${r.json?.ok === false ? `，错误码 ${r.json.error?.code}` : ''}`)
    .join('\n    ')}`;
}

function staleStateLock(p, atIso, extra = {}) {
  p.write(STATE_LOCK, JSON.stringify({ pid: DEAD_PID, session: 'sess-gone', actor: 'gone', at: atIso, ...extra }));
}

test('#1 L25 持锁进程被判失效接管之后：它醒来不许再追加事件，释放时也不许删掉接管者的锁', async (t) => {
  const p = setup(t);
  addTask(p, 'T0', A(0));
  const snapshot = p.read('.eng/state.json');
  const statePath = p.abs('.eng/state.json');
  const fifoA = p.scratch('state-fifo-a');
  const fifoB = p.scratch('state-fifo-b');
  mkfifo(fifoA);
  mkfifo(fifoB);
  // state.json 换成 FIFO：写命令拿到全局写锁、读快照时停住（§3：读改写状态的那一小段持锁）
  fs.rmSync(statePath);
  fs.linkSync(fifoA, statePath);

  const hA = spawnEng(p.root, ['task', 'note', 'T0', '--text', '来自 A 的写入'], { json: true, env: A(100), timeout: 60_000 });
  let hB = null;
  let wA = null;
  let wB = null;
  try {
    // 1) A 拿到全局写锁，停在读快照上
    wA = await attachWriter(fifoA, hA);
    assert.ok(wA !== null, `前提：A 应走到“持锁读快照”这一步${hA.exited() ? describeRun(await hA.done) : ''}`);
    assert.equal(readJsonOrNull(p.abs(STATE_LOCK))?.session, 'sess-a', '前提：A 读快照时持有全局写锁（§3）');

    // 2) 换上 FIFO B；B 的时钟晚 60 秒：按 §3，A 的锁 at 已超过 30 秒，视为失效，B 接管
    fs.rmSync(statePath);
    fs.linkSync(fifoB, statePath);
    hB = spawnEng(p.root, ['task', 'note', 'T0', '--text', '来自 B 的写入'], { json: true, env: B(160), timeout: 60_000 });
    wB = await attachWriter(fifoB, hB);
    assert.ok(wB !== null, `前提：B 应接管失效的全局写锁并走到读快照${hB.exited() ? describeRun(await hB.done) : ''}`);
    assert.equal(readJsonOrNull(p.abs(STATE_LOCK))?.session, 'sess-b', '前提：B 已接管全局写锁');

    // 3) 放行 A：它的锁已经被接管了
    await writeAll(wA, snapshot);
    closeQuietly(wA);
    wA = null;
    const resA = await hA.done;

    // 4) A 结束时 B 仍停在读快照上、持着锁：锁必须还在，而且还是 B 的
    assert.equal(
      readJsonOrNull(p.abs(STATE_LOCK))?.session,
      'sess-b',
      `#1 / 总控决定 1：releaseStateLock 只删令牌与自己相同的锁——A 结束后，B 正持有的 state.lock 不许被删${describeRun(resA)}`,
    );
    assert.notEqual(resA.code, 0, `#1 / 总控决定 1：A 追加事件前核对锁已不属于自己，应报错退出、不写${describeRun(resA)}`);
    assert.equal(resA.json?.ok, false, `#1：A 失败时信封 ok:false（§1）${describeRun(resA)}`);

    // 5) 放行 B
    await writeAll(wB, snapshot);
    closeQuietly(wB);
    wB = null;
    okData(await hB.done, '#1：接管了失效锁的 B 应正常完成');
  } finally {
    closeQuietly(wA);
    closeQuietly(wB);
    hA.kill('SIGKILL');
    hB?.kill('SIGKILL');
    await hA.done;
    if (hB) await hB.done;
  }

  assertLogIntact(p, '#1 接管之后');
  const notes = events(p).filter((e) => e.type === 'task.noted').map((e) => e.data?.text);
  assert.deepEqual(notes, ['来自 B 的写入'], `#1：只有持锁到底的 B 的写入落盘，锁被接管的 A 不许写，实际 ${brief(notes)}`);
  assert.ok(!p.exists(STATE_LOCK), '§3：最后全局写锁应已释放');
  verifyOk(p, A(200), '#1 接管之后');
});

test('#1 并发：预置一把失效的 state.lock，16 个写命令同时启动（多轮）——全部成功、日志完好、一条不丢', async (t) => {
  const p = setup(t);
  const N = 16;
  const ROUNDS = 5;
  const done = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const base = round * 1000;
    staleStateLock(p, atSec(base - 120)); // 持锁进程被杀，留下一把 2 分钟前的锁
    const idsR = Array.from({ length: N }, (_, i) => `R${round}-W${String(i + 1).padStart(2, '0')}`);
    const results = await Promise.all(
      idsR.map((id, i) =>
        spawnEng(p.root, ['task', 'add', '--id', id, '--title', `并发写入 ${id}`], {
          json: true,
          env: A(base, { ENG_SESSION: `sess-r${round}-w${i + 1}`, ENG_ACTOR: `w${i + 1}` }),
          timeout: 60_000,
        }).done,
      ),
    );
    const what = `#1 第 ${round} 轮（${N} 个写命令同时接管失效锁）`;
    const where = resultTable(idsR, results);
    for (const r of results) assert.equal(r.code, 0, `${what}：每条写命令都应成功（失效锁只许被一个进程清掉，别的退避重试）${where}`);
    assertLogIntact(p, what);
    done.push(...idsR);
    const have = Object.keys(stateOf(p).tasks);
    assert.deepEqual(done.filter((id) => !have.includes(id)), [], `${what}：已经成功返回的写入一条都不能少`);
    assert.ok(!p.exists(STATE_LOCK), `${what}：之后全局写锁应已释放`);
  }
  verifyOk(p, A(ROUNDS * 1000 + 10), '#1 多轮并发接管之后');
});

test('#1 并发：预置一把失效的 state.lock，8 个进程同时 claim 同一任务（多轮）——恰好一个成功，日志完好', async (t) => {
  const p = setup(t);
  const N = 8;
  const ROUNDS = 8;
  for (let round = 1; round <= ROUNDS; round += 1) {
    const base = round * 1000;
    const task = `RACE-${round}`;
    addTask(p, task, A(base - 500));
    staleStateLock(p, atSec(base - 120));
    const agents = Array.from({ length: N }, (_, i) => `r${round}-a${i + 1}`);
    const results = await Promise.all(
      agents.map((agent) =>
        spawnEng(p.root, ['task', 'claim', task, '--agent', agent], {
          json: true,
          env: A(base, { ENG_SESSION: `sess-${agent}`, ENG_ACTOR: agent }),
          timeout: 60_000,
        }).done,
      ),
    );
    const what = `#1 / §5 第 ${round} 轮（${N} 个进程同时 claim ${task}，事先有一把失效的全局写锁）`;
    const where = resultTable(agents, results);
    const winners = results.map((r, i) => (r.code === 0 ? i : -1)).filter((i) => i >= 0);
    assert.equal(winners.length, 1, `${what}：应恰好一个成功${where}`);
    for (const [i, r] of results.entries()) {
      if (i !== winners[0]) expectError(r, 4, 'locked', `${what}：没抢到的 ${agents[i]}${where}`);
    }
    assertLogIntact(p, what);
    const t1 = taskOf(p, task);
    assert.equal(t1.attempts, 1, `${what}：只有一个进程进入了 in_progress，attempts 应为 1`);
    assert.equal(readJsonOrNull(p.abs(taskLockRel(task)))?.agent, agents[winners[0]], `${what}：任务锁应归抢到的那个 Agent`);
    assert.ok(!p.exists(STATE_LOCK), `${what}：之后全局写锁应已释放`);
  }
  verifyOk(p, A(ROUNDS * 1000 + 10), '#1 多轮并发认领之后');
});

test('#1 遗留的破锁锁（接管途中被杀、state.lock.break 已存在超过 10 秒）不会让写命令永远卡住', (t) => {
  const p = setup(t);
  addTask(p, 'T0', A(0));
  staleStateLock(p, atSec(0), { token: 'dead-holder' });
  p.write('.eng/locks/state.lock.break', JSON.stringify({ pid: DEAD_PID, session: 'sess-gone', actor: 'gone', at: atSec(0), token: 'dead-breaker' }));
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(p.abs('.eng/locks/state.lock.break'), old, old);
  fs.utimesSync(p.abs(STATE_LOCK), old, old);

  const res = p.run(['task', 'add', '--id', 'T1', '--title', '遗留破锁锁之后的写入'], { env: A(3600), timeout: 60_000 });
  okData(res, '#1 / 总控决定 1：破锁锁存在超过 10 秒视为遗留，可删除；写命令应接管失效的 state.lock 并完成');
  assert.equal(taskOf(p, 'T1')?.status, 'ready', '#1：写入应已落盘');
  assert.ok(!p.exists(STATE_LOCK), '§3：命令结束后全局写锁应已释放');
});

// ===========================================================================
// L25 的附带问题：repair 持锁调 git；同一 Agent 在锁文件缺失时无法续期
// ===========================================================================

test('L25 repair 不持全局写锁调用 git（§3：调 git 属于长时间操作，只在读改写状态的那一小段持锁）', (t) => {
  const p = setup(t, { git: true });
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(10));
  p.commitAll('完好的日志入库');
  addTask(p, 'T3', A(20));
  const lines = p.read('.eng/events.jsonl').split('\n').filter(Boolean);
  const e2 = JSON.parse(lines[1]);
  e2.ts = '1999-01-01T00:00:00.000Z'; // 中段损坏：repair 要到 Git 里找完好的副本
  lines[1] = JSON.stringify(e2);
  p.write('.eng/events.jsonl', `${lines.join('\n')}\n`);

  // PATH 最前面放一个记账的 git：每次被调用时记下此刻 state.lock 在不在，再交给真正的 git
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(realGit, '测试准备：找不到 git');
  const bin = p.scratch('fakebin');
  fs.mkdirSync(bin);
  const log = p.scratch('git-calls.log');
  const lockFile = p.abs(STATE_LOCK);
  fs.writeFileSync(
    `${bin}/git`,
    `#!/bin/sh\nif [ -e '${lockFile}' ]; then echo "LOCKED $*" >> '${log}'; else echo "free $*" >> '${log}'; fi\nexec '${realGit}' "$@"\n`,
    { mode: 0o755 },
  );

  const res = p.run(['repair'], { env: A(30, { PATH: `${bin}:${process.env.PATH}` }) });
  okData(res, 'L25：repair 应从 Git 里完好的日志恢复');
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  assert.ok(calls.length > 0, '测试自身：repair 应调用过 git（记账的 git 没被用上）');
  const locked = calls.filter((l) => l.startsWith('LOCKED'));
  assert.deepEqual(locked, [], `L25 / §3：repair 调 git 时不许持有全局写锁（应先在锁外收集候选副本），实际持锁时调用了：\n${locked.join('\n')}`);
  verifyOk(p, A(40), 'L25 repair 之后');
});

test('L25 同一个 Agent 在锁文件丢失后重复 claim 等于续期（§5 幂等）：不报 stale_lock，重建锁，attempts 不变', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'A1', A(0));
  const before = taskOf(p, 'T1');
  p.rm(taskLockRel('T1')); // 锁文件丢了（例如被误删），任务仍记在 A1 名下

  const res = claim(p, 'T1', 'A1', A(60));
  okData(res, 'L25 / §5：同一个 Agent 重复 claim 等于续期，锁文件缺失时也应直接续上，而不是要求 --steal');
  const after = taskOf(p, 'T1');
  assert.equal(after.status, 'in_progress');
  assert.equal(after.claimed_by, 'A1', 'L25：任务仍归 A1');
  assert.equal(after.attempts, before.attempts, '§5：续期是幂等的，attempts 不变');
  assert.equal(after.in_progress_since, before.in_progress_since, '§5：续期不重置 in_progress_since（之前的证据仍然有效）');
  const lock = readJsonOrNull(p.abs(taskLockRel('T1')));
  assert.equal(lock?.agent, 'A1', 'L25：应重建 A1 的任务锁');
  assert.equal(lock?.heartbeat_at, atSec(60), 'L25：重建的锁心跳是当前时间');

  // 别的 Agent 仍不能顺手拿走
  register(p, 'B1', 'T1', B(70));
  expectError(claim(p, 'T1', 'B1', B(70)), 4, 'locked', 'L25：A1 续上的是活锁，B1 认领');
});
