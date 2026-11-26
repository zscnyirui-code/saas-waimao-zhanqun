// tools/eng/tests/checkpoint-backup.test.mjs
//
// 规格 §9「检查点」与 §12.2「backup」的验收测试。
// 黑盒：只通过命令行、临时项目里 .eng/ 的文件与 Git 状态观察行为。
// 唯一依据是 docs/engineering/ENG-STATE-SPEC.md；断言信息里的 “§n” 就是规格的章节号。
//
// 约定：
// - 每个用例自建临时项目（makeProject），结束后清理；所有命令都带 --root <临时目录>。
// - 时间用 ENG_NOW 推进（A(分钟)），不 sleep、不依赖真实时钟。
// - 规格没写明形状的输出（checkpoint list / show / commit、backup create / prune 的 data）只看退出码与信封；
//   结果一律从清单文件、MANIFEST.json、Git 状态与备份目录读回。
// - 列表元素可能是 ID 字符串，也可能是带 id / task 的对象，用 idOf 宽松匹配。
// - “拒绝”类断言都配一个能成功的对照，免得命令根本没实现时这些断言白白通过。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  INIT_ARGS,
  PROJECT_ID,
  at,
  canonical,
  configRepo,
  describeRun,
  listFilesRecursive,
  makeProject,
  makeTreeReadOnly,
  okData,
  problemCodes,
  revParse,
  sha256,
  tarEntries,
  tarExtract,
} from './helpers.mjs';

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/** 默认会话（sess-a / boot-1 / tester）在基准时间之后 min 分钟，可叠加别的环境变量。 */
const A = (min, extra = {}) => ({ ENG_NOW: at(min), ...extra });

const CP_ID = /^CP-\d{6}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** 规格 §9 清单示例里出现的全部字段。 */
const MANIFEST_KEYS = [
  'schema',
  'id',
  'saved_at',
  'trigger',
  'note',
  'actor',
  'session',
  'task',
  'baseline_version',
  'architecture_version',
  'phase',
  'git',
  'tasks',
  'done_since_last',
  'pending_ops',
  'tests',
  'blockers_open',
  'env',
  'db',
  'services',
  'resume',
  'sha256',
];
const GIT_KEYS = [
  'available',
  'base_head',
  'branch',
  'dirty',
  'changed_files',
  'worktrees',
  'in_progress_op',
  'commit_requested',
  'tag',
  'wip_requested',
  'wip_ref',
  'write_error',
];
const TASKS_KEYS = ['counts', 'in_progress', 'interrupted', 'blocked', 'next'];
const TESTS_KEYS = ['last', 'failing'];
const RESUME_KEYS = ['preconditions', 'recommended_next', 'instructions'];
const VERIFY_CODES = ['checkpoint_file_missing', 'checkpoint_hash_mismatch', 'checkpoint_tag_missing', 'checkpoint_wip_missing'];

const idOf = (x) => (typeof x === 'string' ? x : (x?.id ?? x?.task ?? null));
const ids = (list) => (Array.isArray(list) ? list.map(idOf) : []);

/** value 序列化后是否出现 needle（用于规格没规定字段名的读回检查）。 */
const mentions = (value, needle) => JSON.stringify(value ?? null).includes(needle);

/** 去掉开头的 ./，统一成 / 分隔的相对路径。 */
const relOf = (s) => String(s).replace(/\\/g, '/').replace(/^\.\//, '');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function readOrNull(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function addTask(p, id, title, extra = [], env = undefined) {
  return okData(p.run(['task', 'add', '--id', id, '--title', title, ...extra], { env }), `§4.2 task add ${id}`);
}

function head(p) {
  return p.git(['rev-parse', 'HEAD']).stdout.trim();
}

/** git show <ref>:<file> 的内容；不存在返回 null。 */
function showAt(p, ref, file) {
  const r = p.git(['show', `${ref}:${file}`], { check: false });
  return r.code === 0 ? r.stdout : null;
}

/** 一个提交的父提交列表。 */
function parentsOf(p, commit) {
  return p.git(['rev-list', '--parents', '-n', '1', commit]).stdout.trim().split(/\s+/).slice(1);
}

function subjectOf(p, commit) {
  return p.git(['log', '-1', '--format=%s', commit]).stdout.trim();
}

/** 所有引用及其指向（refs/heads、refs/tags、refs/eng…）。 */
function allRefs(p) {
  return p.git(['for-each-ref', '--format=%(refname) %(objectname)']).stdout;
}

/** 用户代码在工作区里的未提交状态（.eng/ 自身的变化不算：eng 的写命令本来就会改它）。 */
function userPorcelain(p) {
  return p.git(['status', '--porcelain=v1', '--untracked-files=all', '--', '.', ':(exclude).eng']).stdout;
}

/**
 * 跑 checkpoint save，要求成功，并核对 --json 的外形 {checkpoint, git_written, commit, wip_commit}（§9）。
 */
function saveCp(p, args, env, what = '§9 checkpoint save') {
  const res = p.run(['checkpoint', 'save', ...args], { env });
  const data = okData(res, what);
  for (const k of ['checkpoint', 'git_written', 'commit', 'wip_commit']) {
    assert.ok(
      Object.hasOwn(data, k),
      `${what}：--json 应为 {checkpoint:<清单>, git_written, commit, wip_commit}，缺 ${k}（§9）${describeRun(res)}`,
    );
  }
  assert.ok(isObj(data.checkpoint), `${what}：data.checkpoint 应是清单对象（§9）${describeRun(res)}`);
  assert.match(String(data.checkpoint.id), CP_ID, `${what}：检查点 ID 形如 CP-000001（§2、§9）${describeRun(res)}`);
  return data;
}

/** 读 .eng/checkpoints/<id>.json。 */
function manifestOnDisk(p, id, what) {
  const rel = `.eng/checkpoints/${id}.json`;
  assert.ok(p.exists(rel), `${what}：清单应写在 ${rel}（§2、§9）`);
  return p.readJson(rel);
}

/** 按规格自己重算清单的 sha256：去掉 sha256 字段后的 canonical 内容（§9，canonical 见 §2.1）。 */
function assertManifestHash(m, what) {
  assert.match(String(m.sha256), HEX64, `${what}：清单应带 64 位十六进制小写的 sha256（§9）`);
  const { sha256: recorded, ...rest } = m;
  assert.equal(
    recorded,
    sha256(canonical(rest)),
    `${what}：清单的 sha256 应等于去掉本字段后的 canonical 内容的 sha256（§9；canonical 见 §2.1：键递归按字典序排序、不加空白）`,
  );
}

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

/** 失败的命令：退出码非 0，且 stdout 是 {"ok":false,"error":{…}}（§1）。 */
function assertRefused(res, what) {
  assert.notEqual(res.code, 0, `${what}：应被拒绝（退出码非 0）${describeRun(res)}`);
  assert.ok(
    res.json !== null && typeof res.json === 'object' && res.json.ok === false && isObj(res.json.error),
    `${what}：失败时 stdout 应是 {"ok":false,"error":{"code","message"}}（§1）${describeRun(res)}`,
  );
}

// ---------------------------------------------------------------------------
// C01–C04 清单内容
// ---------------------------------------------------------------------------

