// tools/eng/tests/eng18-remote-claims.test.mjs
//
// ENG-18 独立验收测试（J2-03，测试作者不负责实现）：跨分支领取锁（eng-claims）。
// 期望值只来自 docs/engineering/ENG-STATE-SPEC.md 的 §5.1 与 §4.2（next / task claim 的新选项）。
//
// 约定：
// - 黑盒：只通过命令行、临时仓库里的 Git 引用与 .eng/ 文件观察行为。
// - 环境全部建在系统临时目录内：一个 bare 仓库当 origin，工作区 A（makeProject 建的 proj）推送 main，
//   再 clone 出工作区 B；A 在 claude/a 分支，B 在 claude/b 分支，模拟两个云端会话。
//   绝不读写真实项目的 .git/.eng，也不访问网络：origin 是本地路径；已开 PR 一律经 ENG_OPEN_PRS_FILE 夹具读取，
//   并去掉 GH_TOKEN / GITHUB_TOKEN，避免落到 gh api 或 REST。
// - 时间用 ENG_NOW（atSec）控制，同一用例里不往回拨。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import {
  atSec,
  configRepo,
  describeRun,
  expectError,
  gitIn,
  makeProject,
  okData,
  runEng,
  spawnEng,
} from './helpers.mjs';

const CLAIMS_BRANCH = 'eng-claims';
const SIX_HOURS = 21600;

const idOf = (x) => (typeof x === 'string' ? x : (x?.id ?? x?.task ?? null));
const ids = (list) => (Array.isArray(list) ? list.map(idOf) : []);
const brief = (v, n = 1200) => JSON.stringify(v ?? null).slice(0, n);

/** 不让 PR 查询落到 gh / 网络：每个工作区都带 ENG_OPEN_PRS_FILE，并去掉 GitHub 令牌。 */
const NET_OFF = { GH_TOKEN: undefined, GITHUB_TOKEN: undefined, ENG_GITHUB_REPO: undefined };

/**
 * 搭环境：A 工作区 init + task add（T1、T2、T3 就绪；T4 依赖 T1）→ 提交 → 推到 bare 的 main；
 * clone 出 B；A 切 claude/a，B 切 claude/b。
 */
function setup(t, { clone = true } = {}) {
  const p = makeProject({ git: true, init: true });
  t.after(p.cleanup);
  for (const [id, extra] of [['T1', []], ['T2', []], ['T3', []], ['T4', ['--deps', 'T1']]]) {
    okData(p.run(['task', 'add', '--id', id, '--title', `任务 ${id}`, ...extra]), `task add ${id}`);
  }
  p.commitAll('eng state');
  const bare = p.scratch('origin.git');
  gitIn(p.base, ['init', '-q', '--bare', '-b', 'main', bare]);
  p.git(['remote', 'add', 'origin', bare]);
  p.git(['push', '-q', 'origin', 'main']);

  const prs = p.scratch('prs.json');
  fs.writeFileSync(prs, '[]\n');
  const setPrs = (list) => fs.writeFileSync(prs, `${JSON.stringify(list)}\n`);

  let wsB = null;
  if (clone) {
    wsB = p.scratch('wsB');
    gitIn(p.base, ['clone', '-q', bare, wsB]);
    configRepo(wsB);
    gitIn(wsB, ['checkout', '-q', '-b', 'claude/b']);
  }
  p.git(['checkout', '-q', '-b', 'claude/a']);

  const envA = (sec, extra) => ({ ENG_NOW: atSec(sec), ENG_SESSION: 'sess-a', ENG_ACTOR: 'agent-a', ENG_OPEN_PRS_FILE: prs, ...NET_OFF, ...extra });
  const envB = (sec, extra) => ({ ENG_NOW: atSec(sec), ENG_SESSION: 'sess-b', ENG_ACTOR: 'agent-b', ENG_OPEN_PRS_FILE: prs, ...NET_OFF, ...extra });
  const A = (args, sec = 0, extra = {}) => runEng(p.root, args, { json: true, env: envA(sec, extra) });
  const B = (args, sec = 0, extra = {}) => runEng(wsB, args, { json: true, env: envB(sec, extra) });

  /** bare 仓库 eng-claims 分支上的 claims.json；分支或文件不存在时返回 null。 */
  const remoteDoc = () => {
    const r = gitIn(bare, ['show', `refs/heads/${CLAIMS_BRANCH}:claims.json`], { check: false });
    if (r.code !== 0) return null;
    return JSON.parse(r.stdout);
  };
  const remoteClaim = (id) => {
    const d = remoteDoc();
    return d && d.claims && Object.hasOwn(d.claims, id) ? d.claims[id] : null;
  };
  const branchHead = () => {
    const r = gitIn(bare, ['rev-parse', '--verify', '-q', `refs/heads/${CLAIMS_BRANCH}`], { check: false });
    return r.code === 0 ? r.stdout.trim() : null;
  };
  return { p, bare, wsB, A, B, envA, envB, prs, setPrs, remoteDoc, remoteClaim, branchHead };
}

