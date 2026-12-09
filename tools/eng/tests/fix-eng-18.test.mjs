// tools/eng/tests/fix-eng-18.test.mjs
//
// FIX-ENG-18 独立验收测试（测试作者不负责实现）。
// 期望值来自 docs/engineering/reviews/ENG-18-cross-review.md 的 M1、L1、L2，
// 以及 docs/engineering/ENG-STATE-SPEC.md §1（ID 只看对象自己的属性）与 §5.1（宁可不领）。
//
// 做法：直接调用 tools/eng/lib/claims.mjs 的导出函数（acquire / release / renew / takenElsewhere / fetchClaims），
// 远端是系统临时目录里的本地 bare 仓库，不联网；已开 PR 经 ENG_OPEN_PRS_FILE 夹具读空数组，并去掉 GitHub 令牌。
// 坏的 claims.json 用底层命令（hash-object / mktree / commit-tree）直接推到 eng-claims，模拟有人绕过 eng 命令写分支。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { acquire, claimsConfig, fetchClaims, release, renew, takenElsewhere } from '../lib/claims.mjs';
import { expectError, makeProject } from './helpers.mjs';

const NOW = '2026-12-03T00:00:00.000Z';
const FAR = '2099-01-01T00:00:00.000Z';
const BRANCH_ME = 'claude/me';
const BRANCH_X = 'claude/x';

const IDENT = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@localhost',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@localhost',
};

