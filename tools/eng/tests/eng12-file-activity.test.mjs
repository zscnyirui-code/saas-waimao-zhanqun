// tools/eng/tests/eng12-file-activity.test.mjs
//
// ENG-12 会话注入的文件级动态：独立验收测试。测试作者不负责实现，实现者不得改本文件。
// 期望值只来自 ENG-12 的目标行为（下文用 A–C 指代），不迁就现有实现：
//   A  tools/eng/lib/handoff-files.mjs 导出 fileActivitySummary(root, { now } = {})：按行输出
//      「未提交改动：」「任务锁：」「最近提交：」（只输出非空的行，顺序固定），整段不超过 800 个字符；
//      不是 git 仓库、git 不可用或任何异常时返回 ''，不抛异常
//   B  tools/eng/handoff-context.mjs 在「[工程状态 · 自动生成]」段之后追加「[文件动态 · 自动生成]」段（为空时不输出）
//   C  tools/eng/agy-relay.mjs 的 summarizeWorkspaceProgress 返回 fileActivity；Gemini 侧 session-start 注入原样带它
//
// 规格有歧义处的取法：
//   - 「N 个文件」的 N 只数排除噪声之后的文件（“文件同样排除上面的噪声”）；
//   - 未提交改动、任务锁两行的项间分隔符规格没写：不断言分隔符，只断言每项原文、先后与项数（每项恰有一个「（」）；
//   - 一个提交的文件超过 3 个时列哪 3 个规格没写：只断言列出的 3 个都属于该提交且不是噪声；
//   - 夹具里作者时间与提交时间相同，不区分 author date / committer date；
//   - 短哈希长度不定死：要求是该提交完整哈希的 7–12 位前缀；
//   - 噪声按相对仓库根的完整路径判断：docs/TASKS.md、notes/HANDOVER.md、tools/eng/ 下的文件都不是噪声；
//   - 「原样显示、不能是 git 的转义形式」同样适用于含空格的路径和最近提交里的中文文件名；
//   - 「不是 git 仓库 / git 不可用时返回 ''」按字面理解：即使有任务锁文件也返回 ''；
//   - Gemini 侧也要带「[文件动态 · 自动生成]」标记（ENG-12 验收标准：Claude 与 Gemini 两侧注入都附这一段）。
//
// 约定：
// - 所有写操作都在系统临时目录里进行（helpers.mjs 的 makeProject），用完清理；不读写真实项目的 .eng/ 与 .git/。
// - 被测模块一律动态 import：实现还不存在或导出不对时，只让相关用例失败，不让整个文件崩溃。
// - 本文件在独立的测试进程里运行（node --test 每个文件一个子进程），下面对 process.env 的调整只影响本文件：
//   去掉外面带进来的 GIT_* / ENG_* 等变量，隔离全局与系统 Git 配置（core.quotepath 之类的个人配置不能替实现“帮忙”），
//   不让 Git 向临时目录之上找仓库；时区设成 Asia/Shanghai，使本地时间与 UTC 不同（按本地时间格式化的实现会失败）。
// - 文件修改时间用 fs.utimesSync 固定，提交时间用 GIT_AUTHOR_DATE / GIT_COMMITTER_DATE 固定（记成 +0800 时区，
//   直接截取 git 本地时间字符串的实现会失败），任务锁手写，过期判定用显式的 now。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { childEnv, configRepo, makeProject } from './helpers.mjs';

/** 真实项目里的 tools/eng 目录（只读：被测模块从这里加载、复制）。 */
const ENG_DIR = path.resolve(import.meta.dirname, '..');
const TMP_REAL = fs.realpathSync(os.tmpdir());

// ---------------------------------------------------------------------------
// 本进程的环境：让进程内调用 fileActivitySummary 的结果确定
// ---------------------------------------------------------------------------

const SAVED_ENV = { ...process.env };
for (const k of Object.keys(process.env)) {
  if (k.startsWith('GIT_') || k.startsWith('ENG_') || k.startsWith('ANTIGRAVITY_') || k === 'CLAUDE_CODE_SESSION_ID') {
    delete process.env[k];
  }
}
Object.assign(process.env, {
  TZ: 'Asia/Shanghai',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CEILING_DIRECTORIES: TMP_REAL,
});
after(() => {
  for (const k of Object.keys(process.env)) if (!Object.hasOwn(SAVED_ENV, k)) delete process.env[k];
  Object.assign(process.env, SAVED_ENV);
});

/** 在本进程里临时设置（值为 undefined 表示删除）若干环境变量，执行同步函数 fn 后原样恢复。 */
function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ---------------------------------------------------------------------------
// 加载被测模块
// ---------------------------------------------------------------------------

/** 动态加载 tools/eng 下的模块并确认导出了这些函数；加载失败时让当前用例失败（而不是整个文件崩溃）。 */
async function importEng(rel, names) {
  const file = path.join(ENG_DIR, rel);
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (e) {
    assert.fail(`无法加载 tools/eng/${rel}（实现可能还不存在）：${e?.message ?? e}`);
  }
  for (const n of names) {
    assert.equal(typeof mod[n], 'function', `tools/eng/${rel} 应导出函数 ${n}，实际 ${typeof mod[n]}`);
  }
  return mod;
}

/**
 * 加载 fileActivitySummary，并包一层：调用时抛异常就让用例失败（规格：任何情况都不抛异常），
 * 返回值不是字符串也让用例失败。
 */
async function loadFA() {
  const { fileActivitySummary } = await importEng('lib/handoff-files.mjs', ['fileActivitySummary']);
  return (root, ...rest) => {
    let out;
    try {
      out = fileActivitySummary(root, ...rest);
    } catch (e) {
      assert.fail(`A：fileActivitySummary 不应抛异常，实际抛出：${e?.stack ?? e}`);
    }
    assert.equal(typeof out, 'string', `A：fileActivitySummary 应返回字符串，实际 ${typeof out}：${String(out)}`);
    return out;
  };
}

// ---------------------------------------------------------------------------
// 夹具：临时 git 仓库、固定的修改时间与提交时间、手写的任务锁
// ---------------------------------------------------------------------------

