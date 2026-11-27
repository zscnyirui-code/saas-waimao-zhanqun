// tools/eng/tests/r1-c-backup.test.mjs
//
// 第一轮独立审查（.eng/runtime/review/eng-tooling-r1.json）C 组「备份与恢复」的回归测试。
// 覆盖的发现：#3 #12 #21（漏掉已暂存的改动与删除）、#25（git bundle 失败照样算成功）、
// #26（半成品目录与 prune）、#19（坏备份防线没有测试）、#4 #13（备份部分：密钥随 Git 引用进 repo.bundle）、
// L21（restore 可以写进原项目的子目录）。
//
// 期望值的来源：docs/engineering/ENG-STATE-SPEC.md §12.2（断言信息里的 §n 是规格章节号），
// 审查发现本身，以及总控对本组的决定（断言信息里写作“决定 n”）：
//   决定 1：未提交的工作与 HEAD 比较；已暂存的修改与新文件、工作区修改、未跟踪且未被忽略的文件进 worktree.tar.gz；
//           删除（已暂存或未暂存）记进 MANIFEST 的 deleted 列表，restore 照此删除；被 .gitignore 忽略的文件不进包。
//   决定 2：git bundle 失败即备份失败（非零退出、不写 MANIFEST、清理半成品）；Git 仓库的备份，
//           backup verify 要求 repo.bundle 存在且 git bundle verify 通过，restore 同样先验。
//   决定 3：先写临时子目录，MANIFEST 写好后再原子改名为正式目录；prune 只计有有效 MANIFEST 的正式备份，
//           半成品和坏备份单独列出；绝不因为半成品占名额而删完好的备份。
//   决定 4：补测试钉住校验不过拒绝恢复、verify_ok 如实、执行了 bundle verify、查出多余文件、导出命令拿得到输出路径。
//   决定 5：打 bundle 前扫描要打进包的所有引用（git ls-tree -r），有密钥类路径就在 MANIFEST 和命令输出里如实报出；
//           工作区里的密钥类文件照旧排除并列在 excluded_secrets。
//   决定 6：backup restore 的目标在原项目目录之内（含任意子目录）时拒绝。
//
// 约定（与 checkpoint-backup.test.mjs 相同）：黑盒，只经命令行、临时项目里的文件与 Git 状态观察；
// 每个用例自建临时项目并清理；时间用 ENG_NOW 推进。规格没定死的名字（临时目录名、问题码、
// “密钥在 Git 里”的字段名）一律宽松匹配，不猜实现。
// 需要让 git / tar 在某一步失败时，用 PATH 垫片（只拦那一步，其余原样转给真正的程序）。

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  CLI,
  INIT_ARGS,
  PROJECT_ID,
  at,
  canonical,
  childEnv,
  configRepo,
  describeRun,
  engArgv,
  gitIn,
  listFilesRecursive,
  makeProject,
  okData,
  pause,
  problemCodes,
  sha256,
  snapshotTree,
  tarEntries,
  tarExtract,
  treeDiff,
} from './helpers.mjs';

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/** 默认会话在基准时间之后 min 分钟，可叠加别的环境变量。 */
const A = (min, extra = {}) => ({ ENG_NOW: at(min), ...extra });

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** value 序列化后是否出现 needle（用于规格没规定字段名的读回检查）。 */
const mentions = (value, needle) => JSON.stringify(value ?? null).includes(needle);

/** 去掉开头的 ./，统一成 / 分隔的相对路径；列表元素可能是字符串，也可能是带 path 的对象。 */
const relOf = (x) => String(isObj(x) ? (x.path ?? x.file ?? '') : x).replace(/\\/g, '/').replace(/^\.\//, '');

function readOrNull(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

/** <dest>/<project_id>/ 下所有 BK-* 目录名（排序）。 */
function bkNames(dest) {
  const dir = path.join(dest, PROJECT_ID);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith('BK-')).sort() : [];
}

/** 目录下的全部条目（文件与目录，相对路径，排序）；目录不存在时返回 []。 */
function entriesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      out.push(r);
      if (ent.isDirectory()) walk(path.join(d, ent.name), r);
    }
  };
  walk(dir, '');
  return out.sort();
}

/** 备份目的地下“除了 <project_id> 这一级空目录之外”的一切条目：失败的备份不该留下任何东西（决定 2）。 */
function leftovers(dest) {
  return entriesUnder(dest).filter((e) => e !== PROJECT_ID);
}

/**
 * 跑 backup create（args 是它后面的参数），要求成功，并找出这次在 <expectDest>/<project_id>/ 下
 * 新生成的 BK-<YYYYMMDD-HHMMSS> 目录，返回其绝对路径。
 */
function createBackup(p, expectDest, args, env, what = '§12.2 backup create') {
  const before = new Set(bkNames(expectDest));
  const res = p.run(['backup', 'create', ...args], { env });
  okData(res, what);
  const added = bkNames(expectDest).filter((n) => !before.has(n));
  assert.equal(
    added.length,
    1,
    `${what}：应在 ${path.join(expectDest, PROJECT_ID)} 下新生成一个 BK-<YYYYMMDD-HHMMSS> 目录（§12.2），实际新增 ${JSON.stringify(added)}${describeRun(res)}`,
  );
  return path.join(expectDest, PROJECT_ID, added[0]);
}

