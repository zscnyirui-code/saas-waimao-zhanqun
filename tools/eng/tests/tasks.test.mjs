// tools/eng/tests/tasks.test.mjs
//
// 规格 §4「任务」的验收测试：十种状态的流转表、自动就绪、passed 要证据、completed 要检查点、
// --force / --reason、task add / dep / note / list / block / unblock、next。
// 黑盒：只通过命令行与临时项目里 .eng/ 的文件观察行为。
// 唯一依据是 docs/engineering/ENG-STATE-SPEC.md；断言信息里的 “§n” 就是规格的章节号。
//
// 约定：
// - 每个用例自建临时项目（setup），结束后清理；所有命令都带 --root <临时目录>。
// - 时间用 ENG_NOW 控制：ctx.run 每执行一条命令把时钟拨快一分钟，同一用例里各条命令的时间
//   严格递增；读命令（task show / task list / next）与需要“同一时刻”的地方用 {hold:true} 沿用上一条的时间。
//   不 sleep、不依赖真实时钟。
// - 规格没写明 --json 形状的命令（task add / task set / task dep / task note / test record …）
//   只看退出码和信封，结果一律用 task show / task list / next 读回。
// - 进入 in_progress 一律用 `task set`（流转表允许 ready → in_progress）；认领与任务锁属于 §5，不在本文件。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { at, describeRun, eventLines, expectError, makeProject, okData } from './helpers.mjs';

// ---------------------------------------------------------------------------
// 规格 §4.1 的流转表（逐行照抄）
// ---------------------------------------------------------------------------

const STATES = [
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

const ALLOWED = {
  pending: ['ready', 'blocked'],
  ready: ['in_progress', 'blocked', 'pending'],
  in_progress: ['under_review', 'testing', 'interrupted', 'failed', 'blocked', 'ready'],
  interrupted: ['in_progress', 'ready', 'blocked', 'failed'],
  under_review: ['testing', 'in_progress', 'failed', 'interrupted'],
  testing: ['passed', 'failed', 'in_progress', 'interrupted'],
  failed: ['in_progress', 'ready', 'blocked'],
  blocked: ['ready', 'pending'],
  passed: ['completed', 'in_progress'],
  completed: ['in_progress'],
};

const EDGES = Object.entries(ALLOWED).flatMap(([from, targets]) => targets.map((to) => [from, to]));

/**
 * 流转表之外的流转，固定挑一批（每个起点至少一条；不用真随机，保证可复现）。
 * 故意避开的：
 * - 自己到自己（规格没说是报错还是幂等）；
 * - under_review / testing / passed → blocked（`task block` 写的是“任意未完成状态 → blocked”，与流转表有出入）。
 * 目标是 passed 的会先备好有效证据，目标是 completed 的会显式给一个存在的检查点，
 * 并且一律带 --reason：这样被违反的只有流转表本身，错误码只能是 invalid_transition。
 */
const ILLEGAL = [
  ['pending', 'in_progress'],
  ['pending', 'testing'],
  ['ready', 'testing'],
  ['ready', 'under_review'],
  ['ready', 'interrupted'],
  ['in_progress', 'pending'],
  ['in_progress', 'passed'],
  ['interrupted', 'testing'],
  ['under_review', 'passed'],
  ['under_review', 'ready'],
  ['testing', 'ready'],
  ['testing', 'completed'],
  ['failed', 'testing'],
  ['blocked', 'in_progress'],
  ['passed', 'ready'],
  ['passed', 'testing'],
  ['completed', 'ready'],
  ['completed', 'passed'],
];

/**
 * 从“新任务”出发、只走流转表允许的路到达各状态的路线（`task set --status` 的序列）。
 * '@checkpoint' 表示在这一步之前先保存一个检查点（规则 3）。
 * 需要证据的路线（passed / completed）在进入 in_progress 之后补一条 pass 记录（规则 2）。
 */
const ROUTES = {
  pending: [],
  ready: [],
  in_progress: ['in_progress'],
  under_review: ['in_progress', 'under_review'],
  testing: ['in_progress', 'testing'],
  interrupted: ['in_progress', 'interrupted'],
  failed: ['in_progress', 'failed'],
  blocked: ['blocked'],
  passed: ['in_progress', 'testing', 'passed'],
  completed: ['in_progress', 'testing', 'passed', '@checkpoint', 'completed'],
};

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const CP_ID = /^CP-\d{6}$/;
const TR_ID = /^TR-\d{6}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** 用来当“未满足的依赖”的任务：加入后一直停在 ready，从不走到 passed。 */
const GATE = 'GATE';

const REOPEN = ['--reason', '回归发现问题，重开'];
const WHY_BLOCKED = ['--reason', '等外部条件'];

const sorted = (list) => [...(list ?? [])].sort();
const pad2 = (n) => String(n).padStart(2, '0');
const brief = (value, n = 600) => JSON.stringify(value ?? null).slice(0, n);

/** 关联字段（task.checkpoint 等）可能是 ID 字符串，也可能是带 id 的对象，规格没写明，两种都接受。 */
const idOf = (x) => (typeof x === 'string' ? x : (x?.id ?? null));

/** task.evidence[] 里的测试记录 ID（元素是字符串或带 TR-… 的对象都接受）。 */
function evidenceIds(task) {
  const list = Array.isArray(task?.evidence) ? task.evidence : [];
  return list.map((x) => {
    if (typeof x === 'string') return x;
    if (x !== null && typeof x === 'object') {
      if (typeof x.id === 'string') return x.id;
      return Object.values(x).find((v) => typeof v === 'string' && TR_ID.test(v)) ?? null;
    }
    return null;
  });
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
  const ctx = { p, gate: false, now: at(0) };
  const stepping = (runner) => (args, { env, hold = false } = {}) => {
    if (!hold) minute += 1;
    ctx.now = at(minute);
    return runner(args, { env: { ...env, ENG_NOW: ctx.now } });
  };
  ctx.run = stepping(p.run);
  ctx.runText = stepping(p.runText);
  return ctx;
}

function add(ctx, id, extra = []) {
  return okData(ctx.run(['task', 'add', '--id', id, '--title', `任务 ${id}`, ...extra]), `§4.2 task add --id ${id}`);
}

/** 只发起流转，返回原始结果（由调用方断言成功或失败）。 */
function set(ctx, id, status, extra = []) {
  return ctx.run(['task', 'set', id, '--status', status, ...extra]);
}

/** 发起流转并要求成功。 */
function setOk(ctx, id, status, extra = [], what = `§4.1 task set ${id} --status ${status}`) {
  return okData(set(ctx, id, status, extra), what);
}

/** task show --json 的 data：{task, lock}（§4.2）。读命令不拨时钟。 */
function showData(ctx, id) {
  const data = okData(ctx.run(['task', 'show', id], { hold: true }), `§4.2 task show ${id}`);
  assert.ok(
    data.task !== null && typeof data.task === 'object',
    `§4.2：task show --json 的 data 应为 {task:Task, lock:Lock|null}，实际 ${brief(data)}`,
  );
  return data;
}

const show = (ctx, id) => showData(ctx, id).task;
const statusOf = (ctx, id) => show(ctx, id).status;

/** task list --json 的 tasks（§4.2）。读命令不拨时钟。 */
function listTasks(ctx, extra = []) {
  const what = `§4.2 task list ${extra.join(' ')}`.trim();
  const data = okData(ctx.run(['task', 'list', ...extra], { hold: true }), what);
  assert.ok(Array.isArray(data.tasks), `${what}：--json 的 data 应为 {tasks:[Task]}，实际 ${brief(data)}`);
  return data.tasks;
}

/** 当前所有任务的 {id: status}。 */
const statuses = (ctx) => Object.fromEntries(listTasks(ctx).map((x) => [x.id, x.status]));

/** next --json 的 data：{ready:[Task], resumable:[Task]}（§4.2）。 */
function nextData(ctx, extra = []) {
  const what = `§4.2 next ${extra.join(' ')}`.trim();
  const data = okData(ctx.run(['next', ...extra], { hold: true }), what);
  assert.ok(
    Array.isArray(data.ready) && Array.isArray(data.resumable),
    `${what}：--json 的 data 应为 {ready:[Task], resumable:[Task]}，实际 ${brief(data)}`,
  );
  return data;
}

/** 记一条测试记录，返回原始结果。 */
function record(ctx, task, result, opts) {
  return ctx.run(['test', 'record', '--task', task, '--suite', 'unit', '--result', result], opts);
}

/** 记一条 pass 记录并要求成功（§6：记录自动挂到任务的 evidence[]）。 */
function recordPass(ctx, task, opts) {
  return okData(record(ctx, task, 'pass', opts), `§6 test record --task ${task} --suite unit --result pass`);
}

/** 保存一个检查点（默认 --no-git：§9 “git.available=false，其余照常”），返回 CP-… */
function saveCheckpoint(ctx, note = '测试检查点', { noGit = true } = {}) {
  const res = ctx.run(['checkpoint', 'save', '--note', note, ...(noGit ? ['--no-git'] : [])]);
  const data = okData(res, '§9 checkpoint save');
  const id = data.checkpoint?.id;
  assert.match(String(id), CP_ID, `§9：checkpoint save --json 应为 {checkpoint:{id:"CP-000001",…},…}${describeRun(res)}`);
  return id;
}

function ensureGate(ctx) {
  if (!ctx.gate) {
    add(ctx, GATE);
    ctx.gate = true;
  }
}

/**
 * 新建任务 id，并只经流转表允许的路把它带到 state。
 * gated=true ：任务带一个未满足的依赖 GATE（pending 必须如此；也用于“依赖未满足的 blocked”）。
 * evidence=true：进入 in_progress 之后补一条 pass 记录，供之后走到 passed。
 */
function bring(ctx, id, state, { gated = state === 'pending', evidence = false } = {}) {
  assert.ok(STATES.includes(state), `测试自身错误：未知状态 ${state}`);
  assert.ok(
    !gated || state === 'pending' || state === 'blocked',
    '测试自身错误：带未满足依赖的任务只能准备成 pending 或 blocked',
  );
  const what = `准备阶段：把任务 ${id} 带到 ${state}`;
  if (gated) {
    ensureGate(ctx);
    add(ctx, id, ['--deps', GATE]);
  } else {
    add(ctx, id);
  }
  const withEvidence = evidence || state === 'passed' || state === 'completed';
  for (const step of ROUTES[state]) {
    if (step === '@checkpoint') {
      saveCheckpoint(ctx);
      continue;
    }
    setOk(
      ctx,
      id,
      step,
      step === 'blocked' ? WHY_BLOCKED : [],
      `${what}，途中 task set --status ${step}（§4.1 流转表允许）`,
    );
    if (step === 'in_progress' && withEvidence) recordPass(ctx, id);
  }
  assert.equal(statusOf(ctx, id), state, `${what}：走完允许的流转后 status 应为 ${state}（§4.1）`);
}

/** 把一个 ready 的任务走到 passed：in_progress → 记一条 pass → testing → passed。 */
function passTask(ctx, id) {
  setOk(ctx, id, 'in_progress');
  recordPass(ctx, id);
  setOk(ctx, id, 'testing');
  setOk(ctx, id, 'passed');
}

/** 把一个 passed 的任务走到 completed：先存一个检查点（晚于 passed），再流转。 */
function completeTask(ctx, id) {
  saveCheckpoint(ctx);
  setOk(ctx, id, 'completed');
}

/** 断言命令被拒绝，但不对退出码与错误码做假设（规格没写明的那几处用）。 */
function expectRejected(res, what) {
  assert.notEqual(res.code, 0, `${what}：应被拒绝（退出码非 0）${describeRun(res)}`);
  assert.ok(
    res.json !== null && typeof res.json === 'object' && res.json.ok === false && typeof res.json.error?.code === 'string',
    `${what}：失败时 stdout 应输出 {"ok":false,"error":{"code","message"}}（§1）${describeRun(res)}`,
  );
}

/** 事件日志里已解析的事件（§2.1：每行一个 JSON）。 */
function events(ctx) {
  return eventLines(ctx.p.root).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  });
}