const taskStatus = (res) => okData(res, 'task show').task.status;

// ---------------------------------------------------------------------------
// 1. 跨分支互斥
// ---------------------------------------------------------------------------

test('1 A 分支领取 T1 → eng-claims 登记；B 分支再领 T1 → 4 claimed_elsewhere，--steal 也不行，B 本地仍就绪', (t) => {
  const s = setup(t);
  assert.equal(s.branchHead(), null, '准备：领取前 bare 里不应已有 eng-claims 分支');

  const a = okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), 'A task claim T1');
  assert.equal(a.task?.status, 'in_progress', `A 本地应进入 in_progress ${brief(a)}`);

  assert.ok(s.branchHead(), 'bare 里应出现 eng-claims 分支（§5.1）');
  const tree = gitIn(s.bare, ['ls-tree', '--name-only', `refs/heads/${CLAIMS_BRANCH}`]).stdout.trim().split('\n').sort();
  assert.deepEqual(tree, ['README.md', 'claims.json'], 'eng-claims 分支只应有 README.md 和 claims.json（§5.1）');
  const doc = s.remoteDoc();
  assert.equal(doc.version, 1, `claims.json 的 version 应为 1 ${brief(doc)}`);
  const c = s.remoteClaim('T1');
  assert.ok(c, `claims.json 应记着 T1 ${brief(doc)}`);
  assert.equal(c.task, 'T1');
  assert.equal(c.agent, 'agent-a');
  assert.equal(c.branch, 'claude/a', '领取记录的 branch 应是领取者当时的工作分支');
  assert.equal(c.session, 'sess-a');
  assert.equal(c.claimed_at, atSec(0));
  assert.equal(c.heartbeat_at, atSec(0));
  assert.equal(c.ttl_sec, SIX_HOURS, 'ttl_sec 默认 21600');
  assert.ok('actor' in c, `Claim 应带 actor 字段 ${brief(c)}`);

  const headBefore = s.branchHead();
  const b = s.B(['task', 'claim', 'T1', '--agent', 'agent-b'], 60);
  expectError(b, 4, 'claimed_elsewhere', 'B task claim T1');
  assert.equal(taskStatus(s.B(['task', 'show', 'T1'], 61)), 'ready', 'B 被拒后本地 T1 应仍是 ready');

  const st = s.B(['task', 'claim', 'T1', '--agent', 'agent-b', '--steal'], 62);
  expectError(st, 4, 'claimed_elsewhere', 'B task claim T1 --steal');
  assert.equal(taskStatus(s.B(['task', 'show', 'T1'], 63)), 'ready', 'B 带 --steal 被拒后本地 T1 应仍是 ready');

  const after = s.remoteClaim('T1');
  assert.equal(after.branch, 'claude/a', 'B 被拒后 T1 的领取应仍属 claude/a');
  assert.equal(after.agent, 'agent-a');
  assert.equal(s.branchHead(), headBefore, 'B 被拒时不应往 eng-claims 推新提交');
});