/** 2026-11-28 某个 UTC 时刻的毫秒时间戳。 */
const utc = (h, m, s = 0) => Date.UTC(2026, 10, 28, h, m, s);
/** 夹具里默认的“现在”：2026-11-28T09:00:00Z。 */
const NOW = utc(9, 0);

/** 空的临时目录作为项目根（不是 git 仓库），用例结束时自动清理。 */
function tmpProject(t) {
  const p = makeProject({ git: false, init: false });
  t.after(() => p.cleanup());
  return p;
}

/** 新建的临时 git 仓库（还没有提交）。 */
function gitRepo(t) {
  const p = tmpProject(t);
  p.git(['init', '-q', '-b', 'main']);
  configRepo(p.root);
  return p;
}

/** 固定文件的修改时间（毫秒时间戳）。 */
function touch(p, rel, ms) {
  fs.utimesSync(p.abs(rel), new Date(ms), new Date(ms));
}

/** 写文件并固定修改时间。 */
function put(p, rel, text, ms) {
  p.write(rel, text);
  if (ms !== undefined) touch(p, rel, ms);
}

/**
 * 写入 files 里的文件并只提交它们；提交时间固定为 at（记成 +0800 时区）。
 * trailers 是提交信息最后一段的尾注行（例如 'Eng-Actor: gemini'），body 是中间的正文段。返回完整哈希。
 */
