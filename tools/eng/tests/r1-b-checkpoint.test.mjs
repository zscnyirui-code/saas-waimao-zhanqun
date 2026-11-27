// tools/eng/tests/r1-b-checkpoint.test.mjs
//
// 第一轮独立审查（.eng/runtime/review/eng-tooling-r1.json）B 组的回归测试：检查点、密钥与渲染。
// 覆盖的发现：#4、#13（检查点与 .gitignore 部分）、#5 与 #28（检查点编号部分）、#6、#8（检查点部分）、#10、#17，
// 以及低级发现 L3、L11、L14、L15。用例名里带发现编号，便于对照。
//
// 期望值的来源：规格 docs/engineering/ENG-STATE-SPEC.md、审查发现本身、总控对 B 组的决定（下文简称“决定 n”）。
// 约定与 helpers.mjs 相同：每个用例自建临时项目，结束后清理；所有 eng 命令都在临时目录里执行。
// 只读取真实项目里的两个文件：根目录的 .gitignore 与 tools/eng/lib/secret-paths.mjs（决定 1 指定的共用清单）。
// 测试数据里的“密钥”都是标记字符串，不含任何真实密钥的格式。

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { SECRET_GITIGNORE_LINES, isSecretPath } from '../lib/secret-paths.mjs';
import {
  at,
  canonical,
  checkEventChain,
  childEnv,
  describeRun,
  gitIn,
  makeProject,
  makeTreeReadOnly,
  okData,
  problemCodes,
  revParse,
  runEng,
  runEngAt,
  sha256,
  spawnEng,
} from './helpers.mjs';

// ---------------------------------------------------------------------------
// 常量与小工具
// ---------------------------------------------------------------------------

/** 真实项目根目录（只用来读 .gitignore）。 */
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

/** 默认会话在基准时间之后 min 分钟，可叠加别的环境变量。 */
const A = (min, extra = {}) => ({ ENG_NOW: at(min), ...extra });

const HEX40 = /^[0-9a-f]{40}$/;
const CP_ID = /^CP-\d{6}$/;
const TR_ID = /^TR-\d{6}$/;
const START = '<!-- eng:auto:start -->';
const END = '<!-- eng:auto:end -->';
const ZONED = ['PROGRESS.md', 'HANDOVER.md', 'BLOCKERS.md'];
const RENDERED = ['TASKS.md', 'PROGRESS.md', 'HANDOVER.md', 'BLOCKERS.md', 'docs/TRACEABILITY.md'];