/** 事件里任意层级出现 forced:true（规格只说“事件里记 forced:true”，没说在哪一层）。 */
function hasForcedTrue(value) {
  if (Array.isArray(value)) return value.some(hasForcedTrue);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => (k === 'forced' && v === true) || hasForcedTrue(v));
  }
  return false;
}

// ---------------------------------------------------------------------------
// 自检
// ---------------------------------------------------------------------------

test('自检：照抄的 §4.1 流转表是 10 个状态、31 条允许的流转；抽查的非法流转都在表外', () => {
  assert.equal(STATES.length, 10, '§4.1 是十种状态');
  assert.deepEqual(sorted(Object.keys(ALLOWED)), sorted(STATES), '流转表的每一行对应一种状态');
  assert.deepEqual(sorted(Object.keys(ROUTES)), sorted(STATES), '每种状态都有准备路线');
  assert.equal(EDGES.length, 31, '§4.1 流转表一共 31 条允许的流转');
  for (const [from, to] of EDGES) {
    assert.ok(STATES.includes(to) && from !== to, `流转表抄写有误：${from} → ${to}`);
  }
  for (const [from, to] of ILLEGAL) {
    assert.ok(STATES.includes(from) && STATES.includes(to), `非法流转抽样有误：${from} → ${to}`);
    assert.ok(from !== to && !ALLOWED[from].includes(to), `${from} → ${to} 其实在流转表里，不能当非法流转测`);
  }
  assert.deepEqual(sorted(new Set(ILLEGAL.map(([from]) => from))), sorted(STATES), '非法流转抽样应覆盖每个起点');
  // 准备路线自身也只走流转表允许的路
  for (const [state, route] of Object.entries(ROUTES)) {
    let cur = 'ready';
    for (const step of route) {
      if (step === '@checkpoint') continue;
      assert.ok(ALLOWED[cur].includes(step), `准备路线 ${state} 里的 ${cur} → ${step} 不在流转表里`);
      cur = step;
    }
    if (state !== 'pending') assert.equal(cur, state, `准备路线 ${state} 的终点不对`);
  }
});

// ---------------------------------------------------------------------------
// §4.1 流转表：允许的每一条都能走通
// ---------------------------------------------------------------------------

for (const [from, to] of EDGES) {
  test(`§4.1 流转表：${from} → ${to} 可以走通`, (t) => {
    const ctx = setup(t);
    const id = 'T1';
    const what = `§4.1 流转表：${from} → ${to} 是允许的流转`;

    if (from === 'pending' && to === 'ready') {
      // pending 的任务必有未满足的依赖，手动设成 ready 会被规则 1 立刻改回去；
      // 这条流转要稳定地走通只能让依赖得到满足：这里去掉那个未满足的依赖。
      bring(ctx, id, 'pending');
      okData(ctx.run(['task', 'dep', 'rm', id, GATE]), `${what}（规则 1：去掉未满足的依赖后自动就绪）`);
    } else if (from === 'ready' && to === 'pending') {
      // 同理：ready 的任务依赖都已满足，要稳定地回到 pending 只能让它出现未满足的依赖。
      bring(ctx, id, 'ready');
      ensureGate(ctx);
      okData(ctx.run(['task', 'dep', 'add', id, GATE]), `${what}（规则 1：出现未满足的依赖后退回 pending）`);
    } else {
      bring(ctx, id, from, {
        gated: from === 'pending' || (from === 'blocked' && to === 'pending'),
        evidence: to === 'passed',
      });
      const extra = [];
      if (to === 'blocked') extra.push(...WHY_BLOCKED);
      if (to === 'in_progress' && (from === 'passed' || from === 'completed')) extra.push(...REOPEN);
      if (to === 'completed') saveCheckpoint(ctx, '晚于 passed 的检查点');
      setOk(ctx, id, to, extra, what);
    }

    assert.equal(statusOf(ctx, id), to, `${what}：流转之后 task show 的 status 应为 ${to}`);
  });
}

// ---------------------------------------------------------------------------
// §4.1 规则 4：流转表之外的流转
// ---------------------------------------------------------------------------

for (const [from, to] of ILLEGAL) {
  test(`§4.1 规则 4：${from} → ${to} 不在流转表里，报 invalid_transition、退出码 4`, (t) => {
    const ctx = setup(t);
    const id = 'T1';
    bring(ctx, id, from, { evidence: to === 'passed' });
    const extra = ['--reason', '试一条流转表之外的路'];
    if (to === 'completed') extra.push('--checkpoint', saveCheckpoint(ctx));
    const res = set(ctx, id, to, extra);
    expectError(res, 4, 'invalid_transition', `§4.1 规则 4：${from} → ${to} 不合法（未带 --force）`);
    assert.equal(statusOf(ctx, id), from, `§4.1 规则 4：被拒绝的流转不应改变状态，应仍为 ${from}`);
  });
}