test('C01 checkpoint save：清单字段齐全、取值正确，sha256 按 canonical 规则重算一致', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  okData(p.run(['project', 'set', '--phase', 'build'], { env: A(1) }), '§12 project set --phase');
  addTask(p, 'T1', '首页', [], A(2)); // ready
  addTask(p, 'T2', '询盘表单', ['--deps', 'T1'], A(2)); // pending
  addTask(p, 'T3', '产品页', [], A(2)); // → in_progress
  addTask(p, 'T4', '站点地图', [], A(2)); // → blocked
  addTask(p, 'T5', '多语言', [], A(2)); // → interrupted
  okData(p.run(['task', 'set', 'T3', '--status', 'in_progress'], { env: A(3) }), '§4.2 task set T3 in_progress');
  okData(p.run(['task', 'block', 'T4', '--reason', '等待素材'], { env: A(3) }), '§4.2 task block T4');
  okData(p.run(['task', 'set', 'T5', '--status', 'in_progress'], { env: A(3) }), '§4.2 task set T5 in_progress');
  okData(p.run(['task', 'set', 'T5', '--status', 'interrupted', '--reason', '会话中断'], { env: A(3) }), '§4.2 task set T5 interrupted');
  okData(p.run(['blocker', 'add', '--title', '等待所有者批准域名', '--kind', 'owner_approval'], { env: A(3) }), '§8 blocker add');

  // 工作区：已修改、已暂存、已删除、未跟踪各一个；另有一个链接 worktree
  p.write('src/a.txt', 'a-v1\n');
  p.write('src/b.txt', 'b-v1\n');
  p.write('docs/guide.md', '# 指南\n');
  const baseHead = p.commitAll('baseline');
  p.write('src/a.txt', 'a-v2\n');
  p.write('src/b.txt', 'b-v2\n');
  p.git(['add', 'src/b.txt']);
  p.rm('docs/guide.md');
  p.write('src/new.txt', '新文件\n');
  const wt = p.scratch('wt-feature');
  p.git(['worktree', 'add', '-q', '-b', 'feature', wt]);

  const saved = saveCp(
    p,
    ['--note', '首页骨架完成', '--task', 'T3', '--trigger', 'milestone', '--todo', '补充产品图', '--todo', '核对询盘字段'],
    A(5),
  );
  const cp = saved.checkpoint;
  const id = String(cp.id);
  assert.equal(id, 'CP-000001', '§2 / §9：第一个检查点的编号是 CP-000001');

  // 清单文件与 --json 一致，字段齐全
  const file = manifestOnDisk(p, id, '§9 checkpoint save');
  assert.deepEqual(file, cp, '§9 --json 的 checkpoint 应就是写入 .eng/checkpoints/<ID>.json 的清单');
  for (const k of MANIFEST_KEYS) assert.ok(Object.hasOwn(file, k), `§9 清单应含字段 ${k}，实际字段 ${JSON.stringify(Object.keys(file))}`);
  assertManifestHash(file, '§9 checkpoint save');

  // 顶层取值
  assert.equal(file.schema, 1, '§9 清单 schema=1');
  assert.equal(file.saved_at, at(5), '§9 清单 saved_at 取当前时间（ENG_NOW，§1）');
  assert.equal(file.trigger, 'milestone', '§9 清单 trigger 来自 --trigger');
  assert.equal(file.note, '首页骨架完成', '§9 清单 note 来自 --note');
  assert.equal(file.actor, 'tester', '§9 清单 actor 来自 ENG_ACTOR（§1）');
  assert.equal(file.session, 'sess-a', '§9 清单 session 来自 ENG_SESSION（§1）');
  assert.equal(file.task, 'T3', '§9 清单 task 来自 --task');
  assert.equal(file.baseline_version, 'V1', '§9 清单 baseline_version 来自 project.json（init --baseline-version V1）');
  assert.equal(file.architecture_version, 'A1', '§9 清单 architecture_version 来自 project.json（init --arch-version A1）');
  assert.equal(file.phase, 'build', '§9 清单 phase 来自 project.json（project set --phase build）');
  for (const todo of ['补充产品图', '核对询盘字段']) {
    assert.ok(mentions(file, todo), `§9 --todo 给出的未完成事项「${todo}」应记在清单里（规格没定字段名）`);
  }

  // git 段
  assert.ok(isObj(file.git), '§9 清单 git 应为对象');
  for (const k of GIT_KEYS) assert.ok(Object.hasOwn(file.git, k), `§9 清单 git 应含字段 ${k}，实际 ${JSON.stringify(Object.keys(file.git))}`);
  assert.equal(file.git.available, true, '§9 Git 仓库里 git.available=true');
  assert.equal(file.git.base_head, baseHead, '§9 git.base_head 是保存前的 HEAD');
  assert.equal(file.git.branch, 'main', '§9 git.branch 是当前分支');
  assert.equal(file.git.dirty, true, '§9 有未提交改动时 git.dirty=true');
  assert.equal(file.git.in_progress_op, null, '§9 没有进行中的合并 / 变基等时 git.in_progress_op=null');
  assert.equal(file.git.commit_requested, false, '§9 没带 --commit 时 git.commit_requested=false');
  assert.equal(file.git.wip_requested, false, '§9 没带 --wip 时 git.wip_requested=false');
  assert.equal(file.git.wip_ref, null, '§9 没要求 WIP 时 git.wip_ref=null（清单示例）');
  assert.equal(file.git.tag, null, '§9 没要求提交时 git.tag=null（与 wip_ref 同理）');
  assert.equal(file.git.write_error, null, '§9 没有 Git 写入失败时 git.write_error=null');
  assert.equal(saved.commit, null, '§9 没带 --commit 时 --json 的 commit 为 null');
  assert.equal(saved.wip_commit, null, '§9 没带 --wip 时 --json 的 wip_commit 为 null');

  // changed_files：[{status, path}]
  const changed = file.git.changed_files;
  assert.ok(Array.isArray(changed), '§9 git.changed_files 应为数组');
  assert.ok(changed.length <= 500, '§9 git.changed_files 最多 500 条');
  for (const c of changed) {
    assert.ok(isObj(c) && typeof c.status === 'string' && c.status.length > 0 && typeof c.path === 'string', `§9 changed_files 的元素形如 {"status":"M","path":"…"}，实际 ${JSON.stringify(c)}`);
  }
  const byPath = new Map(changed.map((c) => [relOf(c.path), c]));
  for (const rel of ['src/a.txt', 'src/b.txt', 'docs/guide.md', 'src/new.txt']) {
    assert.ok(byPath.has(rel), `§9 git.changed_files 应列出未提交的 ${rel}，实际 ${JSON.stringify(changed)}`);
  }
  assert.match(byPath.get('src/a.txt').status, /M/, '§9 已修改的文件 status 含 M');
  assert.match(byPath.get('src/b.txt').status, /M/, '§9 已暂存的修改 status 含 M');
  assert.match(byPath.get('docs/guide.md').status, /D/, '§9 已删除的文件 status 含 D');

  // worktrees：[{path, branch, head}]，包含链接 worktree
  assert.ok(Array.isArray(file.git.worktrees), '§9 git.worktrees 应为数组');
  for (const w of file.git.worktrees) {
    for (const k of ['path', 'branch', 'head']) {
      assert.ok(isObj(w) && Object.hasOwn(w, k), `§9 git.worktrees 的元素形如 {path, branch, head}，缺 ${k}：${JSON.stringify(w)}`);
    }
  }
  const real = (x) => {
    try {
      return fs.realpathSync(String(x));
    } catch {
      return String(x);
    }
  };
  const linked = file.git.worktrees.find((w) => real(w.path) === real(wt));
  assert.ok(linked, `§9 git.worktrees 应列出所有 worktree，缺链接 worktree ${wt}，实际 ${JSON.stringify(file.git.worktrees)}`);
  assert.ok(['feature', 'refs/heads/feature'].includes(linked.branch), `§9 链接 worktree 的 branch 应是 feature，实际 ${JSON.stringify(linked.branch)}`);
  assert.equal(linked.head, baseHead, '§9 链接 worktree 的 head 是它检出的提交');

  // tasks 段
  assert.ok(isObj(file.tasks), '§9 清单 tasks 应为对象');
  for (const k of TASKS_KEYS) assert.ok(Object.hasOwn(file.tasks, k), `§9 清单 tasks 应含字段 ${k}`);
  const counts = file.tasks.counts;
  assert.ok(isObj(counts), '§9 tasks.counts 应为 {<状态>:数量}');
  for (const [status, n] of Object.entries({ ready: 1, pending: 1, in_progress: 1, blocked: 1, interrupted: 1 })) {
    assert.equal(counts[status], n, `§9 tasks.counts.${status} 应为 ${n}，实际 ${JSON.stringify(counts)}`);
  }
  assert.ok(ids(file.tasks.in_progress).includes('T3'), `§9 tasks.in_progress 应含 T3，实际 ${JSON.stringify(file.tasks.in_progress)}`);
  assert.ok(ids(file.tasks.interrupted).includes('T5'), `§9 tasks.interrupted 应含 T5，实际 ${JSON.stringify(file.tasks.interrupted)}`);
  assert.ok(ids(file.tasks.blocked).includes('T4'), `§9 tasks.blocked 应含 T4，实际 ${JSON.stringify(file.tasks.blocked)}`);
  const next = ids(file.tasks.next);
  assert.ok(next.includes('T1'), `§9 tasks.next 应含就绪的 T1，实际 ${JSON.stringify(file.tasks.next)}`);
  for (const not of ['T2', 'T3', 'T4']) {
    assert.ok(!next.includes(not), `§9 tasks.next 不应含未就绪 / 进行中 / 阻塞的 ${not}，实际 ${JSON.stringify(file.tasks.next)}`);
  }

  // 其余各段
  assert.ok(Array.isArray(file.done_since_last), '§9 done_since_last 应为数组');
  assert.ok(Array.isArray(file.pending_ops), '§9 pending_ops 应为数组');
  assert.ok(isObj(file.tests), '§9 清单 tests 应为对象');
  for (const k of TESTS_KEYS) assert.ok(Array.isArray(file.tests[k]), `§9 tests.${k} 应为数组`);
  assert.ok(Array.isArray(file.blockers_open), '§9 blockers_open 应为数组');
  assert.ok(mentions(file.blockers_open, 'B-001'), `§9 blockers_open 应含未解决的阻塞 B-001，实际 ${JSON.stringify(file.blockers_open)}`);
  for (const k of ['env', 'db', 'services']) assert.ok(isObj(file[k]), `§9 清单 ${k} 应为对象`);
  assert.ok(isObj(file.resume), '§9 清单 resume 应为对象');
  for (const k of RESUME_KEYS) assert.ok(Object.hasOwn(file.resume, k), `§9 resume 应含字段 ${k}`);
  assert.ok(Array.isArray(file.resume.preconditions), '§9 resume.preconditions 应为数组');
  assert.ok(Array.isArray(file.resume.recommended_next), '§9 resume.recommended_next 应为数组');
  assert.ok(String(file.resume.instructions).includes('recover'), `§9 resume.instructions 应指向 recover，实际 ${JSON.stringify(file.resume.instructions)}`);
});

