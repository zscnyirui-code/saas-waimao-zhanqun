// tools/eng/tests/r1-a-lock-session.test.mjs
//
// A 组第 1 轮修复的补充回归测试：任务锁里的 session 只由持有者那一侧的命令来定（规格 §5、§11）。
// 复核发现：别的会话（或没有会话身份的终端，即 nosession）对别人进行中的任务做进行中三态互转
// （in_progress / under_review / testing），或执行 agent heartbeat 时，锁的 agent 不变，session 却被换成执行者的；
// 于是真正干活的会话不再续这把锁，过了 ttl 它自己的 recover 会把自己的任务标成 interrupted(stale_lock)，
// 反过来改写者的会话一直替一个可能已死的 worker 续锁。
//
// 约定同 r1-a-locks-tasks.test.mjs：
// - 黑盒：只通过命令行与临时项目里 .eng/ 的文件观察行为；每个用例自建临时项目，结束后清理。
// - 时间用 ENG_NOW 推进（atSec(秒)），同一用例里不往回拨；ttl、锁失效一律靠拨 ENG_NOW。
// - 任何 eng 命令都会续上“锁文件里会话等于当前会话”的任务锁（§5）。要让某把锁保持过期的用例，
//   持有者所在的会话之后不再执行任何命令；只读的核对一律直接读 .eng/ 下的文件。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { atSec, describeRun, makeProject, okData } from './helpers.mjs';

// ---------------------------------------------------------------------------
// 身份
// ---------------------------------------------------------------------------

/** 会话 A（默认身份：sess-a / boot-1 / tester）在基准时间之后 sec 秒。 */
const A = (sec = 0, extra = {}) => ({ ENG_NOW: atSec(sec), ...extra });

/** 会话 B（同一次开机）。 */
const B = (sec = 0, extra = {}) => ({ ENG_SESSION: 'sess-b', ENG_ACTOR: 'agent-b', ENG_NOW: atSec(sec), ...extra });

/** 会话 C（同一次开机）。 */
const C = (sec = 0, extra = {}) => ({ ENG_SESSION: 'sess-c', ENG_ACTOR: 'agent-c', ENG_NOW: atSec(sec), ...extra });

/** 终端里手工执行（同一次开机）：既没有 ENG_SESSION 也没有 CLAUDE_CODE_SESSION_ID，会话是 nosession（§1）。 */
const TERM = (sec = 0, extra = {}) => ({
  ENG_SESSION: undefined,
  ENG_ACTOR: undefined,
  CLAUDE_CODE_SESSION_ID: undefined,
  ENG_NOW: atSec(sec),
  ...extra,
});

/** 真实会话的身份来源（§1）：不设 ENG_SESSION / ENG_ACTOR，只有 CLAUDE_CODE_SESSION_ID。 */
const REAL = (sid, sec = 0, extra = {}) => ({
  ENG_SESSION: undefined,
  ENG_ACTOR: undefined,
  CLAUDE_CODE_SESSION_ID: sid,
  ENG_NOW: atSec(sec),
  ...extra,
});

const taskLockRel = (id) => `.eng/locks/task-${id}.lock`;
const REPORT = '.eng/runtime/recovery-report.md';

const brief = (value, n = 900) => JSON.stringify(value ?? null).slice(0, n);
const ids = (list) => (Array.isArray(list) ? list.map((x) => (typeof x === 'string' ? x : (x?.task ?? x?.id ?? null))) : []);

// ---------------------------------------------------------------------------
// 项目与命令
// ---------------------------------------------------------------------------

function setup(t) {
  const p = makeProject({ git: false });
  t.after(() => p.cleanup());
  return p;
}

function addTask(p, id, env) {
  return okData(p.run(['task', 'add', '--id', id, '--title', `任务 ${id}`], { env }), `准备阶段：task add --id ${id}`);
}

function register(p, agent, task, env) {
  return okData(p.run(['agent', 'register', '--id', agent, '--role', 'dev', '--task', task], { env }), `准备阶段：agent register --id ${agent}`);
}