// ---------------------------------------------------------------------------
// §4.1 规则 1：自动就绪
// ---------------------------------------------------------------------------

test('§4.1 规则 1：没有依赖的新任务加入后立即是 ready', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  assert.equal(statusOf(ctx, 'T1'), 'ready', '§4.1 规则 1：没有依赖的新任务加入后应立即是 ready');
});

test('§4.1 规则 1：依赖没全部 passed 的任务是 pending，全部 passed 之后自动变 ready', (t) => {
  const ctx = setup(t);
  add(ctx, 'D1');
  add(ctx, 'D2');
  add(ctx, 'T1', ['--deps', 'D1,D2']);
  assert.equal(statusOf(ctx, 'T1'), 'pending', '§4.1 规则 1：依赖还没完成的新任务应为 pending');

  passTask(ctx, 'D1');
  assert.equal(statusOf(ctx, 'T1'), 'pending', '§4.1 规则 1：两个依赖只 passed 了一个，应仍为 pending');

  setOk(ctx, 'D2', 'in_progress');
  recordPass(ctx, 'D2');
  setOk(ctx, 'D2', 'testing');
  assert.equal(statusOf(ctx, 'T1'), 'pending', '§4.1 规则 1：依赖处于 testing 不算满足，应仍为 pending');

  setOk(ctx, 'D2', 'passed');
  assert.equal(statusOf(ctx, 'T1'), 'ready', '§4.1 规则 1：依赖全部 passed 之后应自动变 ready');
});

test('§4.1 规则 1：只有 passed / completed 的依赖才算满足（依赖处于十种状态逐一验证）', (t) => {
  const ctx = setup(t);
  for (const state of STATES) bring(ctx, `D-${state}`, state);
  for (const state of STATES) add(ctx, `T-${state}`, ['--deps', `D-${state}`]);

  const st = statuses(ctx);
  for (const state of STATES) {
    assert.equal(st[`D-${state}`], state, `准备阶段：依赖 D-${state} 应停在 ${state}（§4.1）`);
    const expected = state === 'passed' || state === 'completed' ? 'ready' : 'pending';
    assert.equal(
      st[`T-${state}`],
      expected,
      `§4.1 规则 1：依赖处于 ${state} 时，下游任务应为 ${expected}（只有 passed / completed 算满足）`,
    );
  }
});

test('§4.1 规则 1：completed 的依赖同样算满足；依赖已满足的新任务一加入就是 ready', (t) => {
  const ctx = setup(t);
  add(ctx, 'D1');
  add(ctx, 'D2');
  add(ctx, 'T1', ['--deps', 'D1,D2']);

  passTask(ctx, 'D1');
  completeTask(ctx, 'D1');
  let st = statuses(ctx);
  assert.equal(st.D1, 'completed', '准备阶段：D1 应已 completed（§4.1 规则 3）');
  assert.equal(st.T1, 'pending', '§4.1 规则 1：D2 还没完成，T1 应仍为 pending');

  passTask(ctx, 'D2');
  assert.equal(statusOf(ctx, 'T1'), 'ready', '§4.1 规则 1：依赖一个 completed、一个 passed，应自动变 ready');

  completeTask(ctx, 'D2');
  assert.equal(statusOf(ctx, 'T1'), 'ready', '§4.1 规则 1：依赖从 passed 变成 completed，下游应保持 ready');

  add(ctx, 'T2', ['--deps', 'D1,D2']);
  add(ctx, 'D3');
  passTask(ctx, 'D3');
  add(ctx, 'T3', ['--deps', 'D3']);
  st = statuses(ctx);
  assert.equal(st.T2, 'ready', '§4.1 规则 1：依赖都已 completed 的新任务，加入（一次写操作）之后应是 ready');
  assert.equal(st.T3, 'ready', '§4.1 规则 1：依赖已 passed 的新任务，加入（一次写操作）之后应是 ready');
});

test('§4.1 规则 1：依赖被重开（passed → in_progress）后，ready 的下游退回 pending；再次 passed 后重新 ready', (t) => {
  const ctx = setup(t);
  add(ctx, 'D1');
  add(ctx, 'T1', ['--deps', 'D1']);
  add(ctx, 'T2', ['--deps', 'D1']);
  passTask(ctx, 'D1');
  let st = statuses(ctx);
  assert.equal(st.T1, 'ready', '准备阶段：D1 passed 后 T1 应 ready（§4.1 规则 1）');
  assert.equal(st.T2, 'ready', '准备阶段：D1 passed 后 T2 应 ready（§4.1 规则 1）');

  setOk(ctx, 'D1', 'in_progress', REOPEN, '§4.1 流转表：passed → in_progress（带 --reason）');
  st = statuses(ctx);
  assert.equal(st.D1, 'in_progress', '§4.1：D1 重开后应为 in_progress');
  assert.equal(st.T1, 'pending', '§4.1 规则 1：依赖被重开后，ready 的下游 T1 应退回 pending');
  assert.equal(st.T2, 'pending', '§4.1 规则 1：依赖被重开后，ready 的下游 T2 应退回 pending');

  recordPass(ctx, 'D1');
  setOk(ctx, 'D1', 'testing');
  setOk(ctx, 'D1', 'passed');
  st = statuses(ctx);
  assert.equal(st.T1, 'ready', '§4.1 规则 1：依赖再次 passed 后 T1 应重新 ready');
  assert.equal(st.T2, 'ready', '§4.1 规则 1：依赖再次 passed 后 T2 应重新 ready');
});

test('§4.1 规则 1：completed 的依赖被重开后，ready 的下游退回 pending', (t) => {
  const ctx = setup(t);
  add(ctx, 'D1');
  add(ctx, 'T1', ['--deps', 'D1']);
  passTask(ctx, 'D1');
  completeTask(ctx, 'D1');
  let st = statuses(ctx);
  assert.equal(st.D1, 'completed', '准备阶段：D1 应已 completed（§4.1 规则 3）');
  assert.equal(st.T1, 'ready', '准备阶段：D1 completed 后 T1 应 ready（§4.1 规则 1）');

  setOk(ctx, 'D1', 'in_progress', REOPEN, '§4.1 流转表：completed → in_progress（带 --reason）');
  st = statuses(ctx);
  assert.equal(st.D1, 'in_progress', '§4.1：D1 重开后应为 in_progress');
  assert.equal(st.T1, 'pending', '§4.1 规则 1：completed 的依赖被重开后，ready 的下游应退回 pending');
});

test('§4.1 规则 1：链式依赖一次只解开一层', (t) => {
  const ctx = setup(t);
  add(ctx, 'A1');
  add(ctx, 'B1', ['--deps', 'A1']);
  add(ctx, 'C1', ['--deps', 'B1']);
  let st = statuses(ctx);
  assert.deepEqual(
    [st.A1, st.B1, st.C1],
    ['ready', 'pending', 'pending'],
    '§4.1 规则 1：链 A1 ← B1 ← C1 初始应是 ready / pending / pending',
  );

  passTask(ctx, 'A1');
  st = statuses(ctx);
  assert.equal(st.B1, 'ready', '§4.1 规则 1：A1 passed 后 B1 应 ready');
  assert.equal(st.C1, 'pending', '§4.1 规则 1：B1 还没完成，C1 应仍为 pending');

  passTask(ctx, 'B1');
  assert.equal(statusOf(ctx, 'C1'), 'ready', '§4.1 规则 1：B1 passed 后 C1 应 ready');
});

test('§4.1 规则 1：依赖未满足的任务手动设成 ready 之后仍是 pending', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'pending');
  // 规格没写这条命令是被接受（随后被规则 1 改回）还是被拒绝，所以不看退出码；
  // 无论哪种，写操作之后都不允许出现“依赖未满足的 ready 任务”。
  set(ctx, 'T1', 'ready');
  assert.equal(
    statusOf(ctx, 'T1'),
    'pending',
    '§4.1 规则 1：有依赖不满足的 ready 任务应退回 pending——手动 task set --status ready 也不能绕过',
  );
});

test('§4.1 规则 1：没有依赖的 ready 任务手动设成 pending 之后仍是 ready', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  // 同上：不看退出码，只看写操作之后的结果。
  set(ctx, 'T1', 'pending');
  assert.equal(
    statusOf(ctx, 'T1'),
    'ready',
    '§4.1 规则 1：每次写操作之后，依赖全部满足（这里是没有依赖）的 pending 任务应自动变 ready',
  );
});

// ---------------------------------------------------------------------------
// §4.1 规则 2：passed 要有证据
// ---------------------------------------------------------------------------