test('C02 checkpoint save 连续编号；list --last / show 能读回', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  const first = saveCp(p, ['--note', '第一次'], A(1)).checkpoint;
  const second = saveCp(p, ['--note', '第二次'], A(2)).checkpoint;
  assert.equal(first.id, 'CP-000001', '§2 / §9 第一个检查点 CP-000001');
  assert.equal(second.id, 'CP-000002', '§2 / §9 第二个检查点 CP-000002（编号连续递增）');
  for (const [cp, min] of [
    [first, 1],
    [second, 2],
  ]) {
    const file = manifestOnDisk(p, cp.id, `§9 ${cp.id}`);
    assertManifestHash(file, `§9 ${cp.id}`);
    assert.equal(file.saved_at, at(min), `§9 ${cp.id} 的 saved_at 取当时的 ENG_NOW`);
  }

  const shown = okData(p.run(['checkpoint', 'show', 'CP-000001'], { env: A(3) }), '§9 checkpoint show');
  assert.ok(mentions(shown, 'CP-000001') && mentions(shown, '第一次'), `§9 checkpoint show 应给出该检查点的清单，实际 ${JSON.stringify(shown)}`);

  const all = okData(p.run(['checkpoint', 'list'], { env: A(3) }), '§9 checkpoint list');
  assert.ok(mentions(all, 'CP-000001') && mentions(all, 'CP-000002'), `§9 checkpoint list 应列出全部检查点，实际 ${JSON.stringify(all)}`);
  const last1 = okData(p.run(['checkpoint', 'list', '--last', '1'], { env: A(3) }), '§9 checkpoint list --last 1');
  assert.ok(mentions(last1, 'CP-000002'), `§9 checkpoint list --last 1 应含最新的 CP-000002，实际 ${JSON.stringify(last1)}`);
  assert.ok(!mentions(last1, 'CP-000001'), `§9 checkpoint list --last 1 只列最近 1 个，不应含 CP-000001，实际 ${JSON.stringify(last1)}`);
});

test('C03 checkpoint save：git.changed_files 最多 500 条', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  const name = (i) => `bulk/f${String(i).padStart(3, '0')}.txt`;
  for (let i = 0; i < 520; i += 1) p.write(name(i), `v1 ${i}\n`);
  p.commitAll('bulk');
  for (let i = 0; i < 520; i += 1) p.write(name(i), `v2 ${i}\n`);

  const cp = saveCp(p, ['--note', '大量改动'], A(1)).checkpoint;
  const file = manifestOnDisk(p, cp.id, '§9 checkpoint save（520 个改动）');
  assertManifestHash(file, '§9 checkpoint save（520 个改动）');
  assert.equal(file.git.dirty, true, '§9 有未提交改动时 git.dirty=true');
  assert.ok(Array.isArray(file.git.changed_files), '§9 git.changed_files 应为数组');
  assert.equal(file.git.changed_files.length, 500, `§9 changed_files 最多 500 条：520 个改动只保留 500 条，实际 ${file.git.changed_files.length}`);
});

test('C04 checkpoint save：git.in_progress_op 识别 merge / cherry-pick / rebase / revert / bisect', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  // .eng/ 不进 Git，免得它的改动挡住变基
  fs.mkdirSync(p.abs('.git/info'), { recursive: true });
  fs.appendFileSync(p.abs('.git/info/exclude'), '\n.eng/\n');

  // 构造必然冲突的历史：c1 → other(c2) / main(c3)
  p.write('f.txt', 'base\n');
  p.commitAll('c1 base');
  p.git(['checkout', '-q', '-b', 'other']);
  p.write('f.txt', 'other\n');
  p.commitAll('c2 other');
  p.git(['checkout', '-q', 'main']);
  p.write('f.txt', 'main\n');
  const c3 = p.commitAll('c3 main');

  const cases = [
    { op: 'merge', start: ['merge', '--no-edit', 'other'], marker: 'MERGE_HEAD', abort: ['merge', '--abort'] },
    { op: 'cherry-pick', start: ['cherry-pick', 'other'], marker: 'CHERRY_PICK_HEAD', abort: ['cherry-pick', '--abort'] },
    { op: 'rebase', start: ['rebase', 'other'], marker: ['rebase-merge', 'rebase-apply'], abort: ['rebase', '--abort'] },
    {
      op: 'revert',
      prepare: () => {
        p.write('f.txt', 'main2\n');
        p.commitAll('c4 main2');
      },
      start: ['revert', '--no-edit', c3],
      marker: 'REVERT_HEAD',
      abort: ['revert', '--abort'],
    },
    { op: 'bisect', start: ['bisect', 'start'], marker: 'BISECT_LOG', abort: ['bisect', 'reset'] },
  ];

  let minute = 1;
  for (const c of cases) {
    c.prepare?.();
    p.git(c.start, { check: false });
    const markers = Array.isArray(c.marker) ? c.marker : [c.marker];
    assert.ok(
      markers.some((m) => fs.existsSync(p.abs(`.git/${m}`))),
      `测试准备失败：git ${c.start.join(' ')} 之后 .git 里应出现 ${markers.join(' 或 ')}`,
    );
    const cp = saveCp(p, ['--note', `进行中的 ${c.op}`], A(minute)).checkpoint;
    minute += 1;
    const file = manifestOnDisk(p, cp.id, `§9 checkpoint save（${c.op} 进行中）`);
    assertManifestHash(file, `§9 checkpoint save（${c.op} 进行中）`);
    assert.equal(
      file.git.in_progress_op,
      c.op,
      `§9 .git 里有 ${markers.join(' / ')} 时 git.in_progress_op 应为 ${c.op}，实际 ${JSON.stringify(file.git.in_progress_op)}`,
    );
    p.git(c.abort);
  }

  const done = saveCp(p, ['--note', '都中止之后'], A(minute)).checkpoint;
  assert.equal(done.git.in_progress_op, null, '§9 合并 / 变基等都结束后 git.in_progress_op 回到 null');
});

// ---------------------------------------------------------------------------
// C05–C08 --commit 与 --wip
// ---------------------------------------------------------------------------

test('C05 checkpoint save --commit：git add -A → 提交 → 打 cp/ 标签；commit 由标签解析；提交哈希不回写清单', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '首页', [], A(1));
  p.write('src/a.txt', 'a-v1\n');
  p.write('src/b.txt', 'b-v1\n');
  p.commitAll('baseline');
  p.write('src/a.txt', 'a-v2\n'); // 已修改
  p.write('src/new.txt', '新文件\n'); // 未跟踪
  p.rm('src/b.txt'); // 已删除
  const baseHead = head(p);

  const saved = saveCp(p, ['--note', '里程碑一', '--commit'], A(2), '§9 checkpoint save --commit');
  const cp = saved.checkpoint;
  const id = String(cp.id);
  assert.equal(saved.git_written, true, '§9 Git 写入成功时 git_written=true');
  assert.equal(cp.git.commit_requested, true, '§9 带 --commit 时 git.commit_requested=true');
  assert.equal(cp.git.tag, `cp/${id}`, '§9 git.tag 形如 cp/CP-000001');
  assert.equal(cp.git.write_error, null, '§9 Git 写入成功时 git.write_error=null');
  assert.equal(cp.git.base_head, baseHead, '§9 git.base_head 是保存前的 HEAD');

  const tagCommit = revParse(p.root, `refs/tags/cp/${id}^{commit}`);
  assert.match(String(tagCommit), HEX40, `§9 --commit 应打标签 cp/${id}`);
  assert.equal(saved.commit, tagCommit, '§9 --json 的 commit 是用标签 cp/<ID> 解析出的提交');
  assert.equal(saved.wip_commit, null, '§9 没带 --wip 时 wip_commit=null');
  assert.notEqual(tagCommit, baseHead, '§9 有改动时 --commit 产生新提交');
  assert.equal(head(p), tagCommit, '§9 提交落在当前分支上：HEAD 就是标签指向的提交');
  assert.equal(p.git(['symbolic-ref', '--short', 'HEAD']).stdout.trim(), 'main', '§9 --commit 不切换分支');
  assert.deepEqual(parentsOf(p, tagCommit), [baseHead], '§9 检查点提交的父提交是保存前的 HEAD');
  assert.equal(subjectOf(p, tagCommit), `checkpoint(${id}): 里程碑一`, '§9 提交信息形如 checkpoint(CP-000001): <note>');

  // git add -A：修改、新增、删除都进提交
  assert.equal(showAt(p, tagCommit, 'src/a.txt'), 'a-v2\n', '§9 git add -A：已修改的文件以新内容进提交');
  assert.equal(showAt(p, tagCommit, 'src/new.txt'), '新文件\n', '§9 git add -A：未跟踪的文件进提交');
  assert.equal(showAt(p, tagCommit, 'src/b.txt'), null, '§9 git add -A：已删除的文件在提交里也被删除');
  assert.equal(userPorcelain(p), '', '§9 git add -A 之后提交：用户文件不再有未提交改动');

  // 先写清单文件和事件，再做 Git 操作
  const committed = showAt(p, tagCommit, `.eng/checkpoints/${id}.json`);
  assert.ok(committed !== null, '§9 顺序是先写清单再做 Git 操作：检查点提交里应包含它自己的清单');
  const file = manifestOnDisk(p, id, '§9 checkpoint save --commit');
  assertManifestHash(file, '§9 checkpoint save --commit');
  assert.deepEqual(JSON.parse(committed), file, '§9 提交哈希不回写清单：提交之后磁盘上的清单与提交里的那份完全相同');
  assert.ok(!JSON.stringify(file).includes(tagCommit), '§9 提交哈希不回写清单（读的时候用标签解析）');
  assert.ok(
    (showAt(p, tagCommit, '.eng/events.jsonl') ?? '').includes(id),
    '§9 顺序是先写事件再做 Git 操作：检查点提交里的事件日志应已含这次检查点',
  );
});