/** 密钥文件内容里的标记：出现在任何 Git 对象里都算泄漏。 */
const MARK = 'R1B-TOP-SECRET-MARKER';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const brief = (v, n = 800) => JSON.stringify(v ?? null).slice(0, n);
const idOf = (x) => (typeof x === 'string' ? x : (x?.id ?? x?.task ?? null));
const ids = (list) => (Array.isArray(list) ? list.map(idOf) : []);
const relOf = (s) => String(s).replace(/\\/g, '/').replace(/^\.\//, '');

/** 跑 checkpoint save，要求成功，返回 data（§9：{checkpoint, git_written, commit, wip_commit}）。 */
function saveCp(p, args, env, what = 'checkpoint save') {
  const res = p.run(['checkpoint', 'save', ...args], { env });
  const data = okData(res, what);
  assert.ok(isObj(data.checkpoint), `${what}：data.checkpoint 应是清单对象（§9）${describeRun(res)}`);
  assert.match(String(data.checkpoint.id), CP_ID, `${what}：检查点 ID 形如 CP-000001（§9）${describeRun(res)}`);
  return data;
}

/** 断言命令被拒绝：退出码非 0，stdout 是 {"ok":false,"error":{"code":<code>}}。 */
function expectRefused(res, code, what) {
  assert.notEqual(res.code, 0, `${what}：应被拒绝（退出码非 0）${describeRun(res)}`);
  assert.ok(
    isObj(res.json) && res.json.ok === false && isObj(res.json.error),
    `${what}：被拒绝时 stdout 应是 {"ok":false,"error":{"code","message"}}（§1）${describeRun(res)}`,
  );
  assert.equal(res.json.error.code, code, `${what}：错误码应为 ${code}，实际 ${res.json.error.code}${describeRun(res)}`);
}

/** 某个提交（或任何能解析成树的引用）里的全部文件路径。 */
function treeFiles(dir, ref) {
  return gitIn(dir, ['ls-tree', '-r', '--name-only', '-z', ref]).stdout.split('\0').filter(Boolean).sort();
}

/** git show <ref>:<file>；不存在返回 null。ref 为空串时读索引里的版本。 */
function showAt(dir, ref, file) {
  const r = gitIn(dir, ['show', `${ref}:${file}`], { check: false });
  return r.code === 0 ? r.stdout : null;
}

/** 索引里的全部路径。 */
function indexFiles(dir) {
  return gitIn(dir, ['ls-files', '-z']).stdout.split('\0').filter(Boolean).sort();
}

/** 一段内容作为 blob 的对象名（只计算，不写进仓库）。 */
function blobOf(dir, content) {
  return gitIn(dir, ['hash-object', '--stdin'], { input: content }).stdout.trim();
}

/** 从所有引用（分支、标签、refs/eng/*）可达的全部对象名。 */
function reachableObjects(dir) {
  return new Set(
    gitIn(dir, ['rev-list', '--objects', '--all'])
      .stdout.split('\n')
      .map((l) => l.split(' ')[0])
      .filter(Boolean),
  );
}

function parentsOf(dir, commit) {
  return gitIn(dir, ['rev-list', '--parents', '-n', '1', commit]).stdout.trim().split(/\s+/).slice(1);
}

/** 用户代码的未提交状态（.eng/ 自身的变化不算）。 */
function userPorcelain(dir) {
  return gitIn(dir, ['status', '--porcelain=v1', '--untracked-files=all', '--', '.', ':(exclude).eng']).stdout;
}

/** .eng/checkpoints 下的清单文件名。 */
function manifestFiles(p) {
  try {
    return fs.readdirSync(p.abs('.eng/checkpoints')).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

/** state.json 里登记的检查点 ID（§2.2 的 checkpoints:{}）。 */
function stateCheckpointIds(p) {
  return Object.keys(p.readJson('.eng/state.json').checkpoints ?? {}).sort();
}

/**
 * 清单里（git.changed_files 与 git.worktrees 之外）出现的所有“路径数组”：
 * 元素是字符串，或带 path 字段的对象。返回 [{at, paths}]。
 */
function pathListsIn(manifest) {
  const lists = [];
  const walk = (v, keyPath) => {
    if (Array.isArray(v)) {
      const paths = v
        .map((x) => (typeof x === 'string' ? x : isObj(x) && typeof x.path === 'string' ? x.path : null))
        .filter((x) => x !== null)
        .map(relOf);
      if (paths.length) lists.push({ at: keyPath, paths });
      v.forEach((x, i) => walk(x, `${keyPath}[${i}]`));
      return;
    }
    if (isObj(v)) {
      for (const [k, val] of Object.entries(v)) {
        const kp = keyPath ? `${keyPath}.${k}` : k;
        if (kp === 'git.changed_files' || kp === 'git.worktrees') continue;
        walk(val, kp);
      }
    }
  };
  walk(manifest, '');
  return lists;
}

/** 决定 1：清单里如实记下被排除的路径（字段名不限，但不能只靠 git.changed_files）。 */
function assertExcludedRecorded(manifest, expected, notExpected, what) {
  const lists = pathListsIn(manifest);
  const hit = lists.find((l) => expected.every((e) => l.paths.includes(e)));
  assert.ok(
    hit,
    `${what}：清单里应如实记下被排除的密钥路径 ${brief(expected)}（决定 1；git.changed_files 本来就列出全部未提交文件，不算），` +
      `实际清单里的路径数组：${brief(lists, 2000)}`,
  );
  for (const n of notExpected) {
    assert.ok(!hit.paths.includes(n), `${what}：${n} 不是密钥文件，不应记为被排除（实际 ${hit.at} = ${brief(hit.paths)}）`);
  }
}

/** 清单里（git.worktrees 之外）是否提到某个目录路径（按原样或解析符号链接后的形式）。 */
function mentionsOutsideWorktreeList(manifest, dir) {
  const copy = JSON.parse(JSON.stringify(manifest));
  if (isObj(copy.git)) delete copy.git.worktrees;
  const text = JSON.stringify(copy);
  const forms = new Set([dir, path.resolve(dir)]);
  try {
    forms.add(fs.realpathSync(dir));
  } catch {}
  return [...forms].some((f) => text.includes(JSON.stringify(f).slice(1, -1)));
}

// ---------------------------------------------------------------------------
// #4、#13 检查点与 .gitignore：密钥文件不进 Git 索引与对象（决定 1）
// ---------------------------------------------------------------------------

/** 未跟踪、也没被忽略的密钥类文件（临时项目没有 .gitignore，最考验排除逻辑）。 */
const UNTRACKED_SECRETS = {
  '.env': `${MARK} .env\n`,
  '.env.local': `${MARK} .env.local\n`,
  'apps/web/.env.production': `${MARK} apps/web/.env.production\n`,
  'certs/server.key': `${MARK} certs/server.key\n`,
  'certs/server.pem': `${MARK} certs/server.pem\n`,
  'certs/client.p12': `${MARK} certs/client.p12\n`,
  'deploy/id_ed25519': `${MARK} deploy/id_ed25519\n`,
  'deploy/id_rsa.pub': `${MARK} deploy/id_rsa.pub\n`,
};
const LEGACY = 'config/legacy.pem';
const LEGACY_V1 = `${MARK} legacy v1（以前直接用 git 提交进去的）\n`;
const LEGACY_V2 = `${MARK} legacy v2（未提交的改动）\n`;

/** 测试数据自检：与共用清单的判断一致，免得清单改了而测试数据没跟上。 */
function assertSecretFixture() {
  for (const rel of [...Object.keys(UNTRACKED_SECRETS), LEGACY]) {
    assert.equal(isSecretPath(rel), true, `测试自身错误：${rel} 应被 secret-paths.mjs 判为密钥文件`);
  }
  for (const rel of ['.env.example', 'src/app.txt', 'notes/todo.txt']) {
    assert.equal(isSecretPath(rel), false, `测试自身错误：${rel} 不应被判为密钥文件`);
  }
}

/**
 * 准备一个工作区：已跟踪的密钥 config/legacy.pem（基线是 v1，工作区改成 v2）、
 * 一个普通文件的修改、.env.example（模板，照常提交）与一批未跟踪的密钥文件。
 * 返回各密钥内容的 blob 名（这些对象不许从任何引用可达）。
 */
function prepareSecrets(p) {
  assertSecretFixture();
  p.write(LEGACY, LEGACY_V1);
  p.write('src/app.txt', 'app v1\n');
  p.commitAll('baseline（含已跟踪的 legacy.pem）');
  p.write(LEGACY, LEGACY_V2);
  p.write('src/app.txt', 'app v2\n');
  p.write('.env.example', 'API_KEY=\n');
  for (const [rel, text] of Object.entries(UNTRACKED_SECRETS)) p.write(rel, text);
  return [...Object.values(UNTRACKED_SECRETS), LEGACY_V2].map((c) => blobOf(p.root, c));
}

/** 断言一个提交（或树）里没有未跟踪的密钥，已跟踪的密钥是 HEAD 的版本，普通改动照常在。 */
function assertSnapshotClean(p, commit, what) {
  const files = treeFiles(p.root, commit);
  for (const rel of Object.keys(UNTRACKED_SECRETS)) {
    assert.ok(!files.includes(rel), `${what}：未跟踪的密钥文件 ${rel} 不许进 Git 对象（决定 1），实际树里有：${brief(files)}`);
  }
  assert.equal(
    showAt(p.root, commit, LEGACY),
    LEGACY_V1,
    `${what}：已入库的密钥文件 ${LEGACY} 应保持 HEAD 的版本（决定 1），工作区里未提交的新内容不许进去`,
  );
  assert.equal(showAt(p.root, commit, 'src/app.txt'), 'app v2\n', `${what}：普通文件的改动照常进快照（§9 git add -A）`);
  assert.equal(showAt(p.root, commit, '.env.example'), 'API_KEY=\n', `${what}：.env.example 是模板不是密钥，照常进快照（§12.2）`);
}

function assertBlobsUnreachable(p, blobs, what) {
  const objs = reachableObjects(p.root);
  const leaked = blobs.filter((b) => objs.has(b));
  assert.deepEqual(leaked, [], `${what}：密钥文件的内容不许出现在任何引用可达的 Git 对象里（决定 1），泄漏的 blob：${brief(leaked)}`);
}

function assertWorktreeSecretsIntact(p, what) {
  for (const [rel, text] of Object.entries(UNTRACKED_SECRETS)) {
    assert.equal(p.read(rel), text, `${what}：检查点不应删除或改动工作区里的密钥文件 ${rel}`);
  }
  assert.equal(p.read(LEGACY), LEGACY_V2, `${what}：工作区里 ${LEGACY} 的未提交内容应原样保留`);
}

test('#4/#13 项目根的 .gitignore 含 secret-paths.mjs 的 SECRET_GITIGNORE_LINES 全部条目，并确实忽略密钥文件、不忽略 .env.example', (t) => {
  const text = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const missing = SECRET_GITIGNORE_LINES.filter((l) => !lines.includes(l));
  assert.deepEqual(missing, [], `决定 1：.gitignore 应逐行含有 SECRET_GITIGNORE_LINES 的全部条目，缺：${brief(missing)}`);

  // 语义核对：把真实的 .gitignore 放进临时仓库，用 git check-ignore 判断
  const p = makeProject({ init: false });
  t.after(p.cleanup);
  p.write('.gitignore', text);
  const ignored = (rel) => p.git(['check-ignore', '-q', '--no-index', rel], { check: false }).code === 0;
  const shouldIgnore = [
    '.env',
    '.env.local',
    'apps/web/.env.production',
    'server.pem',
    'certs/dev.key',
    'deploy/cert.p12',
    'id_rsa',
    'home/id_rsa.pub',
    'id_ed25519',
    'keys/id_ed25519.pub',
  ];
  const shouldKeep = ['.env.example', 'apps/web/.env.example', 'src/app.ts', 'docs/keys.md'];
  for (const rel of shouldIgnore) {
    assert.equal(isSecretPath(rel), true, `测试自身错误：${rel} 应被 secret-paths.mjs 判为密钥文件`);
    assert.ok(ignored(rel), `决定 1：项目的 .gitignore 应忽略密钥文件 ${rel}`);
  }
  for (const rel of shouldKeep) {
    assert.equal(isSecretPath(rel), false, `测试自身错误：${rel} 不应被判为密钥文件`);
    assert.ok(!ignored(rel), `决定 1：${rel} 不是密钥文件，.gitignore 不应忽略它（.env.example 是要提交的模板）`);
  }
});

test('#4/#13 checkpoint save --commit：未跟踪的密钥文件不进索引与提交，已跟踪的密钥保持 HEAD 的版本，清单如实记下被排除的路径', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  const blobs = prepareSecrets(p);

  const data = saveCp(p, ['--note', '带密钥文件的正式检查点', '--commit'], A(1), '#4 checkpoint save --commit');
  const id = String(data.checkpoint.id);
  assert.equal(data.git_written, true, `#4：Git 写入应成功（git_written=true）${brief(data.checkpoint.git)}`);
  const commit = revParse(p.root, `refs/tags/cp/${id}^{commit}`);
  assert.match(String(commit), HEX40, `§9：--commit 应打标签 cp/${id}`);

  assertSnapshotClean(p, commit, '#4 --commit 的提交');
  const idx = indexFiles(p.root);
  for (const rel of Object.keys(UNTRACKED_SECRETS)) {
    assert.ok(!idx.includes(rel), `决定 1：未跟踪的密钥文件 ${rel} 不许留在 Git 索引里，实际索引：${brief(idx)}`);
  }
  assert.equal(showAt(p.root, '', LEGACY), LEGACY_V1, `决定 1：索引里的 ${LEGACY} 应是 HEAD 的版本`);
  assertBlobsUnreachable(p, blobs, '#4 --commit');
  assertWorktreeSecretsIntact(p, '#4 --commit');

  const m = p.readJson(`.eng/checkpoints/${id}.json`);
  assertExcludedRecorded(m, [...Object.keys(UNTRACKED_SECRETS), LEGACY], ['src/app.txt', '.env.example'], '#4 --commit 的清单');
});

test('#4/#13 checkpoint save --wip：密钥文件不进 WIP 快照，已跟踪的密钥保持 HEAD 的版本，真实索引不动，清单如实记下被排除的路径', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  const blobs = prepareSecrets(p);
  const before = {
    head: revParse(p.root, 'HEAD'),
    index: p.git(['ls-files', '--stage']).stdout,
    porcelain: userPorcelain(p.root),
  };

  const data = saveCp(p, ['--note', '带密钥文件的保全', '--wip'], A(1), '#13 checkpoint save --wip');
  const id = String(data.checkpoint.id);
  assert.equal(data.git_written, true, `#13：Git 写入应成功（git_written=true）${brief(data.checkpoint.git)}`);
  const wip = revParse(p.root, `refs/eng/wip/${id}^{commit}`);
  assert.match(String(wip), HEX40, `§9：--wip 应 update-ref refs/eng/wip/${id}`);

  assertSnapshotClean(p, wip, '#13 --wip 快照');
  assert.equal(revParse(p.root, 'HEAD'), before.head, '§9：--wip 不动分支');
  assert.equal(p.git(['ls-files', '--stage']).stdout, before.index, '§9：--wip 不动真实的索引');
  assert.equal(userPorcelain(p.root), before.porcelain, '§9：--wip 不动工作区');
  assertBlobsUnreachable(p, blobs, '#13 --wip');
  assertWorktreeSecretsIntact(p, '#13 --wip');

  const m = p.readJson(`.eng/checkpoints/${id}.json`);
  assertExcludedRecorded(m, [...Object.keys(UNTRACKED_SECRETS), LEGACY], ['src/app.txt', '.env.example'], '#13 --wip 的清单');
});

test('#4/#13 recover 自动做的 WIP 快照不含密钥文件', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  p.commitAll('baseline');
  p.write('notes/todo.txt', '未提交的笔记\n');
  const secrets = { 'certs/dev.key': `${MARK} recover certs/dev.key\n`, id_ed25519: `${MARK} recover id_ed25519\n`, '.env': `${MARK} recover .env\n` };
  for (const [rel, text] of Object.entries(secrets)) p.write(rel, text);
  const blobs = Object.values(secrets).map((c) => blobOf(p.root, c));

  const res = p.run(['recover'], { env: A(1) });
  const data = okData(res, '§11 recover');
  const snap = data.git?.wip_snapshot;
  assert.equal(snap?.created, true, `§11：工作区有未提交改动时 recover 应做 WIP 快照，实际 ${brief(snap)}${describeRun(res)}`);
  const wip = revParse(p.root, `${snap.ref}^{commit}`);
  assert.match(String(wip), HEX40, `§11：wip_snapshot.ref（${snap.ref}）应能解析到提交`);
  const files = treeFiles(p.root, wip);
  assert.ok(files.includes('notes/todo.txt'), `§11：WIP 快照应保全未提交的普通文件，实际 ${brief(files)}`);
  for (const rel of Object.keys(secrets)) {
    assert.ok(!files.includes(rel), `决定 1：recover 的 WIP 快照不许含密钥文件 ${rel}，实际 ${brief(files)}`);
  }
  assertBlobsUnreachable(p, blobs, '#13 recover 的 WIP');
  for (const [rel, text] of Object.entries(secrets)) assert.equal(p.read(rel), text, `§11 recover 不清理：${rel} 应原样留在工作区`);
});

test('#4/#13 checkpoint commit <CP>：重试 Git 写入时同样排除密钥文件', (t) => {
  const p = makeProject();
  let restore = null;
  t.after(() => {
    restore?.();
    p.cleanup();
  });
  p.write('src/app.txt', 'v1\n');
  p.commitAll('baseline');
  p.write('src/app.txt', 'v2\n');
  const secret = `${MARK} retry certs/server.key\n`;
  p.write('certs/server.key', secret);
  const blob = blobOf(p.root, secret);

  restore = makeTreeReadOnly(p.abs('.git'));
  if (restore === null) {
    t.skip('当前进程不受目录权限约束，无法用只读 .git 模拟 Git 写入失败');
    return;
  }
  let res;
  try {
    res = p.run(['checkpoint', 'save', '--note', '只读仓库里的检查点', '--commit'], { env: A(1) });
  } finally {
    restore();
  }
  const data = okData(res, '§9 Git 写入失败不算命令失败');
  assert.equal(data.git_written, false, `测试准备：.git 只读时 Git 写入应失败${describeRun(res)}`);
  const id = String(data.checkpoint.id);

  okData(p.run(['checkpoint', 'commit', id], { env: A(2) }), '§9 checkpoint commit <CP>');
  const commit = revParse(p.root, `refs/tags/cp/${id}^{commit}`);
  assert.match(String(commit), HEX40, `§9：checkpoint commit 之后应有标签 cp/${id}`);
  const files = treeFiles(p.root, commit);
  assert.ok(!files.includes('certs/server.key'), `决定 1：checkpoint commit 重试提交时也不许把 certs/server.key 写进提交，实际 ${brief(files)}`);
  assert.equal(showAt(p.root, commit, 'src/app.txt'), 'v2\n', '§9：重试的提交照常包含普通文件的改动');
  assert.ok(!indexFiles(p.root).includes('certs/server.key'), '决定 1：certs/server.key 不许留在索引里');
  assertBlobsUnreachable(p, [blob], '#4 checkpoint commit');
});