test('§4.1 规则 2：没有任何测试记录时 testing → passed 报 evidence_required、退出码 4', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'testing');
  expectError(set(ctx, 'T1', 'passed'), 4, 'evidence_required', '§4.1 规则 2：没有任何测试记录就设为 passed');
  assert.equal(statusOf(ctx, 'T1'), 'testing', '§4.1 规则 2：被拒绝后状态应仍为 testing');
});

test('§4.1 规则 2：只有 result=fail 的记录不算证据', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'in_progress');
  const rec = record(ctx, 'T1', 'fail');
  assert.equal(
    evidenceIds(show(ctx, 'T1')).length,
    1,
    `§6：test record 的记录应自动挂到任务的 evidence[]${describeRun(rec)}`,
  );
  setOk(ctx, 'T1', 'testing');
  expectError(set(ctx, 'T1', 'passed'), 4, 'evidence_required', '§4.1 规则 2：只有 fail 记录就设为 passed');
  assert.equal(statusOf(ctx, 'T1'), 'testing', '§4.1 规则 2：被拒绝后状态应仍为 testing');
});

test('§4.1 规则 2：别的任务的 pass 记录不算本任务的证据', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'in_progress');
  bring(ctx, 'T2', 'in_progress');
  recordPass(ctx, 'T2');
  setOk(ctx, 'T1', 'testing');
  setOk(ctx, 'T2', 'testing');
  expectError(
    set(ctx, 'T1', 'passed'),
    4,
    'evidence_required',
    '§4.1 规则 2：pass 记录关联的是 T2，T1 设为 passed',
  );
  assert.equal(statusOf(ctx, 'T1'), 'testing', '§4.1 规则 2：被拒绝后 T1 应仍为 testing');
  setOk(ctx, 'T2', 'passed', [], '§4.1 规则 2：T2 有自己的 pass 记录，testing → passed 应成功');
  assert.equal(statusOf(ctx, 'T2'), 'passed', '§4.1 规则 2：T2 应为 passed');
});

test('§4.1 规则 2：进入 in_progress 之前记的 pass 不算；之后补记一条就能 passed', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  recordPass(ctx, 'T1'); // 任务还在 ready，记录时间早于之后的 in_progress_since
  setOk(ctx, 'T1', 'in_progress');
  setOk(ctx, 'T1', 'testing');
  expectError(
    set(ctx, 'T1', 'passed'),
    4,
    'evidence_required',
    '§4.1 规则 2：唯一的 pass 记录早于进入 in_progress 的时间',
  );
  assert.equal(statusOf(ctx, 'T1'), 'testing', '§4.1 规则 2：被拒绝后状态应仍为 testing');

  recordPass(ctx, 'T1');
  setOk(ctx, 'T1', 'passed', [], '§4.1 规则 2：补记一条不早于 in_progress_since 的 pass 之后应能 passed');
  assert.equal(statusOf(ctx, 'T1'), 'passed', '§4.1 规则 2：应为 passed');
});

test('§4.1 规则 2：按“最近一次”进入 in_progress 算——testing 退回 in_progress 后旧证据作废', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'testing', { evidence: true });
  setOk(ctx, 'T1', 'in_progress', [], '§4.1 流转表：testing → in_progress');
  const since = ctx.now;
  assert.equal(
    show(ctx, 'T1').in_progress_since,
    since,
    '§4.1 规则 2：in_progress_since 应是最近一次进入 in_progress 的时间',
  );
  setOk(ctx, 'T1', 'testing');
  expectError(
    set(ctx, 'T1', 'passed'),
    4,
    'evidence_required',
    '§4.1 规则 2：pass 记录早于最近一次进入 in_progress 的时间',
  );
  assert.equal(statusOf(ctx, 'T1'), 'testing', '§4.1 规则 2：被拒绝后状态应仍为 testing');

  recordPass(ctx, 'T1');
  setOk(ctx, 'T1', 'passed', [], '§4.1 规则 2：重新记录 pass 之后应能 passed');
});

test('§4.1 规则 2：passed 的任务被重开后，重开之前的证据不能再用', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'passed');
  setOk(ctx, 'T1', 'in_progress', REOPEN, '§4.1 流转表：passed → in_progress（带 --reason）');
  setOk(ctx, 'T1', 'testing');
  expectError(
    set(ctx, 'T1', 'passed'),
    4,
    'evidence_required',
    '§4.1 规则 2：重开之后没有新的 pass 记录',
  );
  assert.equal(statusOf(ctx, 'T1'), 'testing', '§4.1 规则 2：被拒绝后状态应仍为 testing');

  recordPass(ctx, 'T1');
  setOk(ctx, 'T1', 'passed', [], '§4.1 规则 2：重开后补记 pass，应能再次 passed');
  assert.equal(statusOf(ctx, 'T1'), 'passed', '§4.1 规则 2：应为 passed');
});

test('§4.1 规则 2：记录时间与 in_progress_since 相同也算“不早于”', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  setOk(ctx, 'T1', 'in_progress');
  const since = ctx.now;
  assert.equal(
    show(ctx, 'T1').in_progress_since,
    since,
    '§4.1 规则 2 / §5：进入 in_progress 时应写 in_progress_since（等于当时的 ENG_NOW）',
  );
  recordPass(ctx, 'T1', { hold: true }); // 同一时刻
  setOk(ctx, 'T1', 'testing');
  setOk(ctx, 'T1', 'passed', [], '§4.1 规则 2：记录时间“不早于” in_progress_since（相等也满足）');
  assert.equal(statusOf(ctx, 'T1'), 'passed', '§4.1 规则 2：应为 passed');
});

test('§4.1 规则 2 / §4.2：task set --status passed --evidence TR-… 指向本任务的有效 pass 记录时成功', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'testing', { evidence: true });
  const ids = evidenceIds(show(ctx, 'T1'));
  assert.equal(ids.length, 1, `§6：test record 的记录应自动挂到任务的 evidence[]，实际 ${brief(ids)}`);
  assert.match(String(ids[0]), TR_ID, '§6：测试记录的 id 形如 TR-000001');

  setOk(ctx, 'T1', 'passed', ['--evidence', ids[0]], '§4.2 task set --status passed --evidence <本任务的 pass 记录>');
  const task = show(ctx, 'T1');
  assert.equal(task.status, 'passed', '§4.1 规则 2：应为 passed');
  assert.ok(evidenceIds(task).includes(ids[0]), `§4：passed 之后任务的 evidence[] 里应仍有 ${ids[0]}`);
});

test('§4.1 规则 2：用 --evidence 显式指定一条过期的 pass 记录也不行', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'passed');
  const [old] = evidenceIds(show(ctx, 'T1'));
  assert.match(String(old), TR_ID, '§6：test record 的记录应自动挂到任务的 evidence[]，id 形如 TR-000001');

  setOk(ctx, 'T1', 'in_progress', REOPEN, '§4.1 流转表：passed → in_progress（带 --reason）');
  setOk(ctx, 'T1', 'testing');
  expectError(
    set(ctx, 'T1', 'passed', ['--evidence', old]),
    4,
    'evidence_required',
    `§4.1 规则 2：--evidence ${old} 的记录时间早于最近一次进入 in_progress`,
  );
  assert.equal(statusOf(ctx, 'T1'), 'testing', '§4.1 规则 2：被拒绝后状态应仍为 testing');
});

// ---------------------------------------------------------------------------
// §4.1 规则 3：completed 要有检查点
// ---------------------------------------------------------------------------

test('§4.1 规则 3：一个检查点都没有时 passed → completed 报 checkpoint_required、退出码 4', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'passed');
  expectError(set(ctx, 'T1', 'completed'), 4, 'checkpoint_required', '§4.1 规则 3：没有任何检查点就设为 completed');
  assert.equal(statusOf(ctx, 'T1'), 'passed', '§4.1 规则 3：被拒绝后状态应仍为 passed');
});