test('C06 checkpoint save --commit：没有改动可提交时仍然打标签，指向当前 HEAD', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  // .eng/ 被忽略：保存检查点本身也不产生可提交的改动
  p.write('.gitignore', '.eng/\n');
  const h0 = p.commitAll('ignore .eng');
  assert.equal(userPorcelain(p), '', '测试准备：工作区应干净');
  const countBefore = p.git(['rev-list', '--count', 'HEAD']).stdout.trim();

  const saved = saveCp(p, ['--note', '没有改动', '--commit'], A(1), '§9 checkpoint save --commit（没有改动）');
  const id = String(saved.checkpoint.id);
  assert.equal(saved.git_written, true, '§9 没有改动时打标签成功，git_written=true');
  assert.equal(saved.checkpoint.git.write_error, null, '§9 没有改动可提交不算 Git 写入失败');
  assert.equal(saved.checkpoint.git.dirty, false, '§9 工作区干净时 git.dirty=false');
  assert.deepEqual(saved.checkpoint.git.changed_files, [], '§9 工作区干净时 git.changed_files=[]');
  assert.equal(revParse(p.root, `refs/tags/cp/${id}^{commit}`), h0, '§9 没有改动可提交时仍然打标签 cp/<ID>，指向当前 HEAD');
  assert.equal(head(p), h0, '§9 没有改动可提交时不产生新提交');
  assert.equal(p.git(['rev-list', '--count', 'HEAD']).stdout.trim(), countBefore, '§9 没有改动可提交时提交数不变');
  assert.equal(saved.commit, h0, '§9 --json 的 commit 是标签解析出的提交（当前 HEAD）');

  // 再来一次：又一个标签，同样指向 HEAD
  const again = saveCp(p, ['--note', '还是没有改动', '--commit'], A(2), '§9 第二次 checkpoint save --commit（没有改动）');
  assert.equal(revParse(p.root, `refs/tags/cp/${again.checkpoint.id}^{commit}`), h0, '§9 第二个检查点的标签同样指向当前 HEAD');
  assert.equal(revParse(p.root, `refs/tags/cp/${id}^{commit}`), h0, '§9 第一个标签不受影响');
});

/** --wip 前后要比较的一切：HEAD、分支、引用、索引、暂存内容、未暂存内容、工作区文件、stash。 */
function userState(p) {
  const g = (args) => p.git(args).stdout;
  const files = {};
  for (const f of listFilesRecursive(p.root)) {
    if (f.startsWith('.git/') || f.startsWith('.eng/')) continue;
    files[f] = sha256(fs.readFileSync(p.abs(f)));
  }
  return {
    head: revParse(p.root, 'HEAD'),
    branch: g(['symbolic-ref', 'HEAD']).trim(),
    refs: g(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags']),
    porcelain: userPorcelain(p),
    index: g(['ls-files', '--stage']),
    staged: g(['diff', '--cached', '--binary']),
    unstaged: g(['diff', '--binary', '--', '.', ':(exclude).eng']),
    stash: g(['stash', 'list']),
    files,
  };
}

test('C07 checkpoint save --wip：不动索引、不动工作区、不动分支；refs/eng/wip/<CP> 指向以 HEAD 为父的快照提交', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '首页', [], A(1));
  for (const f of ['a', 'b', 'c', 'd']) p.write(`src/${f}.txt`, `${f}-v1\n`);
  p.commitAll('baseline');

  // 让索引与工作区各不相同
  p.write('src/a.txt', 'a-staged\n');
  p.git(['add', 'src/a.txt']);
  p.write('src/a.txt', 'a-worktree\n'); // 部分暂存：索引里是 a-staged，工作区是 a-worktree
  p.write('src/b.txt', 'b-unstaged\n'); // 未暂存的修改
  p.write('src/new-staged.txt', '已暂存的新文件\n');
  p.git(['add', 'src/new-staged.txt']); // 已暂存的新文件
  p.write('src/untracked.txt', '未跟踪\n'); // 未跟踪
  p.rm('src/c.txt'); // 未暂存的删除
  p.git(['rm', '-q', '--cached', 'src/d.txt']); // 已暂存的删除，文件仍在工作区
  const before = userState(p);

  const saved = saveCp(p, ['--note', '临时保全', '--wip'], A(2), '§9 checkpoint save --wip');
  const cp = saved.checkpoint;
  const id = String(cp.id);

  assert.deepEqual(userState(p), before, '§9 --wip 不动索引、不动工作区、不动分支（HEAD、分支、引用、索引、暂存与未暂存内容、工作区文件、stash 都不变）');

  assert.equal(saved.git_written, true, '§9 Git 写入成功时 git_written=true');
  assert.equal(saved.commit, null, '§9 没带 --commit 时 commit=null');
  assert.equal(cp.git.wip_requested, true, '§9 带 --wip 时 git.wip_requested=true');
  assert.equal(cp.git.commit_requested, false, '§9 没带 --commit 时 git.commit_requested=false');
  assert.equal(cp.git.wip_ref, `refs/eng/wip/${id}`, '§9 git.wip_ref 形如 refs/eng/wip/CP-000001');
  assert.equal(cp.git.write_error, null, '§9 Git 写入成功时 git.write_error=null');

  const wip = revParse(p.root, `refs/eng/wip/${id}^{commit}`);
  assert.match(String(wip), HEX40, `§9 --wip 应 update-ref refs/eng/wip/${id}`);
  assert.equal(saved.wip_commit, wip, '§9 --json 的 wip_commit 是 refs/eng/wip/<ID> 指向的提交');
  assert.deepEqual(parentsOf(p, wip), [before.head], '§9 commit-tree 的父提交是 HEAD');

  // 临时索引里 git add -A：快照是工作区的样子
  assert.equal(showAt(p, wip, 'src/a.txt'), 'a-worktree\n', '§9 --wip 快照取工作区内容（部分暂存的文件取工作区版本）');
  assert.equal(showAt(p, wip, 'src/b.txt'), 'b-unstaged\n', '§9 --wip 快照包含未暂存的修改');
  assert.equal(showAt(p, wip, 'src/new-staged.txt'), '已暂存的新文件\n', '§9 --wip 快照包含已暂存的新文件');
  assert.equal(showAt(p, wip, 'src/untracked.txt'), '未跟踪\n', '§9 --wip 快照包含未跟踪的文件');
  assert.equal(showAt(p, wip, 'src/c.txt'), null, '§9 --wip 快照里没有工作区已删除的文件');
  assert.equal(showAt(p, wip, 'src/d.txt'), 'd-v1\n', '§9 --wip 快照包含仍在工作区里的文件（即使已从索引移除）');
  assert.ok(showAt(p, wip, `.eng/checkpoints/${id}.json`) !== null, '§9 先写清单再做 Git 操作：WIP 快照里应包含这次的清单');
  assert.equal(revParse(p.root, `refs/tags/cp/${id}`), null, '§9 只带 --wip 时不打 cp/ 标签');

  const file = manifestOnDisk(p, id, '§9 checkpoint save --wip');
  assertManifestHash(file, '§9 checkpoint save --wip');
  assert.ok(!JSON.stringify(file).includes(wip), '§9 WIP 提交哈希同样不回写清单（读的时候用 ref 解析）');
});