function readManifest(bk) {
  const f = path.join(bk, 'MANIFEST.json');
  assert.ok(fs.existsSync(f), `§12.2 备份目录里应有 MANIFEST.json：${bk}`);
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

/** 按规格的约定重算清单自身的哈希：去掉 sha256 字段后的 canonical 内容（§12.2 / §9，canonical 见 §2.1）。 */
function manifestHash(mf) {
  const { sha256: _recorded, ...rest } = mf;
  return sha256(canonical(rest));
}

/**
 * 篡改备份后“重新封口”：先确认原清单的哈希算法与约定一致，再按 edit 修改清单，
 * 按磁盘上的实际内容重算 files[] 里每个仍存在的文件的 size / sha256（不存在的条目去掉），最后重算清单自身的哈希。
 * 这样构造出来的坏备份，只有“额外的检查”（bundle 校验、repo.bundle 必须存在、deleted 的路径安全）才能拦住。
 */
function reseal(bk, edit = () => {}) {
  const mf = readManifest(bk);
  assert.equal(mf.sha256, manifestHash(mf), '测试准备：MANIFEST 自身的哈希应是去掉 sha256 字段后的 canonical 内容的 sha256');
  edit(mf);
  mf.files = (mf.files || [])
    .filter((f) => fs.existsSync(path.join(bk, relOf(f))))
    .map((f) => {
      const buf = fs.readFileSync(path.join(bk, relOf(f)));
      return { ...f, size: buf.length, sha256: sha256(buf) };
    });
  delete mf.sha256;
  mf.sha256 = manifestHash(mf);
  fs.writeFileSync(path.join(bk, 'MANIFEST.json'), `${JSON.stringify(mf, null, 2)}\n`);
  return mf;
}

/** 用户代码层面的文件快照：相对路径 → 内容的 sha256（不含 .git/、.eng/ 与 skip 里列出的前缀）。 */
function userFiles(dir, skip = []) {
  const out = {};
  for (const f of listFilesRecursive(dir)) {
    if (f.startsWith('.git/') || f.startsWith('.eng/')) continue;
    if (skip.some((s) => f === s || f.startsWith(s))) continue;
    out[f] = sha256(fs.readFileSync(path.join(dir, f)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// #3 #12 #21 未提交的工作要与 HEAD 比较
// ---------------------------------------------------------------------------

/** 临时项目里的 .gitignore：与真实项目一样忽略 .data/、.backups/ 与 .eng 的瞬时目录，另加两条测试用的规则。 */
const GITIGNORE = ['.data/', '.backups/', '.eng/runtime/', '.eng/locks/', '.eng/quarantine/', 'ignored/', '*.log', '!.eng/evidence/*.log', ''].join('\n');

test('#3 #12 #21 backup create 与 HEAD 比较收集未提交的工作：已暂存的修改与新文件、工作区修改、未跟踪文件进 worktree.tar.gz，删除记进 MANIFEST.deleted，被忽略的文件不进包；restore 后与备份前一致', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('.gitignore', GITIGNORE);
  for (const f of ['a', 'b', 'c', 'd', 'e', 'f']) p.write(`src/${f}.txt`, `${f}-v1 已提交\n`);
  p.commitAll('baseline');

  p.write('src/a.txt', 'a-v2 已暂存\n'); // M_ 已暂存的修改
  p.git(['add', 'src/a.txt']);
  p.write('src/new-staged.txt', '已暂存的新文件\n'); // A_ 已暂存的新文件
  p.git(['add', 'src/new-staged.txt']);
  p.write('src/b.txt', 'b-v2 未暂存\n'); // _M 工作区修改
  p.write('src/c.txt', 'c-v2 已暂存\n'); // MM 暂存之后工作区又改：备份取工作区的最新内容
  p.git(['add', 'src/c.txt']);
  p.write('src/c.txt', 'c-v3 暂存后又改\n');
  p.write('src/untracked.txt', '未跟踪\n'); // ?? 未跟踪且未被忽略
  p.git(['rm', '-q', 'src/d.txt']); // D_ 已暂存的删除
  p.rm('src/e.txt'); // _D 工作区删除
  p.git(['mv', 'src/f.txt', 'src/renamed.txt']); // R_ 已暂存的改名：新路径是新文件，旧路径是删除
  p.write('ignored/big.bin', '被忽略的大文件\n'); // 被 .gitignore 忽略
  p.write('debug.log', '被忽略的日志\n');
  p.write('.data/secrets.json', '{"note":"IGNORED-SECRET-MARK"}\n');

  const status = p.git(['status', '--porcelain=v1', '--untracked-files=all', '--', 'src']).stdout;
  for (const line of ['M  src/a.txt', 'A  src/new-staged.txt', ' M src/b.txt', 'MM src/c.txt', 'D  src/d.txt', ' D src/e.txt', 'R  src/f.txt -> src/renamed.txt', '?? src/untracked.txt']) {
    assert.ok(status.split('\n').includes(line), `测试准备：git status 里应有「${line}」，实际：\n${status}`);
  }
  const originalUser = userFiles(p.root, ['.data/', 'ignored/', 'debug.log', '.backups/']);

  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));

  // worktree.tar.gz：所有与 HEAD 不同、仍然存在的文件都在，内容是工作区的最新内容
  const tarFile = path.join(bk, 'worktree.tar.gz');
  const entries = tarEntries(tarFile);
  const expectIn = {
    'src/a.txt': 'a-v2 已暂存\n',
    'src/new-staged.txt': '已暂存的新文件\n',
    'src/b.txt': 'b-v2 未暂存\n',
    'src/c.txt': 'c-v3 暂存后又改\n',
    'src/untracked.txt': '未跟踪\n',
    'src/renamed.txt': 'f-v1 已提交\n',
  };
  for (const rel of Object.keys(expectIn)) {
    assert.ok(entries.includes(rel), `决定 1 / §12.2：worktree.tar.gz 应包含与 HEAD 不同的 ${rel}（已暂存的改动同样是未提交的工作），实际条目 ${JSON.stringify(entries)}`);
  }
  const out = tarExtract(tarFile, p.scratch('extract-worktree'));
  for (const [rel, text] of Object.entries(expectIn)) {
    assert.equal(readOrNull(path.join(out, rel)), text, `决定 1：worktree.tar.gz 里的 ${rel} 应是备份时工作区的内容`);
  }
  for (const rel of ['ignored/big.bin', 'debug.log', '.data/secrets.json']) {
    assert.ok(!entries.includes(rel), `决定 1：被 .gitignore 忽略的 ${rel} 不进 worktree.tar.gz，实际条目 ${JSON.stringify(entries)}`);
  }
  for (const f of listFilesRecursive(out)) {
    assert.ok(!fs.readFileSync(path.join(out, f), 'latin1').includes('IGNORED-SECRET-MARK'), `决定 1：被忽略的 .data/secrets.json 的内容不应出现在 worktree.tar.gz 里（${f}）`);
  }

  // MANIFEST.deleted：已暂存的删除、工作区删除、改名的旧路径
  const mf = readManifest(bk);
  assert.ok(Array.isArray(mf.deleted), `决定 1：MANIFEST 应有 deleted 列表，实际字段 ${JSON.stringify(Object.keys(mf))}`);
  const deleted = mf.deleted.map(relOf);
  for (const rel of ['src/d.txt', 'src/e.txt', 'src/f.txt']) {
    assert.ok(deleted.includes(rel), `决定 1：与 HEAD 相比已删除的 ${rel} 应记进 MANIFEST.deleted，实际 ${JSON.stringify(deleted)}`);
  }
  for (const rel of [...Object.keys(expectIn), 'README.md', '.gitignore']) {
    assert.ok(!deleted.includes(rel), `决定 1：仍然存在的 ${rel} 不应记进 MANIFEST.deleted，实际 ${JSON.stringify(deleted)}`);
  }

  // restore 到新目录：用户文件与备份前完全一致（删除的没有复活，忽略的不在）
  const to = p.scratch('restored');
  const r = okData(p.run(['backup', 'restore', bk, '--to', to], { env: A(11) }), '§12.2 backup restore 到新目录');
  assert.equal(r.verify_ok, true, '§12.2 restore 后在新目录里跑 verify：verify_ok=true');
  const restoredUser = userFiles(to);
  const missing = Object.keys(originalUser).filter((f) => restoredUser[f] !== originalUser[f]);
  const extra = Object.keys(restoredUser).filter((f) => !(f in originalUser));
  assert.deepEqual(
    { 内容不同或缺失: missing, 多出来的: extra },
    { 内容不同或缺失: [], 多出来的: [] },
    '决定 1：restore 出来的工作区应与备份前一致（已暂存的改动都回来了，删掉的文件不复活，被忽略的文件不在）',
  );
});

test('#13 被 .gitignore 忽略的文件（.data/secrets.json、ignored/、*.log）不进 worktree.tar.gz；未被忽略的未提交文件照常进', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('.gitignore', GITIGNORE);
  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  p.write('src/app.js', 'v2 未提交\n');
  p.write('src/draft.js', '未跟踪的草稿\n');
  p.write('.data/secrets.json', '{"note":"IGNORED-SECRET-MARK"}\n');
  p.write('ignored/cache.bin', '被忽略的缓存\n');
  p.write('logs/run.log', '被忽略的日志\n');

  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));
  const entries = tarEntries(path.join(bk, 'worktree.tar.gz'));
  for (const rel of ['src/app.js', 'src/draft.js']) {
    assert.ok(entries.includes(rel), `§12.2 未被忽略的未提交文件 ${rel} 应进 worktree.tar.gz，实际条目 ${JSON.stringify(entries)}`);
  }
  for (const rel of ['.data/secrets.json', 'ignored/cache.bin', 'logs/run.log']) {
    assert.ok(!entries.includes(rel), `决定 1 / §12.2：被 .gitignore 忽略的 ${rel} 不进 worktree.tar.gz，实际条目 ${JSON.stringify(entries)}`);
  }
  const out = tarExtract(path.join(bk, 'worktree.tar.gz'), p.scratch('extract'));
  for (const f of listFilesRecursive(out)) {
    assert.ok(!fs.readFileSync(path.join(out, f), 'latin1').includes('IGNORED-SECRET-MARK'), `决定 1：被忽略的 .data/secrets.json 的内容不应出现在备份里（${f}）`);
  }
});