test('§4.1 规则 3：不指定 --checkpoint 时只认晚于 passed 的检查点，并关联其中最新的一个', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'testing', { evidence: true });
  const early = saveCheckpoint(ctx, '早于 passed');
  setOk(ctx, 'T1', 'passed');
  expectError(
    set(ctx, 'T1', 'completed'),
    4,
    'checkpoint_required',
    `§4.1 规则 3：唯一的检查点 ${early} 保存时间早于任务变为 passed`,
  );
  assert.equal(statusOf(ctx, 'T1'), 'passed', '§4.1 规则 3：被拒绝后状态应仍为 passed');

  const late1 = saveCheckpoint(ctx, 'passed 之后第一个');
  const late2 = saveCheckpoint(ctx, 'passed 之后第二个');
  assert.equal(new Set([early, late1, late2]).size, 3, '§9：三次 checkpoint save 应得到三个不同的 CP 编号');

  setOk(ctx, 'T1', 'completed', [], '§4.1 规则 3：有晚于 passed 的检查点时，不带 --checkpoint 也应成功');
  const task = show(ctx, 'T1');
  assert.equal(task.status, 'completed', '§4.1 规则 3：应为 completed');
  assert.equal(
    idOf(task.checkpoint),
    late2,
    `§4.1 规则 3：应自动关联晚于 passed 的最新检查点 ${late2}（task.checkpoint），实际 ${brief(task.checkpoint)}`,
  );
});

test('§4.1 规则 3：--checkpoint 指向不存在的检查点被拒；指向存在的检查点成功', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'passed');

  expectRejected(
    set(ctx, 'T1', 'completed', ['--checkpoint', 'CP-000099']),
    '§4.1 规则 3：--checkpoint 必须指定一个存在的检查点（此时一个检查点都没有）',
  );
  assert.equal(statusOf(ctx, 'T1'), 'passed', '§4.1 规则 3：被拒绝后状态应仍为 passed');

  // 即使存在可以自动关联的检查点，显式指定了不存在的那个也不行。
  const real = saveCheckpoint(ctx, '晚于 passed');
  expectRejected(
    set(ctx, 'T1', 'completed', ['--checkpoint', 'CP-000099']),
    `§4.1 规则 3：--checkpoint 必须指定一个存在的检查点（存在的是 ${real}，指定的是 CP-000099）`,
  );
  let task = show(ctx, 'T1');
  assert.equal(task.status, 'passed', '§4.1 规则 3：被拒绝后状态应仍为 passed');
  assert.notEqual(idOf(task.checkpoint), 'CP-000099', '§4.1 规则 3：不存在的检查点不应被关联到任务上');

  setOk(ctx, 'T1', 'completed', ['--checkpoint', real], '§4.1 规则 3：--checkpoint 指向存在的检查点');
  task = show(ctx, 'T1');
  assert.equal(task.status, 'completed', '§4.1 规则 3：应为 completed');
  assert.equal(idOf(task.checkpoint), real, `§4.1 规则 3：task.checkpoint 应为显式指定的 ${real}`);
});

test('§4.1 规则 3：显式 --checkpoint 只要求检查点存在，并且关联的就是指定的那个而不是最新的', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'testing', { evidence: true });
  const early = saveCheckpoint(ctx, '早于 passed');
  setOk(ctx, 'T1', 'passed');
  const late = saveCheckpoint(ctx, '晚于 passed');
  assert.notEqual(early, late, '§9：两次 checkpoint save 应得到不同的 CP 编号');

  setOk(
    ctx,
    'T1',
    'completed',
    ['--checkpoint', early],
    `§4.1 规则 3：“用 --checkpoint 指定一个存在的检查点”——${early} 存在（“晚于 passed”只是不指定时自动关联的条件）`,
  );
  const task = show(ctx, 'T1');
  assert.equal(task.status, 'completed', '§4.1 规则 3：应为 completed');
  assert.equal(
    idOf(task.checkpoint),
    early,
    `§4.1 规则 3：task.checkpoint 应为显式指定的 ${early}，而不是最新的 ${late}`,
  );
});

// ---------------------------------------------------------------------------
// §4.1 规则 4：--force 与 --reason
// ---------------------------------------------------------------------------

test('§4.1 规则 4：--force --reason 可以强行走流转表之外的路，事件里记 forced:true', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  expectError(set(ctx, 'T1', 'testing'), 4, 'invalid_transition', '§4.1 规则 4：ready → testing 不带 --force');

  let before = events(ctx).length;
  setOk(
    ctx,
    'T1',
    'testing',
    ['--force', '--reason', '线上紧急修复，跳过开发态'],
    '§4.1 规则 4：ready → testing 带 --force --reason 应成功',
  );
  assert.equal(statusOf(ctx, 'T1'), 'testing', '§4.1 规则 4：强行流转之后 status 应为 testing');
  let fresh = events(ctx).slice(before);
  assert.ok(fresh.length >= 1, '§2.1 / §4.1 规则 4：强行流转应追加事件');
  assert.ok(fresh.some(hasForcedTrue), `§4.1 规则 4：强行流转的事件里应记 forced:true，新追加的事件：${brief(fresh)}`);

  bring(ctx, 'T2', 'blocked');
  before = events(ctx).length;
  setOk(
    ctx,
    'T2',
    'failed',
    ['--force', '--reason', '外部条件确定不会满足'],
    '§4.1 规则 4：blocked → failed 带 --force --reason 应成功',
  );
  assert.equal(statusOf(ctx, 'T2'), 'failed', '§4.1 规则 4：强行流转之后 status 应为 failed');
  fresh = events(ctx).slice(before);
  assert.ok(fresh.some(hasForcedTrue), `§4.1 规则 4：强行流转的事件里应记 forced:true，新追加的事件：${brief(fresh)}`);
});

test('§4.1 规则 4：--force 不带 --reason 不能强行流转', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  const before = events(ctx).length;
  expectRejected(
    set(ctx, 'T1', 'testing', ['--force']),
    '§4.1 规则 4：强行流转要 --force --reason <文字>，只带 --force 走 ready → testing',
  );
  assert.equal(statusOf(ctx, 'T1'), 'ready', '§4.1 规则 4：被拒绝后状态应仍为 ready');
  const fresh = events(ctx).slice(before);
  assert.ok(!fresh.some(hasForcedTrue), `§4.1 规则 4：被拒绝的命令不应留下 forced:true 的事件：${brief(fresh)}`);
});

test('§4.1 流转表：passed → in_progress 需 --reason，不带被拒、带了成功', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'passed');
  expectRejected(set(ctx, 'T1', 'in_progress'), '§4.1 流转表：passed → in_progress（需 --reason），不带 --reason');
  assert.equal(statusOf(ctx, 'T1'), 'passed', '§4.1 流转表：被拒绝后状态应仍为 passed');

  setOk(ctx, 'T1', 'in_progress', REOPEN, '§4.1 流转表：passed → in_progress 带 --reason 应成功');
  assert.equal(statusOf(ctx, 'T1'), 'in_progress', '§4.1 流转表：重开之后应为 in_progress');
});

test('§4.1 流转表：completed → in_progress 需 --reason，不带被拒、带了成功', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'completed');
  expectRejected(set(ctx, 'T1', 'in_progress'), '§4.1 流转表：completed → in_progress（需 --reason），不带 --reason');
  assert.equal(statusOf(ctx, 'T1'), 'completed', '§4.1 流转表：被拒绝后状态应仍为 completed');

  setOk(ctx, 'T1', 'in_progress', REOPEN, '§4.1 流转表：completed → in_progress 带 --reason 应成功');
  assert.equal(statusOf(ctx, 'T1'), 'in_progress', '§4.1 流转表：重开之后应为 in_progress');
});

test('§1 / §4：不带 --json 时退出码不变（成功 0、exists / invalid_transition / evidence_required 为 4、dep_unknown 为 1）', (t) => {
  const ctx = setup(t);
  const expectCode = (args, code, what) => {
    const res = ctx.runText(args);
    assert.equal(res.code, code, `${what}：不带 --json 时也应退出码 ${code}${describeRun(res)}`);
  };

  expectCode(['task', 'add', '--id', 'T1', '--title', '文本模式'], 0, '§1 / §4.2 task add 成功');
  expectCode(['task', 'add', '--id', 'T1', '--title', '重复的 ID'], 4, '§4.2 task add：ID 已存在（exists）');
  expectCode(['task', 'set', 'T1', '--status', 'testing'], 4, '§4.1 规则 4：ready → testing 不合法（invalid_transition）');
  expectCode(['task', 'dep', 'add', 'T1', 'NOPE'], 1, '§4.2 task dep add：依赖不存在（dep_unknown）');
  expectCode(['task', 'set', 'T1', '--status', 'in_progress'], 0, '§4.1 流转表：ready → in_progress');
  expectCode(['task', 'set', 'T1', '--status', 'testing'], 0, '§4.1 流转表：in_progress → testing');
  expectCode(['task', 'set', 'T1', '--status', 'passed'], 4, '§4.1 规则 2：没有证据就设为 passed（evidence_required）');
  expectCode(['task', 'set', 'T1', '--status', 'failed'], 0, '§4.1 流转表：testing → failed');

  assert.equal(statusOf(ctx, 'T1'), 'failed', '§4.1：文本模式下的流转结果应与 --json 模式一致，最终为 failed');
});

