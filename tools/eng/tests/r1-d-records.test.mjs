// tools/eng/tests/r1-d-records.test.mjs
//
// 第一轮独立审查（.eng/runtime/review/eng-tooling-r1.json）D 组的回归测试：测试运行、证据与需求。
//
// 覆盖的发现与期望值的来源：
//   #9 #16 #24  test run 的超时：独立进程组、先 SIGTERM 宽限后 SIGKILL、以子进程的 exit 为准、写完记录按时退出（总控决定 1）
//   #8          test run 在 linked worktree 里：默认工作目录是调用者所在的工作树根，git_head / dirty 取那个工作树，
//               TestRun 带 worktree 字段（主工作区记 "."），状态仍写主工作区的 .eng（总控决定 2）
//   #5 #28      测试编号：新 TR 编号取 max(事件计数器, .eng/evidence 下已有日志的最大编号) + 1，旧证据日志不被覆盖；
//               阻塞项 B 编号看事件（总控决定 3）
//   L2（第二条）、L22  需求标 verified 的门槛：pass 记录的任务须是该需求关联的任务；测试路径都在项目目录之内且存在（总控决定 4）
//   L4          测试输出按流解码（多字节字符跨数据块不坏）；截尾在字符边界上，日志不超过 64 KB（总控决定 5）
//   L29         证据日志写盘前脱敏：.data/secrets.json 的值、名字含 PASSWORD/SECRET/TOKEN/KEY 的环境变量的值、
//               连接串里的口令一律换成 [REDACTED]；终端实时输出至少对连接串口令脱敏（总控决定 6）
//
// 约定：
// - 黑盒：只通过命令行与临时项目里的文件观察行为。每个用例自建 $TMPDIR 下的临时项目（helpers.mjs 的 makeProject），
//   所有命令都指向临时项目，绝不读写真实项目的 .eng/ 与 .git/。
// - 时间用 ENG_NOW 控制：ctx.run 每执行一条命令把时钟拨快一分钟；读命令用 {hold:true} 沿用上一条的时间。
// - 超时类用例要等真实时间：它们放在一个并发执行的 describe 里，被测命令挂住时由用例的保险定时器强行结束，
//   整个文件在 90 秒内跑完。挂住的探针进程每 100 毫秒写一次心跳文件，心跳停了就说明进程已死；
//   心跳文件所在的目录被删掉（用例清理）时探针自己退出，不留孤儿进程。
// - 外面带进来的、名字含 PASSWORD / SECRET / TOKEN / KEY 的环境变量在每条命令里都去掉（SCRUB_ENV），
//   免得脱敏规则误伤用例自己的输出。
// - 多进程并发的用例（固定 8 个进程）给所有进程同一个 ENG_NOW：规格 §3 的锁失效只看锁文件里的 at，
//   时钟不同会把别人的锁当成失效。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { at, checkEventChain, describeRun, expectError, gitIn, makeProject, okData, pause, revParse, runEngAt, spawnEng } from './helpers.mjs';

// ---------------------------------------------------------------------------
// 常量与通用小工具
// ---------------------------------------------------------------------------

const TR_ID = /^TR-\d{6}$/;
const REQ_STATUSES = ['planned', 'in_progress', 'implemented', 'verified', 'accepted', 'blocked', 'deferred', 'dropped'];

/** 规格 §2：evidence 日志最多 200 行且不超过 64 KB。 */
const MAX_LOG_BYTES = 64 * 1024;

/** 总控决定 6 规定的替换文字。 */
const REDACTED = '[REDACTED]';

/** 外面带进来的敏感名字的环境变量：在子进程环境里删掉（childEnv 把值为 undefined 的键当作删除）。 */
const SCRUB_ENV = Object.freeze(
  Object.fromEntries(Object.keys(process.env).filter((k) => /PASSWORD|SECRET|TOKEN|KEY/i.test(k)).map((k) => [k, undefined])),
);

const brief = (value, n = 600) => JSON.stringify(value ?? null).slice(0, n);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const real = (p) => fs.realpathSync(p);

/** 把一个字符串安全地放进 sh -c 的命令行（单引号包起来）。 */
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * 被 `eng test run` 执行的探针。用法：node probe.mjs <mode> [参数…]
 *   say <文字…>                 每个参数写一行到 stdout
 *   cat <文件>                  把文件内容原样写到 stdout，再写一遍到 stderr
 *   env <变量名…>               每个变量写一行 NAME=<值> 到 stdout
 *   argv <输出文件> [参数…]      把收到的参数与当前工作目录写进输出文件
 *   cjk <个数>                  往 stdout 写若干个“测”（三字节字符），不带换行
 *   split                       把多字节字符拆成两半分两次写（stdout 与 stderr 各一段），中间停一会儿，
 *                               让读的一方分两个数据块收到
 *   hang <秒> <心跳文件> [ignore-term]
 *                               写一行 hang-started，然后一直活着（最多 <秒> 秒），每 100 毫秒往心跳文件追加一个点；
 *                               心跳文件所在目录没了就退出；带 ignore-term 时忽略 SIGTERM
 */
const PROBE_SOURCE = String.raw`import fs from 'node:fs';
import path from 'node:path';

const [mode, ...rest] = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (mode === 'say') {
  for (const s of rest) process.stdout.write(s + '\n');
} else if (mode === 'cat') {
  const text = fs.readFileSync(rest[0], 'utf8');
  process.stdout.write(text);
  process.stderr.write(text);
} else if (mode === 'env') {
  for (const k of rest) process.stdout.write(k + '=' + (process.env[k] ?? '') + '\n');
} else if (mode === 'argv') {
  fs.writeFileSync(rest[0], JSON.stringify({ argv: rest.slice(1), cwd: process.cwd() }));
} else if (mode === 'cjk') {
  process.stdout.write('测'.repeat(Number(rest[0])));
} else if (mode === 'split') {
  const segments = [[1, 'OUT:前缀-测试中文🙂-后缀\n'], [2, 'ERR:错误输出🙂完\n']];
  for (const [fd, text] of segments) {
    for (const ch of text) {
      const b = Buffer.from(ch, 'utf8');
      if (b.length === 1) {
        fs.writeSync(fd, b);
      } else {
        fs.writeSync(fd, b.subarray(0, 1));
        await sleep(40);
        fs.writeSync(fd, b.subarray(1));
      }
    }
  }
} else if (mode === 'hang') {
  const [sec, beat, flag] = rest;
  if (flag === 'ignore-term') process.on('SIGTERM', () => {});
  process.stdout.write('hang-started\n');
  const dir = path.dirname(beat);
  setInterval(() => {
    if (!fs.existsSync(dir)) process.exit(0);
    try { fs.appendFileSync(beat, '.'); } catch {}
  }, 100);
  setTimeout(() => process.exit(0), Number(sec) * 1000);
} else {
  process.exitCode = 64;
}
`;

/**
 * 建一个独立的临时项目并返回用例上下文。
 * ctx.run(args)    ：带 --json 执行一条命令，先把 ENG_NOW 拨快一分钟；{hold:true} 时沿用上一条命令的时间。
 * ctx.runText(args)：同上，但不带 --json。
 * ctx.probe()      ：探针脚本的绝对路径（写在临时项目之外，不弄脏临时项目的工作区）。
 */
