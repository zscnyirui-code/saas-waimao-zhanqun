// tools/eng/tests/eng13-conductor-git-fleet.test.mjs
//
// ENG-13 调度器 · 第 14.7 节 git.mjs 的多工位部分：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 10、14.2、14.7 节。
// 覆盖 listLeases、dropLease、publishJsonRef、readJsonRef、listJsonRefs，以及 renewLease 的 extra 合并语义。
// 约定：
// - 一切仓库建在 os.tmpdir() 下：一个 bare 仓库当 remote（远端名 origin），两三个克隆当不同机器；结束时删除。
// - 本文件在独立测试进程里运行，对 process.env 的调整只影响本进程与它的子进程：隔离全局与系统 Git 配置。
// - remote 参数传远端名 'origin'；函数可能同步或异步，一律 await。
// - listJsonRefs 的返回形状规格只说“前缀下全部可解析的引用”：这里按 readJsonRef 的形状（{ sha, ...payload }）检查每一项。

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { acquireLease, readLease, renewLease, listLeases, dropLease, publishJsonRef, readJsonRef, listJsonRefs } from '../conductor/git.mjs';

const NOW = Date.parse('2026-11-29T08:00:00.000Z');
const TTL = 10 * 60_000;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
const SCRATCH = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eng13-gitfleet-')));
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

/** bare 远端 + 种子提交 + n 个克隆（每个克隆代表一台机器）。 */
function makeRemote(nClones = 2) {
  const base = fs.mkdtempSync(path.join(SCRATCH, 'r-'));
  const bare = path.join(base, 'remote.git');
  git(base, 'init', '--bare', '-b', 'main', bare);
  const seed = path.join(base, 'seed');
  git(base, 'init', '-b', 'main', seed);
  fs.writeFileSync(path.join(seed, 'README.md'), '种子\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'seed');
  git(seed, 'remote', 'add', 'origin', bare);
  git(seed, 'push', 'origin', 'main');
  const clones = [];
  for (let i = 0; i < nClones; i++) {
    const c = path.join(base, `clone-${i}`);
    git(base, 'clone', '-q', bare, c);
    clones.push(c);
  }
  return { base, bare, clones };
}

const remoteSha = (bare, ref) => {
  const r = gitTry(bare, 'rev-parse', '--verify', '-q', ref);
  return r.status === 0 ? r.stdout.trim() : null;
};
/** 在远端直接放一个说明为任意文本的空树提交。 */
function putRawRef(clone, ref, message) {
  const sha = git(clone, 'commit-tree', EMPTY_TREE, '-m', message);
  git(clone, 'push', '-q', 'origin', `${sha}:${ref}`);
  return sha;
}
const byTask = (a, b) => a.task.localeCompare(b.task);

// ---------------------------------------------------------------------------
// listLeases
// ---------------------------------------------------------------------------

test('GF1 listLeases：远端没有租约时返回 []', async () => {
  const { clones: [a] } = makeRemote(1);
  assert.deepEqual(await listLeases({ repoDir: a, remote: 'origin' }), []);
});

test('GF2 listLeases：返回远端全部租约（另一台机器写的也能看到），含扩展字段与 sha', async () => {
  const { bare, clones: [a, b, c] } = makeRemote(3);
  assert.equal((await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'w-a', nowMs: NOW, ttlMs: TTL })).ok, true);
  assert.equal((await acquireLease({ repoDir: b, remote: 'origin', task: 'ENG-13', holder: 'w-b', nowMs: NOW + 1, ttlMs: TTL })).ok, true);
  const ext = { state: 'running', role: 'implement', family: 'claude', tier: 'build', model: 'claude-sonnet-5-5', branch: 'agent/w-a/M-B1' };
  assert.equal((await renewLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'w-a', nowMs: NOW + 2, ttlMs: TTL, extra: ext })).ok, true);

  const list = [...(await listLeases({ repoDir: c, remote: 'origin' }))].sort(byTask);
  assert.equal(list.length, 2);
  const [eng, mb1] = list;
  assert.equal(eng.task, 'ENG-13');
  assert.equal(eng.holder, 'w-b');
  assert.equal(eng.renewedAt, NOW + 1);
  assert.equal(eng.ttlMs, TTL);
  assert.equal(eng.sha, remoteSha(bare, 'refs/eng/leases/ENG-13'));
  assert.equal(mb1.task, 'M-B1');
  assert.equal(mb1.holder, 'w-a');
  assert.equal(mb1.renewedAt, NOW + 2);
  assert.equal(mb1.sha, remoteSha(bare, 'refs/eng/leases/M-B1'));
  for (const [k, v] of Object.entries(ext)) assert.equal(mb1[k], v, `扩展字段 ${k}`);
});