// ---------------------------------------------------------------------------
// §4：attempts 与 in_progress_since
// ---------------------------------------------------------------------------

test('§4：attempts 是进入 in_progress 的次数，in_progress_since 是最近一次进入的时间', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  assert.equal(show(ctx, 'T1').attempts, 0, '§4：还没进入过 in_progress 的任务 attempts 应为 0');

  const enter = (n, extra, how) => {
    setOk(ctx, 'T1', 'in_progress', extra, `§4.1 流转表：${how}`);
    const task = show(ctx, 'T1');
    assert.equal(task.status, 'in_progress', `§4.1：${how} 之后应为 in_progress`);
    assert.equal(task.attempts, n, `§4：attempts 是进入 in_progress 的次数，${how} 之后应为 ${n}`);
    assert.equal(
      task.in_progress_since,
      ctx.now,
      `§4.1 规则 2：in_progress_since 应是最近一次进入 in_progress 的时间（${how}，ENG_NOW=${ctx.now}）`,
    );
  };

  enter(1, [], 'ready → in_progress');
  setOk(ctx, 'T1', 'interrupted');
  enter(2, [], 'interrupted → in_progress');
  setOk(ctx, 'T1', 'testing');
  enter(3, [], 'testing → in_progress');
  setOk(ctx, 'T1', 'failed');
  enter(4, [], 'failed → in_progress');
  recordPass(ctx, 'T1');
  setOk(ctx, 'T1', 'testing');
  setOk(ctx, 'T1', 'passed');
  enter(5, REOPEN, 'passed → in_progress（带 --reason）');
});

test('§4 完整生命周期（Git 仓库里）：ready → in_progress → under_review → testing → passed → completed → 重开', (t) => {
  const ctx = setup(t, { git: true });
  add(ctx, 'T1', ['--kind', 'feature', '--priority', 'P1']);
  setOk(ctx, 'T1', 'in_progress');
  setOk(ctx, 'T1', 'under_review');
  recordPass(ctx, 'T1');
  setOk(ctx, 'T1', 'testing');
  setOk(ctx, 'T1', 'passed');
  const cp = saveCheckpoint(ctx, '生命周期', { noGit: false });
  setOk(ctx, 'T1', 'completed', [], '§4.1 规则 3：passed 之后存了检查点，passed → completed 应成功');

  let task = show(ctx, 'T1');
  assert.equal(task.status, 'completed', '§4.1：应为 completed');
  assert.equal(idOf(task.checkpoint), cp, `§4.1 规则 3：task.checkpoint 应为 ${cp}`);
  assert.equal(task.attempts, 1, '§4：只进入过一次 in_progress，attempts 应为 1');
  assert.equal(evidenceIds(task).length, 1, '§6：记过一条测试记录，evidence[] 应有一条');

  setOk(ctx, 'T1', 'in_progress', REOPEN, '§4.1 流转表：completed → in_progress（带 --reason）');
  task = show(ctx, 'T1');
  assert.equal(task.status, 'in_progress', '§4.1：重开之后应为 in_progress');
  assert.equal(task.attempts, 2, '§4：重开又进入了一次 in_progress，attempts 应为 2');
});

// ---------------------------------------------------------------------------
// §4.2 task add / task show
// ---------------------------------------------------------------------------

test('§4.2 task add：各选项落到 Task 字段上；task show --json 是 {task, lock}', (t) => {
  const ctx = setup(t);
  add(ctx, 'D1');
  add(ctx, 'D2');
  add(ctx, 'EPIC');
  const id = 'T-full.1_a';
  okData(
    ctx.run([
      'task', 'add',
      '--id', id,
      '--title', '报价单导出 PDF',
      '--kind', 'feature',
      '--priority', 'P1',
      '--deps', 'D1,D2',
      '--module', 'M03',
      '--line', '2',
      '--fps', 'A1-01,A1-02',
      '--accept', '导出的 PDF 与页面一致',
      '--parent', 'EPIC',
    ]),
    '§4.2 task add（带全部选项）',
  );
  const addedAt = ctx.now;

  const data = showData(ctx, id);
  assert.ok('lock' in data, `§4.2：task show --json 的 data 应为 {task:Task, lock:Lock|null}，实际 ${brief(data)}`);
  assert.equal(data.lock, null, '§4.2：没被认领的任务，task show 的 lock 应为 null');

  const task = data.task;
  assert.equal(task.id, id, '§4：Task.id');
  assert.equal(task.title, '报价单导出 PDF', '§4：Task.title 应是 --title');
  assert.equal(task.kind, 'feature', '§4：Task.kind 应是 --kind');
  assert.equal(task.priority, 'P1', '§4：Task.priority 应是 --priority');
  assert.deepEqual(sorted(task.deps), ['D1', 'D2'], '§4：Task.deps 应是 --deps 逗号分开的各项');
  assert.equal(task.module, 'M03', '§4：Task.module 应是 --module');
  assert.equal(String(task.line), '2', '§4：Task.line 应是 --line');
  assert.deepEqual(sorted(task.fps), ['A1-01', 'A1-02'], '§4：Task.fps 应是 --fps 逗号分开的各项');
  assert.equal(task.accept, '导出的 PDF 与页面一致', '§4：Task.accept 应是 --accept');
  assert.equal(task.parent, 'EPIC', '§4：Task.parent 应是 --parent');
  assert.equal(task.status, 'pending', '§4.1 规则 1：依赖 D1、D2 还没完成，应为 pending');
  assert.equal(task.attempts, 0, '§4：新任务 attempts 应为 0');
  assert.deepEqual(task.notes, [], '§4：新任务 notes 应为空数组');
  assert.deepEqual(task.evidence, [], '§4：新任务 evidence 应为空数组');
  assert.equal(task.created_at, addedAt, `§1 / §4：created_at 应是加入时的 ENG_NOW（${addedAt}）`);
  assert.match(String(task.updated_at), ISO_UTC, '§1：时间一律 ISO 8601 UTC（形如 2026-11-25T10:00:00.000Z）');
});

test('§4 task add：priority 默认 P2；deps / fps / notes / evidence 默认为空；attempts 为 0', (t) => {
  const ctx = setup(t);
  okData(ctx.run(['task', 'add', '--id', 'T1', '--title', '只给必填项']), '§4.2 task add（只带 --id --title）');
  const task = show(ctx, 'T1');
  assert.equal(task.id, 'T1', '§4：Task.id');
  assert.equal(task.title, '只给必填项', '§4：Task.title');
  assert.equal(task.priority, 'P2', '§4：priority 默认 P2');
  assert.equal(task.status, 'ready', '§4.1 规则 1：没有依赖的新任务应为 ready');
  assert.deepEqual(task.deps, [], '§4：没给 --deps 时 deps 应为空数组');
  assert.deepEqual(task.fps, [], '§4：没给 --fps 时 fps 应为空数组');
  assert.deepEqual(task.notes, [], '§4：新任务 notes 应为空数组');
  assert.deepEqual(task.evidence, [], '§4：新任务 evidence 应为空数组');
  assert.equal(task.attempts, 0, '§4：新任务 attempts 应为 0');
  assert.equal(task.created_at, ctx.now, `§1 / §4：created_at 应是加入时的 ENG_NOW（${ctx.now}）`);
});

test('§4 task add：八种 kind、四种 priority 都能用', (t) => {
  const ctx = setup(t);
  const kinds = ['infra', 'freeze', 'module', 'chain', 'feature', 'fix', 'review', 'ops'];
  const priorities = ['P0', 'P1', 'P2', 'P3'];
  kinds.forEach((kind, i) => {
    add(ctx, `K-${kind}`, ['--kind', kind, '--priority', priorities[i % priorities.length]]);
  });
  const byId = Object.fromEntries(listTasks(ctx).map((x) => [x.id, x]));
  kinds.forEach((kind, i) => {
    const task = byId[`K-${kind}`];
    assert.ok(task, `§4.2：task list 里应有 K-${kind}`);
    assert.equal(task.kind, kind, `§4：kind=${kind} 应被接受并原样保存`);
    assert.equal(task.priority, priorities[i % priorities.length], `§4：priority=${priorities[i % priorities.length]} 应被接受并原样保存`);
  });
});