function setup(t, opts) {
  const ctx = makeCtx(opts);
  t.after(() => ctx.p.cleanup());
  return ctx;
}

/** 同 setup，但不登记清理（并发的超时用例在 describe 的 before 里统一建、after 里统一清理）。 */
function makeCtx({ git = false } = {}) {
  const p = makeProject({ git });
  let minute = 0;
  const ctx = { p, now: at(0), probePath: null };
  ctx.tick = ({ hold = false } = {}) => {
    if (!hold) minute += 1;
    ctx.now = at(minute);
    return ctx.now;
  };
  ctx.env = (env, opts) => ({ ...SCRUB_ENV, ...env, ENG_NOW: ctx.tick(opts) });
  ctx.run = (args, { env, hold = false } = {}) => p.run(args, { env: ctx.env(env, { hold }) });
  ctx.runText = (args, { env, hold = false } = {}) => p.runText(args, { env: ctx.env(env, { hold }) });
  ctx.probe = () => {
    if (ctx.probePath === null) {
      ctx.probePath = p.scratch('probe.mjs');
      fs.writeFileSync(ctx.probePath, PROBE_SOURCE);
    }
    return ctx.probePath;
  };
  return ctx;
}

/** 断言命令被拒绝，但不对退出码与错误码做假设（总控决定只说“拒绝”的那几处用）。 */
function expectRejected(res, what) {
  assert.notEqual(res.code, 0, `${what}：应被拒绝（退出码非 0）${describeRun(res)}`);
  assert.ok(
    res.json !== null && typeof res.json === 'object' && res.json.ok === false && typeof res.json.error?.code === 'string',
    `${what}：失败时 stdout 应输出 {"ok":false,"error":{"code","message"}}（规格 §1）${describeRun(res)}`,
  );
}

function addTask(ctx, id, extra = []) {
  return okData(ctx.run(['task', 'add', '--id', id, '--title', `任务 ${id}`, ...extra]), `准备阶段：task add --id ${id}`);
}

/** 在任意 JSON 里收集“长得像 TestRun 的对象”：id 形如 TR-000001 且带 result。按 id 去重。 */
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

/** `test run --json` 输出里的 run（规格 §6：{run:TestRun}）。按键名 run 找，不挑外层信封（失败时的信封规格没写）。 */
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

/** test list --json 里的测试记录（读命令不拨时钟）。 */
function listRuns(ctx) {
  return collectRuns(okData(ctx.run(['test', 'list'], { hold: true }), 'test list'));
}

/** eng test run --task <task> --suite <suite> [extra…] -- node probe.mjs <probeArgs…>（带 --json），返回原始结果。 */
function probeRun(ctx, task, suite, probeArgs, { extra = [], env } = {}) {
  return ctx.run(['test', 'run', '--task', task, '--suite', suite, ...extra, '--', process.execPath, ctx.probe(), ...probeArgs], { env });
}

/** 同 probeRun，并要求成功（退出码 0、{run:TestRun}），返回 run。 */
function probeRunOk(ctx, task, suite, probeArgs, opts) {
  const res = probeRun(ctx, task, suite, probeArgs, opts);
  const data = okData(res, `test run --task ${task} --suite ${suite}（命令成功时退出码 0，规格 §6）`);
  assert.ok(isObject(data.run), `规格 §6：test run --json 的 data 应为 {run:TestRun}，实际 ${brief(data)}`);
  assert.match(String(data.run.id), TR_ID, `规格 §6：TestRun.id 形如 TR-000001，实际 ${brief(data.run.id)}`);
  return { res, run: data.run };
}

/** 读某条测试记录的证据日志（原始字节）。 */
const evidenceBytes = (ctx, id) => fs.readFileSync(ctx.p.abs(`.eng/evidence/${id}.log`));

// ---- §7 需求 ----------------------------------------------------------------

const MANIFEST = {
  modules: [
    {
      id: 'A1',
      name: '注册',
      domain: 'A',
      line: 1,
      function_points: [
        { id: 'A1-01', title: '注册方式', release: 'R1', this_round: true },
        { id: 'A1-02', title: '找回密码', release: 'R1', this_round: true },
      ],
    },
  ],
};

/** 需求引用的测试文件（相对临时项目根）。 */
const TEST_PATH = 'tests/reg.test.mjs';

function importManifest(ctx) {
  const file = ctx.p.write('spec/manifest.json', `${JSON.stringify(MANIFEST, null, 2)}\n`);
  okData(ctx.run(['req', 'import', '--manifest', file]), '准备阶段：req import');
}

/** 在任意 JSON 里收集“长得像 Req 的对象”：带字符串 id、Req 的 status 以及 this_round。 */
function collectReqs(value) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (v === null || typeof v !== 'object') return;
    if (typeof v.id === 'string' && REQ_STATUSES.includes(v.status) && Object.hasOwn(v, 'this_round')) {
      out.push(v);
      return;
    }
    for (const x of Object.values(v)) walk(x);
  };
  walk(value);
  return out;
}

function reqOf(ctx, id) {
  const reqs = collectReqs(okData(ctx.run(['req', 'list'], { hold: true }), 'req list'));
  const found = reqs.find((r) => r.id === id);
  assert.ok(found, `req list 里应有需求 ${id}，实际有 ${brief(reqs.map((r) => r.id))}`);
  return found;
}

const reqSet = (ctx, id, args) => ctx.run(['req', 'set', id, ...args]);
const reqSetOk = (ctx, id, args, what = `req set ${id} ${args.join(' ')}`) => okData(reqSet(ctx, id, args), what);

/** 给任务记一条 pass 记录（test record），返回新记录的 TR-…（从 test list 的前后差得到）。 */
function recordPass(ctx, task) {
  const before = new Set(listRuns(ctx).map((r) => r.id));
  okData(ctx.run(['test', 'record', '--task', task, '--suite', 'unit', '--result', 'pass']), `准备阶段：test record --task ${task} --result pass`);
  const fresh = listRuns(ctx).filter((r) => !before.has(r.id));
  assert.equal(fresh.length, 1, `准备阶段：test record 之后应恰好多出一条记录，实际 ${brief(fresh)}`);
  return fresh[0].id;
}

// ---------------------------------------------------------------------------
// L2（第二条）、L22：需求标 verified 的门槛（总控决定 4）
// ---------------------------------------------------------------------------

test('L22 / L2 verified 门槛：pass 记录来自需求关联任务之外的任务（需求关联 T9，证据是 T2 的）→ 退出码 4（evidence_required），换成 T9 的 pass 记录后才成功', (t) => {
  const ctx = setup(t);
  importManifest(ctx);
  addTask(ctx, 'T9');
  addTask(ctx, 'T2');
  ctx.p.write(TEST_PATH, '// 占位的测试文件\n');
  reqSetOk(ctx, 'A1-01', ['--task', 'T9', '--test', TEST_PATH]);

  const foreign = recordPass(ctx, 'T2');
  reqSetOk(ctx, 'A1-01', ['--evidence', foreign]);
  expectError(
    reqSet(ctx, 'A1-01', ['--status', 'verified']),
    4,
    'evidence_required',
    `L22（总控决定 4）：唯一的 pass 记录 ${foreign} 属于 T2，不是需求 A1-01 关联的任务 T9，不许标 verified`,
  );
  assert.equal(reqOf(ctx, 'A1-01').status, 'planned', 'L22：被拒绝后 A1-01 应仍为 planned');

  const own = recordPass(ctx, 'T9');
  reqSetOk(ctx, 'A1-01', ['--evidence', own]);
  reqSetOk(
    ctx,
    'A1-01',
    ['--status', 'verified'],
    `L22（对照）：补上关联任务 T9 的 pass 记录 ${own}、测试文件在项目里且存在，标 verified 应成功`,
  );
  assert.equal(reqOf(ctx, 'A1-01').status, 'verified', 'L22（对照）：前置条件满足后 A1-01 应为 verified');
});