test('#3 #12 还没有任何提交的仓库：已暂存的新文件与未跟踪文件都进 worktree.tar.gz，restore 后都在', (t) => {
  const p = makeProject({ git: false, init: false });
  t.after(p.cleanup);
  p.git(['init', '-q', '-b', 'main']);
  configRepo(p.root);
  okData(p.run(INIT_ARGS), '测试准备：eng init');

  p.write('.gitignore', GITIGNORE);
  p.write('src/staged.txt', '已暂存、从没提交过\n');
  p.git(['add', '.gitignore', 'src/staged.txt']);
  p.write('src/untracked.txt', '未跟踪\n');
  p.write('ignored/x.bin', '被忽略\n');
  assert.equal(p.git(['rev-parse', '-q', '--verify', 'HEAD'], { check: false }).code === 0, false, '测试准备：仓库还没有任何提交');

  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));
  const entries = tarEntries(path.join(bk, 'worktree.tar.gz'));
  for (const rel of ['.gitignore', 'src/staged.txt', 'src/untracked.txt']) {
    assert.ok(entries.includes(rel), `决定 1：还没有 HEAD 时，索引里的文件与未跟踪文件都是未提交的工作，worktree.tar.gz 应包含 ${rel}，实际条目 ${JSON.stringify(entries)}`);
  }
  assert.ok(!entries.includes('ignored/x.bin'), `决定 1：被忽略的文件不进包，实际条目 ${JSON.stringify(entries)}`);

  const to = p.scratch('restored');
  okData(p.run(['backup', 'restore', bk, '--to', to], { env: A(11) }), '§12.2 backup restore（没有提交的仓库的备份）');
  assert.equal(readOrNull(path.join(to, 'src/staged.txt')), '已暂存、从没提交过\n', '决定 1：restore 后已暂存的新文件回来了');
  assert.equal(readOrNull(path.join(to, 'src/untracked.txt')), '未跟踪\n', '决定 1：restore 后未跟踪文件回来了');
});

test('#12 链接 worktree 里已暂存的新文件与已暂存的修改同样进它那份 worktrees/<序号>.tar.gz', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  const wt = p.scratch('wt-agent');
  p.git(['worktree', 'add', '-q', '-b', 'agent', wt]);
  fs.writeFileSync(path.join(wt, 'agent.js'), 'Agent 新建并 git add 的文件\n');
  gitIn(wt, ['add', 'agent.js']);
  fs.writeFileSync(path.join(wt, 'src', 'app.js'), 'v2 Agent 已暂存\n');
  gitIn(wt, ['add', 'src/app.js']);
  fs.writeFileSync(path.join(wt, 'notes.txt'), '未跟踪的笔记\n');

  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));
  const tars = listFilesRecursive(bk).filter((x) => /^worktrees\/[^/]+\.tar\.gz$/.test(x));
  assert.equal(tars.length, 1, `§12.2 其余 worktree 各自一份 worktrees/<序号>.tar.gz，实际 ${JSON.stringify(tars)}`);
  const entries = tarEntries(path.join(bk, tars[0]));
  for (const rel of ['agent.js', 'src/app.js', 'notes.txt']) {
    assert.ok(entries.includes(rel), `决定 1：链接 worktree 里与 HEAD 不同的 ${rel} 应进 ${tars[0]}（已暂存的改动同样是未提交的工作），实际条目 ${JSON.stringify(entries)}`);
  }
  const out = tarExtract(path.join(bk, tars[0]), p.scratch('extract-linked'));
  assert.equal(readOrNull(path.join(out, 'src/app.js')), 'v2 Agent 已暂存\n', `决定 1：${tars[0]} 里的 src/app.js 应是链接 worktree 的最新内容`);
});

// ---------------------------------------------------------------------------
// #25 git bundle 失败即备份失败；Git 仓库的备份必须带 repo.bundle
// ---------------------------------------------------------------------------

/** 找到真正的程序（垫片把其余调用原样转给它）。 */
function realBin(name) {
  const r = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8', env: childEnv() });
  const bin = (r.stdout || '').trim();
  assert.ok(bin && path.isAbsolute(bin), `测试准备：找不到 ${name}`);
  return bin;
}