// ---------------------------------------------------------------------------
// #5、#28 检查点编号：取各来源的最大编号加一，不复用、不覆盖、不移动（决定 2）
// ---------------------------------------------------------------------------

/** 记下事件日志与快照的当前内容，之后可以“回滚”回去（模拟 git checkout -- .eng/ 或 repair 恢复到较短的链）。 */
function engSnapshot(p) {
  return { events: p.read('.eng/events.jsonl'), state: p.read('.eng/state.json') };
}
function rollbackEng(p, snap) {
  p.write('.eng/events.jsonl', snap.events);
  p.write('.eng/state.json', snap.state);
}

test('#5/#28 检查点编号：事件日志回滚后只剩旧清单文件时，新检查点不复用编号、不覆盖旧清单', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  const snap = engSnapshot(p);
  const first = saveCp(p, ['--note', '回滚前的检查点'], A(1)).checkpoint;
  assert.equal(first.id, 'CP-000001', '测试准备：第一个检查点是 CP-000001');
  const firstText = p.read('.eng/checkpoints/CP-000001.json');

  rollbackEng(p, snap); // 入库的事件日志与快照退回去了，没入库的清单文件留在原处
  const second = saveCp(p, ['--note', '回滚后的检查点'], A(2)).checkpoint;
  assert.equal(second.id, 'CP-000002', `决定 2：编号取 max(事件计数器, 已有清单的最大编号, …)+1，已有 CP-000001.json 时应得 CP-000002，实际 ${second.id}`);
  assert.equal(p.read('.eng/checkpoints/CP-000001.json'), firstText, '决定 2：已存在的清单文件不许被覆盖');
  assert.equal(p.readJson('.eng/checkpoints/CP-000002.json').note, '回滚后的检查点', '新检查点写进自己的清单文件');
  assert.deepEqual(checkEventChain(p.root).problems, [], '§2.1：事件日志仍是完好的哈希链');
});

test('#5/#28 检查点编号：只剩 refs/eng/wip/ 引用时不复用编号，旧引用不被改指，被保全的未提交改动不丢', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  const snap = engSnapshot(p);
  p.write('work.txt', 'precious uncommitted work\n');
  const first = saveCp(p, ['--note', '第一次保全', '--wip'], A(1));
  assert.equal(first.checkpoint.id, 'CP-000001', '测试准备：第一个检查点是 CP-000001');
  const ref1 = revParse(p.root, 'refs/eng/wip/CP-000001^{commit}');
  assert.match(String(ref1), HEX40, '测试准备：refs/eng/wip/CP-000001 应已建好');

  // 事件回滚，清单文件也不见了（例如 git stash -u 把未入库的文件一并收走）：只剩隐藏引用
  rollbackEng(p, snap);
  p.rm('.eng/checkpoints/CP-000001.json');
  p.write('work.txt', 'later work\n');
  const second = saveCp(p, ['--note', '第二次保全', '--wip'], A(2));
  assert.equal(second.checkpoint.id, 'CP-000002', `决定 2：已有 refs/eng/wip/CP-000001 时新编号应为 CP-000002，实际 ${second.checkpoint.id}`);
  assert.equal(second.git_written, true, `决定 2：新编号的引用原本不存在，WIP 应写入成功${brief(second.checkpoint.git)}`);
  assert.equal(revParse(p.root, 'refs/eng/wip/CP-000001^{commit}'), ref1, '决定 2：update-ref 要求引用原本不存在，旧引用不许被改指');
  assert.equal(showAt(p.root, ref1, 'work.txt'), 'precious uncommitted work\n', '#28：被保全的未提交改动仍能从旧引用取回');
  assert.equal(revParse(p.root, 'refs/eng/wip/CP-000002^{commit}'), second.wip_commit, '新快照挂在 refs/eng/wip/CP-000002');
});

test('#5/#28 检查点编号：git reset --hard 退回检查点提交后只剩 cp/ 标签，新检查点不复用编号，旧标签不被移动', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  p.commitAll('baseline（含 .eng）');
  p.write('src/a.txt', 'a\n');
  const first = saveCp(p, ['--note', '里程碑一', '--commit'], A(1));
  assert.equal(first.checkpoint.id, 'CP-000001', '测试准备：第一个检查点是 CP-000001');
  const tag1 = revParse(p.root, 'refs/tags/cp/CP-000001^{commit}');
  assert.match(String(tag1), HEX40, '测试准备：标签 cp/CP-000001 应已打好');

  p.git(['reset', '-q', '--hard', 'HEAD~1']); // 入库的 .eng 一起退回，清单文件随提交消失
  assert.ok(!p.exists('.eng/checkpoints/CP-000001.json'), '测试准备：reset --hard 之后清单文件应随提交一起退回');
  p.write('src/b.txt', 'b\n');
  const second = saveCp(p, ['--note', '里程碑二', '--commit'], A(2));
  assert.equal(second.checkpoint.id, 'CP-000002', `决定 2：已有标签 cp/CP-000001 时新编号应为 CP-000002，实际 ${second.checkpoint.id}`);
  assert.equal(revParse(p.root, 'refs/tags/cp/CP-000001^{commit}'), tag1, '决定 2：去掉 tag -f，旧标签不许被移动');
  assert.equal(revParse(p.root, 'refs/tags/cp/CP-000002^{commit}'), second.commit, '新检查点打自己的标签 cp/CP-000002');
});

test('#5/#28 检查点编号取事件计数器、已有清单、cp/ 标签、refs/eng/wip/ 引用四者的最大编号加一', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  assert.equal(saveCp(p, ['--note', '正常的第一个'], A(1)).checkpoint.id, 'CP-000001', '测试准备');
  const head = revParse(p.root, 'HEAD');
  const orphan = `${JSON.stringify({ schema: 1, id: 'CP-000003', note: '孤儿清单' }, null, 2)}\n`;
  p.write('.eng/checkpoints/CP-000003.json', orphan);
  p.git(['tag', 'cp/CP-000005', head]);
  p.git(['update-ref', 'refs/eng/wip/CP-000007', head]);

  const data = saveCp(p, ['--note', '取最大编号'], A(2));
  assert.equal(data.checkpoint.id, 'CP-000008', `决定 2：max(计数器 1, 清单 3, 标签 5, WIP 引用 7)+1 = CP-000008，实际 ${data.checkpoint.id}`);
  assert.equal(p.read('.eng/checkpoints/CP-000003.json'), orphan, '已有的清单文件不动');
  assert.equal(revParse(p.root, 'refs/tags/cp/CP-000005^{commit}'), head, '已有的标签不动');
  assert.equal(revParse(p.root, 'refs/eng/wip/CP-000007^{commit}'), head, '已有的 WIP 引用不动');
});

test('#5 recover：repair 把计数器退回后，紧接着的自动 WIP 不复用编号，原快照仍有引用、旧清单不被覆盖', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  p.commitAll('baseline（含 .eng）');
  p.write('a.txt', '第一次的未提交工作\n');
  const r1 = okData(p.run(['recover'], { env: A(1) }), '§11 recover（第一次）');
  assert.equal(r1.git?.wip_snapshot?.created, true, `测试准备：第一次 recover 应做 WIP 快照，实际 ${brief(r1.git?.wip_snapshot)}`);
  const ref1Name = String(r1.git.wip_snapshot.ref);
  const ref1 = revParse(p.root, `${ref1Name}^{commit}`);
  const id1 = ref1Name.split('/').pop();
  const m1 = p.read(`.eng/checkpoints/${id1}.json`);

  // 工作区换了内容；事件日志第 2 行（这次 WIP 的 checkpoint.saved）被改坏：中段哈希链断裂
  p.rm('a.txt');
  p.write('b.txt', '第二次的未提交工作\n');
  const file = p.abs('.eng/events.jsonl');
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const e2 = JSON.parse(lines[1]);
  e2.ts = '1999-01-01T00:00:00.000Z';
  lines[1] = JSON.stringify(e2);
  fs.writeFileSync(file, lines.join('\n'));

  const r2 = okData(p.run(['recover'], { env: A(2) }), '§11 recover（第二次，事件日志中段损坏）');
  assert.ok((r2.integrity?.repaired ?? []).length > 0, `测试准备：第二次 recover 应先修复事件日志，实际 ${brief(r2.integrity)}`);
  assert.equal(r2.git?.wip_snapshot?.created, true, `§11：第二次 recover 仍应做 WIP 快照，实际 ${brief(r2.git?.wip_snapshot)}`);
  assert.notEqual(String(r2.git.wip_snapshot.ref), ref1Name, `决定 2：repair 之后新检查点不许复用编号 ${id1}`);
  assert.equal(revParse(p.root, `${ref1Name}^{commit}`), ref1, `#5：原快照的引用 ${ref1Name} 不许被改指`);
  assert.equal(showAt(p.root, ref1, 'a.txt'), '第一次的未提交工作\n', '#5：第一次保全的内容仍能从原引用取回');
  assert.equal(p.read(`.eng/checkpoints/${id1}.json`), m1, `决定 2：旧清单 ${id1}.json 不许被覆盖`);
});