test('1b 自己的领取只按工作分支判定：别的分支用同一 Agent 名也算别人的，改不了也撤不掉', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), 'A task claim T1');
  const head = s.branchHead();
  expectError(s.B(['task', 'claim', 'T1', '--agent', 'agent-a'], 60), 4, 'claimed_elsewhere', 'B 分支以同名 agent-a 领 T1');
  assert.equal(taskStatus(s.B(['task', 'show', 'T1'], 61)), 'ready', 'B 被拒后本地 T1 应仍是 ready');
  let c = s.remoteClaim('T1');
  assert.equal(c?.branch, 'claude/a', '远端记录应仍属 claude/a');
  assert.equal(c.heartbeat_at, atSec(0), 'B 不应替 A 续期');
  assert.equal(s.branchHead(), head, 'B 被拒时不应往 eng-claims 推新提交');

  // B 用 agent-a 执行 task release（本地是否成功规格未写，这里只看远端）：撤不掉 A 的领取
  s.B(['task', 'release', 'T1', '--agent', 'agent-a', '--to', 'ready'], 70);
  c = s.remoteClaim('T1');
  assert.equal(c?.branch, 'claude/a', 'B 的 task release 不应撤掉 A 分支的领取');

  expectError(s.B(['claims', 'release', 'T1', '--agent', 'agent-a'], 80), 4, 'claimed_elsewhere', 'B 用 agent-a 执行 claims release');
  assert.equal(s.remoteClaim('T1')?.branch, 'claude/a', 'B 的 claims release 不应撤掉 A 分支的领取');
});

test('1c 游离 HEAD 时按 Agent 判定也只认没有分支的记录：有分支的同名 Agent 领取仍算别人的', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), 'A task claim T1');
  gitIn(s.wsB, ['checkout', '-q', '--detach']);
  expectError(s.B(['task', 'claim', 'T1', '--agent', 'agent-a'], 60), 4, 'claimed_elsewhere', '游离 HEAD 下以同名 agent-a 领 T1');
  assert.equal(s.remoteClaim('T1')?.branch, 'claude/a');
});

// ---------------------------------------------------------------------------
// 2. 续期
// ---------------------------------------------------------------------------

test('2 同一分支重复领取是续期：claimed_at 不变、heartbeat_at 更新', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), '第一次领取');
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a'], 600), '同一分支重复领取');
  const c = s.remoteClaim('T1');
  assert.equal(c.claimed_at, atSec(0), 'claimed_at 应保持第一次领取的时间');
  assert.equal(c.heartbeat_at, atSec(600), 'heartbeat_at 应更新为现在');
  assert.equal(c.branch, 'claude/a');
  assert.equal(Object.keys(s.remoteDoc().claims).length, 1, '续期不应多出别的领取');
});

test('2b claims renew 把本分支未过期领取的心跳记为现在', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), '领取');
  okData(s.A(['claims', 'renew'], 3600), 'claims renew');
  const c = s.remoteClaim('T1');
  assert.equal(c.claimed_at, atSec(0));
  assert.equal(c.heartbeat_at, atSec(3600), 'claims renew 后心跳应为现在');
});

test('2c checkpoint save 在本分支领取心跳超过 30 分钟时自动续期', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), '领取');
  const cp = s.A(['checkpoint', 'save', '--note', 'eng18 自动续期'], 31 * 60);
  okData(cp, 'checkpoint save');
  assert.equal(s.remoteClaim('T1').heartbeat_at, atSec(31 * 60), 'checkpoint save 之后应顺带续期（心跳 > 30 分钟）');
});

// ---------------------------------------------------------------------------
// 3. next 的过滤
// ---------------------------------------------------------------------------