// 按总控决定 4 的字面：需求没有关联任务时，没有任何 pass 记录的任务“在该需求的追踪关系里”，所以应拒绝
// （修订后的规格 §7 门槛第 1 条也写明了：需求没有关联任何任务时，别的任务的 pass 记录一概不算）。
// 注意：已有的 render-audit-misc.test.mjs「§12 status --json：各状态计数…」在准备阶段正是这样标 verified 的
// （A1-01、B2-01 不带 --task，用 T-IP 的 pass 记录），与这条决定冲突。
// 裁定（回归测试作者）：本用例保留；那条用例的准备步骤依赖的是修订前的宽松门槛，应在 req set 时补上 --task T-IP
// （只改准备步骤，断言不动；与同文件 buildHealthy、evidence-reqs.test.mjs 的 verifyReq 的写法一致）。
// 那个文件是已有测试，不归本组改，由总控修改。
test('L22 verified 门槛：需求没有关联任何任务时，别的任务的 pass 记录不够 → 退出码 4（evidence_required）', (t) => {
  const ctx = setup(t);
  importManifest(ctx);
  addTask(ctx, 'T1');
  ctx.p.write(TEST_PATH, '// 占位的测试文件\n');
  const tr = recordPass(ctx, 'T1');
  reqSetOk(ctx, 'A1-01', ['--evidence', tr, '--test', TEST_PATH]);

  expectError(
    reqSet(ctx, 'A1-01', ['--status', 'verified']),
    4,
    'evidence_required',
    `L22（总控决定 4）：A1-01 没有关联任何任务，T1 的 pass 记录 ${tr} 不属于“需求关联的任务之一”，不许标 verified`,
  );
  assert.equal(reqOf(ctx, 'A1-01').status, 'planned', 'L22：被拒绝后 A1-01 应仍为 planned');
});

test('L22 verified 门槛：关联任务既有别的任务的 pass 记录、自己只有 fail 记录 → 退出码 4（evidence_required）', (t) => {
  const ctx = setup(t);
  importManifest(ctx);
  addTask(ctx, 'T1');
  addTask(ctx, 'T2');
  ctx.p.write(TEST_PATH, '// 占位的测试文件\n');
  reqSetOk(ctx, 'A1-01', ['--task', 'T1', '--test', TEST_PATH]);

  const foreignPass = recordPass(ctx, 'T2');
  const before = new Set(listRuns(ctx).map((r) => r.id));
  okData(ctx.run(['test', 'record', '--task', 'T1', '--suite', 'unit', '--result', 'fail']), '准备阶段：T1 记一条 fail');
  const ownFail = listRuns(ctx).find((r) => !before.has(r.id))?.id;
  assert.ok(ownFail, '准备阶段：应能找到 T1 的 fail 记录');
  // fail 记录能不能挂到需求上规格没说：能挂就挂上，不能挂也不影响结论。
  reqSet(ctx, 'A1-01', ['--evidence', ownFail]);
  reqSetOk(ctx, 'A1-01', ['--evidence', foreignPass]);

  expectError(
    reqSet(ctx, 'A1-01', ['--status', 'verified']),
    4,
    'evidence_required',
    `L22（总控决定 4）：关联任务 T1 只有 fail 记录，pass 记录 ${foreignPass} 属于 T2，不许标 verified`,
  );
  assert.equal(reqOf(ctx, 'A1-01').status, 'planned', 'L22：被拒绝后 A1-01 应仍为 planned');
});

/**
 * 测试路径不合格的几种情形（总控决定 4：给出的测试路径都在项目目录之内且存在）。
 * 每个用例先备齐“关联任务 T1 的 pass 记录”，唯一的缺陷是测试路径；测试路径与 --status verified 在同一条命令里给出。
 * 拒绝时的退出码与错误码总控没写，这里只要求被拒绝、状态不变。
 */
const BAD_TEST_PATHS = [
  { id: 'L22', name: '项目目录之外的绝对路径（文件存在）', paths: (ctx) => [writeOutside(ctx)] },
  { id: 'L22', name: '用 ../ 越出项目目录的相对路径（文件存在）', paths: (ctx) => [`../${path.basename(writeOutside(ctx))}`] },
  { id: 'L2', name: '项目根目录本身（--test .）', paths: () => ['.'] },
  {
    id: 'L22',
    name: '一个在项目里且存在、一个在项目之外（“都”要合格）',
    paths: (ctx) => {
      ctx.p.write(TEST_PATH, '// 占位的测试文件\n');
      return [TEST_PATH, writeOutside(ctx)];
    },
  },
];

/** 在临时项目之外写一个真实存在的“测试文件”，返回绝对路径。 */
function writeOutside(ctx) {
  const file = ctx.p.scratch('outside.test.mjs');
  fs.writeFileSync(file, '// 项目之外的文件\n');
  return file;
}

for (const c of BAD_TEST_PATHS) {
  test(`${c.id} verified 门槛：测试路径是${c.name} → 拒绝，状态不变`, (t) => {
    const ctx = setup(t);
    importManifest(ctx);
    addTask(ctx, 'T1');
    const tr = recordPass(ctx, 'T1');
    reqSetOk(ctx, 'A1-01', ['--task', 'T1', '--evidence', tr]);

    const paths = c.paths(ctx);
    expectRejected(
      reqSet(ctx, 'A1-01', ['--status', 'verified', '--test', paths.join(',')]),
      `${c.id}（总控决定 4）：测试路径 ${brief(paths)} 不全是项目目录之内真实存在的测试文件（${c.name}），不许标 verified`,
    );
    assert.equal(reqOf(ctx, 'A1-01').status, 'planned', `${c.id}：被拒绝后 A1-01 应仍为 planned`);
  });
}

test('L22（对照）verified 门槛：关联任务的 pass 记录 + 项目里存在的测试文件 → 成功', (t) => {
  const ctx = setup(t);
  importManifest(ctx);
  addTask(ctx, 'T1');
  const tr = recordPass(ctx, 'T1');
  ctx.p.write(TEST_PATH, '// 占位的测试文件\n');
  reqSetOk(ctx, 'A1-01', ['--task', 'T1', '--evidence', tr]);
  reqSetOk(ctx, 'A1-01', ['--status', 'verified', '--test', TEST_PATH], 'L22（对照）：前置条件都满足，标 verified 应成功');
  assert.equal(reqOf(ctx, 'A1-01').status, 'verified', 'L22（对照）：A1-01 应为 verified');
});

// ---------------------------------------------------------------------------
// L4：测试输出按流解码；截尾在字符边界上，日志不超过 64 KB（总控决定 5）
// ---------------------------------------------------------------------------