test('C08 checkpoint save --wip：还没有任何提交时，快照提交没有父提交，分支与索引不变', (t) => {
  const p = makeProject({ git: false, init: false });
  t.after(p.cleanup);

  p.git(['init', '-q', '-b', 'main']);
  configRepo(p.root);
  okData(p.run([...INIT_ARGS]), '§12 init');
  p.write('src/a.txt', '未跟踪\n');
  p.write('src/staged.txt', '已暂存\n');
  p.git(['add', 'src/staged.txt']);
  const before = userState(p);
  assert.equal(before.head, null, '测试准备：仓库里还没有提交');

  const saved = saveCp(p, ['--note', '空仓库保全', '--wip'], A(1), '§9 checkpoint save --wip（没有 HEAD）');
  const cp = saved.checkpoint;
  const id = String(cp.id);
  assert.equal(cp.git.available, true, '§9 Git 仓库里 git.available=true');
  assert.equal(cp.git.base_head, null, '§9 没有 HEAD 时 git.base_head=null');
  assert.equal(saved.git_written, true, '§9 没有 HEAD 也能写 WIP：git_written=true');

  const wip = revParse(p.root, `refs/eng/wip/${id}^{commit}`);
  assert.match(String(wip), HEX40, `§9 --wip 应 update-ref refs/eng/wip/${id}`);
  assert.equal(saved.wip_commit, wip, '§9 --json 的 wip_commit 是 refs/eng/wip/<ID> 指向的提交');
  assert.deepEqual(parentsOf(p, wip), [], '§9 没有 HEAD 时 commit-tree 无父提交');
  assert.equal(showAt(p, wip, 'src/a.txt'), '未跟踪\n', '§9 快照包含未跟踪的文件');
  assert.equal(showAt(p, wip, 'src/staged.txt'), '已暂存\n', '§9 快照包含已暂存的文件');
  assert.deepEqual(userState(p), before, '§9 --wip 不动索引、不动工作区、不动分支（分支仍未诞生）');
});

// ---------------------------------------------------------------------------
// C09–C11 没有 Git、Git 写入失败
// ---------------------------------------------------------------------------

test('C09 checkpoint save --no-git：git.available=false，其余照常，不碰任何 Git 引用', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/a.txt', '未提交\n');
  const refsBefore = allRefs(p);
  const headBefore = head(p);
  const indexBefore = p.git(['ls-files', '--stage']).stdout;

  const saved = saveCp(p, ['--note', '不碰 Git', '--no-git'], A(1), '§9 checkpoint save --no-git');
  const cp = saved.checkpoint;
  assert.equal(cp.git?.available, false, '§9 带 --no-git 时 git.available=false');
  assert.notEqual(saved.git_written, true, '§9 带 --no-git 时没有写 Git，git_written 不应为 true');
  assert.equal(saved.commit, null, '§9 带 --no-git 时 commit=null');
  assert.equal(saved.wip_commit, null, '§9 带 --no-git 时 wip_commit=null');
  assert.equal(allRefs(p), refsBefore, '§9 带 --no-git 时不创建任何标签或 ref');
  assert.equal(head(p), headBefore, '§9 带 --no-git 时 HEAD 不变');
  assert.equal(p.git(['ls-files', '--stage']).stdout, indexBefore, '§9 带 --no-git 时索引不变');

  const file = manifestOnDisk(p, cp.id, '§9 checkpoint save --no-git');
  assert.deepEqual(file, cp, '§9 --json 的 checkpoint 应就是写入的清单');
  assertManifestHash(file, '§9 checkpoint save --no-git');
  assert.equal(file.note, '不碰 Git', '§9 其余照常：note 照记');

  const v = okData(p.run(['checkpoint', 'verify', cp.id], { env: A(2) }), '§9 checkpoint verify（--no-git 的检查点）');
  assert.equal(v.ok, true, '§9 没要求提交或 WIP 的检查点，清单完好就校验通过');
});

test('C10 非 Git 目录里 checkpoint save：git.available=false，其余照常', (t) => {
  const p = makeProject({ git: false });
  t.after(p.cleanup);

  addTask(p, 'T1', '首页', [], A(1));
  p.write('src/a.txt', '没有 Git\n');
  const saved = saveCp(p, ['--note', '没有 Git 的目录', '--task', 'T1'], A(2), '§9 checkpoint save（非 Git 目录）');
  const cp = saved.checkpoint;
  assert.equal(cp.git?.available, false, '§9 没有 Git 仓库时 git.available=false');
  assert.notEqual(saved.git_written, true, '§9 没有 Git 仓库时 git_written 不应为 true');
  assert.equal(saved.commit, null, '§9 没有 Git 仓库时 commit=null');
  assert.equal(saved.wip_commit, null, '§9 没有 Git 仓库时 wip_commit=null');
  assert.ok(!p.exists('.git'), '§9 没有 Git 仓库时其余照常，不应替用户建仓库');

  const file = manifestOnDisk(p, cp.id, '§9 checkpoint save（非 Git 目录）');
  assertManifestHash(file, '§9 checkpoint save（非 Git 目录）');
  assert.equal(file.task, 'T1', '§9 其余照常：task 照记');
  assert.ok(mentions(file.tasks?.next, 'T1') || mentions(file.tasks?.counts, 'ready'), '§9 其余照常：tasks 段照常生成');

  const v = okData(p.run(['checkpoint', 'verify', cp.id], { env: A(3) }), '§9 checkpoint verify（非 Git 目录）');
  assert.equal(v.ok, true, '§9 非 Git 目录里清单完好就校验通过');
});

test('C11 Git 写入失败不算命令失败：.git 只读时 save --commit 退出码 0、git_written=false、write_error 写明原因；恢复后 checkpoint commit <CP> 补上', (t) => {
  const p = makeProject();
  let restore = null;
  t.after(() => {
    restore?.();
    p.cleanup();
  });

  addTask(p, 'T1', '首页', [], A(1));
  p.write('src/a.txt', 'a-v1\n');
  p.commitAll('baseline');
  p.write('src/a.txt', 'a-v2 未提交\n');
  p.write('src/new.txt', '新文件\n');
  const baseHead = head(p);
  const refsBefore = allRefs(p);

  restore = makeTreeReadOnly(p.abs('.git'));
  if (restore === null) {
    t.skip('当前进程不受目录权限约束（例如以 root 运行），无法用只读 .git 模拟 Git 写入失败');
    return;
  }
  let res;
  try {
    res = p.run(['checkpoint', 'save', '--note', '只读仓库里的检查点', '--commit'], { env: A(2) });
  } finally {
    restore();
  }

  const data = okData(res, '§9 Git 写入失败不算命令失败：checkpoint save --commit 仍应退出码 0');
  assert.equal(data.git_written, false, `§9 Git 写入失败时 --json 里 git_written:false${describeRun(res)}`);
  const cp = data.checkpoint;
  const id = String(cp?.id);
  assert.match(id, CP_ID, '§9 检查点 ID 形如 CP-000001');
  const why = cp.git?.write_error;
  assert.ok(
    why !== null && why !== undefined && (typeof why !== 'string' || why.trim().length > 0),
    `§9 Git 写入失败时 git.write_error 写明原因，实际 ${JSON.stringify(why)}`,
  );
  assert.equal(data.commit, null, '§9 标签没打成：--json 的 commit 解析不到，应为 null');

  // 清单保留，并写明原因
  const file = manifestOnDisk(p, id, '§9 Git 写入失败后清单保留');
  assertManifestHash(file, '§9 Git 写入失败后的清单');
  assert.ok(file.git?.write_error !== null && file.git?.write_error !== undefined, '§9 磁盘上的清单里 git.write_error 也要写明原因');
  assert.equal(file.git?.commit_requested, true, '§9 清单仍记着要求过提交');

  // Git 没有被改动
  assert.equal(head(p), baseHead, '§9 Git 写入失败：HEAD 不变');
  assert.equal(revParse(p.root, `refs/tags/cp/${id}`), null, '§9 Git 写入失败：没有标签');
  assert.equal(allRefs(p), refsBefore, '§9 Git 写入失败：引用都不变');

  // 有 write_error 时不要求标签存在
  const v1 = p.run(['checkpoint', 'verify', id], { env: A(3) });
  assert.ok(!problemCodes(v1).includes('checkpoint_tag_missing'), `§9 清单有 write_error 时 verify 不要求标签存在${describeRun(v1)}`);
  assert.equal(okData(v1, '§9 checkpoint verify（有 write_error 的清单）').ok, true, '§9 清单完好且有 write_error 时 verify 通过');

  // 恢复写权限后重试 Git 那几步
  okData(p.run(['checkpoint', 'commit', id], { env: A(4) }), '§9 checkpoint commit <CP> 重试 Git 那几步');
  const tagCommit = revParse(p.root, `refs/tags/cp/${id}^{commit}`);
  assert.match(String(tagCommit), HEX40, `§9 checkpoint commit 之后应有标签 cp/${id}`);
  assert.equal(head(p), tagCommit, '§9 重试的提交落在当前分支上');
  assert.deepEqual(parentsOf(p, tagCommit), [baseHead], '§9 重试的提交以原来的 HEAD 为父');
  assert.equal(subjectOf(p, tagCommit), `checkpoint(${id}): 只读仓库里的检查点`, '§9 重试的提交信息同样是 checkpoint(<ID>): <note>');
  assert.equal(showAt(p, tagCommit, 'src/a.txt'), 'a-v2 未提交\n', '§9 重试的提交包含当时未提交的修改');
  assert.equal(showAt(p, tagCommit, 'src/new.txt'), '新文件\n', '§9 重试的提交包含未跟踪的文件');
  assert.ok(showAt(p, tagCommit, `.eng/checkpoints/${id}.json`) !== null, '§9 重试的提交包含该检查点的清单');

  const v2 = okData(p.run(['checkpoint', 'verify', id], { env: A(5) }), '§9 checkpoint verify（补上提交之后）');
  assert.equal(v2.ok, true, '§9 补上提交之后 verify 通过');
});