test('3 B 上 next 去掉 T1 并在 taken 里给出（via claim）；--local 不查远端；同分支不因自己的领取过滤', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), 'A 领取 T1');

  const n = okData(s.B(['next'], 60), 'B next');
  assert.ok(!ids(n.ready).includes('T1'), `B 的 next.ready 不应含 T1 ${brief(n)}`);
  assert.ok(ids(n.ready).includes('T2'), `B 的 next.ready 应含 T2 ${brief(n)}`);
  assert.ok(Array.isArray(n.taken), `启用 §5.1 时 next 应带 taken 数组 ${brief(n)}`);
  const tk = n.taken.find((x) => x.id === 'T1');
  assert.ok(tk, `taken 应含 T1 ${brief(n.taken)}`);
  assert.equal(tk.via, 'claim');
  assert.ok(n.remote && typeof n.remote === 'object', `启用 §5.1 时 next 应带 remote 对象 ${brief(n)}`);
  assert.equal(n.remote.branch, 'claude/b');
  assert.equal(n.remote.claims_checked, true);
  assert.equal(n.remote.prs_checked, true);
  assert.deepEqual(n.remote.warnings, [], `一切可读时不应有警告 ${brief(n.remote)}`);

  const l = okData(s.B(['next', '--local'], 61), 'B next --local');
  assert.ok(ids(l.ready).includes('T1'), `next --local 不查远端，T1 应在就绪里 ${brief(l)}`);

  // 同一分支名的另一个工作区（例如同一会话重新克隆）：T1 是自己的领取，不过滤
  const wsC = s.p.scratch('wsC');
  gitIn(s.p.base, ['clone', '-q', s.bare, wsC]);
  configRepo(wsC);
  gitIn(wsC, ['checkout', '-q', '-b', 'claude/a']);
  const c = okData(runEng(wsC, ['next'], { json: true, env: s.envA(62, { ENG_SESSION: 'sess-c' }) }), 'claude/a 分支另一工作区 next');
  assert.ok(ids(c.ready).includes('T1'), `本分支（claude/a）自己的领取不应被过滤 ${brief(c)}`);
  assert.ok(!(c.taken ?? []).some((x) => x.id === 'T1'), `taken 不应含自己的领取 ${brief(c.taken)}`);
});

// ---------------------------------------------------------------------------
// 4. 过期
// ---------------------------------------------------------------------------

test('4 过期：超过 6 小时后 B 能领 T1，prev 记原领取者；恰好 6 小时还不算过期', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), 'A 领取 T1');

  expectError(s.B(['task', 'claim', 'T1', '--agent', 'agent-b'], SIX_HOURS), 4, 'claimed_elsewhere', '恰好 6 小时（now - heartbeat = ttl）不算过期');

  const n = okData(s.B(['next'], SIX_HOURS + 1), 'B next（已过期）');
  assert.ok(ids(n.ready).includes('T1'), `过期的领取不应过滤 next ${brief(n)}`);

  const b = okData(s.B(['task', 'claim', 'T1', '--agent', 'agent-b'], SIX_HOURS + 1), 'B 在过期后领取 T1');
  assert.equal(b.task?.status, 'in_progress');
  const c = s.remoteClaim('T1');
  assert.equal(c.branch, 'claude/b');
  assert.equal(c.agent, 'agent-b');
  assert.equal(c.claimed_at, atSec(SIX_HOURS + 1), '接手是新的领取');
  assert.ok(c.prev, `接手过期领取时应记 prev ${brief(c)}`);
  const prev = JSON.stringify(c.prev);
  assert.ok(prev.includes('agent-a') || prev.includes('claude/a'), `prev 应写明原领取者 ${prev}`);

  expectError(s.A(['task', 'claim', 'T1', '--agent', 'agent-a'], SIX_HOURS + 2), 4, 'claimed_elsewhere', '原领取者回来再领：已被 B 接手');
});

test('4b --claim-ttl 自定义领取有效期', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a', '--claim-ttl', '60']), 'A 领取 T1（--claim-ttl 60）');
  assert.equal(s.remoteClaim('T1').ttl_sec, 60, 'claims.json 应记 ttl_sec=60');
  expectError(s.B(['task', 'claim', 'T1', '--agent', 'agent-b'], 60), 4, 'claimed_elsewhere', '60 秒时未过期');
  okData(s.B(['task', 'claim', 'T1', '--agent', 'agent-b'], 61), '61 秒时已过期，B 可接手');
  assert.equal(s.remoteClaim('T1').branch, 'claude/b');
});

test('4c --claim-ttl 0：领取立即过期（now - heartbeat_at > 0 即放弃），第 1 秒别的分支就能接手', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a', '--claim-ttl', '0']), 'A 领取 T1（--claim-ttl 0）');
  assert.equal(s.remoteClaim('T1')?.ttl_sec, 0, 'claims.json 应记 ttl_sec=0');
  okData(s.B(['task', 'claim', 'T1', '--agent', 'agent-b'], 1), '第 1 秒 B 可接手');
  const c = s.remoteClaim('T1');
  assert.equal(c.branch, 'claude/b');
  assert.ok(JSON.stringify(c.prev ?? null).includes('agent-a'), `prev 应写明原领取者 ${brief(c)}`);
});

