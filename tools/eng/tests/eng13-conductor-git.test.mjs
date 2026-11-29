// tools/eng/tests/eng13-conductor-git.test.mjs
//
// ENG-13 调度器 · 第 10 节 Git 工具：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 10 节。
// 约定：
// - 一切仓库都建在 os.tmpdir() 下（fs.mkdtempSync），用一个 bare 仓库当 remote（远端名 origin），用完删除；
//   不读写项目自己的 .git 与 .eng/runtime/。
// - 本文件在独立的测试进程里运行，下面对 process.env 的调整只影响本文件和它的子进程（含被测模块调用的 git）：
//   隔离全局与系统 Git 配置，去掉外面带进来的 GIT_* 变量。
// - 规格没写 remote 参数是远端名还是 URL：这里传远端名 'origin'（git push/fetch/ls-remote 都接受）。
// - 函数可能是同步或异步：一律 await。

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ensureWorktree, removeWorktree, acquireLease, readLease, renewLease, releaseLease } from '../conductor/git.mjs';

const GIT_MODULE = path.resolve(import.meta.dirname, '..', 'conductor', 'git.mjs');
const NOW = Date.parse('2026-11-29T08:00:00.000Z');
const TTL = 10 * 60_000;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
const SCRATCH = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eng13-git-')));
fs.writeFileSync(path.join(SCRATCH, 'gitconfig'), '[user]\n\tname = ENG13 Tester\n\temail = eng13@example.test\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = path.join(SCRATCH, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_TERMINAL_PROMPT = '0';
process.env.GIT_CEILING_DIRECTORIES = SCRATCH;
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${r.stderr}`);
  return r.stdout.trim();
}
function gitTry(cwd, ...args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' });
}
function setIdentity(repo) {
  git(repo, 'config', 'user.name', 'ENG13 Tester');
  git(repo, 'config', 'user.email', 'eng13@example.test');
}

/** 建 bare 远端 + 一个种子提交 + 若干克隆。返回 { base, bare, clones: [..] }。 */
function makeRemote(nClones = 2) {
  const base = fs.mkdtempSync(path.join(SCRATCH, 'r-'));
  const bare = path.join(base, 'remote.git');
  git(base, 'init', '--bare', '-b', 'main', bare);
  const seed = path.join(base, 'seed');
  git(base, 'init', '-b', 'main', seed);
  setIdentity(seed);
  fs.writeFileSync(path.join(seed, 'README.md'), '种子\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'seed');
  git(seed, 'remote', 'add', 'origin', bare);
  git(seed, 'push', 'origin', 'main');
  const clones = [];
  for (let i = 0; i < nClones; i++) {
    const c = path.join(base, `clone-${i}`);
    git(base, 'clone', '-q', bare, c);
    setIdentity(c);
    clones.push(c);
  }
  return { base, bare, clones };
}

/** 本地仓库（给 worktree 用）：一个种子提交。 */
function makeRepo() {
  const parent = fs.mkdtempSync(path.join(SCRATCH, 'w-'));
  const root = path.join(parent, 'repo');
  git(parent, 'init', '-b', 'main', root);
  setIdentity(root);
  fs.writeFileSync(path.join(root, 'a.txt'), '1\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'c1');
  return { parent, root };
}

const remoteRef = (bare, task) => {
  const r = gitTry(bare, 'rev-parse', '--verify', '-q', `refs/eng/leases/${task}`);
  return r.status === 0 ? r.stdout.trim() : null;
};
const real = (p) => fs.realpathSync(p);

// ---------------------------------------------------------------------------
// ensureWorktree / removeWorktree
// ---------------------------------------------------------------------------

test('G1 ensureWorktree 新建：分支 agent/<actor>/<任务>，目录 <dir>/<任务>，从 HEAD 建，reused=false', async () => {
  const { root, parent } = makeRepo();
  const dir = path.join(parent, 'wts');
  const head = git(root, 'rev-parse', 'HEAD');
  const r = await ensureWorktree({ root, task: 'ENG-13', actor: 'codex', dir });
  assert.equal(r.branch, 'agent/codex/ENG-13');
  assert.equal(r.reused, false);
  assert.equal(real(r.path), real(path.join(dir, 'ENG-13')));
  assert.equal(git(r.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'agent/codex/ENG-13');
  assert.equal(git(r.path, 'rev-parse', 'HEAD'), head);
  assert.equal(git(root, 'rev-parse', 'agent/codex/ENG-13'), head);
  assert.ok(fs.existsSync(path.join(r.path, 'a.txt')));
  // 主工作区不受影响
  assert.equal(git(root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('G2 ensureWorktree 续用：目录已是该分支的工作区时直接返回，不丢未提交改动', async () => {
  const { root, parent } = makeRepo();
  const dir = path.join(parent, 'wts');
  const r1 = await ensureWorktree({ root, task: 'M-B1', actor: 'claude', dir });
  fs.writeFileSync(path.join(r1.path, 'wip.txt'), '未提交\n');
  const r2 = await ensureWorktree({ root, task: 'M-B1', actor: 'claude', dir });
  assert.equal(real(r2.path), real(r1.path));
  assert.equal(r2.branch, 'agent/claude/M-B1');
  assert.equal(r2.reused, true);
  assert.equal(fs.readFileSync(path.join(r2.path, 'wip.txt'), 'utf8'), '未提交\n');
});

test('G3 removeWorktree 移除工作区但保留分支；再次 ensureWorktree 沿用分支（reused=true），之前的提交还在', async () => {
  const { root, parent } = makeRepo();
  const dir = path.join(parent, 'wts');
  const r1 = await ensureWorktree({ root, task: 'M-B2', actor: 'gemini', dir });
  fs.writeFileSync(path.join(r1.path, 'work.txt'), '进度\n');
  git(r1.path, 'add', '.');
  git(r1.path, 'commit', '-m', '第一步');
  const tip = git(r1.path, 'rev-parse', 'HEAD');
  await removeWorktree({ root, path: r1.path });
  assert.equal(fs.existsSync(r1.path), false, '工作区目录应被移除');
  assert.ok(!git(root, 'worktree', 'list', '--porcelain').includes(r1.path), 'git worktree list 里不应再有它');
  assert.equal(git(root, 'rev-parse', 'agent/gemini/M-B2'), tip, '分支保留');
  // 主分支往前走一步，续跑时不能把工位分支重置到新的 base
  fs.writeFileSync(path.join(root, 'a.txt'), '2\n');
  git(root, 'commit', '-am', 'c2');
  const r2 = await ensureWorktree({ root, task: 'M-B2', actor: 'gemini', dir });
  assert.equal(r2.reused, true);
  assert.equal(r2.branch, 'agent/gemini/M-B2');
  assert.equal(git(r2.path, 'rev-parse', 'HEAD'), tip);
  assert.equal(fs.readFileSync(path.join(r2.path, 'work.txt'), 'utf8'), '进度\n');
});

test('G4 ensureWorktree 的 base：新分支从指定提交建；分支已存在时忽略 base', async () => {
  const { root, parent } = makeRepo();
  const dir = path.join(parent, 'wts');
  const c1 = git(root, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'a.txt'), '2\n');
  git(root, 'commit', '-am', 'c2');
  const c2 = git(root, 'rev-parse', 'HEAD');
  const r = await ensureWorktree({ root, task: 'M-B3', actor: 'codex', base: c1, dir });
  assert.equal(r.reused, false);
  assert.equal(git(r.path, 'rev-parse', 'HEAD'), c1);
  // 同名分支已存在（先建好、但没有工作区）→ 沿用，不按 base 重建
  git(root, 'branch', 'agent/codex/M-B4', c1);
  const r2 = await ensureWorktree({ root, task: 'M-B4', actor: 'codex', base: c2, dir });
  assert.equal(r2.reused, true);
  assert.equal(git(r2.path, 'rev-parse', 'HEAD'), c1);
});

test('G5 ensureWorktree：dir 缺省为 <root>-wt', async () => {
  const { root } = makeRepo();
  const r = await ensureWorktree({ root, task: 'ENG-14', actor: 'claude' });
  assert.equal(real(r.path), real(path.join(`${root}-wt`, 'ENG-14')));
  assert.equal(r.branch, 'agent/claude/ENG-14');
  assert.ok(fs.existsSync(path.join(r.path, 'a.txt')));
});

test('G6 ensureWorktree：不同 actor 做同一任务用不同分支', async () => {
  const { root, parent } = makeRepo();
  const r1 = await ensureWorktree({ root, task: 'M-C1', actor: 'codex', dir: path.join(parent, 'w1') });
  const r2 = await ensureWorktree({ root, task: 'M-C1', actor: 'claude', dir: path.join(parent, 'w2') });
  assert.equal(r1.branch, 'agent/codex/M-C1');
  assert.equal(r2.branch, 'agent/claude/M-C1');
  assert.notEqual(real(r1.path), real(r2.path));
});

// ---------------------------------------------------------------------------
// 租约
// ---------------------------------------------------------------------------

test('G7 acquireLease 创建：远端出现 refs/eng/leases/<任务>，指向空树提交，说明是 JSON', async () => {
  const { bare, clones: [a] } = makeRemote(1);
  const r = await acquireLease({ repoDir: a, remote: 'origin', task: 'ENG-13', holder: 'cloud-1', nowMs: NOW, ttlMs: TTL });
  assert.equal(r.ok, true);
  assert.match(r.sha, /^[0-9a-f]{40,64}$/);
  assert.equal(remoteRef(bare, 'ENG-13'), r.sha);
  assert.equal(git(bare, 'rev-parse', `${r.sha}^{tree}`), EMPTY_TREE);
  const msg = JSON.parse(git(bare, 'log', '-1', '--format=%B', r.sha));
  assert.deepEqual({ task: msg.task, holder: msg.holder, renewedAt: msg.renewedAt, ttlMs: msg.ttlMs }, { task: 'ENG-13', holder: 'cloud-1', renewedAt: NOW, ttlMs: TTL });
});

test('G8 readLease：不存在返回 null；存在时另一台机器（另一个克隆）也能读到', async () => {
  const { clones: [a, b] } = makeRemote(2);
  assert.equal(await readLease({ repoDir: b, remote: 'origin', task: 'M-B1' }), null);
  const got = await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'mac', nowMs: NOW, ttlMs: TTL });
  const l = await readLease({ repoDir: b, remote: 'origin', task: 'M-B1' });
  assert.deepEqual({ sha: l.sha, task: l.task, holder: l.holder, renewedAt: l.renewedAt, ttlMs: l.ttlMs }, { sha: got.sha, task: 'M-B1', holder: 'mac', renewedAt: NOW, ttlMs: TTL });
});

test('G9 被占用：未过期时别人 acquire 失败并告知现持有者，引用不变', async () => {
  const { bare, clones: [a, b] } = makeRemote(2);
  const r1 = await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'A', nowMs: NOW, ttlMs: TTL });
  const r2 = await acquireLease({ repoDir: b, remote: 'origin', task: 'M-B1', holder: 'B', nowMs: NOW + 1000, ttlMs: TTL });
  assert.equal(r2.ok, false);
  assert.equal(r2.holder, 'A');
  // 恰好到期（renewedAt + ttlMs === nowMs）还不算过期
  const r3 = await acquireLease({ repoDir: b, remote: 'origin', task: 'M-B1', holder: 'B', nowMs: NOW + TTL, ttlMs: TTL });
  assert.equal(r3.ok, false);
  assert.equal(r3.holder, 'A');
  assert.equal(remoteRef(bare, 'M-B1'), r1.sha);
});

test('G10 过期接管：renewedAt + ttlMs < nowMs 时别人可以接管', async () => {
  const { bare, clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'A', nowMs: NOW, ttlMs: TTL });
  const r = await acquireLease({ repoDir: b, remote: 'origin', task: 'M-B1', holder: 'B', nowMs: NOW + TTL + 1, ttlMs: TTL });
  assert.equal(r.ok, true);
  assert.equal(remoteRef(bare, 'M-B1'), r.sha);
  const l = await readLease({ repoDir: a, remote: 'origin', task: 'M-B1' });
  assert.equal(l.holder, 'B');
  assert.equal(l.renewedAt, NOW + TTL + 1);
  // 被接管后，原持有者不能再续、不能删
  assert.equal((await renewLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'A', nowMs: NOW + TTL + 2, ttlMs: TTL })).ok, false);
  assert.equal((await releaseLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'A' })).ok, false);
  assert.equal((await readLease({ repoDir: b, remote: 'origin', task: 'M-B1' })).holder, 'B');
});

test('G11 renewLease：只有当前持有者能续；续约更新 renewedAt，使原到期时间不再可被接管', async () => {
  const { clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'ENG-13', holder: 'A', nowMs: NOW, ttlMs: TTL });
  const bad = await renewLease({ repoDir: b, remote: 'origin', task: 'ENG-13', holder: 'B', nowMs: NOW + 1000, ttlMs: TTL });
  assert.equal(bad.ok, false);
  assert.equal((await readLease({ repoDir: a, remote: 'origin', task: 'ENG-13' })).renewedAt, NOW);
  const good = await renewLease({ repoDir: a, remote: 'origin', task: 'ENG-13', holder: 'A', nowMs: NOW + TTL - 1, ttlMs: TTL });
  assert.equal(good.ok, true);
  const l = await readLease({ repoDir: b, remote: 'origin', task: 'ENG-13' });
  assert.equal(l.holder, 'A');
  assert.equal(l.renewedAt, NOW + TTL - 1);
  const steal = await acquireLease({ repoDir: b, remote: 'origin', task: 'ENG-13', holder: 'B', nowMs: NOW + TTL + 1, ttlMs: TTL });
  assert.equal(steal.ok, false, '续约后在原到期时间之后仍未过期');
  assert.equal(steal.holder, 'A');
});

test('G12 renewLease：租约不存在时 ok=false，且不会凭空创建', async () => {
  const { bare, clones: [a] } = makeRemote(1);
  const r = await renewLease({ repoDir: a, remote: 'origin', task: 'M-Q1', holder: 'A', nowMs: NOW, ttlMs: TTL });
  assert.equal(r.ok, false);
  assert.equal(remoteRef(bare, 'M-Q1'), null);
});

test('G13 releaseLease：只有当前持有者能删；删后 readLease 为 null，别人可再认领', async () => {
  const { bare, clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B5', holder: 'A', nowMs: NOW, ttlMs: TTL });
  assert.equal((await releaseLease({ repoDir: b, remote: 'origin', task: 'M-B5', holder: 'B' })).ok, false);
  assert.notEqual(remoteRef(bare, 'M-B5'), null);
  assert.equal((await releaseLease({ repoDir: a, remote: 'origin', task: 'M-B5', holder: 'A' })).ok, true);
  assert.equal(remoteRef(bare, 'M-B5'), null);
  assert.equal(await readLease({ repoDir: b, remote: 'origin', task: 'M-B5' }), null);
  const r = await acquireLease({ repoDir: b, remote: 'origin', task: 'M-B5', holder: 'B', nowMs: NOW + 1, ttlMs: TTL });
  assert.equal(r.ok, true);
});

test('G14 不同任务的租约互不影响', async () => {
  const { clones: [a, b] } = makeRemote(2);
  assert.equal((await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'A', nowMs: NOW, ttlMs: TTL })).ok, true);
  assert.equal((await acquireLease({ repoDir: b, remote: 'origin', task: 'M-B2', holder: 'B', nowMs: NOW, ttlMs: TTL })).ok, true);
  assert.equal((await readLease({ repoDir: a, remote: 'origin', task: 'M-B1' })).holder, 'A');
  assert.equal((await readLease({ repoDir: a, remote: 'origin', task: 'M-B2' })).holder, 'B');
});

// ---------------------------------------------------------------------------
// 并发：两台机器同时认领
// ---------------------------------------------------------------------------

const CHILD = `
const [mod, op, repoDir, task, holder, nowMs, ttlMs] = process.argv.slice(1);
const m = await import(mod);
const r = await m[op]({ repoDir, remote: 'origin', task, holder, nowMs: Number(nowMs), ttlMs: Number(ttlMs) });
process.stdout.write(JSON.stringify(r));
`;
function runChild(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', CHILD, pathToFileURL(GIT_MODULE).href, ...args], { env: process.env });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => {
      try { resolve(JSON.parse(out)); } catch { reject(new Error(`子进程输出不是 JSON（code=${code}）：${out}\n${err}`)); }
    });
  });
}

test('G15 两方同时创建同一租约：只有一方成功，远端引用属于成功的一方', async () => {
  for (let round = 0; round < 3; round++) {
    const { bare, clones: [a, b] } = makeRemote(2);
    const task = `M-R${round}`;
    const [ra, rb] = await Promise.all([
      runChild(['acquireLease', a, task, 'A', String(NOW), String(TTL)]),
      runChild(['acquireLease', b, task, 'B', String(NOW), String(TTL)]),
    ]);
    assert.equal([ra.ok, rb.ok].filter(Boolean).length, 1, `第 ${round} 轮：应恰好一方成功（A=${ra.ok} B=${rb.ok}）`);
    const winner = ra.ok ? ra : rb;
    const loser = ra.ok ? rb : ra;
    const winnerName = ra.ok ? 'A' : 'B';
    assert.equal(remoteRef(bare, task), winner.sha);
    assert.equal(loser.holder, winnerName);
    const msg = JSON.parse(git(bare, 'log', '-1', '--format=%B', winner.sha));
    assert.equal(msg.holder, winnerName);
  }
});

test('G16 两方同时接管同一个过期租约：只有一方成功', async () => {
  const { bare, clones: [a, b, c] } = makeRemote(3);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B9', holder: 'A', nowMs: NOW, ttlMs: TTL });
  const later = String(NOW + TTL + 5000);
  const [rb, rc] = await Promise.all([
    runChild(['acquireLease', b, 'M-B9', 'B', later, String(TTL)]),
    runChild(['acquireLease', c, 'M-B9', 'C', later, String(TTL)]),
  ]);
  assert.equal([rb.ok, rc.ok].filter(Boolean).length, 1, `应恰好一方接管（B=${rb.ok} C=${rc.ok}）`);
  const winner = rb.ok ? rb : rc;
  assert.equal(remoteRef(bare, 'M-B9'), winner.sha);
  assert.equal((await readLease({ repoDir: a, remote: 'origin', task: 'M-B9' })).holder, rb.ok ? 'B' : 'C');
});

test('G17 本地视图陈旧也不能覆盖：克隆 B 从未 fetch，A 已持有时 B 认领失败', async () => {
  const { bare, clones: [a, b] } = makeRemote(2);
  const ra = await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B8', holder: 'A', nowMs: NOW, ttlMs: TTL });
  assert.equal(gitTry(b, 'rev-parse', '--verify', '-q', 'refs/eng/leases/M-B8').status === 0 ? 'local' : 'none', 'none');
  const rb = await acquireLease({ repoDir: b, remote: 'origin', task: 'M-B8', holder: 'B', nowMs: NOW, ttlMs: TTL });
  assert.equal(rb.ok, false);
  assert.equal(remoteRef(bare, 'M-B8'), ra.sha);
});