/**
 * 断言证据日志是“30000 个‘测’（无换行）”这段输出合格的尾部：
 * 不超过 64 KB；是合法的 UTF-8、没有 U+FFFD（截尾落在字符边界上）；结尾是一段连续的“测”，而且不少于 20000 个（确实是尾部）。
 */
function assertCjkTail(bytes, what) {
  assert.ok(
    bytes.length <= MAX_LOG_BYTES,
    `L4：${what} 的证据日志总长不超过 64 KB（${MAX_LOG_BYTES} 字节，规格 §2），实际 ${bytes.length} 字节`,
  );
  const text = bytes.toString('utf8');
  assert.ok(
    !text.includes('\uFFFD'),
    `L4：截尾应落在字符边界上，日志里不应出现 U+FFFD（日志开头 6 个字节：${bytes.subarray(0, 6).toString('hex')}）`,
  );
  assert.ok(Buffer.from(text, 'utf8').equals(bytes), `L4：${what} 的证据日志应是合法的 UTF-8`);
  const tail = /测+$/u.exec(text)?.[0] ?? '';
  assert.ok(
    tail.length >= 20_000,
    `L4：留下的应是输出的尾部（结尾一段连续的“测”，不少于 20000 个），实际结尾的连续“测”有 ${tail.length} 个`,
  );
}

test('L4 多字节字符被拆在两个数据块里：证据日志与实时输出都按流解码，不出现 U+FFFD', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const { res, run } = probeRunOk(ctx, 'T1', 'utf8', ['split']);

  const log = evidenceBytes(ctx, run.id).toString('utf8');
  assert.ok(!log.includes('\uFFFD'), `L4：证据日志里不应出现 U+FFFD（多字节字符跨数据块时要按流解码），实际 ${brief(log)}`);
  assert.ok(log.includes('OUT:前缀-测试中文🙂-后缀'), `L4：证据日志里应有完整的 stdout 文字，实际 ${brief(log)}`);
  assert.ok(log.includes('ERR:错误输出🙂完'), `L4：证据日志里应有完整的 stderr 文字，实际 ${brief(log)}`);

  // --json 时命令的 stdout 与 stderr 都透传到 eng 的 stderr（规格 §6）。
  assert.ok(!res.stderr.includes('\uFFFD'), `L4：实时透传的输出里不应出现 U+FFFD${describeRun(res)}`);
  assert.ok(res.stderr.includes('OUT:前缀-测试中文🙂-后缀'), `L4：实时透传的输出里应有完整的 stdout 文字${describeRun(res)}`);
  assert.ok(res.stderr.includes('ERR:错误输出🙂完'), `L4：实时透传的输出里应有完整的 stderr 文字${describeRun(res)}`);
});

test('L4 test run 截尾在字符边界上：一行 30000 个三字节字符（约 88 KB），证据日志不超过 64 KB、没有半个字符', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const { run } = probeRunOk(ctx, 'T1', 'utf8', ['cjk', '30000']);
  assertCjkTail(evidenceBytes(ctx, run.id), 'test run');
});

test('L4 test record --log 截尾在字符边界上：30000 个三字节字符的日志文件，证据日志不超过 64 KB、没有半个字符', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const logFile = ctx.p.scratch('cjk.log');
  fs.writeFileSync(logFile, '测'.repeat(30_000));
  okData(
    ctx.run(['test', 'record', '--task', 'T1', '--suite', 'manual', '--result', 'pass', '--log', logFile]),
    'test record --log（30000 个“测”）',
  );
  const runs = listRuns(ctx);
  assert.equal(runs.length, 1, `test record 之后应恰好一条记录，实际 ${brief(runs.map((r) => r.id))}`);
  assertCjkTail(evidenceBytes(ctx, runs[0].id), 'test record --log');
});

// ---------------------------------------------------------------------------
// L29：证据日志写盘前脱敏；终端实时输出至少对连接串口令脱敏（总控决定 6）
// ---------------------------------------------------------------------------

/** 写进临时项目 .data/secrets.json 的值（与 tools/dev/stack.mjs 生成的格式一样：扁平对象，值是 base64url 字符串）。 */
const FILE_SECRETS = Object.freeze({
  pg_superuser_password: 'Qm8vX2pzWl9hR3RzUmVkYWN0aW9uMQ',
  session_secret: 'c2Vzc2lvbi1zZWNyZXQtdmFsdWUtOTk5OQ',
  field_encryption_key: 'ZmllbGQta2V5LXZhbHVlLTEyMzQ1Njc4OTA',
});

/** 传给 eng 进程（进而传给被测命令）的敏感环境变量。 */
const ENV_SECRETS = Object.freeze({
  DB_PASSWORD: 'pw-Zm9vYmFyLXBhc3N3b3JkLTQy',
  SESSION_SECRET: 'sess-c2VjcmV0LXNlc3Npb24tNzc3',
  API_TOKEN: 'tok-dG9rZW4tdmFsdWUtODg4OA',
  FIELD_ENCRYPTION_KEY: 'key-ZmVrLXZhbHVlLTk5OTk5',
});

/** 带口令的连接串：口令、连接串原文、脱敏后应有的样子。 */
const CONN = Object.freeze([
  {
    password: 'Sup3rS3cretPw9x',
    url: 'postgres://app_user:Sup3rS3cretPw9x@127.0.0.1:5432/platform',
    redacted: `postgres://app_user:${REDACTED}@127.0.0.1:5432/platform`,
  },
  {
    password: 'An0ther-Pw_77y',
    url: 'postgresql://app_owner:An0ther-Pw_77y@localhost/platform_dev',
    redacted: `postgresql://app_owner:${REDACTED}@localhost/platform_dev`,
  },
]);

/** 普通输出的标记：脱敏不应误伤它。 */
const PLAIN_MARK = 'plain-output-marker-5d1c';

/** 在临时项目之外写一个载荷文件，返回绝对路径。 */
function writePayload(ctx, name, lines) {
  const file = ctx.p.scratch(name);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

test('L29 证据日志脱敏：.data/secrets.json 里的各个值替换成 [REDACTED]，普通输出照常保留', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  ctx.p.write('.data/secrets.json', `${JSON.stringify(FILE_SECRETS, null, 2)}\n`);
  const payload = writePayload(ctx, 'payload-secrets.txt', [PLAIN_MARK, ...Object.entries(FILE_SECRETS).map(([k, v]) => `${k}=${v}`)]);

  const { run } = probeRunOk(ctx, 'T1', 'leak', ['cat', payload]);
  const log = evidenceBytes(ctx, run.id).toString('utf8');
  for (const [k, v] of Object.entries(FILE_SECRETS)) {
    assert.ok(!log.includes(v), `L29（总控决定 6）：.data/secrets.json 里 ${k} 的值不应原样写进证据日志，实际 ${brief(log)}`);
    assert.ok(log.includes(`${k}=${REDACTED}`), `L29：${k} 的值应替换成 ${REDACTED}，实际 ${brief(log)}`);
  }
  assert.ok(log.includes(PLAIN_MARK), `L29：不是密钥的普通输出应照常留在证据日志里，实际 ${brief(log)}`);
});