function claim(p, task, agent, env, extra = []) {
  return p.run(['task', 'claim', task, '--agent', agent, ...extra], { env });
}

function claimOk(p, task, agent, env, extra = []) {
  register(p, agent, task, env);
  return okData(claim(p, task, agent, env, extra), `准备阶段：task claim ${task} --agent ${agent}`);
}

function setOk(p, id, status, env, extra = []) {
  return okData(p.run(['task', 'set', id, '--status', status, ...extra], { env }), `task set ${id} --status ${status}`);
}

function recoverOk(p, env, extra = []) {
  return okData(p.run(['recover', ...extra], { env }), `§11 recover ${extra.join(' ')}`.trim());
}

/** 直接读锁文件（不经命令，免得触发“本会话续期”）；不存在返回 null。 */
function lockOf(p, id) {
  return p.exists(taskLockRel(id)) ? p.readJson(taskLockRel(id)) : null;
}

/** 直接读快照里的任务 / Agent。 */
function taskOf(p, id) {
  const tasks = p.readJson('.eng/state.json').tasks ?? {};
  return Object.hasOwn(tasks, id) ? tasks[id] : null;
}
function agentOf(p, id) {
  const agents = p.readJson('.eng/state.json').agents ?? {};
  return Object.hasOwn(agents, id) ? agents[id] : null;
}

/** 断言锁仍归原持有者：agent / session / acquired_at / ttl_sec 不变，心跳是 hb。 */
function assertHolderKept(p, id, before, hb, what) {
  const after = lockOf(p, id);
  assert.ok(after, `${what}：任务锁文件 ${taskLockRel(id)} 应仍在`);
  for (const k of ['task', 'agent', 'session', 'acquired_at', 'ttl_sec']) {
    assert.deepEqual(after[k], before[k], `${what}：持有者没变，锁的 ${k} 不应变化（应为 ${brief(before[k])}，实际 ${brief(after[k])}）`);
  }
  assert.equal(after.heartbeat_at, hb, `${what}：锁的 heartbeat_at 应为 ${hb}，实际 ${after.heartbeat_at}`);
  return after;
}

// ===========================================================================
// 进行中三态互转：别的会话、终端都不能把锁的会话改成自己的
// ===========================================================================

test('复核 1：B 会话把 A 持有的任务设为 under_review——锁仍记 A 的会话；之后 A 执行任意命令都能续上，A 的 recover 把它列在 active_own', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'W1', A(0), ['--ttl', '60']);
  const lock0 = lockOf(p, 'T1');
  assert.equal(lock0?.session, 'sess-a', '前提：A 认领后锁记 A 的会话');

  okData(p.run(['task', 'set', 'T1', '--status', 'under_review'], { env: B(10) }), 'B 会话：task set T1 --status under_review');
  assert.equal(taskOf(p, 'T1').status, 'under_review');
  assertHolderKept(p, 'T1', lock0, atSec(10), '§5：别的会话做进行中三态互转只续心跳');

  // 5 分钟后（远超 ttl 60 秒）A 执行一条只读命令：锁仍是 A 的，按会话续期续得上
  okData(p.run(['status'], { env: A(300) }), 'A 会话：status');
  assertHolderKept(p, 'T1', lock0, atSec(300), '§5：A 执行 status 之后应续上自己的锁');

  // 10 分钟后 A 跑 recover：本会话持有，不判失效
  const d = recoverOk(p, A(600));
  assert.ok(ids(d.active_own).includes('T1'), `§11：T1 是 A 持有的，应列在 active_own，实际 active_own=${brief(d.active_own)} interrupted=${brief(d.interrupted)}`);
  assert.ok(!ids(d.interrupted).includes('T1'), `§11：本会话持有的锁不判失效，T1 不应列入 interrupted，实际 ${brief(d.interrupted)}`);
  assert.ok(!ids(d.active_foreign).includes('T1'), '§11：本会话持有的锁不算别的会话');
  assert.equal(taskOf(p, 'T1').status, 'under_review', '§11：T1 应保持 under_review');
  assert.equal(agentOf(p, 'W1')?.status, 'active', '§11：W1 不应被记为 interrupted');
  assert.ok(p.read(REPORT).includes('本会话持有'), '§11：恢复报告里应把 T1 列为“本会话持有”');
});