test('#5/#28 并发：8 个进程同时 checkpoint save（一半带 --wip），全部成功，编号互不相同且连续，清单与引用一一对应', async (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  // 与真实项目的 .gitignore 一致：.eng 的瞬时目录不进 Git，免得 git add -A 扫到别的进程的锁文件。
  p.write('.gitignore', '.eng/runtime/\n.eng/locks/\n.eng/quarantine/\n');
  p.write('src/work.txt', '并发保全的内容\n');
  const N = 8;
  const procs = Array.from({ length: N }, (_, i) =>
    spawnEng(p.root, ['checkpoint', 'save', '--note', `并发保存 ${i}`, ...(i % 2 ? ['--wip'] : [])], { json: true, env: A(1), timeout: 60_000 }),
  );
  const results = await Promise.all(procs.map((x) => x.done));
  const got = results.map((r, i) => ({ i, wip: i % 2 === 1, data: okData(r, `并发的第 ${i} 个 checkpoint save`) }));
  const idList = got.map((g) => String(g.data.checkpoint.id)).sort();
  const want = Array.from({ length: N }, (_, i) => `CP-${String(i + 1).padStart(6, '0')}`);
  assert.deepEqual(idList, want, `决定 2：并发保存时编号恰好是 CP-000001…CP-00000${N}，互不重复`);
  for (const g of got) {
    const id = String(g.data.checkpoint.id);
    const m = p.readJson(`.eng/checkpoints/${id}.json`);
    assert.equal(m.id, id, `${id}.json 里的 id 应与文件名一致`);
    assert.equal(m.note, `并发保存 ${g.i}`, `${id}.json 应是第 ${g.i} 个进程写的清单，没有被别的进程覆盖`);
    if (!g.wip) continue;
    // 并发时别的进程正在写 .eng 下的临时文件（state.json.tmp-*），git add -A 可能因此失败，只记 write_error。
    // 那是另一个问题（不在本组的发现里），这里只要求编号正确、失败时如实记下原因。
    if (g.data.git_written) {
      assert.equal(revParse(p.root, `refs/eng/wip/${id}^{commit}`), g.data.wip_commit, `refs/eng/wip/${id} 应指向这次保存的快照`);
    } else {
      assert.ok(m.git?.write_error, `${id}：WIP 没写成时清单里应写明 write_error（§9）`);
    }
  }
  assert.deepEqual(stateCheckpointIds(p), want, '§2.2：状态里恰好登记了这些检查点');
  assert.deepEqual(checkEventChain(p.root).problems, [], '§2.1：事件日志仍是完好的哈希链');
});

// ---------------------------------------------------------------------------
// #6 Git 有做到一半的操作时，正式检查点拒绝；--wip 照常（决定 3）
// ---------------------------------------------------------------------------

/** 构造必然冲突的历史：c1 → other(c2) / main(c3)；.eng/ 不进 Git，免得它的改动挡住变基。返回 c3。 */
function conflictRepo(p) {
  fs.mkdirSync(p.abs('.git/info'), { recursive: true });
  fs.appendFileSync(p.abs('.git/info/exclude'), '\n.eng/\n');
  p.write('f.txt', 'base\n');
  p.commitAll('c1 base');
  p.git(['checkout', '-q', '-b', 'other']);
  p.write('f.txt', 'other\n');
  p.commitAll('c2 other');
  p.git(['checkout', '-q', 'main']);
  p.write('f.txt', 'main\n');
  return p.commitAll('c3 main');
}

/** HEAD、索引（含冲突的各个 stage）、全部引用、工作区状态。 */
function repoState(dir) {
  return {
    head: revParse(dir, 'HEAD'),
    index: gitIn(dir, ['ls-files', '--stage']).stdout,
    refs: gitIn(dir, ['for-each-ref', '--format=%(refname) %(objectname)']).stdout,
    porcelain: gitIn(dir, ['status', '--porcelain=v1', '--untracked-files=all']).stdout,
  };
}

const IN_PROGRESS_OPS = [
  { op: 'merge', start: () => ['merge', '--no-edit', 'other'], marker: ['MERGE_HEAD'], abort: ['merge', '--abort'] },
  { op: 'cherry-pick', start: () => ['cherry-pick', 'other'], marker: ['CHERRY_PICK_HEAD'], abort: ['cherry-pick', '--abort'] },
  { op: 'rebase', start: () => ['rebase', 'other'], marker: ['rebase-merge', 'rebase-apply'], abort: ['rebase', '--abort'] },
  {
    op: 'revert',
    prepare: (p) => {
      p.write('f.txt', 'main2\n');
      p.commitAll('c4 main2');
    },
    start: (c3) => ['revert', '--no-edit', c3],
    marker: ['REVERT_HEAD'],
    abort: ['revert', '--abort'],
  },
  { op: 'bisect', start: () => ['bisect', 'start'], marker: ['BISECT_LOG'], abort: ['bisect', 'reset'] },
];

for (const c of IN_PROGRESS_OPS) {
  test(`#6 checkpoint save --commit：${c.op} 做到一半时拒绝（git_op_in_progress），HEAD、索引、标签都不动；--wip 照常可做`, (t) => {
    const p = makeProject();
    t.after(p.cleanup);
    const c3 = conflictRepo(p);
    c.prepare?.(p);
    p.git(c.start(c3), { check: false });
    const hasMarker = () => c.marker.some((m) => fs.existsSync(p.abs(`.git/${m}`)));
    assert.ok(hasMarker(), `测试准备失败：git ${c.start(c3).join(' ')} 之后 .git 里应出现 ${c.marker.join(' 或 ')}`);
    const before = repoState(p.root);
    const filesBefore = manifestFiles(p);
    const idsBefore = stateCheckpointIds(p);

    const res = p.run(['checkpoint', 'save', '--note', `${c.op} 途中的正式检查点`, '--commit'], { env: A(1) });
    expectRefused(res, 'git_op_in_progress', `决定 3：${c.op} 做到一半时 checkpoint save --commit`);
    assert.deepEqual(repoState(p.root), before, `决定 3：被拒绝的 --commit 不许动 HEAD、索引（含冲突状态）、引用与工作区（${c.op}）`);
    assert.ok(hasMarker(), `决定 3：被拒绝的 --commit 不许替人把 ${c.op} 做完或中止`);
    assert.deepEqual(manifestFiles(p), filesBefore, `决定 3：被拒绝时不留下检查点清单（${c.op}）`);
    assert.deepEqual(stateCheckpointIds(p), idsBefore, `决定 3：被拒绝时不登记检查点（${c.op}）`);

    const w = saveCp(p, ['--note', `${c.op} 途中的保全`, '--wip'], A(2), `决定 3：${c.op} 做到一半时 checkpoint save --wip`);
    assert.equal(w.git_written, true, `决定 3：--wip 不动 HEAD 与索引，照常可做（${c.op}）${brief(w.checkpoint.git)}`);
    assert.match(String(w.wip_commit), HEX40, `§9：--wip 应生成快照提交（${c.op}）`);
    assert.equal(revParse(p.root, `refs/eng/wip/${w.checkpoint.id}^{commit}`), w.wip_commit, `§9：refs/eng/wip/${w.checkpoint.id} 指向快照`);
    assert.equal(w.checkpoint.git.in_progress_op, c.op, `§9：清单的 git.in_progress_op 记为 ${c.op}`);
    const after = repoState(p.root);
    assert.equal(after.head, before.head, `§9：--wip 不动 HEAD（${c.op}）`);
    assert.equal(after.index, before.index, `§9：--wip 不动索引（${c.op}）`);
    assert.equal(after.porcelain, before.porcelain, `§9：--wip 不动工作区（${c.op}）`);
    assert.ok(hasMarker(), `§9：--wip 不影响进行中的 ${c.op}`);

    // 对照：中止之后正式检查点照常可做（拒绝不是无条件的）
    p.git(c.abort);
    const done = saveCp(p, ['--note', `${c.op} 中止之后的正式检查点`, '--commit'], A(3), `${c.op} 中止之后 checkpoint save --commit`);
    assert.match(String(revParse(p.root, `refs/tags/cp/${done.checkpoint.id}^{commit}`)), HEX40, `§9：没有进行中的操作时 --commit 照常打标签`);
  });
}

// ---------------------------------------------------------------------------
// #8 linked worktree：正式检查点拒绝；--wip 快照调用者所在的工作树（决定 4）
// ---------------------------------------------------------------------------

/**
 * 主工作区在 main；链接 worktree 在 feat 分支上多一个提交（feat.txt），并有未提交的修改（shared.txt）
 * 与未跟踪的文件（wt.txt）；主工作区里另有一个别的 Agent 留下的未跟踪文件（other-agent.txt）。
 * .eng/ 用 .git/info/exclude 排除（对所有 worktree 生效）。返回 worktree 路径。
 */
function linkedWorktreeRepo(p) {
  fs.mkdirSync(p.abs('.git/info'), { recursive: true });
  fs.appendFileSync(p.abs('.git/info/exclude'), '\n.eng/\n');
  p.write('shared.txt', 'v1\n');
  p.commitAll('base');
  const wt = p.scratch('wt-feat');
  p.git(['worktree', 'add', '-q', '-b', 'feat', wt]);
  fs.writeFileSync(path.join(wt, 'feat.txt'), 'feat 分支上的提交\n');
  gitIn(wt, ['add', 'feat.txt']);
  gitIn(wt, ['commit', '-q', '-m', 'feat commit']);
  fs.writeFileSync(path.join(wt, 'shared.txt'), 'worktree 里未提交的修改\n');
  fs.writeFileSync(path.join(wt, 'wt.txt'), 'worktree 里未跟踪的文件\n');
  p.write('other-agent.txt', '主工作区里别的 Agent 未完成的文件\n');
  return wt;
}

/** 一个工作树的 HEAD、分支、索引与工作区状态。 */
function worktreeState(dir) {
  return {
    head: revParse(dir, 'HEAD'),
    branch: gitIn(dir, ['symbolic-ref', '--short', 'HEAD']).stdout.trim(),
    index: gitIn(dir, ['ls-files', '--stage']).stdout,
    porcelain: gitIn(dir, ['status', '--porcelain=v1', '--untracked-files=all']).stdout,
  };
}

test('#8 在 linked worktree 里（根目录或子目录）checkpoint save --commit 一律拒绝（linked_worktree），哪个工作树都不提交、不打标签', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  const wt = linkedWorktreeRepo(p);
  const sub = path.join(wt, 'deep', 'dir');
  fs.mkdirSync(sub, { recursive: true });
  const mainBefore = worktreeState(p.root);
  const wtBefore = worktreeState(wt);

  for (const [cwd, where] of [
    [wt, 'worktree 根目录'],
    [sub, 'worktree 的子目录'],
  ]) {
    const res = runEngAt(cwd, ['checkpoint', 'save', '--note', '在 worktree 里做正式检查点', '--commit'], { json: true, env: A(1) });
    expectRefused(res, 'linked_worktree', `决定 4：在${where}里 checkpoint save --commit`);
  }
  assert.deepEqual(worktreeState(p.root), mainBefore, '决定 4：被拒绝时主工作区的 HEAD、索引、工作区都不动（别的 Agent 的文件不会被提交）');
  assert.deepEqual(worktreeState(wt), wtBefore, '决定 4：被拒绝时 worktree 的 HEAD、索引、工作区都不动');
  assert.equal(p.git(['tag', '-l', 'cp/*']).stdout.trim(), '', '决定 4：被拒绝时不打 cp/ 标签');
  assert.deepEqual(manifestFiles(p), [], '决定 4：被拒绝时不留下检查点清单');
  assert.ok(!fs.existsSync(path.join(wt, '.eng')), '决定 4：状态目录仍是主工作区的 .eng，不在 worktree 里另建');

  // 对照：在主工作区里照常可以做正式检查点
  const res = runEngAt(p.root, ['checkpoint', 'save', '--note', '主工作区的正式检查点', '--commit'], { json: true, env: A(2) });
  const data = okData(res, '对照：主工作区里 checkpoint save --commit');
  assert.match(String(revParse(p.root, `refs/tags/cp/${data.checkpoint.id}^{commit}`)), HEX40, '对照：主工作区里 --commit 照常打标签');
});