test('L29 证据日志脱敏：名字含 PASSWORD / SECRET / TOKEN / KEY 的环境变量的值替换成 [REDACTED]', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const { run } = probeRunOk(ctx, 'T1', 'leak', ['env', ...Object.keys(ENV_SECRETS)], { env: ENV_SECRETS });
  const log = evidenceBytes(ctx, run.id).toString('utf8');
  for (const [k, v] of Object.entries(ENV_SECRETS)) {
    assert.ok(!log.includes(v), `L29（总控决定 6）：环境变量 ${k} 的值不应原样写进证据日志，实际 ${brief(log)}`);
    assert.ok(log.includes(`${k}=${REDACTED}`), `L29：环境变量 ${k} 的值应替换成 ${REDACTED}，实际 ${brief(log)}`);
  }
});

test('L29 连接串里的口令：证据日志与终端实时输出（--json 走 stderr、文本模式走 stdout）都替换成 [REDACTED]', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const payload = writePayload(ctx, 'payload-conn.txt', [PLAIN_MARK, ...CONN.map((c, i) => `URL_${i}=${c.url}`)]);

  const { res, run } = probeRunOk(ctx, 'T1', 'leak', ['cat', payload]);
  const log = evidenceBytes(ctx, run.id).toString('utf8');
  for (const c of CONN) {
    assert.ok(!log.includes(c.password), `L29（总控决定 6）：连接串里的口令不应原样写进证据日志，实际 ${brief(log)}`);
    assert.ok(log.includes(c.redacted), `L29：证据日志里的连接串应变成 ${c.redacted}（只换口令），实际 ${brief(log)}`);
    assert.ok(
      !res.stdout.includes(c.password) && !res.stderr.includes(c.password),
      `L29（总控决定 6）：终端实时输出至少要对连接串口令脱敏（--json 时命令输出走 stderr）${describeRun(res)}`,
    );
  }
  assert.ok(log.includes(PLAIN_MARK), `L29：普通输出应照常留在证据日志里，实际 ${brief(log)}`);

  const text = ctx.runText(['test', 'run', '--task', 'T1', '--suite', 'leak', '--', process.execPath, ctx.probe(), 'cat', payload]);
  assert.equal(text.code, 0, `文本模式的 test run 应成功${describeRun(text)}`);
  assert.ok(text.stdout.includes(PLAIN_MARK), `文本模式下命令输出应透传到 eng 的 stdout${describeRun(text)}`);
  for (const c of CONN) {
    assert.ok(
      !text.stdout.includes(c.password) && !text.stderr.includes(c.password),
      `L29（总控决定 6）：文本模式的终端实时输出也要对连接串口令脱敏${describeRun(text)}`,
    );
  }
});

test('L29 test record --log：写进证据之前同样脱敏（secrets.json 的值、敏感环境变量的值、连接串口令）', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  ctx.p.write('.data/secrets.json', `${JSON.stringify(FILE_SECRETS, null, 2)}\n`);
  const logFile = writePayload(ctx, 'manual-secret.log', [
    PLAIN_MARK,
    `fek=${FILE_SECRETS.field_encryption_key}`,
    `session=${ENV_SECRETS.SESSION_SECRET}`,
    `db=${CONN[0].url}`,
  ]);

  okData(
    ctx.run(['test', 'record', '--task', 'T1', '--suite', 'manual', '--result', 'pass', '--log', logFile], { env: { SESSION_SECRET: ENV_SECRETS.SESSION_SECRET } }),
    'test record --log（日志里带密钥）',
  );
  const runs = listRuns(ctx);
  assert.equal(runs.length, 1, `test record 之后应恰好一条记录，实际 ${brief(runs.map((r) => r.id))}`);
  const log = evidenceBytes(ctx, runs[0].id).toString('utf8');
  for (const v of [FILE_SECRETS.field_encryption_key, ENV_SECRETS.SESSION_SECRET, CONN[0].password]) {
    assert.ok(!log.includes(v), `L29（总控决定 6）：test record --log 存进证据的日志也要脱敏，不应含 ${v.slice(0, 6)}…，实际 ${brief(log)}`);
  }
  assert.ok(log.includes(`fek=${REDACTED}`), `L29：secrets.json 的值应替换成 ${REDACTED}，实际 ${brief(log)}`);
  assert.ok(log.includes(`session=${REDACTED}`), `L29：敏感环境变量的值应替换成 ${REDACTED}，实际 ${brief(log)}`);
  assert.ok(log.includes(CONN[0].redacted), `L29：连接串应变成 ${CONN[0].redacted}，实际 ${brief(log)}`);
  assert.ok(log.includes(PLAIN_MARK), `L29：普通内容应照常保留，实际 ${brief(log)}`);
});

// ---------------------------------------------------------------------------
// #5 #28（测试编号部分）：编号不复用、旧证据日志不被覆盖（总控决定 3）
// ---------------------------------------------------------------------------

test('#5 #28 事件日志回滚后（例如 git checkout -- .eng/ 或 repair 恢复到较短的链），新测试记录不复用旧编号，旧证据日志不被覆盖', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const savedEvents = ctx.p.read('.eng/events.jsonl');
  const savedState = ctx.p.read('.eng/state.json');

  const { run: first } = probeRunOk(ctx, 'T1', 'unit', ['say', 'ORIGINAL-EVIDENCE-OUTPUT']);
  assert.equal(first.id, 'TR-000001', '准备阶段：第一条测试记录应是 TR-000001');
  const original = ctx.p.read('.eng/evidence/TR-000001.log');
  assert.ok(original.includes('ORIGINAL-EVIDENCE-OUTPUT'), '准备阶段：TR-000001.log 里应有第一次运行的输出');

  // 回滚：事件日志与快照一起退回到记这条测试之前（证据日志不入这两个文件，留在原处）。
  ctx.p.write('.eng/events.jsonl', savedEvents);
  ctx.p.write('.eng/state.json', savedState);
  assert.deepEqual(listRuns(ctx), [], '准备阶段：回滚之后事件里不应再有测试记录');

  const logFile = writePayload(ctx, 'second.log', ['SECOND-EVIDENCE-OUTPUT']);
  okData(
    ctx.run(['test', 'record', '--task', 'T1', '--suite', 'manual', '--result', 'pass', '--log', logFile]),
    '回滚之后 test record',
  );
  const ids = listRuns(ctx).map((r) => r.id);
  assert.deepEqual(
    ids,
    ['TR-000002'],
    `#5 #28（总控决定 3）：新编号取 max(事件计数器 0, evidence 里已有日志的最大编号 1) + 1 = TR-000002，不许复用 TR-000001；实际 ${brief(ids)}`,
  );
  assert.equal(
    ctx.p.read('.eng/evidence/TR-000001.log'),
    original,
    '#5 #28：旧的 TR-000001.log 不许被覆盖（内容应仍是第一次运行的输出）',
  );
  assert.ok(
    ctx.p.read('.eng/evidence/TR-000002.log').includes('SECOND-EVIDENCE-OUTPUT'),
    '#5 #28：新记录的日志应写进 TR-000002.log',
  );

  const { run: third } = probeRunOk(ctx, 'T1', 'unit', ['say', 'THIRD-EVIDENCE-OUTPUT']);
  assert.equal(third.id, 'TR-000003', `#5 #28：再跑一次 test run 应是 TR-000003，实际 ${third.id}`);
  assert.equal(ctx.p.read('.eng/evidence/TR-000001.log'), original, '#5 #28：TR-000001.log 始终不被覆盖');
});