// ---------------------------------------------------------------------------
// 5. release
// ---------------------------------------------------------------------------

test('5 A task release T1 后 eng-claims 里 T1 消失，B 能领', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), 'A 领取 T1');
  okData(s.A(['task', 'release', 'T1', '--agent', 'agent-a', '--to', 'ready'], 60), 'A 释放 T1');
  assert.equal(s.remoteClaim('T1'), null, `release 后 eng-claims 里不应再有 T1 ${brief(s.remoteDoc())}`);
  okData(s.B(['task', 'claim', 'T1', '--agent', 'agent-b'], 120), 'B 领 T1');
  assert.equal(s.remoteClaim('T1').branch, 'claude/b');
});

// ---------------------------------------------------------------------------
// 6. 本地认领失败时撤掉远端领取
// ---------------------------------------------------------------------------

test('6 本地认领失败（依赖未通过）时 eng-claims 不留领取', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T2', '--agent', 'agent-a']), '准备：先让 eng-claims 分支存在');
  const r = s.B(['task', 'claim', 'T4', '--agent', 'agent-b'], 60);
  assert.notEqual(r.code, 0, `T4 依赖 T1 未通过，本地认领应失败 ${describeRun(r)}`);
  assert.equal(r.json?.ok, false);
  assert.equal(s.remoteClaim('T4'), null, `本地认领失败后 eng-claims 里不应留有 T4 ${brief(s.remoteDoc())}`);
  assert.ok(s.remoteClaim('T2'), '别的领取不受影响');
  assert.notEqual(taskStatus(s.B(['task', 'show', 'T4'], 61)), 'in_progress');
});

test('6b 本地认领失败（任务不是就绪：已 blocked）时 eng-claims 不留领取', (t) => {
  const s = setup(t);
  okData(s.B(['task', 'block', 'T3', '--reason', '本地阻塞']), 'B 本地 block T3');
  const r = s.B(['task', 'claim', 'T3', '--agent', 'agent-b'], 60);
  assert.notEqual(r.code, 0, `blocked 的任务不能认领 ${describeRun(r)}`);
  assert.equal(s.remoteClaim('T3'), null, `eng-claims 里不应留有 T3 ${brief(s.remoteDoc())}`);
  // A 照常能领 T3
  okData(s.A(['task', 'claim', 'T3', '--agent', 'agent-a'], 120), 'A 领 T3');
});

test('6c 不存在的任务不应在 eng-claims 占位', (t) => {
  const s = setup(t);
  const r = s.A(['task', 'claim', 'NOPE', '--agent', 'agent-a']);
  expectError(r, 1, 'not_found', 'claim 不存在的任务');
  assert.equal(s.remoteClaim('NOPE'), null);
});

// ---------------------------------------------------------------------------
// 7. 已开 PR 过滤
// ---------------------------------------------------------------------------

test('7 已开 PR 过滤：别的分支标题含 [T2] → next 去掉 T2（via pr）；本分支的 PR、XR-T2 不算', (t) => {
  const s = setup(t);
  s.setPrs([{ number: 41, title: '[T2] 实现任务二', head: { ref: 'claude/other' }, draft: true }]);
  const n = okData(s.B(['next']), 'B next');
  assert.ok(!ids(n.ready).includes('T2'), `别的分支已开 PR 的 T2 应被去掉 ${brief(n)}`);
  const tk = (n.taken ?? []).find((x) => x.id === 'T2');
  assert.ok(tk, `taken 应含 T2 ${brief(n.taken)}`);
  assert.equal(tk.via, 'pr');
  assert.ok(ids(n.ready).includes('T1') && ids(n.ready).includes('T3'), '其它任务照常');

  const l = okData(s.B(['next', '--local']), 'B next --local');
  assert.ok(ids(l.ready).includes('T2'), '--local 跳过 PR 检查');

  s.setPrs([{ number: 42, title: '[T2] 本分支的 PR', head: { ref: 'claude/b' } }]);
  const own = okData(s.B(['next'], 1), 'B next（PR 在本分支）');
  assert.ok(ids(own.ready).includes('T2'), `本分支的 PR 不过滤 ${brief(own)}`);

  s.setPrs([
    { number: 43, title: 'XR-T2 交叉评审', head: { ref: 'claude/other' } },
    { number: 44, title: 'T2x 与 T2-B 与 AT2 都不算', head: { ref: 'claude/other2' } },
  ]);
  const xr = okData(s.B(['next'], 2), 'B next（XR-T2 标题）');
  assert.ok(ids(xr.ready).includes('T2'), `标题 "XR-T2 ..."、"T2x"、"T2-B" 都不算 T2 ${brief(xr)}`);
  assert.ok(!(xr.taken ?? []).some((x) => x.id === 'T2'));

  s.setPrs([{ number: 45, title: 'feat: T3 and T1 (T2)', head: { ref: 'claude/other' } }]);
  const multi = okData(s.B(['next'], 3), 'B next（一个 PR 写多个编号）');
  for (const id of ['T1', 'T2', 'T3']) assert.ok(!ids(multi.ready).includes(id), `${id} 在别的分支 PR 标题里，应去掉 ${brief(multi)}`);
});