test('#8 在 linked worktree 里 checkpoint save --wip 快照的是调用者所在的工作树；清单写在主工作区的 .eng，并记下 worktree 路径', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  const wt = linkedWorktreeRepo(p);
  const mainBefore = worktreeState(p.root);
  const wtBefore = worktreeState(wt);

  const res = runEngAt(wt, ['checkpoint', 'save', '--note', 'worktree 里的保全', '--wip'], { json: true, env: A(1) });
  const data = okData(res, '决定 4：在 linked worktree 里 checkpoint save --wip');
  const id = String(data.checkpoint.id);
  assert.equal(data.git_written, true, `决定 4：--wip 应写入成功${brief(data.checkpoint.git)}`);
  const wip = data.wip_commit;
  assert.match(String(wip), HEX40, '§9：--wip 应生成快照提交');
  assert.equal(revParse(p.root, `refs/eng/wip/${id}^{commit}`), wip, `§9：refs/eng/wip/${id} 指向快照`);

  assert.deepEqual(parentsOf(p.root, wip), [wtBefore.head], '决定 4：快照的父提交是调用者所在 worktree 的 HEAD（feat），不是主工作区的 HEAD');
  assert.equal(showAt(p.root, wip, 'shared.txt'), 'worktree 里未提交的修改\n', '决定 4：快照取 worktree 里未提交的修改');
  assert.equal(showAt(p.root, wip, 'wt.txt'), 'worktree 里未跟踪的文件\n', '决定 4：快照含 worktree 里未跟踪的文件');
  assert.equal(showAt(p.root, wip, 'feat.txt'), 'feat 分支上的提交\n', '决定 4：快照基于 worktree 检出的 feat 分支');
  assert.equal(showAt(p.root, wip, 'other-agent.txt'), null, '决定 4：主工作区里的文件不在 worktree 的快照里');

  assert.deepEqual(worktreeState(p.root), mainBefore, '§9：--wip 不动主工作区的 HEAD、索引、工作区');
  assert.deepEqual(worktreeState(wt), wtBefore, '§9：--wip 不动 worktree 的 HEAD、索引、工作区');
  assert.ok(p.exists(`.eng/checkpoints/${id}.json`), '决定 4：清单写在主工作区的 .eng');
  assert.ok(!fs.existsSync(path.join(wt, '.eng')), '决定 4：不在 worktree 里另建 .eng');
  const m = p.readJson(`.eng/checkpoints/${id}.json`);
  assert.ok(
    mentionsOutsideWorktreeList(m, wt),
    `决定 4：清单里应记下快照所在的 worktree 路径 ${wt}（git.worktrees 本来就列出全部 worktree，不算），实际清单 git 段：${brief(m.git, 1500)}`,
  );
});

// ---------------------------------------------------------------------------
// #10 render 的自动区标记：必须恰好一对且顺序正确；写进自动区的文本转义标记字面量（决定 5）
// ---------------------------------------------------------------------------

const countOf = (text, s) => text.split(s).length - 1;

/** 自动区：恰好一对标记、开始在前；返回 {before, auto, after}。 */
function zoneOf(text, file) {
  assert.equal(countOf(text, START), 1, `决定 5：${file} 应恰好有一个 ${START}，实际 ${countOf(text, START)} 个`);
  assert.equal(countOf(text, END), 1, `决定 5：${file} 应恰好有一个 ${END}，实际 ${countOf(text, END)} 个`);
  const i = text.indexOf(START);
  const j = text.indexOf(END);
  assert.ok(i < j, `决定 5：${file} 的开始标记应在结束标记之前`);
  return { before: text.slice(0, i), auto: text.slice(i + START.length, j), after: text.slice(j + END.length) };
}

/** 结果里列出的“问题”：任何名为 problems / errors 的数组，加上失败信封里的 error；拼成文本便于查文件名。 */
function reportedText(res) {
  const found = [];
  const walk = (v) => {
    if (Array.isArray(v)) {
      v.forEach(walk);
      return;
    }
    if (isObj(v)) {
      for (const [k, val] of Object.entries(v)) {
        if ((k === 'problems' || k === 'errors') && Array.isArray(val)) found.push(val);
        walk(val);
      }
    }
  };
  walk(res.json);
  if (isObj(res.json?.error)) found.push(res.json.error);
  return JSON.stringify(found);
}

/** 写好一组标记不成对的文件，连续 render 三次：每次退出码非 0、这些文件逐字节不变、结果里点名每个文件。 */
function assertMalformedUntouched(p, broken, what) {
  for (const [rel, text] of Object.entries(broken)) p.write(rel, text);
  for (const round of [1, 2, 3]) {
    const res = p.run(['render'], { env: A(10 + round) });
    assert.notEqual(res.code, 0, `决定 5：${what}时 render 应以非零退出码结束（第 ${round} 次）${describeRun(res)}`);
    const reported = reportedText(res);
    for (const [rel, text] of Object.entries(broken)) {
      assert.equal(p.read(rel), text, `决定 5：${what}时不改 ${rel}，标记之外的人工内容一个字都不许丢（第 ${round} 次 render）`);
      assert.ok(reported.includes(rel), `决定 5：${what}时应在结果里把 ${rel} 列为问题（第 ${round} 次），实际列出的问题：${reported.slice(0, 1500)}${describeRun(res)}`);
    }
  }
}

test('#10 render：自动区标记缺一个（只剩开始或只剩结束）或顺序颠倒时不改这个文件，结果里列为问题，退出码非 0；重复运行人工内容仍在', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  okData(p.run(['task', 'add', '--id', 'T-1', '--title', '任务一'], { env: A(1) }), '准备：task add');
  assertMalformedUntouched(
    p,
    {
      'HANDOVER.md': `# 会话交接\n\n${START}\n旧的自动内容\n\n## 人工交接说明\n\n- 结束标记被误删了，这一段是人工写的，不许丢。\n`,
      'PROGRESS.md': `# 开发进度\n\n人工前言。\n\n旧的自动内容\n${END}\n\n## 人工附录\n\n- 开始标记被误删了。\n`,
      'BLOCKERS.md': `# 阻塞事项\n\n${END}\n人工内容夹在颠倒的两个标记之间。\n${START}\n\n## 人工附录\n`,
    },
    '标记缺一个或顺序颠倒',
  );
});

test('#10 render：自动区标记出现多个（两对、两个开始、两个结束）时不改这个文件，结果里列为问题，退出码非 0', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  okData(p.run(['task', 'add', '--id', 'T-1', '--title', '任务一'], { env: A(1) }), '准备：task add');
  assertMalformedUntouched(
    p,
    {
      'HANDOVER.md': `# 会话交接\n\n${START}\n第一段旧内容\n${END}\n\n人工内容夹在两对标记之间。\n\n${START}\n第二段旧内容\n${END}\n`,
      'PROGRESS.md': `# 开发进度\n\n${START}\n${START}\n旧内容\n${END}\n\n人工附录。\n`,
      'BLOCKERS.md': `# 阻塞事项\n\n${START}\n旧内容\n${END}\n人工内容。\n${END}\n`,
    },
    '标记出现多个',
  );
});