/** 在临时目录里放一个名为 name 的可执行垫片，返回把它排在最前面的 PATH。 */
function shimPath(p, name, body) {
  const dir = p.scratch(`shim-${name}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), body, { mode: 0o755 });
  return `${dir}${path.delimiter}${process.env.PATH ?? ''}`;
}

/** git 垫片：只让 `git … bundle create …` 失败，其余原样转给真正的 git。 */
function gitBundleFailPath(p) {
  const git = realBin('git');
  return shimPath(
    p,
    'git',
    `#!/bin/sh
prev=""
for a in "$@"; do
  if [ "$prev" = "bundle" ] && [ "$a" = "create" ]; then
    echo "fatal: 模拟的 git bundle create 失败（测试垫片）" >&2
    exit 128
  fi
  prev="$a"
done
exec "${git}" "$@"
`,
  );
}

/** tar 垫片：打包（-c）的参数里出现 needle 时失败，其余原样转给真正的 tar。 */
function tarFailPath(p, needle) {
  const tar = realBin('tar');
  return shimPath(
    p,
    'tar',
    `#!/bin/sh
create=0
hit=0
for a in "$@"; do
  case "$a" in
    --create) create=1 ;;
    --*) ;;
    -*c*) create=1 ;;
  esac
  case "$a" in
    *${needle}*) hit=1 ;;
  esac
done
if [ "$create" = 1 ] && [ "$hit" = 1 ]; then
  echo "tar: 模拟的打包失败（测试垫片）" >&2
  exit 1