// ---------------------------------------------------------------------------
// C12 checkpoint verify
// ---------------------------------------------------------------------------

/**
 * 断言 checkpoint verify 不通过：退出码 5，problems 里恰好出现 expected 这一个 §9 错误码
 * （另外三个都不出现），每条 problem 形如 {code, detail}。
 */
function assertVerifyFails(res, expected, id, what) {
  assert.equal(res.code, 5, `${what}：checkpoint verify 有任何一项不过时退出码 5（§1、§9）${describeRun(res)}`);
  const codes = problemCodes(res);
  assert.ok(codes.includes(expected), `${what}：problems 应包含 ${expected}（§9），实际 ${JSON.stringify(codes)}${describeRun(res)}`);
  for (const other of VERIFY_CODES.filter((c) => c !== expected)) {
    assert.ok(!codes.includes(other), `${what}：只破坏了一处，不应同时报 ${other}，实际 ${JSON.stringify(codes)}${describeRun(res)}`);
  }
  for (const pr of problemEntries(res)) {
    assert.ok(
      isObj(pr) && typeof pr.code === 'string' && Object.hasOwn(pr, 'detail'),
      `${what}：problems 的元素形如 {code, detail}（§9），实际 ${JSON.stringify(pr)}`,
    );
  }
  const data = res.json?.data;
  if (isObj(data) && Object.hasOwn(data, 'ok')) {
    assert.equal(data.ok, false, `${what}：--json 的 ok 应为 false（§9）`);
    if (Object.hasOwn(data, 'id')) assert.equal(data.id, id, `${what}：--json 的 id 是被校验的检查点（§9）`);
  }
}

test('C12 checkpoint verify：完好时 {id, ok:true, problems:[], drift}；四个错误码各触发一次，退出码 5', async (t) => {
  await t.test('完好的检查点：ok=true，drift 含 commits_since 与 dirty_files', (tt) => {
    const p = makeProject();
    tt.after(p.cleanup);
    p.write('src/a.txt', 'a-v1\n');
    const id = String(saveCp(p, ['--note', '基线', '--commit'], A(1)).checkpoint.id);
    p.write('src/a.txt', 'a-v2\n');
    const v = okData(p.run(['checkpoint', 'verify', id], { env: A(2) }), '§9 checkpoint verify（完好）');
    assert.equal(v.id, id, '§9 checkpoint verify --json → {id, ok, problems, drift}：id');
    assert.equal(v.ok, true, '§9 完好的检查点 ok=true');
    assert.deepEqual(v.problems, [], '§9 完好的检查点 problems=[]');
    assert.ok(isObj(v.drift), `§9 verify 给出漂移 drift 对象，实际 ${JSON.stringify(v.drift)}`);
    assert.ok(Object.hasOwn(v.drift, 'commits_since') && Object.hasOwn(v.drift, 'dirty_files'), `§9 drift 形如 {commits_since, dirty_files}，实际 ${JSON.stringify(v.drift)}`);
    assert.equal(v.drift.commits_since, 0, '§9 检查点之后没有新提交：commits_since=0');
    const latest = okData(p.run(['checkpoint', 'verify', '--latest'], { env: A(2) }), '§9 checkpoint verify --latest');
    assert.equal(latest.id, id, '§9 --latest 校验最新的检查点');
  });

  await t.test('checkpoint_file_missing：清单文件被删', (tt) => {
    const p = makeProject();
    tt.after(p.cleanup);
    const id = String(saveCp(p, ['--note', '将被删除清单'], A(1)).checkpoint.id);
    p.rm(`.eng/checkpoints/${id}.json`);
    assertVerifyFails(p.run(['checkpoint', 'verify', id], { env: A(2) }), 'checkpoint_file_missing', id, '§9 清单文件丢失');
  });

  await t.test('checkpoint_hash_mismatch：清单内容被改', (tt) => {
    const p = makeProject();
    tt.after(p.cleanup);
    const id = String(saveCp(p, ['--note', '原来的备注'], A(1)).checkpoint.id);
    const rel = `.eng/checkpoints/${id}.json`;
    const m = p.readJson(rel);
    m.note = '被改过的备注';
    p.write(rel, `${JSON.stringify(m, null, 2)}\n`);
    assertVerifyFails(p.run(['checkpoint', 'verify', id], { env: A(2) }), 'checkpoint_hash_mismatch', id, '§9 清单内容与 sha256 对不上');
  });

  await t.test('checkpoint_tag_missing：要求过提交而标签解析不到', (tt) => {
    const p = makeProject();
    tt.after(p.cleanup);
    p.write('src/a.txt', 'a\n');
    const id = String(saveCp(p, ['--note', '有标签', '--commit'], A(1)).checkpoint.id);
    p.git(['tag', '-d', `cp/${id}`]);
    assertVerifyFails(p.run(['checkpoint', 'verify', id], { env: A(2) }), 'checkpoint_tag_missing', id, '§9 标签 cp/<ID> 被删');
  });

  await t.test('checkpoint_wip_missing：要求过 WIP 而 ref 解析不到', (tt) => {
    const p = makeProject();
    tt.after(p.cleanup);
    p.write('src/a.txt', 'a\n');
    const id = String(saveCp(p, ['--note', '有 WIP', '--wip'], A(1)).checkpoint.id);
    p.git(['update-ref', '-d', `refs/eng/wip/${id}`]);
    assertVerifyFails(p.run(['checkpoint', 'verify', id], { env: A(2) }), 'checkpoint_wip_missing', id, '§9 refs/eng/wip/<ID> 被删');
  });
});

// ---------------------------------------------------------------------------
// C13 checkpoint restore
// ---------------------------------------------------------------------------

/** 只读操作前后必须完全一致的东西：Git 状态与 .eng/ 的状态文件。 */
function projectState(p) {
  return {
    head: head(p),
    branch: p.git(['symbolic-ref', '--short', 'HEAD']).stdout.trim(),
    refs: allRefs(p),
    porcelain: p.git(['status', '--porcelain=v1', '--untracked-files=all']).stdout,
    index: p.git(['ls-files', '--stage']).stdout,
    events: p.read('.eng/events.jsonl'),
    state: p.read('.eng/state.json'),
  };
}

test('C13 checkpoint restore：--to 非空目录被拒绝且不写入；<root> 里的已跟踪路径被拒绝；空目录可以；当前工作区不变', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/a.txt', 'a-v1\n');
  p.write('docs/guide.md', '# 指南\n');
  const id = String(saveCp(p, ['--note', '可恢复的检查点', '--commit'], A(1)).checkpoint.id);
  // 之后继续改：src/a.txt 改了，已跟踪的 docs/ 从工作区删掉（未提交的删除，所以 <root>/docs 不存在）
  p.write('src/a.txt', 'a-v2\n');
  p.rm('docs');
  const before = projectState(p);

  // 1) 非空目录
  const occupied = p.scratch('occupied');
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, 'keep.txt'), '已有内容\n');
  assertRefused(p.run(['checkpoint', 'restore', id, '--to', occupied], { env: A(2) }), '§9 restore 的 --to 是非空目录');
  assert.deepEqual(fs.readdirSync(occupied), ['keep.txt'], '§9 被拒绝的 restore 不往目标目录里写东西');
  assert.equal(fs.readFileSync(path.join(occupied, 'keep.txt'), 'utf8'), '已有内容\n', '§9 被拒绝的 restore 不改目标目录里已有的文件');

  // 2) <root> 里的已跟踪路径（docs/ 在 HEAD 与索引里被跟踪，工作区里已删除）
  assertRefused(p.run(['checkpoint', 'restore', id, '--to', p.abs('docs')], { env: A(3) }), '§9 restore 的 --to 在 <root> 里的已跟踪路径上');
  assert.ok(!p.exists('docs'), '§9 被拒绝的 restore 不在 <root> 里写任何东西');

  // 3) 对照：空目录可以
  const empty = p.scratch('empty-target');
  fs.mkdirSync(empty);
  okData(p.run(['checkpoint', 'restore', id, '--to', empty], { env: A(4) }), '§9 restore 的 --to 是空目录时应成功');
  assert.equal(readOrNull(path.join(empty, 'src/a.txt')), 'a-v1\n', '§9 restore 释放检查点当时的内容');
  assert.equal(readOrNull(path.join(empty, 'docs/guide.md')), '# 指南\n', '§9 restore 释放检查点里的全部文件');

  assert.deepEqual(projectState(p), before, '§9 restore 是只读操作，绝不改动当前工作区（Git 状态与 .eng/ 状态文件都不变）');
  assert.equal(p.read('src/a.txt'), 'a-v2\n', '§9 restore 不改动当前工作区的文件');
});