test('GF3 listLeases：只列 refs/eng/leases/*，不含看板与工位心跳', async () => {
  const { clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'w-a', nowMs: NOW, ttlMs: TTL });
  await publishJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/board', payload: { generatedAt: NOW, ready: [] } });
  await publishJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/workers/w-a', payload: { worker: 'w-a', renewedAt: NOW } });
  const list = await listLeases({ repoDir: b, remote: 'origin' });
  assert.deepEqual(list.map((l) => l.task), ['M-B1']);
});

test('GF4 listLeases：读到的是远端最新值（本地视图陈旧也不影响）', async () => {
  const { clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B5', holder: 'w-a', nowMs: NOW, ttlMs: TTL });
  const first = await listLeases({ repoDir: b, remote: 'origin' });
  assert.equal(first[0].renewedAt, NOW);
  await renewLease({ repoDir: a, remote: 'origin', task: 'M-B5', holder: 'w-a', nowMs: NOW + 5000, ttlMs: TTL, extra: { state: 'done', result: { summary: '完成', tests: '全过' } } });
  const second = await listLeases({ repoDir: b, remote: 'origin' });
  assert.equal(second.length, 1);
  assert.equal(second[0].renewedAt, NOW + 5000);
  assert.equal(second[0].state, 'done');
  assert.deepEqual(second[0].result, { summary: '完成', tests: '全过' });
  assert.notEqual(second[0].sha, first[0].sha);
});

// ---------------------------------------------------------------------------
// dropLease
// ---------------------------------------------------------------------------

test('GF5 dropLease：远端仍是 expectSha 时删除，ok=true，之后读不到、别人可再认领', async () => {
  const { bare, clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'w-a', nowMs: NOW, ttlMs: TTL });
  const [l] = await listLeases({ repoDir: b, remote: 'origin' });
  const r = await dropLease({ repoDir: b, remote: 'origin', task: 'M-B1', expectSha: l.sha });
  assert.equal(r.ok, true);
  assert.equal(remoteSha(bare, 'refs/eng/leases/M-B1'), null);
  assert.equal(await readLease({ repoDir: a, remote: 'origin', task: 'M-B1' }), null);
  assert.equal((await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'w-c', nowMs: NOW + 1, ttlMs: TTL })).ok, true);
});