test('#10 render：任务标题、阻塞项、检查点说明、测试命令里含自动区标记字面量时转义后写入，每个文件恰好一对标记，重复运行没有差异', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  const human = {};
  for (const rel of ZONED) {
    human[rel] = { before: `# ${rel} 的人工标题\n\n人工前言 HUMAN-BEFORE\n\n`, after: `\n\n## 人工附录\n\n- HUMAN-AFTER\n` };
    p.write(rel, `${human[rel].before}${START}\n旧的自动内容\n${END}${human[rel].after}`);
  }
  okData(p.run(['task', 'add', '--id', 'T-END', '--title', `修复 ${END} 标记 UNIQ-T1`], { env: A(1) }), '准备：标题含结束标记的任务');
  okData(p.run(['task', 'add', '--id', 'T-START', '--title', `另一个 ${START} 任务 UNIQ-T2`], { env: A(1) }), '准备：标题含开始标记的任务');
  okData(
    p.run(['test', 'record', '--task', 'T-END', '--suite', 'unit', '--result', 'pass', '--cmd', `grep -c '${END}' HANDOVER.md UNIQ-R1`], { env: A(2) }),
    '准备：命令里含结束标记的测试记录',
  );
  okData(
    p.run(['blocker', 'add', '--title', `阻塞 ${END} UNIQ-B1`, '--kind', 'other', '--needs', `处理 ${START} UNIQ-N1`, '--detail', `说明 ${END}${START} UNIQ-D1`], { env: A(3) }),
    '准备：字段里含标记的阻塞项',
  );
  saveCp(p, ['--note', `检查点 ${START} UNIQ-C1`, '--no-git'], A(4), '准备：说明里含开始标记的检查点');

  const first = {};
  for (const round of [1, 2, 3]) {
    const res = p.run(['render'], { env: A(10 + round) });
    okData(res, `决定 5：标记成对时 render 照常成功（第 ${round} 次）`);
    const now = Object.fromEntries(RENDERED.map((rel) => [rel, p.read(rel)]));
    if (round === 1) {
      Object.assign(first, now);
      for (const rel of ZONED) {
        const z = zoneOf(now[rel], rel);
        assert.equal(z.before, human[rel].before, `§12.1：${rel} 开始标记之前的人工内容原样保留`);
        assert.equal(z.after, human[rel].after, `§12.1：${rel} 结束标记之后的人工内容原样保留`);
      }
      const auto = Object.fromEntries(ZONED.map((rel) => [rel, zoneOf(now[rel], rel).auto]));
      for (const [rel, tokens] of [
        ['HANDOVER.md', ['UNIQ-T1', 'UNIQ-T2', 'UNIQ-B1', 'UNIQ-C1']],
        ['PROGRESS.md', ['UNIQ-C1', 'UNIQ-R1']],
        ['BLOCKERS.md', ['UNIQ-B1', 'UNIQ-N1', 'UNIQ-D1']],
      ]) {
        for (const tok of tokens) {
          assert.ok(auto[rel].includes(tok), `决定 5：含标记字面量的文本应转义后写进 ${rel} 的自动区，而不是丢掉：缺 ${tok}\n自动区：${auto[rel].slice(0, 1500)}`);
        }
      }
    } else {
      for (const rel of RENDERED) {
        assert.equal(now[rel], first[rel], `决定 5 / §12.1：状态不变时重复 render 没有差异，${rel} 第 ${round} 次与第 1 次应逐字节相同`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// #17 checkpoint save --if-changed（三个会话 Hook 实际调用的入口；决定 6）
// ---------------------------------------------------------------------------

/** 与 .claude/settings.json 里 Stop Hook 的参数相同。 */
const IF_CHANGED = ['checkpoint', 'save', '--if-changed', '--trigger', 'turn_end', '--note', '回合结束自动保存'];

/** --json 的输出是否说明“没有变化”（决定 6 没定字段名：skipped:true、changed:false、unchanged:true、saved:false 都接受）。 */
const saysUnchanged = (d) => d?.skipped === true || d?.changed === false || d?.unchanged === true || d?.saved === false;

function engFileState(p) {
  return { events: p.read('.eng/events.jsonl'), state: p.read('.eng/state.json'), manifests: manifestFiles(p) };
}

function expectSkipped(p, env, what) {
  const before = engFileState(p);
  const res = p.run(IF_CHANGED, { env });
  const data = okData(res, `决定 6：${what}`);
  assert.ok(saysUnchanged(data), `决定 6：${what}时输出应说明没有变化${describeRun(res)}`);
  assert.deepEqual(engFileState(p), before, `决定 6：${what}时什么都不做：不写事件、不改快照、不新建清单`);
}

function expectSaved(p, env, what, expectedId) {
  const res = p.run(IF_CHANGED, { env });
  const data = okData(res, `决定 6：${what}`);
  assert.ok(!saysUnchanged(data), `决定 6：${what}时应照常保存，输出不应说“没有变化”${describeRun(res)}`);
  assert.equal(data.checkpoint?.id, expectedId, `决定 6：${what}时应新建检查点 ${expectedId}${describeRun(res)}`);
  assert.ok(p.exists(`.eng/checkpoints/${expectedId}.json`), `决定 6：${what}时应写出清单 ${expectedId}.json`);
  assert.ok(stateCheckpointIds(p).includes(expectedId), `决定 6：${what}时应登记检查点 ${expectedId}`);
  assert.equal(p.readJson(`.eng/checkpoints/${expectedId}.json`).trigger, 'turn_end', '§9：清单的 trigger 来自 --trigger');
}

test('#17 checkpoint save --if-changed：第一次照常保存；之后没有新事件、工作区也没变化时什么都不做，退出码 0，输出说明没有变化', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  expectSaved(p, A(1), '还没有任何检查点', 'CP-000001');
  expectSkipped(p, A(2), '紧接着再运行一次（--json）');

  const before = engFileState(p);
  const res = p.runText(IF_CHANGED, { env: A(3) });
  assert.equal(res.code, 0, `决定 6：没有变化时退出码 0${describeRun(res)}`);
  assert.match(res.stdout, /没有变化|无变化|未变化/, `决定 6：给人看的输出应说明没有变化${describeRun(res)}`);
  assert.deepEqual(engFileState(p), before, '决定 6：没有变化时什么都不做（文本输出模式）');
});

test('#17 checkpoint save --if-changed：只有 .eng 自身变化时仍跳过；.eng 之外的文件有变化、或有新事件时照常保存', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  expectSaved(p, A(1), '还没有任何检查点', 'CP-000001');
  p.write('.eng/runtime/services.json', `${JSON.stringify({ updated_at: at(2), services: [] })}\n`);
  expectSkipped(p, A(2), '只有 .eng 下的文件有变化');
  p.write('src/new.txt', '新文件\n');
  expectSaved(p, A(3), '.eng 之外多了一个未跟踪的文件', 'CP-000002');
  expectSkipped(p, A(4), '保存之后没有再变化');
  okData(p.run(['task', 'add', '--id', 'T-1', '--title', '新任务'], { env: A(5) }), '准备：task add（产生新事件）');
  expectSaved(p, A(6), '上次检查点之后有新事件', 'CP-000003');
  expectSkipped(p, A(7), '保存之后没有再变化');
});

test('#17 checkpoint save --if-changed：不是 Git 仓库时，没有新事件就跳过，有新事件就保存', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  expectSaved(p, A(1), '还没有任何检查点（非 Git 目录）', 'CP-000001');
  expectSkipped(p, A(2), '紧接着再运行一次（非 Git 目录）');
  okData(p.run(['blocker', 'add', '--title', '新阻塞', '--kind', 'other'], { env: A(3) }), '准备：blocker add（产生新事件）');
  expectSaved(p, A(4), '有新事件（非 Git 目录）', 'CP-000002');
});

// ---------------------------------------------------------------------------
// L3、L14 checkpoint verify 与 verify：比对事件里记录的 sha256，核对 id 与文件名（决定 7）
// ---------------------------------------------------------------------------

/** 按规格 §9 重算清单的 sha256（去掉本字段后的 canonical 内容）。 */
function rehash(m) {
  const { sha256: _omit, ...rest } = m;
  return { ...m, sha256: sha256(canonical(rest)) };
}
function writeManifest(p, id, m) {
  p.write(`.eng/checkpoints/${id}.json`, `${JSON.stringify(m, null, 2)}\n`);
}

/**
 * 把事件日志里所有 data 中出现的 oldStr 换成 newStr，并按 §2.1 重算整条哈希链；返回改写了几条事件。
 * 之后用 repair 重建快照（§10：repair 会由事件重建状态快照）。
 */
function rewriteEvents(p, oldStr, newStr) {
  const file = p.abs('.eng/events.jsonl');
  let prev = '0'.repeat(64);
  let touched = 0;
  const out = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const e = JSON.parse(line);
      const dataText = JSON.stringify(e.data);
      if (dataText.includes(oldStr)) {
        e.data = JSON.parse(dataText.split(oldStr).join(newStr));
        touched += 1;
      }
      e.prev = prev;
      e.hash = sha256(`${prev}\n${canonical({ seq: e.seq, ts: e.ts, type: e.type, actor: e.actor, session: e.session, data: e.data })}`);
      prev = e.hash;
      return JSON.stringify(e);
    });
  fs.writeFileSync(file, `${out.join('\n')}\n`);
  return touched;
}

function rebuildSnapshot(p, env) {
  okData(p.run(['repair'], { env }), '准备：repair 由事件重建快照（§10）');
  assert.deepEqual(checkEventChain(p.root).problems, [], '测试自身错误：改写后的事件日志应是完好的哈希链');
}

function expectCheckpointVerifyFails(p, id, env, what) {
  const res = p.run(['checkpoint', 'verify', id], { env });
  assert.equal(res.code, 5, `决定 7：${what}时 checkpoint verify ${id} 应退出码 5（§1、§9）${describeRun(res)}`);
  assert.ok(problemCodes(res).length > 0, `决定 7：${what}时 checkpoint verify 应报出问题${describeRun(res)}`);
  if (isObj(res.json?.data) && Object.hasOwn(res.json.data, 'ok')) assert.equal(res.json.data.ok, false, `决定 7：${what}时 ok=false`);
}

function expectVerifyFails(p, env, what) {
  const res = p.run(['verify'], { env });
  assert.equal(res.code, 5, `决定 7：${what}时 verify 应退出码 5（§10）${describeRun(res)}`);
  assert.ok(problemCodes(res).length > 0, `决定 7：${what}时 verify 应报出问题${describeRun(res)}`);
}

function expectBothPass(p, id, env, what) {
  const cv = okData(p.run(['checkpoint', 'verify', id], { env }), `${what}：checkpoint verify ${id}`);
  assert.equal(cv.ok, true, `${what}：checkpoint verify ${id} 应通过，实际 ${brief(cv)}`);
  const v = okData(p.run(['verify'], { env }), `${what}：verify`);
  assert.equal(v.ok, true, `${what}：verify 应通过，实际 ${brief(v)}`);
}

test('L14 篡改检查点清单后按规格重算 sha256：checkpoint verify 与 verify 都要比对事件里记录的哈希，报出问题（退出码 5）', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  okData(p.run(['task', 'add', '--id', 'T-1', '--title', '任务一'], { env: A(1) }), '准备：task add');
  const id = String(saveCp(p, ['--note', '原来的说明'], A(2)).checkpoint.id);
  expectBothPass(p, id, A(3), '对照：篡改之前');

  const m = p.readJson(`.eng/checkpoints/${id}.json`);
  m.note = '篡改后的说明';
  m.tasks.next = ['T-FAKE'];
  writeManifest(p, id, rehash(m));
  expectCheckpointVerifyFails(p, id, A(4), '清单被篡改并重算了自身的 sha256');
  expectVerifyFails(p, A(5), '清单被篡改并重算了自身的 sha256');
});

test('L3 把 CP-000002 的清单整份复制成 CP-000001.json：checkpoint verify CP-000001 与 verify 都报出问题（退出码 5）', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  saveCp(p, ['--note', '第一个'], A(1));
  saveCp(p, ['--note', '第二个'], A(2));
  expectBothPass(p, 'CP-000001', A(3), '对照：复制之前');

  fs.copyFileSync(p.abs('.eng/checkpoints/CP-000002.json'), p.abs('.eng/checkpoints/CP-000001.json'));
  expectCheckpointVerifyFails(p, 'CP-000001', A(4), 'CP-000001.json 被换成了 CP-000002 的清单');
  const other = okData(p.run(['checkpoint', 'verify', 'CP-000002'], { env: A(4) }), '对照：checkpoint verify CP-000002');
  assert.equal(other.ok, true, '对照：没被动过的 CP-000002 仍然通过');
  expectVerifyFails(p, A(5), 'CP-000001.json 被换成了 CP-000002 的清单');
});

test('L3 清单里的 id 与文件名不一致（自身哈希、事件里记录的哈希都对得上）：checkpoint verify 与 verify 都报出问题', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  const id = String(saveCp(p, ['--note', '要被改 id 的检查点'], A(1)).checkpoint.id);
  assert.equal(id, 'CP-000001', '测试准备');

  // 对照：只改一个不在事件里的字段，并把事件里记录的哈希一起换掉：两个校验都应通过（证明这套改法本身不会让校验失败）
  let m = p.readJson(`.eng/checkpoints/${id}.json`);
  const sha0 = m.sha256;
  m.pending_ops = ['对照组：不在事件里的字段'];
  m = rehash(m);
  writeManifest(p, id, m);
  assert.equal(rewriteEvents(p, sha0, m.sha256), 1, '测试准备：应恰好改写一条记录了该清单哈希的事件');
  rebuildSnapshot(p, A(2));
  expectBothPass(p, id, A(3), '对照：清单与事件里记录的哈希一起改过');

  // 只改 id
  const sha1 = m.sha256;
  m.id = 'CP-000009';
  m = rehash(m);
  writeManifest(p, id, m);
  assert.equal(rewriteEvents(p, sha1, m.sha256), 1, '测试准备：应恰好改写一条记录了该清单哈希的事件');
  rebuildSnapshot(p, A(4));
  expectCheckpointVerifyFails(p, id, A(5), `${id}.json 里的 id 是 CP-000009`);
  expectVerifyFails(p, A(6), `${id}.json 里的 id 是 CP-000009`);
});

