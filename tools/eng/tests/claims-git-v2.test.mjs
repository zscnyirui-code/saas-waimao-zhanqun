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
import { createHash } from 'node:crypto';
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

  const branchHead = () => {
    const r = gitIn(bare, ['rev-parse', '--verify', '-q', `refs/heads/${CLAIMS_BRANCH}`], { check: false });
    return r.code === 0 ? r.stdout.trim() : null;
  };
  return { p, bare, wsB, A, B, envA, envB, branchHead };
}

const mode = { ENG_CLAIMS_MODE: 'git-v2' };
const tokenA = 'A'.repeat(43);
const tokenB = 'B'.repeat(43);
const cfgA = { ...mode, ENG_CLAIMS_GIT_TOKEN: tokenA };
const cfgB = { ...mode, ENG_CLAIMS_GIT_TOKEN: tokenB };
const headOf = (id) => `refs/heads/eng-claim-v2/${createHash('sha256').update(id).digest('hex')}`;
function activate(s) {
  gitIn(s.bare, ['update-ref', 'refs/heads/eng-claim-v2-active', 'refs/heads/main']);
}
const claim = (id, agent) => ['task', 'claim', id, '--agent', agent];

test('Git v2: actual CLI concurrency, no private metadata, renewal/release and no double writer', async (t) => {
  const s = setup(t);
  expectError(s.A(claim('T1', 'agent-a'), 0, cfgA), 1, 'claims_cutover_required');
  activate(s);
  const [a, b] = await Promise.all([
    spawnEng(s.p.root, claim('T1', 'agent-a'), { json: true, env: s.envA(1, cfgA) }).done,
    spawnEng(s.wsB, claim('T1', 'agent-b'), { json: true, env: s.envB(1, cfgB) }).done,
  ]);
  assert.equal([a, b].filter(r => r.code === 0).length, 1, [a, b].map(describeRun).join('\n'));
  const winner = a.code === 0 ? s.A : s.B;
  const loser = a.code === 0 ? s.B : s.A;
  const wc = a.code === 0 ? cfgA : cfgB;
  const lc = a.code === 0 ? cfgB : cfgA;
  const winnerAgent = a.code === 0 ? 'agent-a' : 'agent-b';
  expectError(a.code === 0 ? b : a, 4, 'claimed_elsewhere');
  expectError(loser(claim('T1', a.code === 0 ? 'agent-b' : 'agent-a'), 2, { ...lc, ENG_CLAIMS: 'off' }), 4, 'claimed_elsewhere');
  const read = () => JSON.parse(gitIn(s.bare, ['show', `${headOf('T1')}:lease.json`]).stdout);
  const first = read();
  assert.deepEqual(Object.keys(first).sort(), ['branch', 'expiry', 'owner', 'schema']);
  assert(!JSON.stringify(first).match(/agent-|sess-|claude\/|AAAA|BBBB|T1/));
  expectError(loser(['claims', 'release', 'T1'], 3, lc), 4, 'claimed_elsewhere');
  assert.deepEqual(read(), first);
  assert(!okData(loser(['next'], 3, lc)).ready.some(t => t.id === 'T1'));
  okData(winner(['claims', 'renew', 'T1'], 60, wc));
  assert(read().expiry > first.expiry);
  okData(winner(['task', 'release', 'T1', '--agent', winnerAgent, '--to', 'ready'], 61, wc));
  assert.equal(read().expiry, 0);
  okData(loser(claim('T1', a.code === 0 ? 'agent-b' : 'agent-a'), 62, lc));
  assert.equal(s.branchHead(), null);
});

test('Git v2 does not update an active lease when a same-branch local claim is rejected', (t) => {
  const s = setup(t);
  activate(s);
  okData(s.A(claim('T3', 'agent-a'), 1, cfgA));
  const before = gitIn(s.bare, ['rev-parse', headOf('T3')]).stdout;
  gitIn(s.wsB, ['checkout', '-q', '-b', 'claude/a']);
  okData(s.B(['task', 'block', 'T3', '--reason', 'synthetic rejection']));
  expectError(s.B([...claim('T3', 'agent-a'), '--claim-ttl', '7200'], 60, cfgA), 4, 'invalid_transition');
  assert.equal(gitIn(s.bare, ['rev-parse', headOf('T3')]).stdout, before);
  expectError(s.A(claim('T2', 'agent-a'), 61, { ...cfgA, ENG_CLAIMS_REMOTE: 'unavailable' }), 1, 'claims_unreachable');
  expectError(s.A([...claim('T2', 'agent-a'), '--no-remote-claim'], 61, cfgA), 1, 'claims_mode_required');
  assert.equal(s.branchHead(), null);
});

test('Git v2 refuses to run when the legacy writer ref still exists', (t) => {
  const s = setup(t);
  okData(s.A(claim('T1', 'agent-a')));
  const before = s.branchHead();
  activate(s);
  expectError(s.B(claim('T2', 'agent-b'), 10, cfgB), 1, 'claims_cutover_required');
  assert.equal(s.branchHead(), before);
});