function git(cwd, args, { input, check = true } = {}) {
  const r = spawnSync('git', args, { cwd, input, encoding: 'utf8', env: { ...process.env, ...IDENT, LC_ALL: 'C' } });
  if (check && r.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${r.stderr}`);
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// 本进程内统一环境：固定时间、会话、Agent；PR 夹具；不让 claims 被关闭
function setEnv(t, prsFile) {
  const keys = ['ENG_NOW', 'ENG_SESSION', 'ENG_ACTOR', 'ENG_OPEN_PRS_FILE', 'GH_TOKEN', 'GITHUB_TOKEN', 'ENG_GITHUB_REPO', 'ENG_CLAIMS', 'ENG_CLAIMS_REMOTE', 'ENG_CLAIMS_BRANCH'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, { ENG_NOW: NOW, ENG_SESSION: 'sess-me', ENG_ACTOR: 'agent-me', ENG_OPEN_PRS_FILE: prsFile });
  t.after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

/** 临时目录：bare 远端 + 工作区（分支 claude/me，有一个提交并推了 main） */
function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-eng-18-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const bare = path.join(base, 'origin.git');
  const ws = path.join(base, 'ws');
  git(base, ['init', '-q', '--bare', '-b', 'main', bare]);
  git(base, ['init', '-q', '-b', 'main', ws]);
  fs.writeFileSync(path.join(ws, 'a.txt'), 'a\n');
  git(ws, ['add', 'a.txt']);
  git(ws, ['commit', '-q', '-m', 'init']);
  git(ws, ['remote', 'add', 'origin', bare]);
  git(ws, ['push', '-q', 'origin', 'main']);
  git(ws, ['checkout', '-q', '-b', BRANCH_ME]);
  const prs = path.join(base, 'prs.json');
  fs.writeFileSync(prs, '[]\n');
  setEnv(t, prs);
  const ctx = { root: ws };
  const cfg = claimsConfig(ctx);
  assert.equal(cfg.enabled, true, `claims 未启用：${JSON.stringify(cfg)}`);

  /** 把任意文本作为 claims.json 推到远端 eng-claims（在当前远端头之上，或新建） */
  const pushRaw = (text) => {
    const head = git(bare, ['rev-parse', '--verify', '-q', 'refs/heads/eng-claims'], { check: false });
    const blob = git(ws, ['hash-object', '-w', '--stdin'], { input: text }).stdout.trim();
    const readme = git(ws, ['hash-object', '-w', '--stdin'], { input: '# eng-claims\n' }).stdout.trim();
    const tree = git(ws, ['mktree'], { input: `100644 blob ${readme}\tREADME.md\n100644 blob ${blob}\tclaims.json\n` }).stdout.trim();
    const parent = head.code === 0 ? ['-p', head.stdout.trim()] : [];
    const commit = git(ws, ['commit-tree', tree, ...parent, '-m', 'manual'], {}).stdout.trim();
    git(ws, ['push', '-q', 'origin', `${commit}:refs/heads/eng-claims`]);
    return commit;
  };
  const remoteHead = () => {
    const r = git(bare, ['rev-parse', '--verify', '-q', 'refs/heads/eng-claims'], { check: false });
    return r.code === 0 ? r.stdout.trim() : null;
  };
  const remoteText = () => {
    const r = git(bare, ['show', 'refs/heads/eng-claims:claims.json'], { check: false });
    return r.code === 0 ? r.stdout : null;
  };
  const remoteDoc = () => JSON.parse(remoteText());
  return { base, bare, ws, ctx, cfg, pushRaw, remoteHead, remoteText, remoteDoc };
}

const claimRec = (task, branch, extra = {}) => ({
  task,
  agent: 'agent-x',
  branch,
  session: 'sess-x',
  actor: 'agent-x',
  claimed_at: NOW,
  heartbeat_at: FAR,
  ttl_sec: 21600,
  ...extra,
});
const docText = (claims) => `${JSON.stringify({ version: 1, claims }, null, 2)}\n`;

// ---------------- M1：坏文档拒绝写入 ----------------

const VALID_HOLDER = docText({ 'T-1': claimRec('T-1', BRANCH_X) });
const CORRUPT = [
  ['截断的 JSON', VALID_HOLDER.slice(0, Math.floor(VALID_HOLDER.length / 2))],
  ['非法 JSON', 'this is not json\n'],
  ['顶层是数组', '[]\n'],
  ['顶层是 null', 'null\n'],
  ['claims 是数组', '{"version":1,"claims":[]}\n'],
  ['claims 是字符串', '{"version":1,"claims":"x"}\n'],
  ['claims 是 null', '{"version":1,"claims":null}\n'],
];

for (const [name, text] of CORRUPT) {
  test(`M1 坏文档（${name}）：acquire 返回 claims_corrupt，不写入，远端原样保留`, (t) => {
    const s = setup(t);
    s.pushRaw(text);
    const head0 = s.remoteHead();
    const text0 = s.remoteText();
    let r;
    assert.doesNotThrow(() => {
      r = acquire(s.ctx, s.cfg, 'T-1', { agent: 'agent-me', branch: BRANCH_ME });
    });
    assert.equal(r.ok, false, `应失败：${JSON.stringify(r)}`);
    assert.equal(r.code, 'claims_corrupt');
    assert.notEqual(r.written, true);
    assert.equal(s.remoteHead(), head0, '远端 eng-claims 不应前进');
    assert.equal(s.remoteText(), text0, '远端 claims.json 不应被覆盖');
  });
}

for (const [name, text] of [CORRUPT[0], CORRUPT[2], CORRUPT[4]]) {
  test(`M1 坏文档（${name}）：release 与 renew 也返回 claims_corrupt，不写入`, (t) => {
    const s = setup(t);
    s.pushRaw(text);
    const head0 = s.remoteHead();
    const text0 = s.remoteText();
    let rel;
    let ren;
    assert.doesNotThrow(() => {
      rel = release(s.ctx, s.cfg, 'T-1', { agent: 'agent-me', branch: BRANCH_ME });
    });
    assert.equal(rel.ok, false, `release 应失败：${JSON.stringify(rel)}`);
    assert.equal(rel.code, 'claims_corrupt');
    assert.notEqual(rel.released, true);
    assert.doesNotThrow(() => {
      ren = renew(s.ctx, s.cfg, { branch: BRANCH_ME });
    });
    assert.equal(ren.ok, false, `renew 应失败：${JSON.stringify(ren)}`);
    assert.equal(ren.code, 'claims_corrupt');
    assert.equal(s.remoteHead(), head0);
    assert.equal(s.remoteText(), text0);
  });
}

test('M1 评审复现：截断文档里原持有者（brX，心跳 2099）不被 br1 的领取覆盖', (t) => {
  const s = setup(t);
  s.pushRaw(VALID_HOLDER.slice(0, VALID_HOLDER.length - 5));
  const text0 = s.remoteText();
  const r = acquire(s.ctx, s.cfg, 'T-1', { agent: 'agent-me', branch: BRANCH_ME });
  assert.notEqual(r.ok && r.written, true, `坏文档上不得写入：${JSON.stringify(r)}`);
  assert.equal(r.code, 'claims_corrupt');
  assert.equal(s.remoteText(), text0);
});

test('M1 保留：eng-claims 分支不存在时按空文档处理，可正常领取并创建分支', (t) => {
  const s = setup(t);
  assert.equal(s.remoteHead(), null);
  const r = acquire(s.ctx, s.cfg, 'T-1', { agent: 'agent-me', branch: BRANCH_ME });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.written, true);
  assert.equal(s.remoteDoc().claims['T-1'].branch, BRANCH_ME);
});

test('M1 保留：有效文档上别的分支持有未过期领取时不覆盖（taken）', (t) => {
  const s = setup(t);
  s.pushRaw(VALID_HOLDER);
  const head0 = s.remoteHead();
  const r = acquire(s.ctx, s.cfg, 'T-1', { agent: 'agent-me', branch: BRANCH_ME });
  assert.equal(r.written, false);
  assert.equal(r.taken, true);
  assert.equal(r.holder.branch, BRANCH_X);
  assert.equal(s.remoteHead(), head0);
});

test('M1 读路径：坏文档时 takenElsewhere 不抛错，返回结果（空或带警告）', async (t) => {
  const s = setup(t);
  s.pushRaw('this is not json\n');
  const out = await takenElsewhere(s.ctx, s.cfg, ['T-1', 'T-2'], { agent: 'agent-me' });
  assert.ok(out && out.taken instanceof Map);
  assert.equal(out.taken.has('T-1'), false);
  assert.ok(Array.isArray(out.info.warnings));
});

test('M1 读路径：坏文档时 fetchClaims 不抛错', (t) => {
  const s = setup(t);
  s.pushRaw('[]\n');
  assert.doesNotThrow(() => fetchClaims(s.ctx, s.cfg));
});

// ---------------- L1：单条坏记录 ----------------

const MIXED = () =>
  docText({
    'BAD-NULL': null,
    'BAD-NUM': 42,
    'BAD-STR': 'oops',
    'BAD-EMPTY': {},
    'BAD-NOHB': { task: 'BAD-NOHB', branch: BRANCH_X },
    'T-OK': claimRec('T-OK', BRANCH_X),
  });

test('L1 坏记录（null、数字、字符串、缺字段）：takenElsewhere 不抛 TypeError，有效记录仍生效', async (t) => {
  const s = setup(t);
  s.pushRaw(MIXED());
  let out;
  await assert.doesNotReject(async () => {
    out = await takenElsewhere(s.ctx, s.cfg, ['T-OK', 'BAD-NULL', 'BAD-NUM', 'BAD-STR', 'BAD-EMPTY', 'BAD-NOHB', 'T-FREE'], { agent: 'agent-me' });
  });
  assert.equal(out.taken.has('T-OK'), true, '有效的 T-OK 应被列为别处占着');
  assert.equal(out.taken.get('T-OK').via, 'claim');
  assert.equal(out.taken.get('T-OK').branch, BRANCH_X);
  for (const id of ['BAD-NULL', 'BAD-NUM', 'BAD-STR', 'BAD-EMPTY', 'BAD-NOHB', 'T-FREE']) assert.equal(out.taken.has(id), false, `${id} 不应算占着`);
});

test('L1 坏记录：release 自己的领取时清理循环不抛错，并真正释放', (t) => {
  const s = setup(t);
  s.pushRaw(
    docText({
      'BAD-NULL': null,
      'BAD-NUM': 7,
      'BAD-STR': 's',
      'T-MINE': claimRec('T-MINE', BRANCH_ME, { agent: 'agent-me' }),
      'T-OK': claimRec('T-OK', BRANCH_X),
    }),
  );
  let r;
  assert.doesNotThrow(() => {
    r = release(s.ctx, s.cfg, 'T-MINE', { agent: 'agent-me', branch: BRANCH_ME });
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.released, true);
  const doc = s.remoteDoc();
  assert.equal(Object.hasOwn(doc.claims, 'T-MINE'), false);
  assert.equal(doc.claims['T-OK'].branch, BRANCH_X, '别人的有效领取不受影响');
});

// ---------------- L2：与内置属性同名的任务 ID ----------------

for (const id of ['valueOf', 'toString', 'constructor', 'hasOwnProperty']) {
  test(`L2 从未领取的 ${id} 执行 release：不推提交、返回未持有`, (t) => {
    const s = setup(t);
    s.pushRaw(docText({ 'T-OK': claimRec('T-OK', BRANCH_X) }));
    const head0 = s.remoteHead();
    let r;
    assert.doesNotThrow(() => {
      r = release(s.ctx, s.cfg, id, { agent: 'agent-me', branch: BRANCH_ME });
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.released, false, `不应报“已撤销”：${JSON.stringify(r)}`);
    assert.equal(r.written, false);
    assert.equal(s.remoteHead(), head0, '不应推空提交');
  });
}

for (const id of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
  test(`L2 领取 ${id}：took_over 为 null、记录里没有凭空的 prev、不是续期`, (t) => {
    const s = setup(t);
    let r;
    assert.doesNotThrow(() => {
      r = acquire(s.ctx, s.cfg, id, { agent: 'agent-me', branch: BRANCH_ME });
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.written, true);
    assert.notEqual(typeof r.took_over, 'function');
    assert.equal(r.took_over, null);
    assert.equal(r.renewed, false);
    assert.equal(Object.hasOwn(r.claim, 'prev'), false, `不应有 prev：${JSON.stringify(r.claim)}`);
    assert.equal(r.claim.claimed_at, NOW);
    const rec = s.remoteDoc().claims[id];
    assert.equal(rec.task, id);
    assert.equal(rec.branch, BRANCH_ME);
    assert.equal(Object.hasOwn(rec, 'prev'), false);
  });
}

test('L2 保留：领取 constructor 后，别的分支再领被拒（taken），记录仍是原持有者', (t) => {
  const s = setup(t);
  assert.equal(acquire(s.ctx, s.cfg, 'constructor', { agent: 'agent-me', branch: BRANCH_ME }).written, true);
  const head0 = s.remoteHead();
  const r = acquire(s.ctx, s.cfg, 'constructor', { agent: 'agent-x', branch: BRANCH_X });
  assert.equal(r.written, false);
  assert.equal(r.taken, true);
  assert.equal(r.holder.branch, BRANCH_ME);
  assert.equal(s.remoteHead(), head0);
});

test('L2 保留：__proto__ 仍被 assertId 挡住（invalid_id，退出码 2）', (t) => {
  const p = makeProject({ git: true, init: true });
  t.after(p.cleanup);
  expectError(p.run(['task', 'add', '--id', '__proto__', '--title', 'x']), 2, 'invalid_id', 'task add __proto__');
  expectError(p.run(['task', 'claim', '__proto__']), 2, 'invalid_id', 'task claim __proto__');
});