test('复核 1：B 会话改了 A 的任务状态之后，B 再执行命令也不替 A 续锁；B 的 recover 不把它当成本会话持有', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  claimOk(p, 'T1', 'W1', A(0), ['--ttl', '60']); // 之后 A 不再执行任何命令：它的锁会过期
  claimOk(p, 'T2', 'W2', A(0)); // 默认 ttl 1800 秒：一直是活锁
  const lock1 = lockOf(p, 'T1');
  const lock2 = lockOf(p, 'T2');

  okData(p.run(['task', 'set', 'T1', '--status', 'testing'], { env: B(10) }), 'B 会话：task set T1 --status testing');
  okData(p.run(['task', 'set', 'T2', '--status', 'under_review'], { env: B(10) }), 'B 会话：task set T2 --status under_review');
  assertHolderKept(p, 'T1', lock1, atSec(10), '§5：B 改 T1 的状态之后');
  assertHolderKept(p, 'T2', lock2, atSec(10), '§5：B 改 T2 的状态之后');

  // B 继续执行命令：锁的会话不是 B，按会话续期不碰它们
  okData(p.run(['status'], { env: B(300) }), 'B 会话：status');
  assert.equal(lockOf(p, 'T1')?.heartbeat_at, atSec(10), '§5：别的会话的锁不续——B 执行 status 不应把 A 的锁续到 300 秒');
  assert.equal(lockOf(p, 'T2')?.heartbeat_at, atSec(10), '§5：别的会话的锁不续（T2）');

  // B 跑 recover：T2 是 A 的活锁 → active_foreign；T1 过了 ttl 没人续 → stale_lock
  const d = recoverOk(p, B(600));
  assert.ok(!ids(d.active_own).includes('T1') && !ids(d.active_own).includes('T2'), `§11：A 的锁不是 B 的，不能列进 B 的 active_own，实际 ${brief(d.active_own)}`);
  assert.ok(ids(d.active_foreign).includes('T2'), `§11：A 持有的活锁 T2 应列在 active_foreign，实际 ${brief(d.active_foreign)}`);
  const hit = d.interrupted.find((x) => x?.task === 'T1');
  assert.ok(hit, `§11：A 的锁过了 ttl 且没人续，T1 应列入 interrupted，实际 ${brief(d.interrupted)}`);
  assert.equal(hit.reason, 'stale_lock');
  assert.equal(hit.prev_agent, 'W1');
});

test('复核 1：B 改了 A 的任务状态之后，recover --assume-dead <A 的会话> 仍然命中这把锁', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'W1', A(0)); // 默认 ttl：活锁
  okData(p.run(['task', 'set', 'T1', '--status', 'under_review'], { env: B(10) }), 'B 会话：task set T1 --status under_review');

  const d0 = recoverOk(p, B(20), ['--dry-run']);
  assert.ok(ids(d0.active_foreign).includes('T1'), `§11：A 的活锁在 B 看来是 active_foreign，实际 active_foreign=${brief(d0.active_foreign)} active_own=${brief(d0.active_own)}`);

  const d = recoverOk(p, B(30), ['--assume-dead', 'sess-a']);
  const hit = d.interrupted.find((x) => x?.task === 'T1');
  assert.ok(hit, `§11：--assume-dead sess-a 应命中锁里记的会话 sess-a，T1 应列入 interrupted，实际 ${brief(d.interrupted)}`);
  assert.equal(hit.reason, 'assume_dead');
  assert.equal(taskOf(p, 'T1').status, 'interrupted');
});