test('#5 #28 .eng/evidence 里已有编号更大的日志（例如从备份拷回来的）：新编号排在它之后，那份日志不被覆盖', (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const first = recordPass(ctx, 'T1');
  assert.equal(first, 'TR-000001', '准备阶段：第一条测试记录应是 TR-000001');
  ctx.p.write('.eng/evidence/TR-000007.log', 'STRAY-EVIDENCE-FROM-BACKUP\n');

  const second = recordPass(ctx, 'T1');
  assert.equal(
    second,
    'TR-000008',
    `#5 #28（总控决定 3）：新编号取 max(事件计数器 1, evidence 里已有日志的最大编号 7) + 1 = TR-000008，实际 ${second}`,
  );
  assert.equal(ctx.p.read('.eng/evidence/TR-000007.log'), 'STRAY-EVIDENCE-FROM-BACKUP\n', '#5 #28：已有的 TR-000007.log 不许被覆盖');

  const { run } = probeRunOk(ctx, 'T1', 'unit', ['say', 'AFTER-STRAY']);
  assert.equal(run.id, 'TR-000009', `#5 #28：之后的 test run 接着编号，应是 TR-000009，实际 ${run.id}`);
});

/** 在任意 JSON 里收集阻塞项的 ID（带 id、title、kind 的对象）。 */
function blockerIds(json) {
  const out = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (v === null || typeof v !== 'object') return;
    if (typeof v.id === 'string' && typeof v.title === 'string' && typeof v.kind === 'string') out.add(v.id);
    for (const x of Object.values(v)) walk(x);
  };
  walk(json);
  return [...out].sort();
}

test('#5 #28（阻塞项编号，总控决定 3：看事件即可）：自动编号排在事件里已有的最大编号之后，不与显式给的编号相撞；删掉快照重放后照样', (t) => {
  const ctx = setup(t);
  const add = (title, extra = []) => okData(ctx.run(['blocker', 'add', '--title', title, '--kind', 'other', ...extra]), `blocker add ${title}`);
  const ids = () => blockerIds(okData(ctx.run(['blocker', 'list'], { hold: true }), 'blocker list'));

  add('第一个');
  assert.deepEqual(ids(), ['B-001'], '规格 §8：阻塞项默认自动编号 B-001');
  add('显式编号', ['--id', 'B-007']);
  add('第三个');
  assert.deepEqual(ids(), ['B-001', 'B-007', 'B-008'], '#5 #28：显式给过 B-007 之后，自动编号应是 B-008');

  ctx.p.rm('.eng/state.json'); // 规格 §3：快照缺失 → 读状态时从事件重建
  add('第四个');
  assert.deepEqual(ids(), ['B-001', 'B-007', 'B-008', 'B-009'], '#5 #28：从事件重放之后，自动编号接着是 B-009');
});

test('#5 #28 并发记录（多进程压力，固定 8 个进程同时 test record --log）：编号各不相同且连续，每份证据日志都是自己那次的内容，事件链完好', async (t) => {
  const ctx = setup(t);
  addTask(ctx, 'T1');
  const N = 8;
  // 所有进程用同一个 ENG_NOW：规格 §3 的锁失效只看锁文件的 at（与事件同一个时钟），时钟不同会把别人的锁当成失效。
  const env = ctx.env();
  const jobs = [];
  for (let i = 0; i < N; i += 1) {
    const mark = `CONCURRENT-MARK-${i}`;
    const file = writePayload(ctx, `concurrent-${i}.log`, [mark]);
    const args = ['test', 'record', '--task', 'T1', '--suite', 'concurrent', '--result', 'pass', '--summary', mark, '--log', file];
    jobs.push(spawnEng(ctx.p.root, args, { json: true, env, timeout: 60_000 }).done);
  }
  const results = await Promise.all(jobs);
  results.forEach((r, i) => {
    assert.equal(r.code, 0, `#5 #28：第 ${i} 个并发的 test record 应成功（编号在写锁之内分配，不会撞号）${describeRun(r)}`);
  });

  const runs = listRuns(ctx);
  assert.deepEqual(
    runs.map((r) => r.id).sort(),
    Array.from({ length: N }, (_, i) => `TR-${String(i + 1).padStart(6, '0')}`),
    `#5 #28：${N} 条并发记录的编号应各不相同且连续，实际 ${brief(runs.map((r) => r.id))}`,
  );
  for (const r of runs) {
    const marks = evidenceBytes(ctx, r.id).toString('utf8').match(/CONCURRENT-MARK-\d+/g) ?? [];
    assert.deepEqual(marks, [r.summary], `#5 #28：${r.id} 的证据日志应恰好是它自己那次的内容（${r.summary}），没有被别的记录覆盖，实际 ${brief(marks)}`);
  }
  const chain = checkEventChain(ctx.p.root);
  assert.deepEqual(chain.problems, [], `规格 §2.1：并发之后事件日志仍是完好的哈希链：${chain.problems.join('；')}`);
});

// ---------------------------------------------------------------------------
// #8（测试运行部分）：在 linked worktree 里 test run（总控决定 2）
// ---------------------------------------------------------------------------

/** 相对 base 解析一个路径（绝对路径原样），存在时取真实路径。 */
function resolveIn(base, p) {
  const a = path.resolve(base, String(p));
  return fs.existsSync(a) ? real(a) : a;
}

/** git_head 可以是完整哈希或不短于 7 位的缩写（与已有验收测试的口径一致）。 */
const sameHead = (recorded, full) => typeof recorded === 'string' && recorded.length >= 7 && full.startsWith(recorded);

/**
 * 主工作区（main 分支，.eng 在这里）+ 一个 linked worktree（feat 分支，比 main 多一个提交）。
 * 主工作区留一个未提交的文件（dirty）；worktree 保持干净。sub 是 worktree 里的一个空子目录。
 */
function setupWorktree(t) {
  const ctx = setup(t, { git: true });
  addTask(ctx, 'T1');
  const mainHead = revParse(ctx.p.root, 'HEAD');
  const wtPath = ctx.p.scratch('wt-feat');
  ctx.p.git(['worktree', 'add', '-q', '-b', 'feat', wtPath]);
  fs.writeFileSync(path.join(wtPath, 'feat.txt'), 'feat\n');
  gitIn(wtPath, ['add', 'feat.txt']);
  gitIn(wtPath, ['commit', '-q', '-m', 'feat 分支上的提交']);
  const wtHead = revParse(wtPath, 'HEAD');
  ctx.p.write('main-only.txt', '主工作区里没提交的改动\n');
  const subPath = path.join(wtPath, 'pkg', 'sub');
  fs.mkdirSync(subPath, { recursive: true });

  assert.notEqual(wtHead, mainHead, '准备阶段：两个工作树的 HEAD 应不同');
  assert.equal(gitIn(wtPath, ['status', '--porcelain']).stdout.trim(), '', '准备阶段：worktree 应是干净的');
  assert.notEqual(ctx.p.git(['status', '--porcelain']).stdout.trim(), '', '准备阶段：主工作区应有未提交的改动');
  return { ctx, wt: real(wtPath), sub: real(subPath), mainHead, wtHead };
}

/** 在 dir 里不带 --root 执行 eng（根目录由被测程序按规格 §1 自己找：Git 主工作区）。 */
const runAt = (ctx, dir, args) => runEngAt(dir, args, { json: true, env: ctx.env() });