// ---------------------------------------------------------------------------
// L11、L15 HANDOVER 自动区里中断 / 失败任务的表格（决定 8、决定 9）
// ---------------------------------------------------------------------------

/** Markdown 表格的单元格（去掉首尾的 |、空白、包裹用的 ` 与 *）。 */
const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim().replace(/^[`*]+|[`*]+$/g, ''));

/** 文本里的表格行：[{block, cells}]，block 是第几个表格。 */
function tableRowsIn(text) {
  const rows = [];
  let block = -1;
  let inTable = false;
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (line.startsWith('|')) {
      if (!inTable) block += 1;
      inTable = true;
      rows.push({ block, cells: cellsOf(line) });
    } else {
      inTable = false;
    }
  }
  return rows;
}

/** 第一列是 id 的那一行（必须恰好一行），以及它所在表格的表头（表格的第一行）。 */
function rowAndHeader(text, id, what) {
  const rows = tableRowsIn(text);
  const hits = rows.filter((r) => r.cells[0] === id);
  assert.equal(hits.length, 1, `${what}：应恰好有一行表格的第一列是 ${id}，实际 ${hits.length} 行\n${String(text).slice(0, 1500)}`);
  const header = rows.find((r) => r.block === hits[0].block);
  return { header: header.cells, cells: hits[0].cells, block: hits[0].block };
}

/**
 * T-INT：agent-int 登记时带了分支与 worktree，认领后被释放成 interrupted；
 * T-FAIL：没有分支与 worktree 记录，in_progress 之后标成 failed。render 之后返回 HANDOVER 的自动区。
 */
function stoppedTasksHandover(p) {
  const wt = p.scratch('wt-int');
  fs.mkdirSync(wt);
  okData(p.run(['task', 'add', '--id', 'T-INT', '--title', '会被中断的任务', '--priority', 'P1'], { env: A(1) }), '准备：task add T-INT');
  okData(
    p.run(['agent', 'register', '--id', 'agent-int', '--role', 'dev', '--task', 'T-INT', '--branch', 'feat/int-branch', '--worktree', wt], { env: A(2) }),
    '准备：agent register（带 --branch 与 --worktree）',
  );
  okData(p.run(['task', 'claim', 'T-INT', '--agent', 'agent-int', '--ttl', '86400'], { env: A(3) }), '准备：task claim T-INT');
  okData(p.run(['task', 'release', 'T-INT', '--agent', 'agent-int'], { env: A(4) }), '准备：task release T-INT（默认变为 interrupted）');
  okData(p.run(['task', 'add', '--id', 'T-FAIL', '--title', '失败的任务'], { env: A(5) }), '准备：task add T-FAIL');
  okData(p.run(['task', 'set', 'T-FAIL', '--status', 'in_progress'], { env: A(6) }), '准备：T-FAIL → in_progress');
  okData(p.run(['task', 'set', 'T-FAIL', '--status', 'failed', '--reason', '测试没过'], { env: A(7) }), '准备：T-FAIL → failed');
  const shown = okData(p.run(['task', 'show', 'T-INT'], { env: A(7) }), '准备：task show T-INT');
  assert.equal(shown.task?.status, 'interrupted', `测试准备：T-INT 应已是 interrupted，实际 ${brief(shown.task)}`);
  okData(p.run(['render'], { env: A(8) }), '§12.1 render');
  return { wt, auto: zoneOf(p.read('HANDOVER.md'), 'HANDOVER.md').auto };
}

test('L11 render：HANDOVER 自动区“中断或失败、等待接续的任务”表有“分支”“worktree”两列，取任务记录里的值，没有就写“—”', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  const { wt, auto } = stoppedTasksHandover(p);
  const int = rowAndHeader(auto, 'T-INT', 'HANDOVER.md 自动区');
  const failed = rowAndHeader(auto, 'T-FAIL', 'HANDOVER.md 自动区');
  assert.equal(int.block, failed.block, '§12.1：中断的 T-INT 与失败的 T-FAIL 应在同一张“中断或失败”的表里');
  const bi = int.header.indexOf('分支');
  const wi = int.header.findIndex((h) => h.toLowerCase() === 'worktree');
  assert.ok(bi >= 0 && wi >= 0, `决定 8：“中断或失败、等待接续的任务”表应有“分支”“worktree”两列，实际表头 ${brief(int.header)}`);
  assert.equal(int.cells[bi], 'feat/int-branch', `决定 8：T-INT 的“分支”列应取任务记录里的 feat/int-branch，实际行 ${brief(int.cells)}`);
  assert.equal(int.cells[wi], wt, `决定 8：T-INT 的“worktree”列应取任务记录里的 ${wt}，实际行 ${brief(int.cells)}`);
  assert.equal(failed.cells[bi], '—', `决定 8：T-FAIL 没有分支记录，“分支”列写“—”，实际行 ${brief(failed.cells)}`);
  assert.equal(failed.cells[wi], '—', `决定 8：T-FAIL 没有 worktree 记录，“worktree”列写“—”，实际行 ${brief(failed.cells)}`);
});

test('L15 render：HANDOVER 自动区里中断的任务写出上一个 Agent', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  const { auto } = stoppedTasksHandover(p);
  const int = rowAndHeader(auto, 'T-INT', 'HANDOVER.md 自动区');
  assert.ok(int.cells.includes('agent-int'), `§12.1：中断的 T-INT 那一行应写出上一个 Agent agent-int，实际行 ${brief(int.cells)}`);
});

// ---------------------------------------------------------------------------
// L15 检查点清单的交接字段（§9）
// ---------------------------------------------------------------------------

/** test record 一条记录，返回它的 TR 编号（规格没写 test record --json 的形状：取输出里最大的 TR 编号）。 */
function recordTest(p, task, result, env) {
  const data = okData(p.run(['test', 'record', '--task', task, '--suite', 'unit', '--result', result], { env }), `准备：test record ${task} ${result}`);
  const found = [];
  const walk = (v) => {
    if (typeof v === 'string' && TR_ID.test(v)) found.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) Object.values(v).forEach(walk);
  };
  walk(data);
  assert.ok(found.length > 0, `测试准备：test record 的输出里应有 TR 编号，实际 ${brief(data)}`);
  return found.sort().at(-1);
}

test('L15 检查点清单的交接字段：done_since_last 只列上个检查点之后完成的任务，tests.failing 只列没通过的，resume.recommended_next 列可接续与就绪的任务', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  const run = (args, min, what) => okData(p.run(args, { env: A(min) }), `准备：${what}`);
  run(['task', 'add', '--id', 'T0', '--title', '早早完成'], 1, 'task add T0');
  run(['task', 'add', '--id', 'T-HI', '--title', '就绪高优先', '--priority', 'P1'], 1, 'task add T-HI');
  run(['task', 'add', '--id', 'T-LO', '--title', '就绪低优先', '--priority', 'P3'], 1, 'task add T-LO');
  run(['task', 'add', '--id', 'T-INT', '--title', '会被中断'], 1, 'task add T-INT');
  run(['task', 'add', '--id', 'T-BLK', '--title', '会被阻塞'], 1, 'task add T-BLK');
  run(['task', 'add', '--id', 'T-DEP', '--title', '依赖 T-HI', '--deps', 'T-HI'], 1, 'task add T-DEP');
  run(['task', 'set', 'T0', '--status', 'in_progress'], 2, 'T0 → in_progress');
  const tr1 = recordTest(p, 'T0', 'pass', A(3));
  run(['task', 'set', 'T0', '--status', 'testing'], 3, 'T0 → testing');
  run(['task', 'set', 'T0', '--status', 'passed'], 4, 'T0 → passed');
  run(['task', 'set', 'T-INT', '--status', 'in_progress'], 4, 'T-INT → in_progress');
  const tr2 = recordTest(p, 'T-INT', 'fail', A(5));
  run(['task', 'set', 'T-INT', '--status', 'interrupted', '--reason', '会话中断'], 5, 'T-INT → interrupted');
  run(['task', 'block', 'T-BLK', '--reason', '等审批'], 5, 'task block T-BLK');

  const id1 = String(saveCp(p, ['--note', '第一个检查点'], A(6)).checkpoint.id);
  const m1 = p.readJson(`.eng/checkpoints/${id1}.json`);
  assert.ok(ids(m1.done_since_last).includes('T0'), `§9：第一个检查点的 done_since_last 应含已完成的 T0，实际 ${brief(m1.done_since_last)}`);
  assert.ok(ids(m1.tests?.last).includes(tr1) && ids(m1.tests?.last).includes(tr2), `§9：tests.last 应含 ${tr1}、${tr2}，实际 ${brief(m1.tests?.last)}`);
  assert.ok(ids(m1.tests?.failing).includes(tr2), `§9：tests.failing 应含没通过的 ${tr2}，实际 ${brief(m1.tests?.failing)}`);
  assert.ok(!ids(m1.tests?.failing).includes(tr1), `§9：tests.failing 不应含通过的 ${tr1}，实际 ${brief(m1.tests?.failing)}`);
  const next1 = ids(m1.resume?.recommended_next);
  for (const want of ['T-INT', 'T-HI', 'T-LO']) assert.ok(next1.includes(want), `§9：resume.recommended_next 应含可接续或就绪的 ${want}，实际 ${brief(next1)}`);
  for (const not of ['T0', 'T-BLK', 'T-DEP']) assert.ok(!next1.includes(not), `§9：resume.recommended_next 不应含已完成、被阻塞或未就绪的 ${not}，实际 ${brief(next1)}`);

  run(['task', 'set', 'T-HI', '--status', 'in_progress'], 7, 'T-HI → in_progress');
  const tr3 = recordTest(p, 'T-HI', 'pass', A(8));
  run(['task', 'set', 'T-HI', '--status', 'testing'], 8, 'T-HI → testing');
  run(['task', 'set', 'T-HI', '--status', 'passed'], 9, 'T-HI → passed（T-DEP 随之就绪）');

  const id2 = String(saveCp(p, ['--note', '第二个检查点'], A(10)).checkpoint.id);
  const m2 = p.readJson(`.eng/checkpoints/${id2}.json`);
  assert.ok(ids(m2.done_since_last).includes('T-HI'), `§9：done_since_last 应含上个检查点之后完成的 T-HI，实际 ${brief(m2.done_since_last)}`);
  assert.ok(!ids(m2.done_since_last).includes('T0'), `§9：done_since_last 不应含上个检查点之前就完成的 T0，实际 ${brief(m2.done_since_last)}`);
  assert.ok(!ids(m2.tests?.failing).includes(tr3) && !ids(m2.tests?.failing).includes(tr1), `§9：tests.failing 不应含通过的记录，实际 ${brief(m2.tests?.failing)}`);
  assert.ok(ids(m2.tests?.failing).includes(tr2), `§9：tests.failing 仍含没通过的 ${tr2}，实际 ${brief(m2.tests?.failing)}`);
  const next2 = ids(m2.resume?.recommended_next);
  for (const want of ['T-INT', 'T-LO', 'T-DEP']) assert.ok(next2.includes(want), `§9：resume.recommended_next 应含 ${want}，实际 ${brief(next2)}`);
  assert.ok(!next2.includes('T-HI'), `§9：resume.recommended_next 不应含已完成的 T-HI，实际 ${brief(next2)}`);
});