test('复核 1 · L13：终端里（nosession）把真实会话持有的任务设为 testing——锁仍记那个会话的完整 ID，那个会话之后照样续期、recover 列为 active_own', (t) => {
  const p = setup(t);
  const SID = 'a11ce000-1111-4111-8111-111111111111';
  addTask(p, 'T1', REAL(SID, 0));
  claimOk(p, 'T1', 'W1', REAL(SID, 0), ['--ttl', '60']);
  const lock0 = lockOf(p, 'T1');
  assert.equal(lock0?.session, SID, '前提：§5 Lock.session 应为完整的 CLAUDE_CODE_SESSION_ID');

  const res = p.run(['task', 'set', 'T1', '--status', 'testing'], { env: TERM(10) });
  okData(res, '终端（nosession）：task set T1 --status testing');
  assert.equal(taskOf(p, 'T1').status, 'testing');
  const after = assertHolderKept(p, 'T1', lock0, atSec(10), '§5：终端里做进行中三态互转只续心跳');
  assert.notEqual(after.session, 'nosession', `§5：锁的会话不能被改成 nosession${describeRun(res)}`);

  okData(p.run(['next'], { env: REAL(SID, 300) }), '真实会话：next');
  assertHolderKept(p, 'T1', lock0, atSec(300), '§5：真实会话执行 next 之后应续上自己的锁');

  const d = recoverOk(p, REAL(SID, 600));
  assert.ok(ids(d.active_own).includes('T1'), `§11：T1 应列在 active_own，实际 active_own=${brief(d.active_own)} interrupted=${brief(d.interrupted)}`);
  assert.ok(!ids(d.interrupted).includes('T1'), '§11：T1 不应被标为 interrupted');
});

// ===========================================================================
// agent heartbeat：谁替 Agent 发心跳，锁的会话都不变
// ===========================================================================

test('复核 1：B 会话、终端分别执行 agent heartbeat --id <A 的 Agent>——锁的会话不变；A 之后照样续期、recover 列为 active_own', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'W1', A(0), ['--ttl', '60']);
  const lock0 = lockOf(p, 'T1');

  const hb1 = okData(p.run(['agent', 'heartbeat', '--id', 'W1'], { env: B(10) }), 'B 会话：agent heartbeat --id W1');
  assert.ok(ids(hb1.renewed).includes('T1'), `§5：agent heartbeat 刷新它名下任务锁的心跳，实际 ${brief(hb1)}`);
  assertHolderKept(p, 'T1', lock0, atSec(10), '§5：别的会话发心跳之后');

  okData(p.run(['agent', 'heartbeat', '--id', 'W1'], { env: TERM(20) }), '终端（nosession）：agent heartbeat --id W1');
  assertHolderKept(p, 'T1', lock0, atSec(20), '§5：终端里发心跳之后');

  okData(p.run(['status'], { env: A(300) }), 'A 会话：status');
  assertHolderKept(p, 'T1', lock0, atSec(300), '§5：A 执行 status 之后应续上自己的锁');

  const d = recoverOk(p, A(600));
  assert.ok(ids(d.active_own).includes('T1'), `§11：T1 应列在 active_own，实际 active_own=${brief(d.active_own)} interrupted=${brief(d.interrupted)}`);
});

// ===========================================================================
// 认领才定会话：claim（含同一 Agent 重复认领）、--steal、task set 从非进行中进入 in_progress
// ===========================================================================

test('§5：同一 Agent 在另一个会话里重复 claim 等于续期，锁的会话改记为当前会话（持有者换了会话靠它接回锁）', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'W1', A(0), ['--ttl', '60']);
  const before = taskOf(p, 'T1');
  const lock0 = lockOf(p, 'T1');

  const r = okData(claim(p, 'T1', 'W1', B(30), ['--ttl', '60']), 'B 会话：task claim T1 --agent W1（同一 Agent）');
  assert.equal(r.renewed, true, '§5：同一个 Agent 重复 claim 等于续期');
  const lock1 = lockOf(p, 'T1');
  assert.equal(lock1.agent, 'W1');
  assert.equal(lock1.session, 'sess-b', '§5：认领是持有者本人在当前会话里声明，锁的会话记为当前会话');
  assert.equal(lock1.acquired_at, lock0.acquired_at, '§5：续期不改 acquired_at');
  assert.equal(lock1.heartbeat_at, atSec(30));
  const after = taskOf(p, 'T1');
  assert.equal(after.attempts, before.attempts, '§5：续期幂等，attempts 不变');
  assert.equal(after.in_progress_since, before.in_progress_since, '§5：续期不重置 in_progress_since');

  okData(p.run(['status'], { env: B(300) }), 'B 会话：status');
  assert.equal(lockOf(p, 'T1')?.heartbeat_at, atSec(300), '§5：锁现在记 B 的会话，B 的命令续期');
  const d = recoverOk(p, B(600));
  assert.ok(ids(d.active_own).includes('T1'), `§11：B 的 recover 应把 T1 列为 active_own，实际 ${brief(d.active_own)}`);
});