function commitFiles(p, { title, body, trailers = [], files, at }) {
  for (const [rel, text] of Object.entries(files)) p.write(rel, text);
  p.git(['add', '-A', '--', ...Object.keys(files)]);
  const args = ['commit', '-q', '-m', title];
  if (body) args.push('-m', body);
  if (trailers.length > 0) args.push('-m', trailers.join('\n'));
  const date = `${Math.floor(at / 1000)} +0800`;
  p.git(args, { env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  return p.git(['rev-parse', 'HEAD']).stdout.trim();
}

/** 手写一个任务锁文件 .eng/locks/task-<id>.lock（字段与真实锁文件相同）。 */
function writeLock(p, id, { agent, heartbeat_at, ttl_sec = 1800 }) {
  const lock = { task: id, agent, session: 'sess-eng12', boot: 'boot-eng12', acquired_at: heartbeat_at, heartbeat_at, ttl_sec };
  p.write(`.eng/locks/task-${id}.lock`, `${JSON.stringify(lock, null, 2)}\n`);
}

const L_CHANGES = '未提交改动：';
const L_LOCKS = '任务锁：';
const L_COMMITS = '最近提交：';
const LABELS = [L_CHANGES, L_LOCKS, L_COMMITS];

/** 输出的各行（去掉末尾至多一个换行；不许有空行）。 */
function linesOf(s) {
  const body = s.endsWith('\n') ? s.slice(0, -1) : s;
  if (body === '') return [];
  const lines = body.split('\n');
  assert.ok(
    lines.every((l) => l.trim() !== ''),
    `A：只输出非空的行，输出里不应有空行，实际：\n${s}`,
  );
  return lines;
}

/** 以 label 开头的那一行；没有就让用例失败。 */
function lineOf(s, label) {
  const hit = linesOf(s).filter((l) => l.startsWith(label));
  assert.equal(hit.length, 1, `A：应恰有一行以「${label}」开头，实际 ${hit.length} 行：\n${s}`);
  return hit[0];
}

const labelOf = (line) => LABELS.find((l) => line.startsWith(l)) ?? `（无法识别的行）${line.slice(0, 30)}`;

/** 一行里「（」的个数：未提交改动、任务锁两行每项恰有一个，用来数项数（不依赖分隔符）。 */
const parenCount = (line) => (line.match(/（/g) ?? []).length;

/** 断言 items 依次出现在 line 里（每项都是原文子串，位置递增）。 */
function assertInOrder(line, items, what) {
  let last = -1;
  for (const item of items) {
    const pos = line.indexOf(item);
    assert.ok(pos >= 0, `A：${what}应含「${item}」，实际：${line}`);
    assert.ok(pos > last, `A：${what}的先后不对，「${item}」应排在前一项之后，实际：${line}`);
    last = pos;
  }
  return last;
}

/**
 * 全量夹具：6 次提交在 main 上（最早的一次不该进「最近 5 次」）、1 次提交在别的分支上（更新，但不在 HEAD 上）；
 * 工作区有改 / 新 / 删各种未提交改动和一堆噪声；.eng/locks/ 里有有效、过期、损坏的锁和不该读的文件。
 *
 * 期望：
 *   未提交改动（按修改时间倒序，删除的排最后）：
 *     src/zeta.txt（改 09:40Z） notes/todo.md（新 09:35Z） lib/alpha.txt（新 09:30Z） src/mid.txt（改 09:20Z）
 *     docs/beta.txt（新 08:05Z） 然后 old/gone.txt（删）、old/removed.txt（删）
 *   任务锁（now = 09:00Z，按任务 ID 排序）：CORE-07 有效、ENG-12 有效、FRZ-04 已过期
 *   最近提交：c5 c4 c3 c2 c1（c0 与别的分支上的提交不列）
 */
function fullRepo(t) {
  const p = gitRepo(t);
  const h = {};
  h.c0 = commitFiles(p, {
    title: 'init',
    at: utc(0, 0),
    files: {
      'README.md': '# 临时仓库\n',
      'src/zeta.txt': 'zeta v1\n',
      'src/mid.txt': 'mid v1\n',
      'old/gone.txt': '将在工作区直接删除\n',
      'old/removed.txt': '将用 git rm 删除\n',
      'c0-only/first.txt': '只在最早的提交里\n',
      'HANDOVER.md': '# 交接\n',
      'TASKS.md': '# 任务\n',
      'PROGRESS.md': '# 进度\n',
      'BLOCKERS.md': '# 阻塞\n',
      'docs/TRACEABILITY.md': '# 追踪\n',
      '.eng/state.json': '{}\n',
    },
  });
  h.c1 = commitFiles(p, {
    title: 'feat: 正好三个文件',
    body: '正文段落：说明这次改动。',
    trailers: ['Eng-Actor: claude', 'Co-Authored-By: Test Claude <claude-test@example.invalid>'],
    at: utc(8, 1),
    files: { 'pkg/a1.ts': 'a1\n', 'pkg/a2.ts': 'a2\n', 'pkg/a3.ts': 'a3\n' },
  });
  h.c2 = commitFiles(p, {
    title: 'fix: 没有署名的提交',
    at: utc(8, 12),
    files: { 'src/only.txt': 'only\n', '.eng/state.json': '{"seq":2}\n', 'TASKS.md': '# 任务 v2\n' },
  });
  h.c3 = commitFiles(p, {
    title: 'style: 五个文件',
    trailers: ['Eng-Actor: gemini'],
    at: utc(8, 23),
    files: {
      'web/p1.css': 'p1{}\n',
      'web/p2.css': 'p2{}\n',
      'web/p3.css': 'p3{}\n',
      'web/p4.css': 'p4{}\n',
      'web/p5.css': 'p5{}\n',
      'HANDOVER.md': '# 交接 v2\n',
    },
  });
  h.c4 = commitFiles(p, {
    title: 'checkpoint(CP-000001): 只改工程状态',
    trailers: ['Eng-Actor: codex'],
    at: utc(8, 34),
    files: {
      '.eng/events.jsonl': '{"seq":1}\n',
      'TASKS.md': '# 任务 v3\n',
      'PROGRESS.md': '# 进度 v2\n',
      'BLOCKERS.md': '# 阻塞 v2\n',
      'docs/TRACEABILITY.md': '# 追踪 v2\n',
    },
  });
  h.c5 = commitFiles(p, {
    title: 'feat: 两个文件',
    trailers: ['Eng-Actor: gemini'],
    at: utc(8, 45, 30),
    files: { 'app/main.ts': 'main\n', 'app/util.ts': 'util\n' },
  });
  // 别的分支上更新的提交：不在 HEAD 上，不该列
  p.git(['checkout', '-q', '-b', 'side']);
  h.side = commitFiles(p, {
    title: 'side: 别的分支',
    trailers: ['Eng-Actor: side-actor'],
    at: utc(8, 55),
    files: { 'side/only-on-side.txt': 'side\n' },
  });
  p.git(['checkout', '-q', 'main']);

  // 未提交改动（修改时间最后统一固定）
  p.write('src/zeta.txt', 'zeta v2：工作区里改过\n'); //   M
  p.write('notes/todo.md', '新的待办\n'); //                ??（整个目录未跟踪）
  p.write('lib/alpha.txt', '已暂存的新文件\n'); //           A
  p.git(['add', '--', 'lib/alpha.txt']);
  p.write('src/mid.txt', 'mid v2：已暂存的修改\n'); //       M
  p.git(['add', '--', 'src/mid.txt']);
  p.write('docs/beta.txt', '较早的新文件\n'); //             ??
  fs.rmSync(p.abs('old/gone.txt')); //                       D
  p.git(['rm', '-q', '--', 'old/removed.txt']); //           D
  // 噪声：修改时间都比真实改动新，没排除的话会排在最前面
  p.write('HANDOVER.md', '# 交接 v3\n');
  p.write('TASKS.md', '# 任务 v4\n');
  p.write('PROGRESS.md', '# 进度 v3\n');
  p.write('BLOCKERS.md', '# 阻塞 v3\n');
  p.write('docs/TRACEABILITY.md', '# 追踪 v3\n');
  p.write('.eng/state.json', '{"seq":3}\n');
  p.write('.eng/checkpoints/CP-000009.json', '{}\n');

  // 任务锁（写入顺序故意不按任务 ID）
  writeLock(p, 'FRZ-04', { agent: 'gemini-lead', heartbeat_at: '2026-11-28T08:05:26.174Z' });
  writeLock(p, 'ENG-12', { agent: 'lead-claude', heartbeat_at: '2026-11-28T08:50:00.000Z' });
  writeLock(p, 'CORE-07', { agent: 'codex-x', heartbeat_at: '2026-11-28T08:59:00.000Z' });
  p.write('.eng/locks/task-BAD-01.lock', '{"task": "BAD-01", "agent": "broken-holder", "heartbeat_at": "2026-11-28T08:');
  // 全局写锁不是任务锁；故意带上 task/agent 字段，误读的话会冒出 GLOBAL-DECOY
  p.write(
    '.eng/locks/state.lock',
    JSON.stringify({ pid: 4242, session: 'sess-x', actor: 'global-writer', at: '2026-11-28T08:58:00.000Z', token: 'tok', task: 'GLOBAL-DECOY', agent: 'decoy-holder', heartbeat_at: '2026-11-28T08:58:00.000Z', ttl_sec: 1800 }),
  );
  // 不是 task-*.lock 的文件
  p.write(
    '.eng/locks/task-OLD-02.lock.bak',
    JSON.stringify({ task: 'OLD-02', agent: 'bak-holder', heartbeat_at: '2026-11-28T08:58:00.000Z', ttl_sec: 1800 }),
  );

  touch(p, 'src/zeta.txt', utc(9, 40, 10));
  touch(p, 'notes/todo.md', utc(9, 35));
  touch(p, 'lib/alpha.txt', utc(9, 30));
  touch(p, 'src/mid.txt', utc(9, 20, 45));
  touch(p, 'docs/beta.txt', utc(8, 5));
  const noise = ['HANDOVER.md', 'TASKS.md', 'PROGRESS.md', 'BLOCKERS.md', 'docs/TRACEABILITY.md', '.eng/state.json', '.eng/checkpoints/CP-000009.json'];
  noise.forEach((rel, i) => touch(p, rel, utc(10, i)));
  return { p, h };
}

const FULL_CHANGES = ['src/zeta.txt（改 09:40Z）', 'notes/todo.md（新 09:35Z）', 'lib/alpha.txt（新 09:30Z）', 'src/mid.txt（改 09:20Z）', 'docs/beta.txt（新 08:05Z）'];
const FULL_DELETED = ['old/gone.txt（删）', 'old/removed.txt（删）'];
const FULL_LOCKS = ['CORE-07 ←codex-x（心跳 08:59Z，有效）', 'ENG-12 ←lead-claude（心跳 08:50Z，有效）', 'FRZ-04 ←gemini-lead（心跳 08:05Z，已过期）'];
const NOISE_TEXTS = ['.eng/', 'HANDOVER.md', 'TASKS.md', 'PROGRESS.md', 'BLOCKERS.md', 'TRACEABILITY.md'];

// ---------------------------------------------------------------------------
// 「最近提交」一行的解析：项之间用「；」分隔，每项「短哈希 HH:MMZ 署名：N 个文件（f1、f2、f3 等）」或「…署名：只改了工程状态」
// ---------------------------------------------------------------------------

const COMMIT_ITEM = /^([0-9a-f]{7,12}) (\d{2}:\d{2}Z) ([^：\s]+)：(.+)$/;
const FILES_PART = /^(\d+) 个文件（(.+)）$/;

function parseCommits(line) {
  return line
    .slice(L_COMMITS.length)
    .split('；')
    .map((raw) => {
      const m = COMMIT_ITEM.exec(raw);
      assert.ok(m, `A：「最近提交」的每项应形如「短哈希 HH:MMZ 署名：…」（项之间用「；」分隔），这一项不符：「${raw}」\n整行：${line}`);
      const [, hash, time, actor, rest] = m;
      if (rest === '只改了工程状态') return { raw, hash, time, actor, stateOnly: true };
      const fm = FILES_PART.exec(rest);
      assert.ok(fm, `A：「最近提交」的项在署名之后应是「N 个文件（f1、f2、f3 等）」或「只改了工程状态」，这一项不符：「${raw}」`);
      let inner = fm[2];
      const more = inner.endsWith(' 等');
      if (more) inner = inner.slice(0, -' 等'.length);
      return { raw, hash, time, actor, stateOnly: false, count: Number(fm[1]), files: inner.split('、'), more };
    });
}

/** 断言一项与期望的提交相符：exp = {full, time, actor, stateOnly?, files?（该提交的全部非噪声文件）}。 */
function assertCommit(item, exp, what) {
  assert.ok(
    exp.full.startsWith(item.hash),
    `A：${what}的短哈希应是该提交（${exp.full}）完整哈希的前缀，实际「${item.hash}」，整项：${item.raw}`,
  );
  assert.equal(item.time, exp.time, `A：${what}的时间应是提交时间的 UTC 时分加 Z（${exp.time}），整项：${item.raw}`);
  assert.equal(item.actor, exp.actor, `A：${what}的署名应为「${exp.actor}」，整项：${item.raw}`);
  if (exp.stateOnly) {
    assert.ok(item.stateOnly, `A：${what}只改了噪声文件，应写「${item.hash} ${exp.time} ${exp.actor}：只改了工程状态」，实际：${item.raw}`);
    return;
  }
  assert.ok(!item.stateOnly, `A：${what}改了非噪声文件，不应写「只改了工程状态」，实际：${item.raw}`);
  assert.equal(item.count, exp.files.length, `A：${what}应写「${exp.files.length} 个文件」（N 只数排除噪声后的文件），实际：${item.raw}`);
  if (exp.files.length > 3) {
    assert.ok(item.more, `A：${what}有 ${exp.files.length} 个文件，最多列 3 个，括号里应以「 等」结尾，实际：${item.raw}`);
    assert.equal(item.files.length, 3, `A：${what}最多列 3 个文件，实际列了 ${item.files.length} 个：${item.raw}`);
    assert.equal(new Set(item.files).size, 3, `A：${what}列出的文件不应重复：${item.raw}`);
    for (const f of item.files) assert.ok(exp.files.includes(f), `A：${what}列出的「${f}」不是该提交的非噪声文件：${item.raw}`);
  } else {
    assert.ok(!item.more, `A：${what}只有 ${exp.files.length} 个文件，不应写「等」：${item.raw}`);
    assert.deepEqual([...item.files].sort(), [...exp.files].sort(), `A：${what}应列出全部 ${exp.files.length} 个非噪声文件，实际：${item.raw}`);
  }
}

/** 全量夹具里「最近提交」的期望（从新到旧）。 */
const fullCommitsExpected = (h) => [
  { full: h.c5, time: '08:45Z', actor: 'gemini', files: ['app/main.ts', 'app/util.ts'] },
  { full: h.c4, time: '08:34Z', actor: 'codex', stateOnly: true },
  { full: h.c3, time: '08:23Z', actor: 'gemini', files: ['web/p1.css', 'web/p2.css', 'web/p3.css', 'web/p4.css', 'web/p5.css'] },
  { full: h.c2, time: '08:12Z', actor: '未署名', files: ['src/only.txt'] },
  { full: h.c1, time: '08:01Z', actor: 'claude', files: ['pkg/a1.ts', 'pkg/a2.ts', 'pkg/a3.ts'] },
];

// ---------------------------------------------------------------------------
// A  fileActivitySummary(root, { now })
// ---------------------------------------------------------------------------

describe('A fileActivitySummary(root, { now })：未提交改动、任务锁、最近提交', () => {
  it('A1 三类信息齐全时按「未提交改动→任务锁→最近提交」顺序各占一行，没有空行', async (t) => {
    const fa = await loadFA();
    const { p } = fullRepo(t);
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), LABELS, `A：行首应依次是 ${LABELS.join(' ')}，实际：\n${s}`);
  });

  it('A2 未提交改动：改/新/删的标记与修改时间的 UTC 时分；按修改时间倒序，删除的排最后、不带时间', async (t) => {
    const fa = await loadFA();
    const { p } = fullRepo(t);
    const s = fa(p.root, { now: NOW });
    const line = lineOf(s, L_CHANGES);
    // 工作区修改（ M）与已暂存修改（M ）都是「改」；未跟踪（??）与已暂存的新增（A ）都是「新」；工作区删除（ D）与 git rm（D ）都是「删」
    const lastLive = assertInOrder(line, FULL_CHANGES, '「未提交改动」');
    for (const d of FULL_DELETED) {
      const pos = line.indexOf(d);
      assert.ok(pos >= 0, `A：已删除的文件应写成「${d}」（不带时间），实际：${line}`);
      assert.ok(pos > lastLive, `A：删除的应排在最后，「${d}」排到了未删除的项前面：${line}`);
    }
    assert.equal(parenCount(line), FULL_CHANGES.length + FULL_DELETED.length, `A：「未提交改动」应正好 7 项，实际：${line}`);
    assert.ok(!line.includes('等'), `A：不到 8 项时不应写「等 N 个」，实际：${line}`);
    assert.ok(!line.includes('README.md') && !line.includes('src/only.txt'), `A：没改过的已跟踪文件不应列出，实际：${line}`);
  });

  it('A3 未提交改动排除噪声：.eng/ 下的一切与 TASKS.md、PROGRESS.md、BLOCKERS.md、HANDOVER.md、docs/TRACEABILITY.md', async (t) => {
    const fa = await loadFA();
    const { p } = fullRepo(t);
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    for (const n of NOISE_TEXTS) assert.ok(!line.includes(n), `A：「未提交改动」不应列出噪声 ${n}，实际：${line}`);
    assert.ok(line.startsWith(`${L_CHANGES}src/zeta.txt（改 09:40Z）`), `A：排除噪声后第一项应是修改时间最新的 src/zeta.txt，实际：${line}`);
  });

  it('A4 噪声按相对仓库根的完整路径判断：子目录里同名的 TASKS.md、HANDOVER.md 与 tools/eng/ 下的文件照常列出', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', at: utc(7, 0), files: { 'README.md': '# r\n' } });
    put(p, 'tools/eng/lib/handoff-files.mjs', 'export {}\n', utc(9, 3));
    put(p, 'docs/TASKS.md', '# 子目录里的同名文件\n', utc(9, 2));
    put(p, 'notes/HANDOVER.md', '# 子目录里的同名文件\n', utc(9, 1));
    put(p, 'TASKS.md', '# 根目录的生成视图\n', utc(9, 10));
    put(p, 'HANDOVER.md', '# 根目录的生成视图\n', utc(9, 11));
    put(p, 'docs/TRACEABILITY.md', '# 生成视图\n', utc(9, 12));
    put(p, '.eng/state.json', '{}\n', utc(9, 13));
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    assertInOrder(line, ['tools/eng/lib/handoff-files.mjs（新 09:03Z）', 'docs/TASKS.md（新 09:02Z）', 'notes/HANDOVER.md（新 09:01Z）'], '「未提交改动」');
    assert.equal(parenCount(line), 3, `A：根目录的 TASKS.md、HANDOVER.md、docs/TRACEABILITY.md 与 .eng/ 是噪声，只应列 3 项，实际：${line}`);
  });

  it('A5 未跟踪目录逐个文件列出，不写成目录；被 .gitignore 忽略的文件不列', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', at: utc(7, 0), files: { '.gitignore': '*.log\nbuild/\n', 'README.md': '# r\n' } });
    put(p, 'newdir/a.txt', 'a\n', utc(9, 1));
    put(p, 'newdir/sub/b.txt', 'b\n', utc(9, 2));
    put(p, 'debug.log', '忽略\n', utc(9, 3));
    put(p, 'build/out.js', '忽略\n', utc(9, 4));
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    assertInOrder(line, ['newdir/sub/b.txt（新 09:02Z）', 'newdir/a.txt（新 09:01Z）'], '「未提交改动」');
    assert.ok(!/newdir\/?（/.test(line) && !/newdir\/sub\/?（/.test(line), `A：未跟踪目录应逐个文件列出，不应写成目录项，实际：${line}`);
    assert.ok(!line.includes('debug.log') && !line.includes('build/'), `A：被 .gitignore 忽略的文件不应列出，实际：${line}`);
    assert.equal(parenCount(line), 2, `A：应正好 2 项，实际：${line}`);
  });

  it('A6 中文路径原样显示，不是 git 的八进制转义或带引号的形式', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', at: utc(7, 0), files: { '资料/产品参数.txt': '参数 v1\n' } });
    put(p, '资料/产品参数.txt', '参数 v2：改过\n', utc(9, 10));
    put(p, '文档/交接说明.md', '新文件\n', utc(9, 20));
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    assertInOrder(line, ['文档/交接说明.md（新 09:20Z）', '资料/产品参数.txt（改 09:10Z）'], '「未提交改动」');
    assert.ok(!line.includes('\\') && !line.includes('"'), `A：中文路径不应是 git 的转义形式（反斜杠八进制、双引号），实际：${line}`);
  });

  it('A7 含空格的路径同样原样显示，不加引号（依据「原样显示、不能是 git 的转义形式」）', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', at: utc(7, 0), files: { 'README.md': '# r\n' } });
    put(p, 'docs/会议 记录.md', '有空格\n', utc(9, 25));
    put(p, 'plain space.txt', '有空格\n', utc(9, 24));
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    assertInOrder(line, ['docs/会议 记录.md（新 09:25Z）', 'plain space.txt（新 09:24Z）'], '「未提交改动」');
    assert.ok(!line.includes('"') && !line.includes('\\'), `A：含空格的路径不应被 git 加上引号或转义，实际：${line}`);
  });

  it('A8 最多列 8 个：10 个改动加 1 个删除时列修改时间最新的 8 个，末尾写「等 3 个」', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const base = { 'gone.txt': 'g\n' };
    for (const n of ['f01', 'f02', 'f03', 'f04', 'f05']) base[`${n}.txt`] = `${n} v1\n`;
    commitFiles(p, { title: 'init', at: utc(7, 0), files: base });
    // 修改时间与文件名的先后故意不一致
    const mt = { f01: 7, f02: 2, f03: 10, f04: 5, f05: 1, n06: 8, n07: 3, n08: 9, n09: 4, n10: 6 };
    for (const [n, m] of Object.entries(mt)) put(p, `${n}.txt`, `${n} 改过或新建\n`, utc(9, m));
    fs.rmSync(p.abs('gone.txt'));
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    assertInOrder(
      line,
      ['f03.txt（改 09:10Z）', 'n08.txt（新 09:09Z）', 'n06.txt（新 09:08Z）', 'f01.txt（改 09:07Z）', 'n10.txt（新 09:06Z）', 'f04.txt（改 09:05Z）', 'n09.txt（新 09:04Z）', 'n07.txt（新 09:03Z）'],
      '「未提交改动」',
    );
    for (const gone of ['f02.txt', 'f05.txt', 'gone.txt']) {
      assert.ok(!line.includes(gone), `A：只列修改时间最新的 8 个（删除的排最后），${gone} 不应列出，实际：${line}`);
    }
    assert.equal(parenCount(line), 8, `A：最多列 8 个，实际：${line}`);
    assert.ok(line.endsWith('等 3 个'), `A：多出的 3 个（2 个较早的改动与 1 个删除）应在末尾写「等 3 个」，实际：${line}`);
  });

  it('A9 恰好 8 个（含 2 个删除）时全部列出，不写「等」', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', at: utc(7, 0), files: { 'd1.txt': 'd1\n', 'd2.txt': 'd2\n', 'm1.txt': 'm1\n', 'm2.txt': 'm2\n' } });
    put(p, 'm1.txt', 'm1 v2\n', utc(9, 6));
    put(p, 'm2.txt', 'm2 v2\n', utc(9, 5));
    for (const [n, m] of [['n1', 4], ['n2', 3], ['n3', 2], ['n4', 1]]) put(p, `${n}.txt`, `${n}\n`, utc(9, m));
    fs.rmSync(p.abs('d1.txt'));
    p.git(['rm', '-q', '--', 'd2.txt']);
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    assertInOrder(line, ['m1.txt（改 09:06Z）', 'm2.txt（改 09:05Z）', 'n1.txt（新 09:04Z）', 'n2.txt（新 09:03Z）', 'n3.txt（新 09:02Z）', 'n4.txt（新 09:01Z）'], '「未提交改动」');
    for (const d of ['d1.txt（删）', 'd2.txt（删）']) assert.ok(line.includes(d), `A：恰好 8 项时删除的也要列出「${d}」，实际：${line}`);
    assert.equal(parenCount(line), 8, `A：应正好 8 项，实际：${line}`);
    assert.ok(!line.includes('等'), `A：恰好 8 项时不应写「等」，实际：${line}`);
  });

  it('A10 任务锁：按任务 ID 排序，每项「任务ID ←agent（心跳 HH:MMZ，有效/已过期）」；损坏的锁、state.lock、非 .lock 文件不列', async (t) => {
    const fa = await loadFA();
    const { p } = fullRepo(t);
    const line = lineOf(fa(p.root, { now: NOW }), L_LOCKS);
    assertInOrder(line, FULL_LOCKS, '「任务锁」');
    assert.equal(parenCount(line), 3, `A：「任务锁」应正好 3 项，实际：${line}`);
    for (const x of ['BAD-01', 'broken-holder', 'GLOBAL-DECOY', 'decoy-holder', 'global-writer', 'OLD-02', 'bak-holder']) {
      assert.ok(!line.includes(x), `A：「任务锁」只读 .eng/locks/task-*.lock 里能解析的锁，不应出现 ${x}，实际：${line}`);
    }
  });

  it('A11 过期判定用 heartbeat_at + ttl_sec：恰好等于时仍有效，超过 1 秒为已过期（ttl_sec 不是写死的 1800）', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const hb = '2026-11-28T08:00:00.000Z';
    writeLock(p, 'EDGE-01', { agent: 'edge-holder', heartbeat_at: hb, ttl_sec: 600 });
    const at = (ms) => linesOf(fa(p.root, { now: Date.parse(hb) + ms }));
    const valid = ['任务锁：EDGE-01 ←edge-holder（心跳 08:00Z，有效）'];
    const expired = ['任务锁：EDGE-01 ←edge-holder（心跳 08:00Z，已过期）'];
    assert.deepEqual(at(300_000), valid, 'A：心跳后 5 分钟（ttl 10 分钟）应为「有效」，且没有提交、没有非噪声改动时只有这一行');
    assert.deepEqual(at(600_000), valid, 'A：now 恰好等于 heartbeat_at + ttl_sec 时还没「超过」，应为「有效」');
    assert.deepEqual(at(601_000), expired, 'A：now 超过 heartbeat_at + ttl_sec 1 秒时应为「已过期」');
    assert.deepEqual(at(3_600_000), expired, 'A：ttl_sec 是 600，心跳后 1 小时应为「已过期」（不能按 1800 秒算）');
  });

  it('A12 不传 now 时按当前时间判断过期', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const fresh = new Date(Date.now() - 60_000).toISOString();
    const stale = new Date(Date.now() - 3 * 3600_000).toISOString();
    writeLock(p, 'LIVE-01', { agent: 'live-holder', heartbeat_at: fresh, ttl_sec: 1800 });
    writeLock(p, 'OLD-01', { agent: 'old-holder', heartbeat_at: stale, ttl_sec: 1800 });
    const hhmm = (iso) => `${iso.slice(11, 16)}Z`;
    for (const s of [fa(p.root), fa(p.root, {})]) {
      const line = lineOf(s, L_LOCKS);
      assertInOrder(line, [`LIVE-01 ←live-holder（心跳 ${hhmm(fresh)}，有效）`, `OLD-01 ←old-holder（心跳 ${hhmm(stale)}，已过期）`], '「任务锁」（不传 now）');
    }
  });

  it('A13 没有锁文件时不输出「任务锁」行（没有 locks 目录、目录里只有 state.lock 都一样）', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', trailers: ['Eng-Actor: codex'], at: utc(8, 0), files: { 'README.md': '# r\n' } });
    put(p, 'README.md', '# r v2\n', utc(9, 0));
    const s1 = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s1).map(labelOf), [L_CHANGES, L_COMMITS], `A：没有 .eng/locks/ 时不应有「任务锁」行，实际：\n${s1}`);
    p.write('.eng/locks/state.lock', JSON.stringify({ pid: 1, session: 's', actor: 'a', at: '2026-11-28T08:59:00.000Z', token: 't' }));
    const s2 = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s2).map(labelOf), [L_CHANGES, L_COMMITS], `A：locks 目录里只有 state.lock 时不应有「任务锁」行，实际：\n${s2}`);
    assert.ok(!s2.includes(L_LOCKS), `A：没有任务锁时不应输出空的「任务锁：」，实际：\n${s2}`);
  });

  it('A14 损坏的锁文件只跳过那一个（截断的 JSON、空文件），其余照常列出', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    writeLock(p, 'ZZZ-09', { agent: 'zzz-holder', heartbeat_at: '2026-11-28T07:00:00.000Z' });
    p.write('.eng/locks/task-BAD-01.lock', '{"task": "BAD-01", "agent": "trunc');
    p.write('.eng/locks/task-BAD-02.lock', '');
    writeLock(p, 'AAA-01', { agent: 'aaa-holder', heartbeat_at: '2026-11-28T08:55:00.000Z' });
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_LOCKS], `A：只有任务锁（.eng/ 是噪声、没有提交）时只应有「任务锁」一行，实际：\n${s}`);
    const line = lineOf(s, L_LOCKS);
    assertInOrder(line, ['AAA-01 ←aaa-holder（心跳 08:55Z，有效）', 'ZZZ-09 ←zzz-holder（心跳 07:00Z，已过期）'], '「任务锁」');
    assert.equal(parenCount(line), 2, `A：两个损坏的锁应跳过，只列 2 项，实际：${line}`);
    assert.ok(!line.includes('BAD-0'), `A：损坏的锁不应出现，实际：${line}`);
  });

  it('A15 最近提交：HEAD 上最近 5 次，「；」分隔；短哈希、提交时间的 UTC 时分、Eng-Actor 署名（无则「未署名」）、文件（最多列 3 个，多出写「等」）', async (t) => {
    const fa = await loadFA();
    const { p, h } = fullRepo(t);
    const line = lineOf(fa(p.root, { now: NOW }), L_COMMITS);
    const items = parseCommits(line);
    const exp = fullCommitsExpected(h);
    assert.equal(items.length, 5, `A：应正好列最近 5 次提交，实际 ${items.length} 项：${line}`);
    exp.forEach((e, i) => assertCommit(items[i], e, `第 ${i + 1} 项（从新到旧）`));
    assert.ok(!line.includes('first.txt') && !h.c0.startsWith(line.slice(L_COMMITS.length, L_COMMITS.length + 7)), `A：第 6 次（最早的）提交不应列出：${line}`);
  });

  it('A16 最近提交排除噪声：N 只数非噪声文件，括号里不列噪声；只改了噪声文件的提交写「只改了工程状态」', async (t) => {
    const fa = await loadFA();
    const { p, h } = fullRepo(t);
    const line = lineOf(fa(p.root, { now: NOW }), L_COMMITS);
    for (const n of NOISE_TEXTS) assert.ok(!line.includes(n), `A：「最近提交」不应列出噪声 ${n}，实际：${line}`);
    const items = parseCommits(line);
    const byHash = (full) => items.find((x) => full.startsWith(x.hash));
    const c2 = byHash(h.c2);
    assert.ok(c2, `A：应列出改了 src/only.txt 与噪声的那次提交，实际：${line}`);
    assert.equal(c2.raw.slice(c2.hash.length), ' 08:12Z 未署名：1 个文件（src/only.txt）', `A：c2 改了 1 个真实文件和 2 个噪声文件，应写「未署名：1 个文件（src/only.txt）」，实际：${c2.raw}`);
    const c4 = byHash(h.c4);
    assert.ok(c4, `A：只改了噪声的提交也要列出，实际：${line}`);
    assert.equal(c4.raw.slice(c4.hash.length), ' 08:34Z codex：只改了工程状态', `A：c4 只改了噪声文件，应写「codex：只改了工程状态」，实际：${c4.raw}`);
  });

  it('A17 最近提交只看 HEAD：别的分支上更新的提交不列', async (t) => {
    const fa = await loadFA();
    const { p, h } = fullRepo(t);
    const line = lineOf(fa(p.root, { now: NOW }), L_COMMITS);
    assert.ok(!line.includes('side-actor') && !line.includes('only-on-side'), `A：side 分支上的提交不在 HEAD 上，不应列出，实际：${line}`);
    assert.ok(!line.includes(h.side.slice(0, 7)), `A：side 分支上的提交哈希不应出现，实际：${line}`);
    assert.ok(h.c5.startsWith(parseCommits(line)[0].hash), `A：第一项应是 HEAD 上最新的提交 c5，实际：${line}`);
  });

  it('A18 最近提交里的中文文件名同样原样显示（依据「原样显示、不能是 git 的转义形式」）', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const c0 = commitFiles(p, { title: 'init', at: utc(7, 0), files: { '资料/产品参数.txt': '参数\n' } });
    const c1 = commitFiles(p, { title: '中文文件', trailers: ['Eng-Actor: gemini'], at: utc(8, 30), files: { '文档/提交里的中文.md': '内容\n' } });
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_COMMITS], `A：工作区干净、没有锁时只应有「最近提交」一行，实际：\n${s}`);
    const line = lineOf(s, L_COMMITS);
    assert.ok(!line.includes('\\') && !line.includes('"'), `A：提交里的中文文件名不应是 git 的转义形式，实际：${line}`);
    const items = parseCommits(line);
    assert.equal(items.length, 2, `A：2 次提交都应列出，实际：${line}`);
    assertCommit(items[0], { full: c1, time: '08:30Z', actor: 'gemini', files: ['文档/提交里的中文.md'] }, '第 1 项');
    assertCommit(items[1], { full: c0, time: '07:00Z', actor: '未署名', files: ['资料/产品参数.txt'] }, '第 2 项');
  });

  it('A19 不足 5 次提交时全部列出；工作区干净、没有锁时只有「最近提交」一行', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const c0 = commitFiles(p, { title: 'init', at: utc(6, 59, 59), files: { 'README.md': '# r\n' } });
    const c1 = commitFiles(p, { title: 'two', trailers: ['Eng-Actor: codex'], at: utc(7, 30), files: { 'a.txt': 'a\n', 'b.txt': 'b\n' } });
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_COMMITS], `A：工作区干净、没有锁时只应有「最近提交」一行，实际：\n${s}`);
    const items = parseCommits(lineOf(s, L_COMMITS));
    assert.equal(items.length, 2, `A：只有 2 次提交时应全部列出，实际：\n${s}`);
    assertCommit(items[0], { full: c1, time: '07:30Z', actor: 'codex', files: ['a.txt', 'b.txt'] }, '第 1 项');
    assertCommit(items[1], { full: c0, time: '06:59Z', actor: '未署名', files: ['README.md'] }, '第 2 项');
  });

  it('A20 还没有提交的仓库不输出「最近提交」行，其余两行照常', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    put(p, 'draft.md', '草稿\n', utc(9, 15));
    p.write('staged.md', '已暂存\n');
    p.git(['add', '--', 'staged.md']);
    touch(p, 'staged.md', utc(9, 16));
    writeLock(p, 'NEW-01', { agent: 'first-holder', heartbeat_at: '2026-11-28T08:58:00.000Z' });
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_CHANGES, L_LOCKS], `A：还没有提交时应只有「未提交改动」「任务锁」两行，实际：\n${s}`);
    assertInOrder(lineOf(s, L_CHANGES), ['staged.md（新 09:16Z）', 'draft.md（新 09:15Z）'], '「未提交改动」');
    assert.ok(lineOf(s, L_LOCKS).includes('NEW-01 ←first-holder（心跳 08:58Z，有效）'), `A：任务锁照常列出，实际：\n${s}`);
  });

  it('A21 不是 git 仓库时返回空字符串（即使有任务锁与普通文件）', async (t) => {
    const fa = await loadFA();
    const p = tmpProject(t);
    put(p, 'src/app.ts', 'app\n', utc(9, 0));
    writeLock(p, 'ENG-12', { agent: 'lead-claude', heartbeat_at: '2026-11-28T08:59:00.000Z' });
    assert.equal(fa(p.root, { now: NOW }), '', 'A：不是 git 仓库时应返回空字符串');
    assert.equal(fa(p.root), '', 'A：不是 git 仓库时（不传 now）也应返回空字符串');
  });

  it('A22 git 不可用时返回空字符串：PATH 里没有 git，或 git 一运行就报错退出（macOS 缺命令行工具时的 xcrun 报错）', async (t) => {
    const fa = await loadFA();
    const { p } = fullRepo(t);
    assert.ok(lineOf(fa(p.root, { now: NOW }), L_CHANGES).length > 0, '前提：git 可用时这个仓库有文件动态');
    const empty = p.scratch('empty-bin');
    fs.mkdirSync(empty);
    assert.equal(withEnv({ PATH: empty }, () => fa(p.root, { now: NOW })), '', 'A：PATH 里找不到 git 时应返回空字符串（也不能只输出任务锁）');
    const fake = p.scratch('fake-bin');
    fs.mkdirSync(fake);
    fs.writeFileSync(
      path.join(fake, 'git'),
      '#!/bin/sh\necho "xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools), missing xcrun at: /Library/Developer/CommandLineTools/usr/bin/xcrun" >&2\nexit 1\n',
    );
    fs.chmodSync(path.join(fake, 'git'), 0o755);
    assert.equal(withEnv({ PATH: fake }, () => fa(p.root, { now: NOW })), '', 'A：git 一运行就报错退出时应返回空字符串（也不能只输出任务锁）');
  });

  it('A23 根目录不存在、根目录是普通文件时返回空字符串，不抛异常', async (t) => {
    const fa = await loadFA();
    const p = tmpProject(t);
    assert.equal(fa(p.abs('不存在的目录'), { now: NOW }), '', 'A：根目录不存在时应返回空字符串');
    const file = p.write('plain-file.txt', '不是目录\n');
    assert.equal(fa(file, { now: NOW }), '', 'A：根目录是普通文件时应返回空字符串');
  });

  it('A24 干净、没有提交、没有锁的 git 仓库返回空字符串；只有噪声改动时同样返回空字符串', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    assert.equal(fa(p.root, { now: NOW }), '', 'A：刚 git init、什么都没有时应返回空字符串');
    put(p, 'HANDOVER.md', '# 交接\n', utc(9, 0));
    put(p, 'TASKS.md', '# 任务\n', utc(9, 1));
    put(p, 'PROGRESS.md', '# 进度\n', utc(9, 2));
    put(p, 'BLOCKERS.md', '# 阻塞\n', utc(9, 3));
    put(p, 'docs/TRACEABILITY.md', '# 追踪\n', utc(9, 4));
    put(p, '.eng/state.json', '{}\n', utc(9, 5));
    put(p, '.eng/locks/state.lock', '{"pid":1}\n', utc(9, 6));
    assert.equal(fa(p.root, { now: NOW }), '', 'A：只有噪声改动、没有提交、没有任务锁时应返回空字符串（不输出空的「未提交改动：」）');
  });

  it('A25 整段不超过 800 个字符（大量长路径、锁、提交时也不超），第一行仍是「未提交改动」', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const dir = 'a-really-long-directory-name/with-several-nested-levels/and-even-more-nesting-here';
    for (let i = 0; i < 6; i++) {
      const files = {};
      for (let j = 0; j < 4; j++) files[`${dir}/commit-${i}-file-${j}-with-a-long-descriptive-name.txt`] = `${i}-${j}\n`;
      commitFiles(p, { title: `commit ${i}`, trailers: [`Eng-Actor: an-agent-with-a-really-long-actor-name-${i}`], at: utc(7, i * 5), files });
    }
    for (let i = 0; i < 12; i++) put(p, `${dir}/untracked-${String(i).padStart(2, '0')}-with-a-long-descriptive-name.txt`, `${i}\n`, utc(9, i));
    for (let i = 0; i < 10; i++) {
      writeLock(p, `LONG-TASK-${String(i).padStart(2, '0')}`, { agent: `holder-with-a-rather-long-agent-name-${i}`, heartbeat_at: '2026-11-28T08:50:00.000Z' });
    }
    const s = fa(p.root, { now: NOW });
    assert.ok(s.length > 0, 'A：有大量文件动态时输出不应为空');
    assert.ok(s.length <= 800, `A：整段不应超过 800 个字符，实际 ${s.length} 个`);
    assert.ok(s.startsWith(L_CHANGES), `A：截短后第一行仍应是「未提交改动：」，实际开头：${s.slice(0, 60)}`);
  });
});