test('GF6 dropLease：租约已被续约（sha 变了）时不删，ok=false，远端保持新值', async () => {
  const { bare, clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B2', holder: 'w-a', nowMs: NOW, ttlMs: TTL });
  const [old] = await listLeases({ repoDir: b, remote: 'origin' });
  await renewLease({ repoDir: a, remote: 'origin', task: 'M-B2', holder: 'w-a', nowMs: NOW + 1000, ttlMs: TTL });
  const now = remoteSha(bare, 'refs/eng/leases/M-B2');
  assert.notEqual(now, old.sha);
  const r = await dropLease({ repoDir: b, remote: 'origin', task: 'M-B2', expectSha: old.sha });
  assert.equal(r.ok, false);
  assert.equal(remoteSha(bare, 'refs/eng/leases/M-B2'), now);
  assert.equal((await readLease({ repoDir: b, remote: 'origin', task: 'M-B2' })).renewedAt, NOW + 1000);
});

test('GF7 dropLease：只删指定任务，别的租约不受影响', async () => {
  const { bare, clones: [a] } = makeRemote(1);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-C1', holder: 'w', nowMs: NOW, ttlMs: TTL });
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-C2', holder: 'w', nowMs: NOW, ttlMs: TTL });
  const sha1 = remoteSha(bare, 'refs/eng/leases/M-C1');
  const sha2 = remoteSha(bare, 'refs/eng/leases/M-C2');
  assert.equal((await dropLease({ repoDir: a, remote: 'origin', task: 'M-C1', expectSha: sha1 })).ok, true);
  assert.equal(remoteSha(bare, 'refs/eng/leases/M-C2'), sha2);
  // 拿别的任务的 sha 去删，也不能删
  assert.equal((await dropLease({ repoDir: a, remote: 'origin', task: 'M-C2', expectSha: sha1 })).ok, false);
  assert.equal(remoteSha(bare, 'refs/eng/leases/M-C2'), sha2);
});

// ---------------------------------------------------------------------------
// publishJsonRef / readJsonRef
// ---------------------------------------------------------------------------

test('GF8 publishJsonRef：写成空树提交、说明为 payload 的 JSON，返回 { ok, sha }，sha 即远端引用', async () => {
  const { bare, clones: [a] } = makeRemote(1);
  const payload = { generatedAt: NOW, target: 'main', targetSha: 'f'.repeat(40), ready: [{ id: 'M-B1', title: '报价' }], history: {}, fanout: {} };
  const r = await publishJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/board', payload });
  assert.equal(r.ok, true);
  assert.equal(r.sha, remoteSha(bare, 'refs/eng/board'));
  assert.equal(git(bare, 'rev-parse', `${r.sha}^{tree}`), EMPTY_TREE);
  assert.deepEqual(JSON.parse(git(bare, 'log', '-1', '--format=%B', r.sha)), payload);
});

test('GF9 readJsonRef：另一台机器读回 { sha, ...payload }', async () => {
  const { clones: [a, b] } = makeRemote(2);
  const payload = { worker: 'shaoyi-mac-claude1', families: ['claude'], caps: ['cloud'], renewedAt: NOW, pools: { claude: { cooldownUntil: NOW + 1000 } } };
  const { sha } = await publishJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/workers/shaoyi-mac-claude1', payload });
  const got = await readJsonRef({ repoDir: b, remote: 'origin', ref: 'refs/eng/workers/shaoyi-mac-claude1' });
  assert.deepEqual(got, { sha, ...payload });
});

test('GF10 publishJsonRef 强推：后写覆盖先写（即使后写方本地没有先写的提交）', async () => {
  const { bare, clones: [a, b] } = makeRemote(2);
  const r1 = await publishJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/board', payload: { generatedAt: NOW, n: 1 } });
  const r2 = await publishJsonRef({ repoDir: b, remote: 'origin', ref: 'refs/eng/board', payload: { generatedAt: NOW + 1, n: 2 } });
  assert.equal(r2.ok, true);
  assert.notEqual(r2.sha, r1.sha);
  assert.equal(remoteSha(bare, 'refs/eng/board'), r2.sha);
  const r3 = await publishJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/board', payload: { generatedAt: NOW + 2, n: 3 } });
  assert.equal(r3.ok, true);
  assert.deepEqual(await readJsonRef({ repoDir: b, remote: 'origin', ref: 'refs/eng/board' }), { sha: r3.sha, generatedAt: NOW + 2, n: 3 });
});

test('GF11 readJsonRef：引用不存在返回 null', async () => {
  const { clones: [a] } = makeRemote(1);
  assert.equal(await readJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/board' }), null);
});

test('GF12 readJsonRef：说明不是 JSON 返回 null', async () => {
  const { clones: [a, b] } = makeRemote(2);
  putRawRef(a, 'refs/eng/board', '这不是 JSON {');
  assert.equal(await readJsonRef({ repoDir: b, remote: 'origin', ref: 'refs/eng/board' }), null);
});

// ---------------------------------------------------------------------------
// listJsonRefs
// ---------------------------------------------------------------------------

test('GF13 listJsonRefs：返回前缀下全部可解析的引用，跳过不可解析的、不含前缀以外的', async () => {
  const { clones: [a, b] } = makeRemote(2);
  const w1 = await publishJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/workers/w1', payload: { worker: 'w1', renewedAt: NOW } });
  const w2 = await publishJsonRef({ repoDir: b, remote: 'origin', ref: 'refs/eng/workers/w2', payload: { worker: 'w2', renewedAt: NOW + 1 } });
  putRawRef(a, 'refs/eng/workers/broken', 'not json');
  await publishJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/board', payload: { worker: 'board-not-a-worker' } });
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-B1', holder: 'w1', nowMs: NOW, ttlMs: TTL });

  const list = await listJsonRefs({ repoDir: b, remote: 'origin', prefix: 'refs/eng/workers/' });
  assert.ok(Array.isArray(list));
  assert.equal(list.length, 2, JSON.stringify(list));
  const by = Object.fromEntries(list.map((x) => [x.worker, x]));
  assert.deepEqual(Object.keys(by).sort(), ['w1', 'w2']);
  assert.equal(by.w1.sha, w1.sha);
  assert.equal(by.w1.renewedAt, NOW);
  assert.equal(by.w2.sha, w2.sha);
  assert.equal(by.w2.renewedAt, NOW + 1);
});

test('GF14 listJsonRefs：前缀下没有引用时返回 []', async () => {
  const { clones: [a] } = makeRemote(1);
  await publishJsonRef({ repoDir: a, remote: 'origin', ref: 'refs/eng/board', payload: { x: 1 } });
  assert.deepEqual(await listJsonRefs({ repoDir: a, remote: 'origin', prefix: 'refs/eng/workers/' }), []);
});

// ---------------------------------------------------------------------------
// renewLease 的 extra 合并
// ---------------------------------------------------------------------------

test('GF15 renewLease extra：与之前的扩展字段合并，后写的覆盖；不带 extra 续约保留扩展字段', async () => {
  const { clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-D1', holder: 'w-a', nowMs: NOW, ttlMs: TTL });
  const ext = { state: 'running', role: 'implement', family: 'codex', tier: 'build', model: 'gpt-5-codex', branch: 'agent/w-a/M-D1' };
  assert.equal((await renewLease({ repoDir: a, remote: 'origin', task: 'M-D1', holder: 'w-a', nowMs: NOW + 1000, ttlMs: TTL, extra: ext })).ok, true);
  assert.equal((await renewLease({ repoDir: a, remote: 'origin', task: 'M-D1', holder: 'w-a', nowMs: NOW + 2000, ttlMs: TTL })).ok, true);
  let [l] = await listLeases({ repoDir: b, remote: 'origin' });
  assert.equal(l.renewedAt, NOW + 2000);
  for (const [k, v] of Object.entries(ext)) assert.equal(l[k], v, `不带 extra 续约后 ${k} 应保留`);

  const done = { state: 'done', result: { summary: '实现完成', tests: '12/12' } };
  assert.equal((await renewLease({ repoDir: a, remote: 'origin', task: 'M-D1', holder: 'w-a', nowMs: NOW + 3000, ttlMs: TTL, extra: done })).ok, true);
  [l] = await listLeases({ repoDir: b, remote: 'origin' });
  assert.equal(l.task, 'M-D1');
  assert.equal(l.holder, 'w-a');
  assert.equal(l.renewedAt, NOW + 3000);
  assert.equal(l.ttlMs, TTL);
  assert.equal(l.state, 'done', '后写的覆盖');
  assert.deepEqual(l.result, done.result);
  for (const k of ['role', 'family', 'tier', 'model', 'branch']) assert.equal(l[k], ext[k], `${k} 应保留`);
});

test('GF16 renewLease extra：holder 不是自己时 ok=false，租约与扩展字段都不变', async () => {
  const { bare, clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-D2', holder: 'w-a', nowMs: NOW, ttlMs: TTL });
  await renewLease({ repoDir: a, remote: 'origin', task: 'M-D2', holder: 'w-a', nowMs: NOW + 1, ttlMs: TTL, extra: { state: 'running', branch: 'agent/w-a/M-D2' } });
  const before = remoteSha(bare, 'refs/eng/leases/M-D2');
  const r = await renewLease({ repoDir: b, remote: 'origin', task: 'M-D2', holder: 'w-b', nowMs: NOW + 2, ttlMs: TTL, extra: { state: 'done', branch: 'agent/w-b/M-D2' } });
  assert.equal(r.ok, false);
  assert.equal(remoteSha(bare, 'refs/eng/leases/M-D2'), before);
  const [l] = await listLeases({ repoDir: b, remote: 'origin' });
  assert.equal(l.holder, 'w-a');
  assert.equal(l.state, 'running');
  assert.equal(l.branch, 'agent/w-a/M-D2');
  assert.equal(l.renewedAt, NOW + 1);
});

test('GF17 renewLease extra：失败与额度耗尽的状态也能写回（failed、quota）', async () => {
  const { clones: [a, b] } = makeRemote(2);
  await acquireLease({ repoDir: a, remote: 'origin', task: 'M-E1', holder: 'w-a', nowMs: NOW, ttlMs: TTL });
  await renewLease({ repoDir: a, remote: 'origin', task: 'M-E1', holder: 'w-a', nowMs: NOW + 1, ttlMs: TTL, extra: { state: 'failed' } });
  assert.equal((await listLeases({ repoDir: b, remote: 'origin' }))[0].state, 'failed');
  await renewLease({ repoDir: a, remote: 'origin', task: 'M-E1', holder: 'w-a', nowMs: NOW + 2, ttlMs: TTL, extra: { state: 'quota' } });
  assert.equal((await listLeases({ repoDir: b, remote: 'origin' }))[0].state, 'quota');
});