fi
exec "${tar}" "$@"
`,
  );
}

test('#25 git bundle create 失败即备份失败：非零退出、不写 MANIFEST、不留半成品、不记成备份；对照：同一项目去掉垫片后能备份', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  p.write('src/app.js', 'v2 未提交\n');
  const dest = p.scratch('backups');

  const res = p.run(['backup', 'create', '--dest', dest], { env: A(10, { PATH: gitBundleFailPath(p) }) });
  assert.notEqual(res.code, 0, `决定 2：git bundle 失败即备份失败，退出码非 0${describeRun(res)}`);
  assert.ok(res.json?.ok === false, `决定 2 / §1：失败时 stdout 是 {"ok":false,"error":{…}}${describeRun(res)}`);
  assert.deepEqual(bkNames(dest), [], '决定 2：bundle 失败时不写 MANIFEST，不应出现正式的 BK-* 备份目录');
  assert.deepEqual(leftovers(dest), [], `决定 2：bundle 失败时清理半成品，备份目的地下不应留下任何东西，实际 ${JSON.stringify(entriesUnder(dest))}`);
  const list = okData(p.run(['backup', 'list', '--dest', dest], { env: A(11) }), '§12 backup list');
  const records = Array.isArray(list.backups) ? list.backups : [];
  assert.equal(records.length, 0, `决定 2：失败的备份不应记成一份备份（backup.created），backup list 的记录实际 ${JSON.stringify(records)}`);

  const bk = createBackup(p, dest, ['--dest', dest], A(20), '对照：没有垫片时 backup create 应成功');
  assert.ok(fs.existsSync(path.join(bk, 'repo.bundle')), '对照：Git 仓库有提交时备份里有 repo.bundle');
});

test('#25 对象库损坏让 git bundle 失败时备份同样失败，不留下“看似完好”的备份', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.write('src/lib.js', '已提交的库代码\n');
  p.commitAll('baseline');
  const oid = p.git(['rev-parse', 'HEAD:src/lib.js']).stdout.trim();
  const obj = p.abs(`.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`);
  assert.ok(fs.existsSync(obj), '测试准备：src/lib.js 的 blob 以松散对象存放');
  fs.rmSync(obj, { force: true });
  const probe = p.git(['bundle', 'create', path.join(p.base, 'probe.bundle'), '--all'], { check: false });
  assert.notEqual(probe.code, 0, '测试准备：对象缺失时 git bundle create 应失败');

  const dest = p.scratch('backups');
  const res = p.run(['backup', 'create', '--dest', dest], { env: A(10) });
  assert.notEqual(res.code, 0, `决定 2：git bundle 失败（对象库损坏）即备份失败，退出码非 0${describeRun(res)}`);
  assert.deepEqual(bkNames(dest), [], '决定 2：不应留下没有 repo.bundle、却能通过校验的“备份”');
  assert.deepEqual(leftovers(dest), [], `决定 2：失败时清理半成品，实际 ${JSON.stringify(entriesUnder(dest))}`);
});

test('#25 Git 仓库的备份（git_head 非空）缺 repo.bundle 时 backup verify 不通过、restore 拒绝；对照：非 Git 目录的备份不需要 repo.bundle', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  p.write('src/app.js', 'v2 未提交\n');
  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));
  assert.ok(readManifest(bk).git_head, '测试准备：Git 仓库的备份 MANIFEST.git_head 非空');
  assert.equal(okData(p.run(['backup', 'verify', bk], { env: A(11) }), '对照：原备份 backup verify').ok, true, '对照：原备份完好');

  // 去掉 repo.bundle 并重新封口：逐个文件的哈希与清单自身的哈希都对得上
  const copy = p.scratch('bk-no-bundle');
  fs.cpSync(bk, copy, { recursive: true });
  fs.rmSync(path.join(copy, 'repo.bundle'));
  reseal(copy);
  const v = p.run(['backup', 'verify', copy], { env: A(12) });
  assert.equal(v.code, 5, `决定 2：git_head 非空的备份缺 repo.bundle 时 backup verify 退出码 5${describeRun(v)}`);
  assert.ok(v.json?.ok === false || v.json?.data?.ok === false, `决定 2：校验结果不应是 ok${describeRun(v)}`);
  const to = p.scratch('restored-no-bundle');
  const r = p.run(['backup', 'restore', copy, '--to', to], { env: A(13) });
  assert.equal(r.code, 5, `决定 2：restore 同样先验，缺 repo.bundle 时拒绝（退出码 5）${describeRun(r)}`);
  assert.ok(!fs.existsSync(to), '决定 2：被拒绝的 restore 不创建目标目录');

  // 对照：不是 Git 仓库的项目，备份里本来就没有 repo.bundle
  const q = makeProject({ git: false });
  t.after(q.cleanup);
  q.write('src/app.js', '非 Git 项目\n');
  const qdest = q.scratch('backups');
  const qbk = createBackup(q, qdest, ['--dest', qdest], A(10), '对照：非 Git 目录 backup create');
  assert.equal(readManifest(qbk).git_head, null, '对照：非 Git 目录的备份 git_head 为 null');
  assert.ok(!fs.existsSync(path.join(qbk, 'repo.bundle')), '对照：非 Git 目录的备份没有 repo.bundle');
  assert.equal(okData(q.run(['backup', 'verify', qbk], { env: A(11) }), '对照：非 Git 目录的备份 backup verify').ok, true, '对照：非 Git 目录的备份不需要 repo.bundle 也能通过校验');
});

// ---------------------------------------------------------------------------
// #26 半成品目录：先写临时目录再改名；prune 只计完好的备份
// ---------------------------------------------------------------------------

/** 在新的进程组里起一个 eng 子进程；killGroup 连同它派生的 sh、sleep 一起杀掉。 */
function spawnEngGroup(root, args, env) {
  const child = spawn(process.execPath, [CLI, ...engArgv(root, args, { json: true })], {
    cwd: root,
    env: childEnv(env),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    stdout += d;
  });
  child.stderr.on('data', (d) => {
    stderr += d;
  });
  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  const killGroup = () => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // 进程组已经不在了
    }
  };
  return { child, exited, killGroup, output: () => ({ stdout, stderr }) };
}

async function waitFor(cond, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await pause(25);
  }
  return cond();
}

test('#26 backup create 被强杀时不留下正式的 BK-* 目录（MANIFEST 写好之前只在临时子目录里）；残留不占 prune 名额，之后的备份照常', async (t) => {
  const p = makeProject();
  let run = null;
  t.after(() => {
    run?.killGroup(); // 先杀掉可能还在跑的进程组，再删临时项目
    p.cleanup();
  });

  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  p.write('src/app.js', 'v2 未提交\n');
  const dest = p.scratch('backups');
  okData(p.run(['project', 'set', '--backup-dest', dest], { env: A(1) }), '§12 project set --backup-dest');
  const g1 = path.basename(createBackup(p, dest, [], A(5), '先有一份完好的备份'));

  // 导出命令先留个记号再长时间睡眠：等记号出现时，backup create 一定还没写 MANIFEST
  const marker = path.join(p.base, 'dump-started');
  okData(p.run(['project', 'set', '--db-dump-cmd', `touch '${marker}'; sleep 30`], { env: A(6) }), '§12 project set --db-dump-cmd');
  run = spawnEngGroup(p.root, ['backup', 'create'], A(10));
  const started = await waitFor(() => fs.existsSync(marker) || run.child.exitCode !== null, 30_000);
  assert.ok(started && fs.existsSync(marker), `测试准备：backup create 应执行到导出数据库这一步${JSON.stringify(run.output())}`);
  run.killGroup();
  await run.exited;

  assert.deepEqual(bkNames(dest), [g1], `决定 3：被强杀的 backup create 不应留下正式的 BK-* 目录，实际 ${JSON.stringify(entriesUnder(path.join(dest, PROJECT_ID)))}`);

  okData(p.run(['backup', 'prune', '--keep', '1'], { env: A(12) }), '§12.2 backup prune --keep 1');
  assert.deepEqual(bkNames(dest), [g1], '决定 3：半成品不占 keep 名额，唯一一份完好的备份不能被删');

  okData(p.run(['project', 'set', '--db-dump-cmd', `printf 'PGDMP-FAKE' > "$ENG_DB_DUMP_OUT"`], { env: A(13) }), '§12 project set --db-dump-cmd');
  const g2 = createBackup(p, dest, [], A(20), '强杀之后再做一次备份');
  assert.equal(okData(p.run(['backup', 'verify', g2], { env: A(21) }), 'backup verify（强杀之后的新备份）').ok, true, '强杀之后的新备份完好');
  assert.deepEqual(bkNames(dest), [g1, path.basename(g2)].sort(), '强杀之后：正式的备份目录只有两份完好的备份');
});

test('#26 中途打包失败（tar 失败）不留下正式的 BK-* 目录；配了 keep 时之后的自动 prune 不会因此删掉完好的备份', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  const dest = p.scratch('backups');
  okData(p.run(['project', 'set', '--backup-dest', dest, '--backup-keep', '2'], { env: A(1) }), '§12 project set --backup-dest --backup-keep 2');
  p.write('src/app.js', 'v2 未提交\n');
  const g1 = path.basename(createBackup(p, dest, [], A(10), '第 1 次备份'));
  p.write('src/app.js', 'v3 未提交\n');
  const g2 = path.basename(createBackup(p, dest, [], A(20), '第 2 次备份'));

  p.write('src/app.js', 'v4 未提交\n');
  const res = p.run(['backup', 'create'], { env: A(30, { PATH: tarFailPath(p, 'eng-state') }) });
  assert.notEqual(res.code, 0, `测试准备：tar 垫片让打包 eng-state.tar.gz 失败，backup create 应以非零退出${describeRun(res)}`);
  assert.deepEqual(bkNames(dest), [g1, g2], `决定 3：中途失败的备份不应留下正式的 BK-* 目录，实际 ${JSON.stringify(entriesUnder(path.join(dest, PROJECT_ID)))}`);

  p.write('src/app.js', 'v5 未提交\n');
  const g4 = path.basename(createBackup(p, dest, [], A(40), '失败之后的第 3 次成功备份（触发 keep=2 的自动 prune）'));
  assert.deepEqual(bkNames(dest), [g2, g4], '决定 3 / §12.2：keep=2 时留下最近两份完好的备份，半成品绝不占名额');
  for (const n of [g2, g4]) {
    assert.equal(okData(p.run(['backup', 'verify', path.join(dest, PROJECT_ID, n)], { env: A(41) }), `backup verify ${n}`).ok, true, `留下的 ${n} 应完好`);
  }
});

test('#26 prune 只计有有效 MANIFEST 的正式备份：没有 MANIFEST、MANIFEST 读不出的目录不占 keep 名额，完好的备份不因此被删，坏目录在输出里列出', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  const dest = p.scratch('backups');
  okData(p.run(['project', 'set', '--backup-dest', dest], { env: A(1) }), '§12 project set --backup-dest');
  const good = [];
  for (const [i, min] of [10, 20, 30].entries()) {
    p.write('src/app.js', `v${i + 2} 未提交\n`);
    good.push(path.basename(createBackup(p, dest, [], A(min), `第 ${i + 1} 次备份`)));
  }

  // 两个比所有完好备份都“新”的坏目录：旧版本中途失败留下的半成品（没有 MANIFEST），以及 MANIFEST 读不出来的目录
  const parent = path.join(dest, PROJECT_ID);
  const half = 'BK-20260101-004000';
  fs.mkdirSync(path.join(parent, half));
  fs.writeFileSync(path.join(parent, half, 'repo.bundle'), '只写了一半\n');
  const broken = 'BK-20260101-005000';
  fs.mkdirSync(path.join(parent, broken));
  fs.writeFileSync(path.join(parent, broken, 'MANIFEST.json'), '{"schema":1,"id":"BK-2026');

  const res = p.run(['backup', 'prune', '--keep', '2'], { env: A(60) });
  const data = okData(res, '§12.2 backup prune --keep 2');
  const goodLeft = bkNames(dest).filter((n) => good.includes(n));
  assert.deepEqual(goodLeft, good.slice(-2), `决定 3：prune --keep 2 只计完好的备份，应留下最近两份完好的 ${JSON.stringify(good.slice(-2))}，实际 ${JSON.stringify(bkNames(dest))}`);
  for (const n of goodLeft) {
    assert.equal(okData(p.run(['backup', 'verify', path.join(parent, n)], { env: A(61) }), `backup verify ${n}`).ok, true, `留下的 ${n} 应完好`);
  }
  for (const bad of [half, broken]) {
    assert.ok(mentions(data, bad), `决定 3：半成品和坏备份在 prune 的输出里单独列出：缺 ${bad}，实际 ${JSON.stringify(data)}`);
  }
});

// ---------------------------------------------------------------------------
// #19 坏备份的防线（修复前就该通过；用来杀死发现里列出的变异）
// ---------------------------------------------------------------------------

/** 从校验类命令的输出里找出所有 problems 数组的元素（规格没写明“校验未通过”时信封的位置）。 */
function problemEntries(res) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (isObj(v)) {
      for (const [k, val] of Object.entries(v)) {
        if (k === 'problems' && Array.isArray(val)) out.push(...val);
        walk(val);
      }
    }
  };
  walk(res.json);
  return out;
}

/** 一个有提交、有未提交修改与新文件的临时项目，外加它的一份备份。 */
function projectWithBackup(t) {
  const p = makeProject();
  t.after(p.cleanup);
  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('c1');
  p.write('src/app.js', 'v2 已提交\n');
  p.commitAll('c2');
  p.write('src/app.js', 'v3 未提交\n');
  p.write('src/new.js', '未跟踪的新文件\n');
  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));
  return { p, bk };
}

test('#19 backup restore 拒绝校验不过的备份（缺文件、文件被改、清单外多出文件、清单被改）：退出码 5，不创建目标目录，原项目不变；对照：完好的备份可以恢复', (t) => {
  const { p, bk } = projectWithBackup(t);
  const cases = [
    ['缺 worktree.tar.gz', (d) => fs.rmSync(path.join(d, 'worktree.tar.gz'))],
    ['eng-state.tar.gz 尾部被追加了垃圾', (d) => fs.appendFileSync(path.join(d, 'eng-state.tar.gz'), 'garbage')],
    ['worktree.tar.gz 被换成另一份合法的 tar', (d) => {
      const src = p.scratch('other-tar-src');
      fs.mkdirSync(path.join(src, 'src'), { recursive: true });
      fs.writeFileSync(path.join(src, 'src', 'app.js'), '被替换的内容\n');
      const r = spawnSync('tar', ['-czf', path.join(d, 'worktree.tar.gz'), '-C', src, 'src/app.js'], { encoding: 'utf8' });
      assert.equal(r.status, 0, `测试准备：打一份替换用的 tar：${r.stderr}`);
    }],
    ['清单之外多出 db/database.dump', (d) => fs.writeFileSync(path.join(d, 'db', 'database.dump'), '不在清单里的导出\n')],
    ['MANIFEST 的 label 被改、哈希没重算', (d) => {
      const f = path.join(d, 'MANIFEST.json');
      const m = JSON.parse(fs.readFileSync(f, 'utf8'));
      m.label = '被人改过';
      fs.writeFileSync(f, JSON.stringify(m, null, 2));
    }],
  ];
  const before = snapshotTree(p.root).filter((l) => !/^[a-z?] \.git(\/|$)/.test(l));
  for (const [i, [label, tamper]] of cases.entries()) {
    const copy = p.scratch(`bk-bad-${i}`);
    fs.cpSync(bk, copy, { recursive: true });
    tamper(copy);
    const to = p.scratch(`restored-bad-${i}`);
    const r = p.run(['backup', 'restore', copy, '--to', to], { env: A(20 + i) });
    assert.equal(r.code, 5, `决定 4 / §12.2：备份${label}时 restore 应拒绝并退出码 5（校验不过拒绝恢复）${describeRun(r)}`);
    assert.ok(r.json?.ok === false, `§1：被拒绝时 stdout 是 {"ok":false,"error":{…}}（备份${label}）${describeRun(r)}`);
    assert.ok(!fs.existsSync(to), `决定 4：被拒绝的 restore 不创建目标目录（备份${label}）`);
  }
  const after = snapshotTree(p.root).filter((l) => !/^[a-z?] \.git(\/|$)/.test(l));
  assert.equal(treeDiff(before, after), '', '§12.2 被拒绝的 restore 绝不写原项目目录');

  const to = p.scratch('restored-ok');
  const ok = okData(p.run(['backup', 'restore', bk, '--to', to], { env: A(30) }), '对照：完好的备份 backup restore');
  assert.equal(ok.verify_ok, true, '对照：完好的备份恢复后 verify_ok=true');
  assert.equal(readOrNull(path.join(to, 'src/app.js')), 'v3 未提交\n', '对照：恢复出未提交的修改');
  assert.equal(readOrNull(path.join(to, 'src/new.js')), '未跟踪的新文件\n', '对照：恢复出未跟踪的新文件');
});

test('#19 backup restore 的 verify_ok 如实：备份时 .eng 里的检查点清单已被改过 → verify_ok=false、problems 里有 checkpoint_hash_mismatch', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  const saved = okData(p.run(['checkpoint', 'save', '--note', '基线', '--no-git'], { env: A(1) }), '测试准备：checkpoint save --no-git');
  const cpRel = `.eng/checkpoints/${saved.checkpoint?.id}.json`;
  assert.ok(p.exists(cpRel), `测试准备：检查点清单应写在 ${cpRel}（§2、§9）`);
  const cp = p.readJson(cpRel);
  cp.note = '被人改过的说明';
  p.write(cpRel, `${JSON.stringify(cp, null, 2)}\n`);
  assert.equal(p.run(['verify'], { env: A(2) }).code, 5, '测试准备：改过的检查点清单让 verify 不通过');

  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));
  assert.equal(okData(p.run(['backup', 'verify', bk], { env: A(11) }), '测试准备：backup verify').ok, true, '测试准备：备份自身的文件是完好的');

  const to = p.scratch('restored');
  const r = okData(p.run(['backup', 'restore', bk, '--to', to], { env: A(12) }), '§12.2 backup restore');
  assert.equal(r.verify_ok, false, `决定 4 / §12.2：新目录里的 verify 不通过时 verify_ok 必须是 false，实际 ${JSON.stringify(r)}`);
  assert.ok(Array.isArray(r.problems) && r.problems.length > 0, `§12.2 restore --json 的 problems 应列出新目录里 verify 发现的问题，实际 ${JSON.stringify(r.problems)}`);
  assert.ok(
    r.problems.some((x) => (typeof x === 'string' ? x : x?.code) === 'checkpoint_hash_mismatch'),
    `§10：problems 里应有 checkpoint_hash_mismatch，实际 ${JSON.stringify(r.problems)}`,
  );
});

test('#19 #25 backup verify 会运行 git bundle verify：repo.bundle 换成缺前置提交的薄包（清单哈希已重算）→ 退出码 5，问题指向 bundle；restore 先验、拒绝', (t) => {
  const { p, bk } = projectWithBackup(t);
  const copy = p.scratch('bk-thin-bundle');
  fs.cpSync(bk, copy, { recursive: true });
  fs.rmSync(path.join(copy, 'repo.bundle'));
  p.git(['bundle', 'create', path.join(copy, 'repo.bundle'), 'HEAD~1..HEAD']);
  reseal(copy);

  const v = p.run(['backup', 'verify', copy], { env: A(20) });
  assert.equal(v.code, 5, `决定 2 / 决定 4 / §12.2：backup verify 要运行 git bundle verify，缺前置提交的 repo.bundle 应让它退出码 5${describeRun(v)}`);
  assert.ok(
    problemEntries(v).some((x) => /bundle/i.test(`${typeof x === 'string' ? x : `${x?.code ?? ''} ${x?.detail ?? ''}`}`)),
    `决定 4：问题应指向 repo.bundle${describeRun(v)}`,
  );
  const to = p.scratch('restored-thin');
  const r = p.run(['backup', 'restore', copy, '--to', to], { env: A(21) });
  assert.equal(r.code, 5, `决定 2：restore 同样先验，bundle 校验不过时拒绝（退出码 5）${describeRun(r)}`);
  assert.ok(!fs.existsSync(to), '决定 2：被拒绝的 restore 不创建目标目录');
});

test('#19 backup verify 查出清单之外的多余文件（file_unlisted，退出码 5）', (t) => {
  const { p, bk } = projectWithBackup(t);
  for (const [i, rel] of ['extra.sh', 'db/database.dump'].entries()) {
    const copy = p.scratch(`bk-extra-${i}`);
    fs.cpSync(bk, copy, { recursive: true });
    fs.writeFileSync(path.join(copy, rel), '不在清单里的文件\n');
    const v = p.run(['backup', 'verify', copy], { env: A(20 + i) });
    assert.equal(v.code, 5, `决定 4：备份目录里多出清单之外的 ${rel} 时 backup verify 退出码 5${describeRun(v)}`);
    assert.ok(problemCodes(v).includes('file_unlisted'), `决定 4：问题码应有 file_unlisted（多出 ${rel}）${describeRun(v)}`);
    assert.ok(problemEntries(v).some((x) => mentions(x, rel)), `决定 4：问题应指出多出来的 ${rel}${describeRun(v)}`);
  }
});

test('#19 db_dump_cmd 经环境变量 ENG_DB_DUMP_OUT 拿到输出路径：导出写进 db/database.dump，清单列出它；导出失败时写 SKIPPED.txt', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  // 与真实项目的 node tools/dev/db-backup.mjs dump 一样：只靠 ENG_DB_DUMP_OUT 知道往哪写
  okData(p.run(['project', 'set', '--db-dump-cmd', `test -n "$ENG_DB_DUMP_OUT" && printf 'PGDMP-FAKE-DUMP' > "$ENG_DB_DUMP_OUT"`], { env: A(1) }), '§12 project set --db-dump-cmd');
  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));
  assert.equal(readOrNull(path.join(bk, 'db', 'database.dump')), 'PGDMP-FAKE-DUMP', '决定 4 / §12.2：导出命令经 ENG_DB_DUMP_OUT 拿到输出文件，导出结果在 db/database.dump');
  const listed = (readManifest(bk).files || []).find((f) => relOf(f) === 'db/database.dump');
  assert.ok(listed, '§12.2 MANIFEST.files 应列出 db/database.dump');
  assert.equal(listed.sha256, sha256('PGDMP-FAKE-DUMP'), '§12.2 MANIFEST.files 里 db/database.dump 的 sha256 正确');
  const rec = (okData(p.run(['backup', 'list', '--dest', dest], { env: A(11) }), '§12 backup list').backups || []).find((b) => b?.id === path.basename(bk));
  if (rec && Object.hasOwn(rec, 'has_db')) assert.equal(rec.has_db, true, '备份记录的 has_db 应为 true');

  // 对照：导出命令失败 → 不含数据库，写 SKIPPED.txt
  okData(p.run(['project', 'set', '--db-dump-cmd', 'exit 3'], { env: A(12) }), '§12 project set --db-dump-cmd');
  const bk2 = createBackup(p, dest, ['--dest', dest], A(20), '对照：导出命令失败时 backup create');
  assert.ok(!fs.existsSync(path.join(bk2, 'db', 'database.dump')), '§12.2 导出失败时不留 db/database.dump');
  assert.ok(fs.existsSync(path.join(bk2, 'db', 'SKIPPED.txt')), '§12.2 导出失败时写 db/SKIPPED.txt 说明原因');
});

// ---------------------------------------------------------------------------
// #4 #13（备份部分）要打进 repo.bundle 的引用里有密钥类路径时如实报出
// ---------------------------------------------------------------------------

/** 以 HEAD 的树为底、再加上 files 里的文件，做一个不挂在任何分支上的提交（模拟旧版 WIP 快照、只挂在标签上的提交）。 */
function commitWith(p, files, message) {
  const idx = path.join(p.base, `index-${Math.random().toString(36).slice(2, 8)}`);
  const env = { GIT_INDEX_FILE: idx };
  p.git(['read-tree', 'HEAD'], { env });
  for (const [rel, text] of Object.entries(files)) {
    const oid = p.git(['hash-object', '-w', '--stdin'], { input: text }).stdout.trim();
    p.git(['update-index', '--add', '--cacheinfo', `100644,${oid},${rel}`], { env });
  }
  const tree = p.git(['write-tree'], { env }).stdout.trim();
  fs.rmSync(idx, { force: true });
  return p.git(['commit-tree', tree, '-p', 'HEAD', '-m', message]).stdout.trim();
}

test('#4 #13 打 bundle 前扫描所有要进包的引用（主分支、其他分支、标签、refs/eng/wip/*）：树里有密钥类路径时 MANIFEST 与命令输出如实报出；工作区的密钥照旧排除并列在 excluded_secrets', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.write('.env.example', 'API_KEY=\n'); // 模板，不是密钥
  p.write('certs/server.key', 'FAKE PRIVATE KEY（主分支）\n'); // 误提交进主分支
  p.commitAll('baseline');
  p.git(['checkout', '-q', '-b', 'side']);
  p.write('keys/id_rsa', 'FAKE RSA KEY（side 分支）\n');
  p.git(['add', 'keys/id_rsa']);
  p.git(['commit', '-q', '-m', 'side 分支上的密钥']);
  p.git(['checkout', '-q', 'main']);
  p.git(['update-ref', 'refs/eng/wip/CP-000090', commitWith(p, { 'deploy/id_ed25519': 'FAKE ED25519（WIP 快照）\n' }, 'wip snapshot')]);
  p.git(['tag', 'cp/CP-000091', commitWith(p, { 'tls/tagged.pem': 'FAKE PEM（只在标签上）\n' }, 'tagged snapshot')]);
  // 工作区里未跟踪的 dev.key，同时也被旧版 WIP 快照收进了 refs/eng/wip/CP-000092
  p.write('dev.key', 'FAKE DEV KEY\n');
  p.git(['update-ref', 'refs/eng/wip/CP-000092', commitWith(p, { 'dev.key': 'FAKE DEV KEY\n' }, 'wip with dev.key')]);

  const dest = p.scratch('backups');
  const before = new Set(bkNames(dest));
  const res = p.runText(['backup', 'create', '--dest', dest], { env: A(10) });
  assert.equal(res.code, 0, `决定 5：如实报出而不是拒绝备份，backup create 应成功${describeRun(res)}`);
  const added = bkNames(dest).filter((n) => !before.has(n));
  assert.equal(added.length, 1, `§12.2 应新生成一个 BK-* 目录，实际 ${JSON.stringify(added)}`);
  const bk = path.join(dest, PROJECT_ID, added[0]);
  const mf = readManifest(bk);

  const inGit = ['certs/server.key', 'keys/id_rsa', 'deploy/id_ed25519', 'tls/tagged.pem', 'dev.key'];
  const { files: _files, excluded_secrets: _excluded, sha256: _sha, ...report } = mf;
  for (const rel of inGit) {
    assert.ok(mentions(report, rel), `决定 5：要打进 repo.bundle 的引用里有密钥类路径 ${rel}，MANIFEST 应如实报出（例如 secrets_in_git 字段），实际 MANIFEST（除 files、excluded_secrets 外）：${JSON.stringify(report)}`);
  }
  assert.ok(!mentions(report, '.env.example'), `决定 5：.env.example 是模板，不应报成密钥，实际 ${JSON.stringify(report)}`);

  // 工作区里的密钥类文件照旧排除并列在 excluded_secrets
  assert.ok(Array.isArray(mf.excluded_secrets) && mf.excluded_secrets.map(relOf).includes('dev.key'), `决定 5 / §12.2：工作区里未跟踪的 dev.key 照旧排除并列在 excluded_secrets，实际 ${JSON.stringify(mf.excluded_secrets)}`);
  assert.ok(!tarEntries(path.join(bk, 'worktree.tar.gz')).includes('dev.key'), '§12.2 dev.key 不进 worktree.tar.gz');

  // 命令输出：除了“已排除密钥文件”那一行，还要另外如实报出 Git 引用里的这些路径
  const lines = res.stdout.split('\n').filter((l) => !l.startsWith('已排除密钥文件'));
  for (const rel of inGit) {
    assert.ok(lines.some((l) => l.includes(rel)), `决定 5：backup create 的输出应如实报出 Git 引用里的密钥类路径 ${rel}（不能只给一句“已排除”），实际输出：\n${res.stdout}`);
  }
});

// ---------------------------------------------------------------------------
// L21 restore 的目标不能落在原项目目录之内；deleted 列表不能删到目标之外
// ---------------------------------------------------------------------------

/** snapshotTree 的结果里去掉 .git/ 自身（Git 的内部文件不归这里比较）。 */
const notGit = (line) => !/^[a-z?] \.git(\/|$)/.test(line);

test('L21 backup restore 的 --to 落在原项目目录之内（新子目录、多级子目录、已有空目录、被忽略的目录、已跟踪目录下、经符号链接或 .. 写法）时拒绝，原项目不被写入；对照：项目之外的新目录可以', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('.gitignore', GITIGNORE);
  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  p.write('src/app.js', 'v2 未提交\n');
  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));

  fs.mkdirSync(p.abs('empty-dir'));
  const alias = p.scratch('alias-of-root');
  fs.symlinkSync(p.root, alias, 'dir');
  const targets = [
    ['<root> 下的新子目录', p.abs('restored-inside')],
    ['<root> 下的多级新子目录', p.abs('a/b/c/restored')],
    ['<root> 下已有的空目录', p.abs('empty-dir')],
    ['<root> 下被忽略的目录', p.abs('.backups/restore-here')],
    ['<root> 里已跟踪目录下的新子目录', p.abs('src/restored')],
    ['经符号链接指到 <root> 之内', path.join(alias, 'via-link')],
    ['用 .. 写成的 <root> 子目录', `${p.scratch('elsewhere')}${path.sep}..${path.sep}proj${path.sep}sub`],
  ];
  const before = snapshotTree(p.root).filter(notGit);
  for (const [label, target] of targets) {
    const r = p.run(['backup', 'restore', bk, '--to', target], { env: A(11) });
    assert.notEqual(r.code, 0, `决定 6 / §12.2：--to 是${label}时 backup restore 应拒绝${describeRun(r)}`);
    assert.ok(r.json?.ok === false, `§1：被拒绝时 stdout 是 {"ok":false,"error":{…}}（--to 是${label}）${describeRun(r)}`);
    assert.equal(treeDiff(before, snapshotTree(p.root).filter(notGit)), '', `决定 6 / §12.2：被拒绝的 restore（--to 是${label}）绝不写原项目目录`);
  }

  const to = p.scratch('restored-outside');
  const ok = okData(p.run(['backup', 'restore', bk, '--to', to], { env: A(12) }), '对照：--to 是项目之外的新目录');
  assert.equal(ok.verify_ok, true, '对照：恢复后 verify_ok=true');
  assert.equal(readOrNull(path.join(to, 'src/app.js')), 'v2 未提交\n', '对照：恢复出未提交的修改');
  assert.equal(treeDiff(before, snapshotTree(p.root).filter(notGit)), '', '§12.2 restore 绝不写原项目目录');
});

test('决定 1 / §12.2 restore 照 MANIFEST.deleted 删除时只动目标目录：清单被改成指向原项目或目标之外的路径（哈希已重算）时，这些文件都不被删除', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1 已提交\n');
  p.write('src/gone.txt', '备份前删掉的文件\n');
  p.commitAll('baseline');
  p.rm('src/gone.txt');
  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));

  const victim = p.scratch('victim.txt');
  fs.writeFileSync(victim, '目标目录之外的文件\n');
  const copy = p.scratch('bk-evil-deleted');
  fs.cpSync(bk, copy, { recursive: true });
  reseal(copy, (mf) => {
    mf.deleted = [...(Array.isArray(mf.deleted) ? mf.deleted : []), '../proj/src/app.js', '../victim.txt', p.abs('README.md')];
  });

  const before = snapshotTree(p.root).filter(notGit);
  p.run(['backup', 'restore', copy, '--to', p.scratch('restored')], { env: A(11) });
  // 不论拒绝这份备份还是忽略这些路径，原项目与目标之外的文件都不能被删
  assert.equal(treeDiff(before, snapshotTree(p.root).filter(notGit)), '', '§12.2 绝不写原项目目录：deleted 里指向原项目的路径不能被照删');
  assert.equal(readOrNull(victim), '目标目录之外的文件\n', '决定 1：restore 只删目标目录里的文件，deleted 里的 ../ 路径不能删到目标之外');
});