// ---------------------------------------------------------------------------
// L15 env check 的部分比较（§12）
// ---------------------------------------------------------------------------

test('L15 env check：platform、arch、cpus、mem_gb 与快照不同时都报进 diffs（§12）', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  // 用 --require 预加载脚本让 env snapshot 那一次看到假的平台信息；预加载后删掉 NODE_OPTIONS，免得子进程也受影响
  const pre = path.join(p.base, 'fake-env.cjs');
  fs.writeFileSync(
    pre,
    [
      "const os = require('node:os');",
      "os.cpus = () => Array.from({ length: 777 }, () => ({ model: 'fake', speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }));",
      'os.totalmem = () => 555 * 2 ** 30;',
      "Object.defineProperty(process, 'platform', { value: 'fakeos', configurable: true, enumerable: true });",
      "Object.defineProperty(process, 'arch', { value: 'fakearch', configurable: true, enumerable: true });",
      'delete process.env.NODE_OPTIONS;',
      '',
    ].join('\n'),
  );
  const fake = { NODE_OPTIONS: `--require=${pre}` };
  const probe = spawnSync(process.execPath, ['-e', "console.log(process.platform, process.arch, require('node:os').cpus().length)"], { env: childEnv(fake), encoding: 'utf8' });
  if (String(probe.stdout).trim() !== 'fakeos fakearch 777') {
    t.skip(`当前环境不能用 NODE_OPTIONS 预加载脚本伪造平台信息（探测输出：${String(probe.stdout).trim()} ${String(probe.stderr).trim().slice(0, 200)}）`);
    return;
  }
  okData(p.run(['env', 'snapshot'], { env: A(1, fake) }), '准备：在假的平台信息下 env snapshot');
  const same = okData(p.run(['env', 'check'], { env: A(2, fake) }), '对照：同样的假平台信息下 env check');
  for (const tool of ['platform', 'arch', 'cpus', 'mem_gb']) {
    assert.ok(!(same.diffs ?? []).some((d) => d?.tool === tool), `对照：环境与快照一致时 diffs 不应有 ${tool}，实际 ${brief(same.diffs)}`);
  }
  const check = okData(p.run(['env', 'check'], { env: A(3) }), '§12 env check（真实环境）');
  const expected = {
    platform: ['fakeos', process.platform],
    arch: ['fakearch', process.arch],
    cpus: [777, os.cpus().length],
    mem_gb: [555, Math.round(os.totalmem() / 2 ** 30)],
  };
  for (const [tool, [was, now]] of Object.entries(expected)) {
    const d = (check.diffs ?? []).find((x) => x?.tool === tool);
    assert.ok(d, `§12：快照里的 ${tool} 与当前不同，env check 的 diffs 应有 {tool:"${tool}", was, now}，实际 ${brief(check.diffs)}`);
    assert.equal(String(d.was), String(was), `§12：${tool} 的 was 应是快照里记的 ${was}`);
    assert.equal(String(d.now), String(now), `§12：${tool} 的 now 应是当前的 ${now}`);
  }
});

test('L15 env check：快照里有 .tools 下的工具而 .tools 不见了时 missing 报 .tools；有 package.json 没有 node_modules 时报 node_modules（§12）', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  const mm = p.write('.tools/bin/micromamba', '#!/bin/sh\necho "micromamba 2.0.5"\n', { mode: 0o755 });
  p.write('.tools/pg/bin/postgres', '#!/bin/sh\necho "postgres (PostgreSQL) 18.1"\n', { mode: 0o755 });
  let probe = '';
  try {
    probe = execFileSync(mm, ['--version'], { encoding: 'utf8', timeout: 10_000 });
  } catch {}
  if (!probe.includes('2.0.5')) {
    t.skip('当前环境不能执行临时目录里的脚本，无法伪造 .tools 下的工具');
    return;
  }
  okData(p.run(['env', 'snapshot'], { env: A(1) }), '准备：env snapshot（.tools 下有 micromamba 与 postgres）');
  let c = okData(p.run(['env', 'check'], { env: A(2) }), '对照：.tools 还在时 env check');
  assert.ok(!(c.missing ?? []).includes('.tools'), `对照：.tools 还在时 missing 不应有 .tools，实际 ${brief(c.missing)}`);
  p.rm('.tools');
  c = okData(p.run(['env', 'check'], { env: A(3) }), '§12 env check（.tools 不见了）');
  assert.ok((c.missing ?? []).includes('.tools'), `§12：快照里有 .tools 下的工具而 .tools 不见了，missing 应有 .tools，实际 ${brief(c.missing)}`);

  p.write('package.json', '{"name":"r1b-env","private":true}\n');
  c = okData(p.run(['env', 'check'], { env: A(4) }), '§12 env check（有 package.json、没有 node_modules）');
  assert.ok((c.missing ?? []).includes('node_modules'), `§12：有 package.json 而没有 node_modules 时 missing 应有 node_modules，实际 ${brief(c.missing)}`);
  fs.mkdirSync(p.abs('node_modules'));
  c = okData(p.run(['env', 'check'], { env: A(5) }), '对照：node_modules 建好之后 env check');
  assert.ok(!(c.missing ?? []).includes('node_modules'), `对照：node_modules 在时 missing 不应有它，实际 ${brief(c.missing)}`);
});

// ---------------------------------------------------------------------------
// L15 在项目子目录里调用：相对路径一律按根目录解析（helpers 默认把工作目录设成根目录，这里专门换成子目录）
// ---------------------------------------------------------------------------

/** 两个模块、一个本轮功能点（形状同 §7：读 .modules[].function_points[]）。 */
function importOneReq(p, env) {
  const file = p.write('spec/manifest.json', `${JSON.stringify({ modules: [{ id: 'A1', name: '注册', domain: 'A', line: 1, function_points: [{ id: 'A1-01', title: '注册方式', release: 'R1', this_round: true }] }] }, null, 2)}\n`);
  okData(p.run(['req', 'import', '--manifest', file], { env }), '准备：req import');
}

test('L15 子目录里调用 audit：需求里的代码、测试路径按项目根目录解析，不按当前目录', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);
  importOneReq(p, A(1));
  p.write('src/a1.mjs', 'export const a1 = 1;\n');
  p.write('tests/a1.test.mjs', '// A1-01 的测试\n');
  okData(p.run(['req', 'set', 'A1-01', '--code', 'src/a1.mjs', '--test', 'tests/a1.test.mjs'], { env: A(2) }), '准备：req set --code --test（在根目录执行）');
  const sub = p.abs('deep/sub');
  fs.mkdirSync(sub, { recursive: true });

  const ok = runEng(p.root, ['audit'], { json: true, cwd: sub, env: A(3) });
  const codes = problemCodes(ok);
  assert.ok(!codes.includes('req_code_missing') && !codes.includes('req_test_missing'), `§10：在子目录里 audit，根目录下存在的 src/a1.mjs、tests/a1.test.mjs 不应报缺失，实际 ${brief(codes)}${describeRun(ok)}`);

  // 反过来：根目录下没有、只有当前目录下有同名文件时，应报缺失
  p.rm('src/a1.mjs');
  p.write('deep/sub/src/a1.mjs', '// 当前目录下的同名文件，不算\n');
  const bad = runEng(p.root, ['audit'], { json: true, cwd: sub, env: A(4) });
  assert.ok(problemCodes(bad).includes('req_code_missing'), `§10：根目录下的 src/a1.mjs 已删除，即使当前目录下有同名文件也应报 req_code_missing${describeRun(bad)}`);
});

test('L15 子目录里调用 backup create：project.json 里相对的 backup.dest 按项目根目录解析', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  okData(p.run(['project', 'set', '--backup-dest', '../bk-dest'], { env: A(1) }), '准备：project set --backup-dest ../bk-dest');
  const sub = p.abs('deep/sub');
  fs.mkdirSync(sub, { recursive: true });
  const res = runEng(p.root, ['backup', 'create', '--label', '子目录里做的备份'], { json: true, cwd: sub, env: A(2) });
  okData(res, '§12.2 在子目录里 backup create');
  const expectedParent = path.join(p.base, 'bk-dest', 'test-proj');
  const made = fs.existsSync(expectedParent) ? fs.readdirSync(expectedParent).filter((n) => n.startsWith('BK-')) : [];
  assert.equal(made.length, 1, `§12.2：相对的 backup.dest（../bk-dest）应按根目录解析到 ${expectedParent}，实际那里有 ${brief(made)}${describeRun(res)}`);
  assert.ok(fs.existsSync(path.join(expectedParent, made[0], 'MANIFEST.json')), '§12.2：备份目录里应有 MANIFEST.json');
  assert.ok(!fs.existsSync(p.abs('deep/bk-dest')), '§12.2：不应按当前目录把备份写到 deep/bk-dest');
});

test('L15 子目录里调用 test run：不带 --cwd 时命令在项目根目录执行', (t) => {
  const p = makeProject();
  t.after(p.cleanup);
  okData(p.run(['task', 'add', '--id', 'T-1', '--title', '任务一'], { env: A(1) }), '准备：task add');
  const sub = p.abs('deep/sub');
  fs.mkdirSync(sub, { recursive: true });
  const res = runEng(p.root, ['test', 'run', '--task', 'T-1', '--suite', 'cwd', '--', process.execPath, '-e', "console.log('CWD=' + process.cwd())"], { json: true, cwd: sub, env: A(2) });
  const data = okData(res, '§6 在子目录里 test run');
  const log = p.read(`.eng/${data.run.log}`);
  assert.ok(log.includes(`CWD=${p.root}\n`) || log.trimEnd().endsWith(`CWD=${p.root}`), `§6：不带 --cwd 时命令应在项目根目录 ${p.root} 执行，实际输出 ${log.slice(-300)}`);
  assert.ok(!log.includes(`CWD=${sub}`), '§6：不应在调用者的当前子目录里执行');
});