test('7b ENG_OPEN_PRS_FILE 读不到时只警告不报错，列表照常', (t) => {
  const s = setup(t);
  const n = okData(s.B(['next'], 0, { ENG_OPEN_PRS_FILE: s.p.scratch('no-such-prs.json') }), 'B next（PR 文件不存在）');
  assert.ok(['T1', 'T2', 'T3'].every((id) => ids(n.ready).includes(id)), `列表应照常 ${brief(n)}`);
  assert.equal(n.remote?.prs_checked, false, 'PR 没查成时 prs_checked 应为 false');
  assert.ok(Array.isArray(n.remote?.warnings) && n.remote.warnings.length > 0, `应在 remote.warnings 里警告 ${brief(n.remote)}`);
});

test('7c 可接续列表（interrupted）同样按 PR 过滤', (t) => {
  const s = setup(t);
  okData(s.B(['task', 'claim', 'T2', '--agent', 'agent-b', '--no-remote-claim']), 'B 本地领 T2');
  okData(s.B(['task', 'release', 'T2', '--agent', 'agent-b', '--to', 'interrupted'], 10), 'B 释放 T2 为 interrupted');
  const before = okData(s.B(['next'], 20), 'B next（无 PR）');
  assert.ok(ids(before.resumable).includes('T2'), `准备：T2 应在可接续列表 ${brief(before)}`);
  s.setPrs([{ number: 50, title: 'fix [T2]', head: { ref: 'claude/other' } }]);
  const after = okData(s.B(['next'], 30), 'B next（别的分支 PR 含 T2）');
  assert.ok(!ids(after.resumable).includes('T2'), `可接续列表也应去掉 T2 ${brief(after)}`);
});

// ---------------------------------------------------------------------------
// 8. 并发
// ---------------------------------------------------------------------------

async function race(s, id, sec) {
  const pa = spawnEng(s.p.root, ['task', 'claim', id, '--agent', 'agent-a'], { json: true, env: s.envA(sec) });
  const pb = spawnEng(s.wsB, ['task', 'claim', id, '--agent', 'agent-b'], { json: true, env: s.envB(sec) });
  const [ra, rb] = await Promise.all([pa.done, pb.done]);
  const results = [ra, rb];
  const ok = results.filter((r) => r.code === 0 && r.json?.ok === true);
  const lost = results.filter((r) => r.code !== 0);
  assert.equal(ok.length, 1, `两个工作区同时领 ${id}，应恰好一个成功${results.map(describeRun).join('')}`);
  assert.equal(lost.length, 1);
  expectError(lost[0], 4, 'claimed_elsewhere', `并发领 ${id} 的失败方`);
  const winner = ok[0] === ra ? 'claude/a' : 'claude/b';
  assert.equal(s.remoteClaim(id)?.branch, winner, `eng-claims 里 ${id} 应属胜者 ${winner}`);
  return winner;
}

test('8 并发：两个工作区同时领同一任务，恰好一个成功（eng-claims 分支尚不存在 / 已存在两种情况）', async (t) => {
  const s = setup(t);
  assert.equal(s.branchHead(), null);
  await race(s, 'T3', 0); // 两边都要新建 eng-claims 分支
  await race(s, 'T2', 10); // 分支已存在
  const doc = s.remoteDoc();
  assert.deepEqual(Object.keys(doc.claims).sort(), ['T2', 'T3'], `两次竞争的领取都应保留 ${brief(doc)}`);
});