test('§5：--steal 接手、task set 从非进行中进入 in_progress 都是认领——锁归新的持有者、记当前会话、重新计时', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'W1', A(0), ['--ttl', '60']); // A 之后不再执行任何命令

  claimOk(p, 'T1', 'W2', B(600), ['--steal']);
  const l1 = lockOf(p, 'T1');
  assert.equal(l1.agent, 'W2');
  assert.equal(l1.session, 'sess-b', '§5：--steal 接手后锁记接手者的会话');
  assert.equal(l1.acquired_at, atSec(600), '§5：接手是新的认领，acquired_at 是接手时间');

  okData(p.run(['task', 'release', 'T1', '--agent', 'W2'], { env: B(610) }), 'B 会话：task release T1 --agent W2');
  assert.equal(lockOf(p, 'T1'), null, '§5：释放后没有锁');

  // 残留一把同名 Agent 的旧锁（例如上一段进行中写完事件、删锁之前进程被杀）：重新进入进行中时它不作数
  p.write(taskLockRel('T1'), `${JSON.stringify({ task: 'T1', agent: 'W3', session: 'sess-old', boot: 'boot-1', acquired_at: atSec(0), heartbeat_at: atSec(0), ttl_sec: 99 })}\n`);

  setOk(p, 'T1', 'in_progress', C(620), ['--agent', 'W3']);
  const l2 = lockOf(p, 'T1');
  assert.equal(l2?.agent, 'W3', '§5：task set --status in_progress --agent W3 之后锁归 W3');
  assert.equal(l2.session, 'sess-c', '§5：从非进行中进入 in_progress 等于认领，锁记当前会话（不沿用残留锁的会话）');
  assert.equal(l2.acquired_at, atSec(620), '§5：重新进入进行中是新的认领，acquired_at 是这次的时间');
  assert.equal(l2.ttl_sec, 1800, '§5：新的认领用默认 ttl，不沿用残留锁的 ttl');
  assert.equal(taskOf(p, 'T1').claimed_by, 'W3');
});

test('§5：锁文件丢了、别的会话做进行中三态互转时重建锁——用该 Agent 登记时的会话，而不是执行者的会话', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  claimOk(p, 'T1', 'W1', A(0), ['--ttl', '60']); // agent register 在会话 A 里做：Agent.session = sess-a
  p.rm(taskLockRel('T1'));

  okData(p.run(['task', 'set', 'T1', '--status', 'under_review'], { env: B(10) }), 'B 会话：task set T1 --status under_review（锁文件已丢）');
  const l = lockOf(p, 'T1');
  assert.ok(l, '§5：进行中的任务一定有锁——重建');
  assert.equal(l.agent, 'W1', '§5：重建的锁仍归任务的持有者 W1');
  assert.equal(l.session, 'sess-a', '§5：重建时用 W1 登记时的会话 sess-a，不是执行者的 sess-b');

  okData(p.run(['status'], { env: A(300) }), 'A 会话：status');
  assert.equal(lockOf(p, 'T1')?.heartbeat_at, atSec(300), '§5：A 的命令续上重建的锁');
  okData(p.run(['status'], { env: B(320) }), 'B 会话：status');
  assert.equal(lockOf(p, 'T1')?.heartbeat_at, atSec(300), '§5：B 的命令不续别人的锁');
});