test('§4.2 task add：ID 已存在时报 exists、退出码 4，原任务不变', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1', ['--kind', 'feature']);
  const res = ctx.run(['task', 'add', '--id', 'T1', '--title', '同一个 ID 的另一个任务', '--kind', 'fix', '--priority', 'P0']);
  expectError(res, 4, 'exists', '§4.2 task add：ID 已存在');

  const tasks = listTasks(ctx);
  assert.equal(tasks.filter((x) => x.id === 'T1').length, 1, '§4.2：重复的 task add 不应多出一个任务');
  assert.equal(tasks.length, 1, '§4.2：任务总数应仍为 1');
  const task = show(ctx, 'T1');
  assert.equal(task.title, '任务 T1', '§4.2：重复的 task add 不应改动原任务的 title');
  assert.equal(task.kind, 'feature', '§4.2：重复的 task add 不应改动原任务的 kind');
  assert.equal(task.priority, 'P2', '§4.2：重复的 task add 不应改动原任务的 priority');
});

// ---------------------------------------------------------------------------
// §1：ID 的字符集
// ---------------------------------------------------------------------------

test('§1 ID 字符集：[A-Za-z0-9._-] 里的字符都能用在任务 ID 上', (t) => {
  const ctx = setup(t);
  const id = 'Ab-1.2_cZ9';
  add(ctx, id);
  assert.equal(show(ctx, id).id, id, '§1：字符集 [A-Za-z0-9._-] 之内的 ID 应被接受并原样保存');
  assert.deepEqual(listTasks(ctx).map((x) => x.id), [id], '§4.2：task list 应列出这个任务');
});

test('§1 ID 字符集：带字符集之外字符的任务 ID 被 task add 拒绝，不产生任务', (t) => {
  const ctx = setup(t);
  add(ctx, 'OK-1');
  const bad = ['bad id', 'a/b', '任务1', 'a,b', 'a:b', 'a#b', 'a@b', 'a+b'];
  for (const id of bad) {
    const res = ctx.run(['task', 'add', '--id', id, '--title', '非法 ID']);
    expectRejected(res, `§1：所有 ID 的字符集是 [A-Za-z0-9._-]，task add --id ${JSON.stringify(id)}`);
  }
  assert.deepEqual(
    listTasks(ctx).map((x) => x.id),
    ['OK-1'],
    '§1：被拒绝的非法 ID 不应产生任务，task list 里应只有 OK-1',
  );
});

// ---------------------------------------------------------------------------
// §4.2 task dep add / rm
// ---------------------------------------------------------------------------

test('§4.2 task dep add / rm：改动 deps，并按规则 1 重新计算就绪', (t) => {
  const ctx = setup(t);
  add(ctx, 'G1');
  add(ctx, 'T1');

  okData(ctx.run(['task', 'dep', 'add', 'T1', 'G1']), '§4.2 task dep add T1 G1');
  let task = show(ctx, 'T1');
  assert.deepEqual(task.deps, ['G1'], '§4.2：task dep add 之后 deps 应为 [G1]');
  assert.equal(task.status, 'pending', '§4.1 规则 1：加上未满足的依赖后，ready 的任务应退回 pending');

  okData(ctx.run(['task', 'dep', 'rm', 'T1', 'G1']), '§4.2 task dep rm T1 G1');
  task = show(ctx, 'T1');
  assert.deepEqual(task.deps, [], '§4.2：task dep rm 之后 deps 应为空');
  assert.equal(task.status, 'ready', '§4.1 规则 1：去掉未满足的依赖后应自动变 ready');
});

test('§4.2 task dep add：依赖不存在时报 dep_unknown、退出码 1', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  const res = ctx.run(['task', 'dep', 'add', 'T1', 'NOPE']);
  expectError(res, 1, 'dep_unknown', '§4.2 task dep add：依赖不存在');
  const task = show(ctx, 'T1');
  assert.deepEqual(task.deps, [], '§4.2：被拒绝的 task dep add 不应改动 deps');
  assert.equal(task.status, 'ready', '§4.2：被拒绝的 task dep add 不应改动状态');
});

test('§4.2 task dep add：成环时报 dep_cycle、退出码 4（两个任务互相依赖、三个任务绕一圈）；不成环的菱形依赖照常可加', (t) => {
  const ctx = setup(t);
  add(ctx, 'A1');
  add(ctx, 'B1', ['--deps', 'A1']);
  add(ctx, 'C1', ['--deps', 'B1']);

  expectError(
    ctx.run(['task', 'dep', 'add', 'A1', 'B1']),
    4,
    'dep_cycle',
    '§4.2 task dep add：B1 已依赖 A1，再让 A1 依赖 B1 会成环',
  );
  expectError(
    ctx.run(['task', 'dep', 'add', 'A1', 'C1']),
    4,
    'dep_cycle',
    '§4.2 task dep add：C1 → B1 → A1，再让 A1 依赖 C1 会成环',
  );
  const a = show(ctx, 'A1');
  assert.deepEqual(a.deps, [], '§4.2：被拒绝的 task dep add 不应改动 deps');
  assert.equal(a.status, 'ready', '§4.2：被拒绝的 task dep add 不应改动状态');

  // 菱形（C1 → B1 → A1 与 C1 → D1 → A1）不是环。
  add(ctx, 'D1', ['--deps', 'A1']);
  okData(ctx.run(['task', 'dep', 'add', 'C1', 'D1']), '§4.2 task dep add：菱形依赖不成环，应成功');
  assert.deepEqual(sorted(show(ctx, 'C1').deps), ['B1', 'D1'], '§4.2：C1 的 deps 应为 B1、D1');
});

test('§4.2 task dep add：任务依赖自己也是成环，报 dep_cycle、退出码 4', (t) => {
  const ctx = setup(t);
  add(ctx, 'A1');
  expectError(ctx.run(['task', 'dep', 'add', 'A1', 'A1']), 4, 'dep_cycle', '§4.2 task dep add：A1 依赖 A1 自己（长度为 1 的环）');
  const task = show(ctx, 'A1');
  assert.deepEqual(task.deps, [], '§4.2：被拒绝的 task dep add 不应改动 deps');
  assert.equal(task.status, 'ready', '§4.2：被拒绝的 task dep add 不应改动状态');
});

// ---------------------------------------------------------------------------
// §4 / §4.2 task note
// ---------------------------------------------------------------------------

test('§4 task note：notes 的每条是 {ts,actor,text}，只保留最近 20 条', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  const text = (i) => `备注-${pad2(i)}`;
  const note = (i, actor) =>
    okData(
      ctx.run(['task', 'note', 'T1', '--text', text(i)], { env: { ENG_ACTOR: actor } }),
      `§4.2 task note T1 --text ${text(i)}`,
    );

  for (let i = 1; i <= 20; i += 1) note(i, 'tester');
  let notes = show(ctx, 'T1').notes;
  assert.ok(Array.isArray(notes), '§4：Task.notes 应为数组');
  assert.deepEqual(
    sorted(notes.map((n) => n.text)),
    Array.from({ length: 20 }, (_, k) => text(k + 1)),
    '§4：恰好 20 条备注时应全部保留',
  );

  for (let i = 21; i <= 24; i += 1) note(i, 'tester');
  note(25, 'reviewer');
  const lastAt = ctx.now;

  notes = show(ctx, 'T1').notes;
  assert.equal(notes.length, 20, `§4：notes 只保留最近 20 条，写了 25 条后实际有 ${notes.length} 条`);
  assert.deepEqual(
    sorted(notes.map((n) => n.text)),
    Array.from({ length: 20 }, (_, k) => text(k + 6)),
    '§4：notes 保留的应是最近的 20 条（第 6–25 条），最早的 5 条被丢弃',
  );
  for (const n of notes) {
    assert.ok(
      typeof n.ts === 'string' && ISO_UTC.test(n.ts) && typeof n.actor === 'string' && typeof n.text === 'string',
      `§4：notes 的每一条应为 {ts,actor,text}，实际 ${brief(n)}`,
    );
  }
  const last = notes.find((n) => n.text === text(25));
  assert.equal(last.actor, 'reviewer', '§1 / §4：note 的 actor 应是写入者（ENG_ACTOR）');
  assert.equal(last.ts, lastAt, `§1 / §4：note 的 ts 应是写入时的 ENG_NOW（${lastAt}）`);
  const first = notes.find((n) => n.text === text(6));
  assert.equal(first.actor, 'tester', '§1 / §4：note 的 actor 应是写入者（ENG_ACTOR）');
});