// ---------------------------------------------------------------------------
// 9. 远端不可达 / ENG_CLAIMS=off
// ---------------------------------------------------------------------------

test('9 远端不可达：task claim 退出码 1 claims_unreachable，本地不进行中；--no-remote-claim 可本地领取', (t) => {
  const s = setup(t, { clone: false });
  s.p.git(['remote', 'set-url', 'origin', s.p.scratch('missing-origin.git')]);
  const r = s.A(['task', 'claim', 'T1', '--agent', 'agent-a']);
  expectError(r, 1, 'claims_unreachable', '远端不可达时 task claim');
  assert.equal(taskStatus(s.A(['task', 'show', 'T1'], 1)), 'ready', '远端不可达时不做本地认领');
  assert.equal(s.p.exists('.eng/locks/task-T1.lock'), false, '不应创建本地任务锁');

  const l = okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a', '--no-remote-claim'], 2), '--no-remote-claim');
  assert.equal(l.task?.status, 'in_progress');
});

test('9d 远端钩子拒绝推送 → claims_unreachable（不是 claims_contended），本地不进入进行中', (t) => {
  const s = setup(t, { clone: false });
  const hook = `${s.bare}/hooks/pre-receive`;
  fs.writeFileSync(hook, '#!/bin/sh\necho "rejected by policy" >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  const r = s.A(['task', 'claim', 'T1', '--agent', 'agent-a']);
  expectError(r, 1, 'claims_unreachable', '远端钩子拒绝时 task claim');
  assert.equal(taskStatus(s.A(['task', 'show', 'T1'], 1)), 'ready', '钩子拒绝时不做本地认领');
  assert.equal(s.p.exists('.eng/locks/task-T1.lock'), false, '不应创建本地任务锁');
  assert.equal(s.branchHead(), null, 'eng-claims 分支不应被创建');
});

test('9e checkpoint save 自动续期时远端不可达：检查点照常成功', (t) => {
  const s = setup(t, { clone: false });
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), '领取');
  s.p.git(['remote', 'set-url', 'origin', s.p.scratch('missing-origin.git')]);
  const cp = s.A(['checkpoint', 'save', '--note', 'eng18 续期失败'], 31 * 60);
  okData(cp, '远端不可达时 checkpoint save 仍应成功');
});

test('9b ENG_CLAIMS=off 时不碰远端：远端不可达也能领取，next 不带 taken/remote', (t) => {
  const s = setup(t, { clone: false });
  s.p.git(['remote', 'set-url', 'origin', s.p.scratch('missing-origin.git')]);
  const c = okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a'], 0, { ENG_CLAIMS: 'off' }), 'ENG_CLAIMS=off 领取');
  assert.equal(c.task?.status, 'in_progress');
  const n = okData(s.A(['next'], 1, { ENG_CLAIMS: 'off' }), 'ENG_CLAIMS=off next');
  assert.ok(!('taken' in n) && !('remote' in n), `未启用 §5.1 时 next 不应带 taken/remote ${brief(n)}`);
});

test('9c ENG_CLAIMS=off 且远端可达：领取不在 eng-claims 登记', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a'], 0, { ENG_CLAIMS: 'off' }), 'ENG_CLAIMS=off 领取');
  assert.equal(s.branchHead(), null, 'ENG_CLAIMS=off 时不应创建 eng-claims 分支');
});

// ---------------------------------------------------------------------------
// 10. 无 origin
// ---------------------------------------------------------------------------

test('10 无 origin 的项目：next --json 只有 ready/resumable，claim 行为不变', (t) => {
  const p = makeProject({ git: true, init: true });
  t.after(p.cleanup);
  okData(p.run(['task', 'add', '--id', 'T1', '--title', '一']), 'task add');
  const n = okData(p.run(['next'], { env: NET_OFF }), 'next');
  assert.deepEqual(Object.keys(n).sort(), ['ready', 'resumable'], `无远端时 next 的数据形状不变 ${brief(n)}`);
  const c = okData(p.run(['task', 'claim', 'T1', '--agent', 'x'], { env: NET_OFF }), 'claim');
  assert.equal(c.task?.status, 'in_progress');
});