// ===========================================================================
// 第 2 轮复核 · L13：--assume-dead all 指“除本会话以外的所有会话”（§11）
// 变异 A25（把 all 改成连本会话也命中）会让发起 recover 的会话把自己正在做的任务打断：
// 重新认领使 attempts+1、重置 in_progress_since，之前的证据作废（#23 的后果）。
// ===========================================================================

/** 断言 recover --assume-dead all 的分类：别的会话的 other 被打断（assume_dead），本会话的 own 列在 active_own、原样不动。 */
function assertAllSparesOwn(p, d, { own, ownAgent, ownSession, other, otherAgent, before, what }) {
  const hit = d.interrupted.find((x) => x?.task === other);
  assert.ok(hit, `${what}：--assume-dead all 应命中别的会话持有的 ${other}（即使锁还活着），实际 interrupted=${brief(d.interrupted)}`);
  assert.equal(hit.reason, 'assume_dead', `${what}：${other} 的中断原因应为 assume_dead，实际 ${brief(hit)}`);
  assert.equal(hit.prev_agent, otherAgent, `${what}：${other} 的原持有者应为 ${otherAgent}`);
  assert.ok(!ids(d.interrupted).includes(own), `${what}：all 不含本会话——发起 recover 的会话自己持有的 ${own} 不应被打断，实际 interrupted=${brief(d.interrupted)}`);
  assert.ok(ids(d.active_own).includes(own), `${what}：${own} 是本会话持有的，应列在 active_own，实际 active_own=${brief(d.active_own)}`);
  assert.ok(!ids(d.active_foreign).includes(own), `${what}：本会话持有的锁不算别的会话，实际 active_foreign=${brief(d.active_foreign)}`);
  const ownRow = d.active_own.find((x) => x?.task === own);
  assert.equal(ownRow?.agent, ownAgent, `${what}：active_own 里 ${own} 的持有者应为 ${ownAgent}，实际 ${brief(ownRow)}`);
  assert.equal(ownRow?.session, ownSession, `${what}：active_own 里 ${own} 的会话应为 ${ownSession}，实际 ${brief(ownRow)}`);
  const t = taskOf(p, own);
  assert.equal(t.status, before.status, `${what}：${own} 应保持 ${before.status}，实际 ${t.status}`);
  assert.equal(t.claimed_by, ownAgent, `${what}：${own} 仍记在 ${ownAgent} 名下`);
  assert.equal(t.attempts, before.attempts, `${what}：${own} 没被打断，attempts 不应变化（${before.attempts} → ${t.attempts}）`);
  assert.equal(t.in_progress_since, before.in_progress_since, `${what}：${own} 没被打断，in_progress_since 不应被重置`);
  assert.equal(agentOf(p, ownAgent)?.status, 'active', `${what}：本会话的 Agent ${ownAgent} 应仍是 active，实际 ${brief(agentOf(p, ownAgent))}`);
  const l = lockOf(p, own);
  assert.ok(l, `${what}：${own} 的任务锁应仍在`);
  assert.equal(l.agent, ownAgent, `${what}：${own} 的锁仍归 ${ownAgent}`);
  assert.equal(l.session, ownSession, `${what}：${own} 的锁仍记会话 ${ownSession}`);
}