// ---------------------------------------------------------------------------
// §4.2 next
// ---------------------------------------------------------------------------

test('§4.2 next：就绪任务先按 priority、再按 id 排序', (t) => {
  const ctx = setup(t);
  // 故意打乱加入顺序，排除“碰巧按加入顺序输出”。
  add(ctx, 'C1'); // 默认 P2
  add(ctx, 'A2', ['--priority', 'P1']);
  add(ctx, 'D1', ['--priority', 'P3']);
  add(ctx, 'B2', ['--priority', 'P2']);
  add(ctx, 'A1', ['--priority', 'P1']);
  add(ctx, 'B1', ['--priority', 'P0']);

  const data = nextData(ctx);
  assert.deepEqual(
    data.ready.map((x) => x.id),
    ['B1', 'A1', 'A2', 'B2', 'C1', 'D1'],
    '§4.2 next：ready 应按 priority（P0 在前）再按 id 排序',
  );
  for (const x of data.ready) {
    assert.equal(x.status, 'ready', `§4.2 next：ready 里的每一项应是 status=ready 的 Task，实际 ${brief(x, 200)}`);
  }
  assert.deepEqual(data.resumable, [], '§4.2 next：没有 interrupted / failed 的任务时 resumable 应为空数组');
});

test('§4.2 next：resumable 是 interrupted 与 failed 的任务；ready 只含就绪任务', (t) => {
  const ctx = setup(t);
  add(ctx, 'R1');
  bring(ctx, 'I1', 'interrupted');
  bring(ctx, 'F1', 'failed');
  bring(ctx, 'P1', 'pending');
  bring(ctx, 'K1', 'blocked');
  bring(ctx, 'W1', 'in_progress');
  bring(ctx, 'U1', 'under_review');
  bring(ctx, 'S1', 'passed');

  const data = nextData(ctx);
  assert.deepEqual(
    sorted(data.ready.map((x) => x.id)),
    sorted([GATE, 'R1']),
    '§4.2 next：ready 应只含 status=ready 的任务（pending / blocked / 进行中 / passed / interrupted / failed 都不算）',
  );
  assert.deepEqual(
    sorted(data.resumable.map((x) => x.id)),
    ['F1', 'I1'],
    '§4.2 next：resumable 应是 interrupted 与 failed 的任务',
  );
  const byId = Object.fromEntries(data.resumable.map((x) => [x.id, x.status]));
  assert.equal(byId.I1, 'interrupted', '§4.2 next：resumable 的元素是 Task，I1 的 status 应为 interrupted');
  assert.equal(byId.F1, 'failed', '§4.2 next：resumable 的元素是 Task，F1 的 status 应为 failed');
});

test('§4.2 next：--limit 默认 10，按排序后的顺序截取', (t) => {
  const ctx = setup(t);
  const ids = Array.from({ length: 12 }, (_, k) => `T${pad2(k + 1)}`);
  // 倒序加入，排除“碰巧按加入顺序输出”。
  for (const id of [...ids].reverse()) add(ctx, id);
  add(ctx, 'Z99', ['--priority', 'P0']);

  assert.deepEqual(
    nextData(ctx).ready.map((x) => x.id),
    ['Z99', ...ids.slice(0, 9)],
    '§4.2 next：不带 --limit 时 ready 最多 10 条（P0 的 Z99 在最前，其余按 id）',
  );
  assert.deepEqual(
    nextData(ctx, ['--limit', '3']).ready.map((x) => x.id),
    ['Z99', 'T01', 'T02'],
    '§4.2 next --limit 3：ready 应是排序后的前 3 条',
  );
  assert.deepEqual(
    nextData(ctx, ['--limit', '50']).ready.map((x) => x.id),
    ['Z99', ...ids],
    '§4.2 next --limit 50：13 个就绪任务应全部列出',
  );
});

// ---------------------------------------------------------------------------
// §4.2 task list
// ---------------------------------------------------------------------------

test('§4.2 task list：--status（可多个）、--kind、--module 过滤', (t) => {
  const ctx = setup(t);
  add(ctx, 'F1', ['--kind', 'feature', '--module', 'M01']);
  add(ctx, 'X1', ['--kind', 'fix', '--module', 'M02']);
  add(ctx, 'X2', ['--kind', 'fix', '--module', 'M01', '--deps', 'F1']); // pending
  add(ctx, 'O1', ['--kind', 'ops']);
  setOk(ctx, 'O1', 'blocked', WHY_BLOCKED);

  const ids = (extra) => sorted(listTasks(ctx, extra).map((x) => x.id));
  assert.deepEqual(ids([]), ['F1', 'O1', 'X1', 'X2'], '§4.2 task list：不带过滤条件应列出全部任务');
  assert.deepEqual(ids(['--status', 'pending']), ['X2'], '§4.2 task list --status pending');
  assert.deepEqual(ids(['--status', 'ready']), ['F1', 'X1'], '§4.2 task list --status ready');
  assert.deepEqual(ids(['--status', 'pending,blocked']), ['O1', 'X2'], '§4.2 task list --status s1,s2：多个状态取并集');
  assert.deepEqual(ids(['--status', 'completed']), [], '§4.2 task list --status completed：没有就返回空数组');
  assert.deepEqual(ids(['--kind', 'fix']), ['X1', 'X2'], '§4.2 task list --kind fix');
  assert.deepEqual(ids(['--module', 'M01']), ['F1', 'X2'], '§4.2 task list --module M01');

  for (const x of listTasks(ctx)) {
    assert.ok(
      typeof x.id === 'string' && typeof x.title === 'string' && STATES.includes(x.status),
      `§4.2 task list：tasks 的每一项应是 Task，实际 ${brief(x, 200)}`,
    );
  }
});

// ---------------------------------------------------------------------------
// §4.2 task block / task unblock
// ---------------------------------------------------------------------------

test('§4.2 task block：把 pending / ready / in_progress / interrupted / failed 的任务变成 blocked', (t) => {
  const ctx = setup(t);
  const from = ['pending', 'ready', 'in_progress', 'interrupted', 'failed'];
  from.forEach((state, i) => bring(ctx, `T${i + 1}`, state));
  from.forEach((state, i) => {
    okData(
      ctx.run(['task', 'block', `T${i + 1}`, '--reason', '等客户确认']),
      `§4.2 task block：${state} → blocked（任意未完成状态 → blocked）`,
    );
  });
  const st = statuses(ctx);
  from.forEach((state, i) => {
    assert.equal(st[`T${i + 1}`], 'blocked', `§4.2 task block：原来是 ${state} 的任务应变成 blocked`);
  });
});

test('§4.2 task unblock：依赖已满足回到 ready，依赖未满足回到 pending；blocked 不受自动就绪影响', (t) => {
  const ctx = setup(t);
  add(ctx, 'T1');
  okData(ctx.run(['task', 'block', 'T1', '--reason', '等客户确认']), '§4.2 task block T1');
  bring(ctx, 'T2', 'blocked', { gated: true });

  // 再来一次无关的写操作：规则 1 只动 pending / ready，blocked 的任务不应被自动改走。
  add(ctx, 'T3');
  let st = statuses(ctx);
  assert.equal(st.T1, 'blocked', '§4.1 规则 1：自动就绪只针对 pending / ready，blocked 的任务（没有依赖）应保持 blocked');
  assert.equal(st.T2, 'blocked', '§4.1 规则 1：自动就绪只针对 pending / ready，blocked 的任务（依赖未满足）应保持 blocked');

  okData(ctx.run(['task', 'unblock', 'T1']), '§4.2 task unblock T1');
  okData(ctx.run(['task', 'unblock', 'T2']), '§4.2 task unblock T2');
  st = statuses(ctx);
  assert.equal(st.T1, 'ready', '§4.2 task unblock：没有依赖（依赖已满足）应回到 ready');
  assert.equal(st.T2, 'pending', '§4.2 task unblock：依赖未满足应回到 pending');
});

test('§4.2 task block：只对未完成的任务有效，completed 的任务不能 block', (t) => {
  const ctx = setup(t);
  bring(ctx, 'T1', 'completed');
  expectRejected(
    ctx.run(['task', 'block', 'T1', '--reason', '试着阻塞一个已完成的任务']),
    '§4.2 task block：“任意未完成状态 → blocked”，completed 不在其列（流转表里 completed 也只能到 in_progress）',
  );
  assert.equal(statusOf(ctx, 'T1'), 'completed', '§4.2 task block：被拒绝后状态应仍为 completed');
});