test('#8 在 linked worktree 的子目录里不带 --cwd 执行 test run：命令在该工作树的根目录执行，git_head / dirty 取该工作树，记录带 worktree 字段，状态仍写主工作区的 .eng', (t) => {
  const { ctx, wt, sub, wtHead } = setupWorktree(t);
  const out = ctx.p.scratch('cwd-wt.json');

  const res = runAt(ctx, sub, ['test', 'run', '--task', 'T1', '--suite', 'wt', '--', process.execPath, ctx.probe(), 'argv', out]);
  const run = okData(res, '#8：在 worktree 的子目录里执行 test run').run;
  assert.ok(isObject(run), `规格 §6：test run --json 的 data 应为 {run:TestRun}${describeRun(res)}`);
  assert.ok(fs.existsSync(out), `#8：test run 应真的执行 -- 之后的命令${describeRun(res)}`);

  assert.equal(
    real(JSON.parse(fs.readFileSync(out, 'utf8')).cwd),
    wt,
    '#8（总控决定 2）：默认工作目录是调用者所在的工作树根（worktree 根目录），不是主工作区，也不是调用者所在的子目录',
  );
  assert.ok(
    sameHead(run.git_head, wtHead),
    `#8（总控决定 2）：git_head 应取调用者所在的工作树（feat 分支上的 ${wtHead}），不是主工作区的 HEAD；实际 ${brief(run.git_head)}`,
  );
  assert.equal(run.dirty, false, '#8（总控决定 2）：dirty 应取调用者所在的工作树（worktree 是干净的，有改动的是主工作区）');
  assert.equal(typeof run.worktree, 'string', `#8（总控决定 2）：TestRun 应带 worktree 字段，实际 ${brief(run)}`);
  assert.equal(resolveIn(ctx.p.root, run.worktree), wt, `#8：worktree 字段应指向调用者所在的工作树，实际 ${brief(run.worktree)}`);
  assert.equal(resolveIn(ctx.p.root, run.cwd), wt, `#8：TestRun.cwd 应指向命令实际的工作目录（worktree 根目录），实际 ${brief(run.cwd)}`);

  assert.ok(ctx.p.exists(`.eng/evidence/${run.id}.log`), '#8（总控决定 2）：证据日志仍写进主工作区的 .eng/evidence');
  assert.ok(!fs.existsSync(path.join(wt, '.eng')), '#8：状态目录仍是主工作区的 .eng，不应在 worktree 里另建');
  const listed = listRuns(ctx).find((r) => r.id === run.id);
  assert.ok(listed, `#8：在主工作区执行 test list 应能查到 ${run.id}`);
  assert.ok(sameHead(listed.git_head, wtHead), `#8：状态里记下的 git_head 也应是 worktree 的提交，实际 ${brief(listed.git_head)}`);
});

test('#8 在 worktree 根目录里带 --cwd 指到 worktree 的子目录：命令在该子目录执行，git_head 仍取该工作树，worktree 有未提交改动时 dirty=true', (t) => {
  const { ctx, wt, sub, wtHead } = setupWorktree(t);
  fs.writeFileSync(path.join(wt, 'wt-untracked.txt'), 'worktree 里没提交的文件\n');
  const out = ctx.p.scratch('cwd-sub.json');

  const res = runAt(ctx, wt, ['test', 'run', '--task', 'T1', '--suite', 'wt', '--cwd', sub, '--', process.execPath, ctx.probe(), 'argv', out]);
  const run = okData(res, '#8：在 worktree 根目录里带 --cwd 执行 test run').run;
  assert.ok(isObject(run), `规格 §6：test run --json 的 data 应为 {run:TestRun}${describeRun(res)}`);
  assert.equal(real(JSON.parse(fs.readFileSync(out, 'utf8')).cwd), sub, '规格 §6：--cwd <dir> 指定命令的工作目录');
  assert.ok(
    sameHead(run.git_head, wtHead),
    `#8（总控决定 2）：带 --cwd 时 git_head 也应取调用者所在的工作树（${wtHead}），实际 ${brief(run.git_head)}`,
  );
  assert.equal(run.dirty, true, '#8（总控决定 2）：worktree 里有未提交的文件，dirty 应为 true');
  assert.equal(typeof run.worktree, 'string', `#8（总控决定 2）：TestRun 应带 worktree 字段，实际 ${brief(run)}`);
  assert.equal(resolveIn(ctx.p.root, run.worktree), wt, `#8：worktree 字段应指向调用者所在的工作树，实际 ${brief(run.worktree)}`);
});

test('#8 在主工作区里执行 test run：TestRun.worktree 记 "."', (t) => {
  const ctx = setup(t, { git: true });
  addTask(ctx, 'T1');
  const { run } = probeRunOk(ctx, 'T1', 'unit', ['say', 'main-worktree']);
  assert.equal(run.worktree, '.', `#8（总控决定 2）：主工作区里跑的测试，TestRun.worktree 记 "."，实际 ${brief(run.worktree)}`);
  const listed = listRuns(ctx).find((r) => r.id === run.id);
  assert.equal(listed?.worktree, '.', '#8：状态里的记录同样带 worktree="."（由事件重放得到）');
});

// ---------------------------------------------------------------------------
// #9 #16 #24：test run 的超时（总控决定 1）
//
// 几个场景并发执行，各自等真实时间。为了量时长准确，所有同步的准备工作（建项目、加任务）都在 before 里做完，
// 用例里只做异步的事（起 eng、等它退出、看心跳），不让一个用例的同步调用卡住别的用例的计时。
// 宽限期“几秒”按不超过 5 秒估计，留足余量：SIGTERM 能杀掉的场景要求 10 秒内退出，要靠 SIGKILL 的场景要求 13 秒内退出；
// 挂住的探针都至少活 15 秒，修复前 eng 要等它们自己结束才退出，会被保险定时器强行结束。
// ---------------------------------------------------------------------------

/** 断言探针确实跑起来过（心跳文件非空），而且现在已经死了（800 毫秒内心跳文件不再变长）。 */
async function assertProbeDead(beat, message) {
  const size = () => (fs.existsSync(beat) ? fs.statSync(beat).size : 0);
  assert.ok(size() > 0, `前提：被测命令里的探针应已启动并写过心跳（${path.basename(beat)}）`);
  const before = size();
  await pause(800);
  assert.equal(size(), before, message);
}

/**
 * 异步执行 test run --task T1 --suite timeout [extra…] -- <command…>（带 --json），量出 eng 进程从启动到退出的真实时长。
 * guardMs 是用例的保险：到点还没退出就强行结束 eng（结果里 timedOut=true），不让用例挂住。
 */
async function timedTestRun(c, extra, command, guardMs) {
  const args = ['test', 'run', '--task', 'T1', '--suite', 'timeout', ...extra, '--', ...command];
  const t0 = Date.now();
  const res = await spawnEng(c.ctx.p.root, args, { json: true, env: c.ctx.env(), timeout: guardMs }).done;
  return { res, ms: Date.now() - t0 };
}

/** 异步执行一条读命令（带 --json），返回与 runEng 同形状的结果。 */
const runAsync = (c, args) => spawnEng(c.ctx.p.root, args, { json: true, env: c.ctx.env({}, { hold: true }) }).done;