// ---------------------------------------------------------------------------
// 11. claims list / claims release
// ---------------------------------------------------------------------------

/** 从任意 JSON 里收集带 task 字段的对象（claims list 的数据形状规格未写死）。 */
function collectClaims(x, out = []) {
  if (Array.isArray(x)) for (const v of x) collectClaims(v, out);
  else if (x && typeof x === 'object') {
    if (typeof x.task === 'string' && 'heartbeat_at' in x) out.push(x);
    else for (const v of Object.values(x)) collectClaims(v, out);
  }
  return out;
}

test('11 claims list 列出有效领取（--all 含过期）；claims release 不能撤别的分支未过期的领取', (t) => {
  const s = setup(t);
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), 'A 领 T1');
  okData(s.A(['task', 'claim', 'T2', '--agent', 'agent-a', '--claim-ttl', '60']), 'A 领 T2（短有效期）');

  const l = collectClaims(okData(s.B(['claims', 'list'], 30), 'B claims list'));
  assert.deepEqual(l.map((c) => c.task).sort(), ['T1', 'T2'], `未过期的都应列出 ${brief(l)}`);
  const t1 = l.find((c) => c.task === 'T1');
  assert.equal(t1.agent, 'agent-a');
  assert.equal(t1.branch, 'claude/a');

  const l2 = collectClaims(okData(s.B(['claims', 'list'], 120), 'B claims list（T2 已过期）'));
  assert.deepEqual(l2.map((c) => c.task), ['T1'], `不带 --all 时不列过期的 ${brief(l2)}`);
  const l3 = collectClaims(okData(s.B(['claims', 'list', '--all'], 121), 'B claims list --all'));
  assert.deepEqual(l3.map((c) => c.task).sort(), ['T1', 'T2'], `--all 含过期 ${brief(l3)}`);

  expectError(s.B(['claims', 'release', 'T1'], 130), 4, 'claimed_elsewhere', 'B 撤 A 未过期的领取');
  assert.equal(s.remoteClaim('T1')?.branch, 'claude/a', '被拒后领取应仍在');

  okData(s.A(['claims', 'release', 'T1'], 140), 'A 撤自己的领取');
  assert.equal(s.remoteClaim('T1'), null, 'A 撤销后 T1 不应再在 eng-claims');
  okData(s.B(['task', 'claim', 'T1', '--agent', 'agent-b'], 150), 'B 随后能领 T1');
});

// ---------------------------------------------------------------------------
// 12. 不动工作区
// ---------------------------------------------------------------------------

test('12 领取不改动工作区：HEAD、当前分支、本地分支、索引与非 .eng 的工作区状态都不变', (t) => {
  const s = setup(t);
  // 制造一点脏状态：已暂存的改动 + 未暂存的改动 + 未跟踪文件
  s.p.write('README.md', '# 改了\n');
  s.p.git(['add', 'README.md']);
  s.p.write('README.md', '# 又改了\n');
  s.p.write('scratch.txt', 'untracked\n');

  const snap = () => ({
    head: s.p.git(['rev-parse', 'HEAD']).stdout.trim(),
    branch: s.p.git(['symbolic-ref', '--short', 'HEAD']).stdout.trim(),
    heads: s.p.git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']).stdout,
    status: s.p.git(['status', '--porcelain', '--', '.', ':(exclude).eng']).stdout,
    cached: s.p.git(['diff', '--cached']).stdout,
    stash: s.p.git(['stash', 'list']).stdout,
    readme: s.p.read('README.md'),
  });
  const before = snap();
  okData(s.A(['task', 'claim', 'T1', '--agent', 'agent-a']), 'A 领 T1');
  okData(s.A(['next'], 10), 'A next');
  okData(s.A(['claims', 'renew'], 20), 'A claims renew');
  okData(s.A(['task', 'release', 'T1', '--agent', 'agent-a'], 30), 'A release T1');
  assert.deepEqual(snap(), before, '领取 / next / renew / release 都不应动工作区、索引、当前分支与本地分支');
  assert.ok(s.branchHead(), 'eng-claims 分支应在 bare 里');
});