test('第 2 轮 · L13：A 持 T1（活锁）、C 持 T2（活锁），A 执行 recover --assume-dead all——只打断 T2；T1 列 active_own、仍在进行中，W1 仍是 active', (t) => {
  const p = setup(t);
  addTask(p, 'T1', A(0));
  addTask(p, 'T2', A(0));
  claimOk(p, 'T1', 'W1', A(0)); // 默认 ttl 1800 秒：活锁，会话 sess-a
  claimOk(p, 'T2', 'W2', C(10)); // 活锁，会话 sess-c
  assert.equal(lockOf(p, 'T1')?.session, 'sess-a', '前提：T1 的锁记 A 的会话');
  assert.equal(lockOf(p, 'T2')?.session, 'sess-c', '前提：T2 的锁记 C 的会话');
  const before = taskOf(p, 'T1');
  assert.equal(before.status, 'in_progress', '前提：T1 进行中');

  const d = recoverOk(p, A(60), ['--assume-dead', 'all']);
  assertAllSparesOwn(p, d, { own: 'T1', ownAgent: 'W1', ownSession: 'sess-a', other: 'T2', otherAgent: 'W2', before, what: '§11 --assume-dead all（A 发起）' });
  assert.equal(taskOf(p, 'T2').status, 'interrupted', '§11：T2 应被标为 interrupted');
  assert.equal(agentOf(p, 'W2')?.status, 'interrupted', '§11：T2 对应的 Agent W2 应记为 interrupted');
  assert.equal(lockOf(p, 'T2'), null, '§11：被打断的 T2 的锁应删掉');
  assert.ok(p.read(REPORT).includes('本会话持有'), '§11：恢复报告里应把 T1 列为“本会话持有”');

  // A 之后照常干活：T1 的锁仍按会话续期
  okData(p.run(['status'], { env: A(300) }), 'A 会话：status');
  assert.equal(lockOf(p, 'T1')?.heartbeat_at, atSec(300), '§5：T1 没被打断，A 的命令照常续期它的锁');
});

test('第 2 轮 · L13：真实会话身份（CLAUDE_CODE_SESSION_ID）下 --assume-dead all 同样不含本会话；--dry-run 的分类与真跑一致', (t) => {
  const p = setup(t);
  const SID_A = 'a11ce000-2222-4222-8222-222222222222';
  const SID_C = 'c0ffee00-3333-4333-8333-333333333333';
  addTask(p, 'T1', REAL(SID_A, 0));
  addTask(p, 'T2', REAL(SID_A, 0));
  claimOk(p, 'T1', 'W1', REAL(SID_A, 0), ['--ttl', '60']); // 短 ttl：心跳早就过期，但它是本会话的锁
  claimOk(p, 'T2', 'W2', REAL(SID_C, 10)); // 默认 ttl：活锁
  assert.equal(lockOf(p, 'T1')?.session, SID_A, '前提：§5 Lock.session 应为完整的 CLAUDE_CODE_SESSION_ID');
  assert.equal(lockOf(p, 'T2')?.session, SID_C, '前提：T2 的锁记会话 C');
  const before = taskOf(p, 'T1');

  // 10 分钟后（远超 T1 的 ttl 60 秒）A 先演练一次：分类相同，什么都不改
  const dry = recoverOk(p, REAL(SID_A, 600), ['--dry-run', '--assume-dead', 'all']);
  assertAllSparesOwn(p, dry, { own: 'T1', ownAgent: 'W1', ownSession: SID_A, other: 'T2', otherAgent: 'W2', before, what: '§11 --dry-run --assume-dead all' });
  assert.equal(taskOf(p, 'T2').status, 'in_progress', '§11：--dry-run 只报告，T2 不应被改动');
  assert.ok(lockOf(p, 'T2'), '§11：--dry-run 不删锁');

  const d = recoverOk(p, REAL(SID_A, 610), ['--assume-dead', 'all']);
  assertAllSparesOwn(p, d, { own: 'T1', ownAgent: 'W1', ownSession: SID_A, other: 'T2', otherAgent: 'W2', before, what: '§11 --assume-dead all（真实会话发起）' });
  assert.equal(taskOf(p, 'T2').status, 'interrupted', '§11：T2 应被标为 interrupted');
  assert.equal(agentOf(p, 'W2')?.status, 'interrupted', '§11：W2 应记为 interrupted');

  // 对照：显式点名本会话才按失效处理（§11）
  const self = recoverOk(p, REAL(SID_A, 620), ['--assume-dead', SID_A]);
  const hit = self.interrupted.find((x) => x?.task === 'T1');
  assert.ok(hit, `§11：显式 --assume-dead <本会话 ID> 时本会话的锁按失效处理，T1 应列入 interrupted，实际 ${brief(self.interrupted)}`);
  assert.equal(hit.reason, 'assume_dead');
  assert.equal(taskOf(p, 'T1').status, 'interrupted');
  assert.equal(agentOf(p, 'W1')?.status, 'interrupted');
});