/** 断言 eng 按时退出、超时记成 result=timeout 的失败记录（规格 §6、总控决定 1），返回 run。 */
async function assertTimedOut(c, { res, ms }, limitMs, id) {
  assert.ok(
    !res.timedOut,
    `${id}（总控决定 1）：超时后 eng 应写完记录按时退出；实际过了 ${ms} 毫秒仍未退出，被用例的保险强行结束${describeRun(res)}`,
  );
  assert.ok(ms <= limitMs, `${id}（总控决定 1）：eng 应在 ${limitMs} 毫秒内退出，实际用了 ${ms} 毫秒${describeRun(res)}`);
  assert.equal(res.code, 1, `${id}（规格 §6）：超时算没成功，test run 退出码应为 1${describeRun(res)}`);
  const run = findRun(res.json);
  assert.ok(run !== null, `规格 §6：--json 时 stdout 应只有一个含 run 的 JSON 文档${describeRun(res)}`);
  assert.equal(run.result, 'timeout', `${id}（规格 §6 / 总控决定 1）：超时的运行 result 应为 timeout，实际 ${brief(run.result)}`);
  assert.notEqual(run.exit_code, 0, `${id}：超时的运行不许记 exit_code=0，实际 ${brief(run.exit_code)}`);
  const listed = collectRuns((await runAsync(c, ['test', 'list'])).json).find((r) => r.id === run.id);
  assert.equal(listed?.result, 'timeout', `${id}：状态里的记录 result 也应为 timeout，实际 ${brief(listed)}`);
  return run;
}

describe('#9 #16 #24 test run --timeout（几个场景并发执行）', { concurrency: true }, () => {
  /** 场景名 → {ctx, beat, probe}；ctx 不登记清理，由 after 统一清理。 */
  const cases = {};
  const NAMES = ['direct', 'grandchild', 'background', 'grandchildIgnoreTerm', 'directIgnoreTerm'];

  before(() => {
    for (const name of NAMES) {
      const ctx = makeCtx();
      cases[name] = { ctx };
      addTask(ctx, 'T1');
      const dir = ctx.p.scratch('beats');
      fs.mkdirSync(dir, { recursive: true });
      cases[name].beat = path.join(dir, `${name}.beat`);
      cases[name].probe = ctx.probe();
    }
  });

  after(() => {
    for (const c of Object.values(cases)) c.ctx.p.cleanup();
  });

  test('#16 超时路径：直接子进程挂住 → result=timeout、退出码 1、按时返回（不会记成 pass），子进程被杀', async () => {
    const c = cases.direct;
    const r = await timedTestRun(c, ['--timeout', '1'], [process.execPath, c.probe, 'hang', '20', c.beat], 14_000);
    await assertTimedOut(c, r, 10_000, '#16');
    await assertProbeDead(c.beat, '#16（总控决定 1）：超时后被测命令应被杀掉，不应继续运行');
  });

  test('#9 #24 孙进程占着输出管道（sh -c 包一层）：超时后杀掉整个进程组，eng 写完记录按时退出', async () => {
    const c = cases.grandchild;
    const script = `${shq(process.execPath)} ${shq(c.probe)} hang 20 ${shq(c.beat)}; echo after-hang`;
    const r = await timedTestRun(c, ['--timeout', '1'], [script], 14_000);
    const run = await assertTimedOut(c, r, 10_000, '#9 #24');
    await assertProbeDead(c.beat, '#9（总控决定 1）：超时后应杀掉整个进程组，孙进程不应继续运行（成为孤儿）');
    const log = fs.readFileSync(c.ctx.p.abs(`.eng/${run.log}`), 'utf8');
    assert.ok(log.includes('hang-started'), `规格 §6：超时之前的输出应照常留在证据日志里，实际 ${brief(log)}`);
  });

  test('#24 命令自己已成功退出、只留下占着管道的后台进程：以子进程的 exit 为准记 pass、退出码 0，不等后台进程', async () => {
    const c = cases.background;
    const script = `${shq(process.execPath)} ${shq(c.probe)} hang 15 ${shq(c.beat)} & echo tests-passed; exit 0`;
    const { res, ms } = await timedTestRun(c, ['--timeout', '30'], [script], 12_000);
    assert.ok(
      !res.timedOut,
      `#24（总控决定 1）：命令已经退出，eng 不应等后台进程的管道；实际过了 ${ms} 毫秒仍未退出，被用例的保险强行结束${describeRun(res)}`,
    );
    assert.ok(ms <= 8_000, `#24（总控决定 1）：命令退出之后只再等很短时间收尾输出，eng 应在 8000 毫秒内退出，实际用了 ${ms} 毫秒${describeRun(res)}`);
    assert.equal(res.code, 0, `#24（规格 §6）：命令以 0 退出，test run 退出码应为 0${describeRun(res)}`);
    const run = findRun(res.json);
    assert.ok(run !== null, `规格 §6：--json 时 stdout 应只有一个含 run 的 JSON 文档${describeRun(res)}`);
    assert.equal(run.result, 'pass', `#24（总控决定 1）：结果以子进程的 exit 事件为准，命令以 0 退出应记 pass，实际 ${brief(run.result)}`);
    assert.equal(run.exit_code, 0, `#24：TestRun.exit_code 应为命令的退出码 0，实际 ${brief(run.exit_code)}`);
    const log = fs.readFileSync(c.ctx.p.abs(`.eng/${run.log}`), 'utf8');
    assert.ok(log.includes('tests-passed'), `#24（总控决定 1）：exit 之后的收尾应把命令退出前的输出收进证据日志，实际 ${brief(log)}`);
    // 前提：后台探针确实起来了（它要活 15 秒，所以 eng 退出时它还占着管道）；最多等 3 秒看到它的心跳。
    let started = false;
    for (let i = 0; i < 30 && !started; i += 1) {
      started = fs.existsSync(c.beat) && fs.statSync(c.beat).size > 0;
      if (!started) await pause(100);
    }
    assert.ok(started, '前提：命令留下的后台探针应已启动并写过心跳');
  });

  test('#9（总控决定 1）孙进程忽略 SIGTERM：宽限之后对整个进程组发 SIGKILL，孙进程被杀，eng 按时退出', async () => {
    const c = cases.grandchildIgnoreTerm;
    const script = `${shq(process.execPath)} ${shq(c.probe)} hang 30 ${shq(c.beat)} ignore-term; echo after-hang`;
    const r = await timedTestRun(c, ['--timeout', '1'], [script], 18_000);
    await assertTimedOut(c, r, 13_000, '#9');
    await assertProbeDead(c.beat, '#9（总控决定 1）：SIGTERM 宽限之后应对整个进程组发 SIGKILL，忽略 SIGTERM 的孙进程也不应继续运行');
  });

  test('#9（总控决定 1）直接子进程忽略 SIGTERM：宽限之后发 SIGKILL，eng 按时退出、记 timeout', async () => {
    const c = cases.directIgnoreTerm;
    const r = await timedTestRun(c, ['--timeout', '1'], [process.execPath, c.probe, 'hang', '30', c.beat, 'ignore-term'], 18_000);
    await assertTimedOut(c, r, 13_000, '#9');
    await assertProbeDead(c.beat, '#9（总控决定 1）：忽略 SIGTERM 的子进程在宽限之后应被 SIGKILL');
  });
});