// ---------------------------------------------------------------------------
// B01–B05 backup
// ---------------------------------------------------------------------------

/** <dest>/<project_id>/ 下所有 BK-* 目录名（排序）。 */
function bkNames(dest) {
  const dir = path.join(dest, PROJECT_ID);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith('BK-')).sort() : [];
}

/** ISO 时间对应的备份目录名 BK-<YYYYMMDD-HHMMSS>（UTC）。 */
function bkNameFor(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `BK-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

/**
 * 跑 backup create（args 是它后面的参数），要求成功，并找出这次在 <expectDest>/<project_id>/ 下
 * 新生成的 BK-<YYYYMMDD-HHMMSS> 目录，返回其绝对路径。
 */
function createBackup(p, expectDest, args, env, what = '§12.2 backup create') {
  const before = new Set(bkNames(expectDest));
  okData(p.run(['backup', 'create', ...args], { env }), what);
  const added = bkNames(expectDest).filter((n) => !before.has(n));
  assert.equal(
    added.length,
    1,
    `${what}：应在 ${path.join(expectDest, PROJECT_ID)} 下新生成一个 BK-<YYYYMMDD-HHMMSS> 目录（§12.2），实际新增 ${JSON.stringify(added)}`,
  );
  assert.match(added[0], /^BK-\d{8}-\d{6}$/, `${what}：备份目录名形如 BK-<YYYYMMDD-HHMMSS>（§12.2）`);
  return path.join(expectDest, PROJECT_ID, added[0]);
}

function readManifest(bk) {
  const f = path.join(bk, 'MANIFEST.json');
  assert.ok(fs.existsSync(f), `§12.2 备份目录里应有 MANIFEST.json：${bk}`);
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

/** 原项目目录在文件层面的样子（不含 .git/，Git 状态另用 projectState 比较）：每个文件的 sha256。 */
function treeDigest(p) {
  const out = {};
  for (const f of listFilesRecursive(p.root)) {
    if (f.startsWith('.git/')) continue;
    out[f] = sha256(fs.readFileSync(p.abs(f)));
  }
  return out;
}

/** 条目列表里是否有 rel（完全相同，或以 /rel 结尾）。 */
const hasEntry = (list, rel) => list.some((e) => e === rel || e.endsWith(`/${rel}`));

test('B01 backup create：MANIFEST.json 字段齐全，files 里每个文件的 size / sha256 正确；backup verify 通过，缺文件时退出码 5', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  addTask(p, 'T1', '首页', [], A(1));
  p.write('src/app.js', 'v1\n');
  saveCp(p, ['--note', '备份前基线', '--commit'], A(2));
  p.write('src/app.js', 'v2 未提交\n');
  p.write('src/draft.js', '草稿\n');
  const wt = p.scratch('wt-feature');
  p.git(['worktree', 'add', '-q', '-b', 'feature', wt]);
  fs.writeFileSync(path.join(wt, 'feature-notes.txt'), '分支上的未提交笔记\n');

  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest, '--label', 'nightly'], A(10));
  assert.equal(path.basename(bk), bkNameFor(at(10)), '§12.2 / §1：备份目录名里的时间取当前时间（ENG_NOW 覆盖，UTC）');

  const mf = readManifest(bk);
  for (const k of ['schema', 'id', 'created_at', 'project_id', 'label', 'git_head', 'files', 'excluded_secrets', 'sha256']) {
    assert.ok(Object.hasOwn(mf, k), `§12.2 MANIFEST.json 应含字段 ${k}，实际 ${JSON.stringify(Object.keys(mf))}`);
  }
  assert.equal(mf.schema, 1, '§12.2 MANIFEST.schema=1');
  assert.equal(mf.created_at, at(10), '§12.2 MANIFEST.created_at 取当前时间（ENG_NOW，§1）');
  assert.equal(mf.project_id, PROJECT_ID, '§12.2 MANIFEST.project_id');
  assert.equal(mf.label, 'nightly', '§12.2 MANIFEST.label 来自 --label');
  assert.equal(mf.git_head, head(p), '§12.2 MANIFEST.git_head 是备份时的 HEAD');
  assert.match(String(mf.sha256), HEX64, '§12.2 MANIFEST 带自身的 sha256（64 位十六进制）');
  assert.ok(Array.isArray(mf.excluded_secrets), '§12.2 MANIFEST.excluded_secrets 应为数组');
  assert.ok(Array.isArray(mf.files) && mf.files.length > 0, '§12.2 MANIFEST.files 应为非空数组');

  // 逐个文件重算 size 与 sha256
  const listed = [];
  for (const f of mf.files) {
    assert.ok(isObj(f) && typeof f.path === 'string', `§12.2 MANIFEST.files 的元素形如 {path, size, sha256}，实际 ${JSON.stringify(f)}`);
    const rp = relOf(f.path);
    assert.ok(!path.isAbsolute(rp) && !rp.split('/').includes('..'), `§12.2 MANIFEST.files[].path 应是备份目录内的相对路径，实际 ${f.path}`);
    const abs = path.join(bk, rp);
    assert.ok(fs.existsSync(abs) && fs.statSync(abs).isFile(), `§12.2 MANIFEST.files 列出的 ${rp} 应存在于备份目录里`);
    const buf = fs.readFileSync(abs);
    assert.equal(f.size, buf.length, `§12.2 MANIFEST.files[].size 应是 ${rp} 的字节数`);
    assert.equal(f.sha256, sha256(buf), `§12.2 MANIFEST.files[].sha256 应是 ${rp} 内容的 sha256`);
    listed.push(rp);
  }

  // 备份的各个组成都要在清单里
  const onDisk = listFilesRecursive(bk);
  for (const name of ['repo.bundle', 'worktree.tar.gz', 'eng-state.tar.gz']) {
    assert.ok(onDisk.includes(name), `§12.2 备份目录里应有 ${name}，实际 ${JSON.stringify(onDisk)}`);
    assert.ok(listed.includes(name), `§12.2 MANIFEST.files 应列出 ${name}，实际 ${JSON.stringify(listed)}`);
  }
  const wtTars = onDisk.filter((x) => /^worktrees\/[^/]+\.tar\.gz$/.test(x));
  assert.equal(wtTars.length, 1, `§12.2 其余 worktree 各自一份 worktrees/<序号>.tar.gz（这里有 1 个链接 worktree），实际 ${JSON.stringify(onDisk)}`);
  assert.ok(listed.includes(wtTars[0]), `§12.2 MANIFEST.files 应列出 ${wtTars[0]}，实际 ${JSON.stringify(listed)}`);
  assert.ok(
    tarEntries(path.join(bk, wtTars[0])).some((e) => path.posix.basename(e) === 'feature-notes.txt'),
    '§12.2 链接 worktree 里未提交的文件应在它那份 worktrees/<序号>.tar.gz 里',
  );
  assert.ok(fs.existsSync(path.join(bk, 'db', 'SKIPPED.txt')), '§12.2 没配 backup.db_dump_cmd 时写 db/SKIPPED.txt 说明原因');

  // 完好的备份通过校验
  const v = okData(p.run(['backup', 'verify', bk], { env: A(11) }), '§12.2 backup verify（完好的备份）');
  assert.equal(v.ok, true, '§12.2 backup verify --json → {ok, problems}：完好时 ok=true');
  assert.deepEqual(v.problems, [], '§12.2 完好的备份 problems=[]');

  // 缺了清单里的一个文件
  const copy = p.scratch('bk-missing-file');
  fs.cpSync(bk, copy, { recursive: true });
  fs.rmSync(path.join(copy, 'eng-state.tar.gz'));
  const bad = p.run(['backup', 'verify', copy], { env: A(12) });
  assert.equal(bad.code, 5, `§12.2 清单里的文件缺失时 backup verify 退出码 5（逐个文件重算哈希）${describeRun(bad)}`);
});

test('B02 backup create：密钥文件（.env、.env.local、a.pem、b.key、id_rsa 等）不进备份并列在 excluded_secrets，.env.example 照常备份', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1\n');
  p.commitAll('baseline');
  p.write('src/app.js', 'v2 未提交\n');

  const MARK = 'TOP-SECRET-MARKER-DO-NOT-BACKUP';
  const secrets = [
    '.env',
    '.env.local',
    'a.pem',
    'b.key',
    'id_rsa',
    'id_rsa.pub',
    'config/c.p12',
    'keys/id_ed25519',
    'certs/server.pem',
    'nested/dir/.env.production',
  ];
  for (const s of secrets) p.write(s, `${MARK} ${s}\n`);
  p.write('.env.example', 'API_KEY=\n');
  p.write('config/settings.json', '{"lang":"en"}\n');
  const wt = p.scratch('wt-feature');
  p.git(['worktree', 'add', '-q', '-b', 'feature', wt]);
  fs.writeFileSync(path.join(wt, 'wt-secret.pem'), `${MARK} linked worktree\n`);
  fs.writeFileSync(path.join(wt, 'wt-notes.txt'), '链接 worktree 的笔记\n');

  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));
  const mf = readManifest(bk);

  // 排除掉的路径列在 excluded_secrets
  assert.ok(Array.isArray(mf.excluded_secrets), '§12.2 MANIFEST.excluded_secrets 应为数组');
  const excluded = mf.excluded_secrets.map(relOf);
  for (const s of secrets) {
    assert.ok(hasEntry(excluded, s), `§12.2 被排除的密钥路径应列在 excluded_secrets：缺 ${s}，实际 ${JSON.stringify(excluded)}`);
  }
  assert.ok(
    excluded.some((e) => e.endsWith('wt-secret.pem')),
    `§12.2 其余 worktree 里的密钥同样排除并列出：缺 wt-secret.pem，实际 ${JSON.stringify(excluded)}`,
  );
  for (const ok of ['.env.example', 'config/settings.json']) {
    assert.ok(!hasEntry(excluded, ok), `§12.2 ${ok} 不是密钥，不应列在 excluded_secrets，实际 ${JSON.stringify(excluded)}`);
  }

  // worktree.tar.gz：密钥不在，.env.example 与普通文件在
  const wtEntries = tarEntries(path.join(bk, 'worktree.tar.gz'));
  for (const s of secrets) {
    assert.ok(!hasEntry(wtEntries, s), `§12.2 密钥不进备份：worktree.tar.gz 里不应有 ${s}，实际条目 ${JSON.stringify(wtEntries)}`);
  }
  for (const r of ['.env.example', 'config/settings.json', 'src/app.js']) {
    assert.ok(hasEntry(wtEntries, r), `§12.2 worktree.tar.gz 应包含未提交的 ${r}，实际条目 ${JSON.stringify(wtEntries)}`);
  }

  // 链接 worktree 那份：笔记在，密钥不在
  const linkedTars = listFilesRecursive(bk).filter((x) => /^worktrees\/[^/]+\.tar\.gz$/.test(x));
  assert.equal(linkedTars.length, 1, `§12.2 其余 worktree 各自一份 worktrees/<序号>.tar.gz，实际 ${JSON.stringify(linkedTars)}`);
  const linkedEntries = tarEntries(path.join(bk, linkedTars[0]));
  assert.ok(hasEntry(linkedEntries, 'wt-notes.txt'), `§12.2 链接 worktree 的未提交文件应在 ${linkedTars[0]} 里，实际 ${JSON.stringify(linkedEntries)}`);
  assert.ok(!hasEntry(linkedEntries, 'wt-secret.pem'), `§12.2 密钥不进备份：${linkedTars[0]} 里不应有 wt-secret.pem`);

  // 解开所有 tar.gz：内容里也找不到密钥
  for (const tarRel of listFilesRecursive(bk).filter((x) => x.endsWith('.tar.gz'))) {
    const out = tarExtract(path.join(bk, tarRel), p.scratch(`extract-${tarRel.replace(/[^A-Za-z0-9]/g, '_')}`));
    for (const f of listFilesRecursive(out)) {
      assert.ok(
        !fs.readFileSync(path.join(out, f), 'latin1').includes(MARK),
        `§12.2 密钥不进备份：${tarRel} 解开后的 ${f} 含有密钥文件的内容`,
      );
    }
  }
});

test('B03 backup prune --keep 2：每个项目只留最近 2 份，留下的仍能通过 backup verify', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1\n');
  p.commitAll('baseline');
  const dest = p.scratch('backups');
  okData(p.run(['project', 'set', '--backup-dest', dest], { env: A(1) }), '§12 project set --backup-dest');

  const created = [];
  for (const [i, min] of [10, 20, 30, 40].entries()) {
    p.write('src/app.js', `v${i + 2} 未提交\n`);
    created.push(path.basename(createBackup(p, dest, [], A(min), `§12.2 第 ${i + 1} 次 backup create（目的地取 project.json 的 backup.dest）`)));
  }
  assert.deepEqual(bkNames(dest), [...created].sort(), '测试准备：应有 4 份备份');

  const keep = created.slice(-2).sort();
  okData(p.run(['backup', 'prune', '--keep', '2'], { env: A(50) }), '§12.2 backup prune --keep 2');
  assert.deepEqual(bkNames(dest), keep, `§12.2 prune --keep 2 每个项目只留最近 2 份（${keep.join('、')}），实际 ${JSON.stringify(bkNames(dest))}`);
  for (const name of keep) {
    const v = okData(p.run(['backup', 'verify', path.join(dest, PROJECT_ID, name)], { env: A(51) }), `§12.2 prune 之后 backup verify ${name}`);
    assert.equal(v.ok, true, `§12.2 prune 留下的 ${name} 应完好`);
  }

  okData(p.run(['backup', 'prune', '--keep', '2'], { env: A(52) }), '§12.2 再次 backup prune --keep 2');
  assert.deepEqual(bkNames(dest), keep, '§12.2 已经只剩 2 份时再 prune --keep 2 不删任何备份');
});

test('B04 backup restore：--to 是原项目或其上级（含 .. 写法与符号链接）时拒绝，原项目目录不被写入；对照：新目录可以', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1\n');
  p.commitAll('baseline');
  p.write('src/app.js', 'v2 未提交\n');
  const dest = p.scratch('backups');
  const bk = createBackup(p, dest, ['--dest', dest], A(10));

  const alias = p.scratch('alias-of-root');
  fs.symlinkSync(p.root, alias, 'dir');
  const targets = [
    ['<root> 本身', p.root],
    ['<root> 的上级', p.base],
    ['用 .. 写成的 <root>', `${p.root}${path.sep}src${path.sep}..`],
    ['指向 <root> 的符号链接', alias],
  ];
  const snap = () => ({ files: treeDigest(p), git: projectState(p) });
  const before = snap();
  for (const [label, target] of targets) {
    assertRefused(p.run(['backup', 'restore', bk, '--to', target], { env: A(11) }), `§12.2 backup restore 的 --to 是${label}`);
    assert.deepEqual(snap(), before, `§12.2 被拒绝的 restore（--to 是${label}）绝不写原项目目录`);
  }

  // 对照：新目录可以
  const to = p.scratch('restored');
  const r = okData(p.run(['backup', 'restore', bk, '--to', to], { env: A(12) }), '§12.2 backup restore 到新目录');
  assert.equal(r.verify_ok, true, '§12.2 restore 最后在新目录里跑 verify：verify_ok=true');
  assert.equal(readOrNull(path.join(to, 'src/app.js')), 'v2 未提交\n', '§12.2 restore 解开 worktree.tar.gz：未提交的修改回来了');
  assert.deepEqual(snap(), before, '§12.2 restore 绝不写原项目目录');
});

test('B05 备份目的地：--dest ＞ ENG_BACKUP_DIR ＞ project.json 的 backup.dest ＞ <root>/.backups', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  p.write('src/app.js', 'v1\n');
  p.commitAll('baseline');
  const dFlag = p.scratch('dest-flag');
  const dEnv = p.scratch('dest-env');
  const dProj = p.scratch('dest-proj');
  const dDefault = p.abs('.backups');

  createBackup(p, dDefault, [], A(10), '§12.2 backup create（什么都没配：<root>/.backups）');

  okData(p.run(['project', 'set', '--backup-dest', dProj], { env: A(11) }), '§12 project set --backup-dest');
  createBackup(p, dProj, [], A(20), '§12.2 backup create（project.json 的 backup.dest）');

  createBackup(p, dEnv, [], A(30, { ENG_BACKUP_DIR: dEnv }), '§12.2 backup create（ENG_BACKUP_DIR 优先于 project.json）');
  assert.equal(bkNames(dProj).length, 1, '§12.2 ENG_BACKUP_DIR 优先于 project.json：backup.dest 下不应多出备份');

  createBackup(p, dFlag, ['--dest', dFlag], A(40, { ENG_BACKUP_DIR: dEnv }), '§12.2 backup create（--dest 优先于 ENG_BACKUP_DIR）');
  assert.equal(bkNames(dEnv).length, 1, '§12.2 --dest 优先于 ENG_BACKUP_DIR：ENG_BACKUP_DIR 下不应多出备份');
  assert.equal(bkNames(dProj).length, 1, '§12.2 --dest 优先于 project.json：backup.dest 下不应多出备份');
  assert.equal(bkNames(dDefault).length, 1, '§12.2 配了目的地之后不再写 <root>/.backups');
});
