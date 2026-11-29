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
// 独立审查后负责人裁定的规格修订（第二轮，本文件已按它更新，每条都有回归用例）：
//   1. 锁有效 ⇔ 严格按 tools/eng/lib/tasks.mjs 的 lockIsLive 表达式，只把“当前时间”换成参数 now：
//      age = (now − Date.parse(heartbeat_at)) / 1000，Number.isFinite(age) 且 age ≤ (ttl_sec ?? 1800) 且
//      sameBoot(boot, bootId())；否则写「已过期」。（缺 ttl_sec 或为 null 按 1800；存在但不是数字时比较为假；0 不替换成 1800）
//      → A11、A11b–A11e；本文件用 ENG_BOOT 固定当前开机标识，夹具里的锁都带它。
//   2. 三次 git 调用共用约 1.2 秒的总预算，用完就跳过剩下的调用，已得到的部分照常输出 → A28、A29、A29b、A29c、B7
//   3. porcelain 的 X 或 Y 为 R、C 时跳过随后的原路径（含 git add -N 之后的「 R」）→ A30
//   4. 文件名、锁的 agent 与 task、提交署名里的换行、回车及其他控制字符一律换成「?」，不能伪造新的一行 → A31、A31b、A31c、A32、A33
//   5. 未提交改动一行 ≤ 380 字（超了少列、写「等 N 个」；单个路径太长就以「…」开头保留末尾）；任务锁一行 ≤ 160 字（超了写
//      「等 N 个」）；最近提交整条去掉最旧的直到总长 ≤ 800；三行只要有内容就都出现、每项完整 → A25、A34–A37
//   6. 合并提交写「短哈希 HH:MMZ 署名：合并提交」→ A38
//   7. 折行的 Eng-Actor 尾注（续行）不能被当成文件名 → A39
//   8. 冲突状态（DD、AU、UD、UA、DU、AA、UU）标「冲突」，带修改时间（文件不存在时不带）→ A40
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
//   - 「锁文件损坏」除了 JSON 解析失败，也包括内容不是锁对象、缺 agent：至少不能连累其余内容，也不能输出 undefined、NaN 之类
//     （A26 不定死这类锁列不列；heartbeat_at 不是合法时间的锁若列出，按修订第 1 条必须是「已过期」）；
//   - 时间预算（A28、A29、A29b、B7）用一个包在真实 git 外面、会记下每次调用的假 git 来拖慢调用，不假定三次调用的先后：
//     只要求“哪一部分的 git 调用完成了，哪一部分就照常输出；没完成的不输出”，整体耗时 < 2.5 秒；A29b 让 status 与读历史
//     都卡住、阈值收紧到 2 秒，用来区分“共用 1.2 秒”与“每次各 1.2 秒（共 2.4 秒）”；钩子整体 < 3 秒；
//   - 改名、复制（A30）：实现可以开或关改名检测，两种结果都接受（关了就是「新」加「删」），但不能多出由原路径拼出的项，
//     改名、复制后的路径标「改」或「新」都接受；
//   - 控制字符按 Unicode 的 Cc 类理解：C0、DEL 之外，C1（如 U+0085 NEL）也要替换（单独放在 A31b）；每个控制字符换成一个「?」；
//   - 每行限长时“少列几项”“去掉最旧的”都按“只去掉放不下的”理解：再多列一项就会超限（A34、A36、A37 断言这一点）；
//   - 单个提交项本身就放不下（文件名极长）时规格没说怎么办，用例都避开了这种情况；提交里的长文件名截不截短规格也没说，
//     A37 原样或「…」开头保留末尾一段都接受；
//   - 折行尾注（A39）的署名取首行、展开或把换行换成「?」都接受，只要求以 claude 开头、续行不进文件列表；
//   - 会话钩子每轮都会调用它，所以要求只读、可重复（A27）：不改工作区与 .eng/ 的文件，不改暂存区、HEAD 与引用；
//   - Gemini 侧也要带「[文件动态 · 自动生成]」标记（ENG-12 验收标准：Claude 与 Gemini 两侧注入都附这一段）。
//
// 约定：
// - 所有写操作都在系统临时目录里进行（helpers.mjs 的 makeProject），用完清理；不读写真实项目的 .eng/ 与 .git/。
// - 被测模块一律动态 import：实现还不存在或导出不对时，只让相关用例失败，不让整个文件崩溃。
// - 本文件在独立的测试进程里运行（node --test 每个文件一个子进程），下面对 process.env 的调整只影响本文件：
//   去掉外面带进来的 GIT_* / ENG_* 等变量，隔离全局与系统 Git 配置（core.quotepath 之类的个人配置不能替实现“帮忙”），
//   不让 Git 向临时目录之上找仓库；时区设成 Asia/Shanghai，使本地时间与 UTC 不同（按本地时间格式化的实现会失败）；
//   ENG_BOOT 固定为 BOOT（util.mjs 的 bootId() 优先读它），夹具里的锁都带这个开机标识，钩子子进程也传同一个值。
// - 文件修改时间用 fs.utimesSync 固定，提交时间用 GIT_AUTHOR_DATE / GIT_COMMITTER_DATE 固定（记成 +0800 时区，
//   直接截取 git 本地时间字符串的实现会失败），任务锁手写，过期判定用显式的 now。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { childEnv, configRepo, gitIn, makeProject, okData } from './helpers.mjs';

/** 真实项目里的 tools/eng 目录（只读：被测模块从这里加载、复制）。 */
const ENG_DIR = path.resolve(import.meta.dirname, '..');
const TMP_REAL = fs.realpathSync(os.tmpdir());
/** 本文件里“当前机器的开机标识”（经 ENG_BOOT 固定）。 */
const BOOT = 'boot-eng12';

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
  ENG_BOOT: BOOT,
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

/**
 * 在一个新的 node 子进程里调用 fileActivitySummary，返回结果字符串。
 * 用于需要不同 ENG_BOOT（或不设 ENG_BOOT）的用例：实现即使在模块加载时缓存了开机标识，也不影响结果。
 * env 叠加在本进程的环境之上，值为 undefined 表示删除该变量。
 */
function faChild(root, { now, env = {} } = {}) {
  const href = pathToFileURL(path.join(ENG_DIR, 'lib', 'handoff-files.mjs')).href;
  const call = now === undefined ? `m.fileActivitySummary(${JSON.stringify(root)})` : `m.fileActivitySummary(${JSON.stringify(root)}, { now: ${now} })`;
  const code = `import(${JSON.stringify(href)}).then((m) => { process.stdout.write(JSON.stringify({ out: ${call} })) }, (e) => { process.stdout.write(JSON.stringify({ error: String(e?.message ?? e) })) })`;
  const childEnvVars = { ...process.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete childEnvVars[k];
    else childEnvVars[k] = String(v);
  }
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: childEnvVars, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
  let doc = null;
  try {
    doc = JSON.parse(r.stdout);
  } catch {
    doc = null;
  }
  assert.ok(doc, `A：子进程里调用 fileActivitySummary 失败（可能抛了异常）：退出码 ${r.status}，stderr：${String(r.stderr).slice(-1500)}`);
  assert.ok(!doc.error, `A：子进程里无法加载 tools/eng/lib/handoff-files.mjs（实现可能还不存在）：${doc.error}`);
  assert.equal(typeof doc.out, 'string', `A：fileActivitySummary 应返回字符串，实际 ${JSON.stringify(doc.out)}`);
  return doc.out;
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

/** git 的提交时间写法：秒级时间戳 + 时区，固定记成 +0800。 */
const gitDate = (ms) => `${Math.floor(ms / 1000)} +0800`;
const gitDates = (ms) => ({ GIT_AUTHOR_DATE: gitDate(ms), GIT_COMMITTER_DATE: gitDate(ms) });

/**
 * 写入 files 里的文件并只提交它们；提交时间固定为 at（记成 +0800 时区）。
 * trailers 是提交信息最后一段的尾注行（例如 'Eng-Actor: gemini'），body 是中间的正文段。
 * rawMessage 给出时按原样作为整条提交信息（--cleanup=verbatim，可带控制字符、折行尾注），忽略 title/body/trailers。返回完整哈希。
 */
function commitFiles(p, { title, body, trailers = [], rawMessage, files, at }) {
  for (const [rel, text] of Object.entries(files)) p.write(rel, text);
  p.git(['add', '-A', '--', ...Object.keys(files)]);
  let args;
  if (rawMessage !== undefined) {
    const msgFile = p.scratch(`commit-msg-${Math.floor(at / 1000)}-${Object.keys(files).length}.txt`);
    fs.writeFileSync(msgFile, rawMessage);
    args = ['commit', '-q', '--cleanup=verbatim', '-F', msgFile];
  } else {
    args = ['commit', '-q', '-m', title];
    if (body) args.push('-m', body);
    if (trailers.length > 0) args.push('-m', trailers.join('\n'));
  }
  p.git(args, { env: gitDates(at) });
  return p.git(['rev-parse', 'HEAD']).stdout.trim();
}

/** 手写一个任务锁文件 .eng/locks/task-<id>.lock（字段与真实锁文件相同）。 */
function writeLock(p, id, { agent, heartbeat_at, ttl_sec = 1800, boot = BOOT }) {
  const lock = { task: id, agent, session: 'sess-eng12', boot, acquired_at: heartbeat_at, heartbeat_at, ttl_sec };
  p.write(`.eng/locks/task-${id}.lock`, `${JSON.stringify(lock, null, 2)}\n`);
}

/** 按原样写一个锁文件 .eng/locks/task-<fileId>.lock（obj 里缺哪个字段就真的缺）。 */
function writeRawLock(p, fileId, obj) {
  p.write(`.eng/locks/task-${fileId}.lock`, `${JSON.stringify(obj, null, 2)}\n`);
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

// 署名按“第一个「：」之前”取：署名里可能有空格（折行尾注展开后）或替换控制字符得到的「?」，但不会有「：」
const COMMIT_ITEM = /^([0-9a-f]{7,12}) (\d{2}:\d{2}Z) ([^：]+?)：(.+)$/;
const FILES_PART = /^(\d+) 个文件（(.+)）$/;

function parseCommits(line) {
  return line
    .slice(L_COMMITS.length)
    .split('；')
    .map((raw) => {
      const m = COMMIT_ITEM.exec(raw);
      assert.ok(m, `A：「最近提交」的每项应形如「短哈希 HH:MMZ 署名：…」（项之间用「；」分隔），这一项不符：「${raw}」\n整行：${line}`);
      const [, hash, time, actor, rest] = m;
      if (rest === '只改了工程状态') return { raw, hash, time, actor, stateOnly: true, merge: false };
      if (rest === '合并提交') return { raw, hash, time, actor, stateOnly: false, merge: true };
      const fm = FILES_PART.exec(rest);
      assert.ok(fm, `A：「最近提交」的项在署名之后应是「N 个文件（f1、f2、f3 等）」「只改了工程状态」或「合并提交」，这一项不符：「${raw}」`);
      let inner = fm[2];
      const more = inner.endsWith(' 等');
      if (more) inner = inner.slice(0, -' 等'.length);
      return { raw, hash, time, actor, stateOnly: false, merge: false, count: Number(fm[1]), files: inner.split('、'), more };
    });
}

/** 断言一项与期望的提交相符：exp = {full, time, actor, stateOnly?, merge?, files?（该提交的全部非噪声文件）}。 */
function assertCommit(item, exp, what) {
  assert.ok(
    exp.full.startsWith(item.hash),
    `A：${what}的短哈希应是该提交（${exp.full}）完整哈希的前缀，实际「${item.hash}」，整项：${item.raw}`,
  );
  assert.equal(item.time, exp.time, `A：${what}的时间应是提交时间的 UTC 时分加 Z（${exp.time}），整项：${item.raw}`);
  assert.equal(item.actor, exp.actor, `A：${what}的署名应为「${exp.actor}」，整项：${item.raw}`);
  if (exp.merge) {
    assert.ok(item.merge, `A：${what}是合并提交（父提交多于一个），应写「${item.hash} ${exp.time} ${exp.actor}：合并提交」，实际：${item.raw}`);
    return;
  }
  assert.ok(!item.merge, `A：${what}不是合并提交，不应写「合并提交」，实际：${item.raw}`);
  if (exp.stateOnly) {
    assert.ok(item.stateOnly, `A：${what}只改了噪声文件，应写「${item.hash} ${exp.time} ${exp.actor}：只改了工程状态」，实际：${item.raw}`);
    return;
  }
  assert.ok(!item.stateOnly, `A：${what}改了非噪声文件，不应写「只改了工程状态」，实际：${item.raw}`);
  assert.equal(item.count, exp.files.length, `A：${what}应写「${exp.files.length} 个文件」（N 只数排除噪声后的文件），实际：${item.raw}`);
  // exp.truncOk：提交里的长文件名截不截短规格没说，原样或「…」开头保留末尾一段都接受
  const nameOk = (shown) =>
    exp.files.includes(shown) || (Boolean(exp.truncOk) && shown.startsWith('…') && shown.length > 1 && exp.files.some((f) => f.endsWith(shown.slice(1))));
  if (exp.files.length > 3) {
    assert.ok(item.more, `A：${what}有 ${exp.files.length} 个文件，最多列 3 个，括号里应以「 等」结尾，实际：${item.raw}`);
    assert.equal(item.files.length, 3, `A：${what}最多列 3 个文件，实际列了 ${item.files.length} 个：${item.raw}`);
    assert.equal(new Set(item.files).size, 3, `A：${what}列出的文件不应重复：${item.raw}`);
    for (const f of item.files) assert.ok(nameOk(f), `A：${what}列出的「${f}」不是该提交的非噪声文件：${item.raw}`);
  } else {
    assert.ok(!item.more, `A：${what}只有 ${exp.files.length} 个文件，不应写「等」：${item.raw}`);
    if (exp.truncOk) {
      assert.equal(item.files.length, exp.files.length, `A：${what}应列出全部 ${exp.files.length} 个非噪声文件，实际：${item.raw}`);
      for (const f of item.files) assert.ok(nameOk(f), `A：${what}列出的「${f}」不是该提交的非噪声文件：${item.raw}`);
    } else {
      assert.deepEqual([...item.files].sort(), [...exp.files].sort(), `A：${what}应列出全部 ${exp.files.length} 个非噪声文件，实际：${item.raw}`);
    }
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
// 时间预算用例的假 git、限长行的检查
// ---------------------------------------------------------------------------

/** 假 git 在 'history' 模式下不拖慢的子命令（读工作区状态、判断是不是仓库用）；其余子命令（log、show、rev-list……）都拖慢。 */
const FAST_SUBS = ['status', 'rev-parse', 'config', ''];
/** 假 git 在 'worktree' 模式下不拖慢的子命令：只放行判断仓库用的 rev-parse，status 与读提交历史都拖慢。 */
const WORKTREE_FAST_SUBS = ['rev-parse', 'config', ''];

/**
 * 包在真实 git 外面的假 git：每次调用在日志里记「start <子命令>」，真实 git 跑完后记「done <子命令>」。
 * mode 为 'history' 时，FAST_SUBS 之外的子命令先睡 5 秒；为 'worktree' 时，WORKTREE_FAST_SUBS 之外的先睡 5 秒；
 * 为 'slowstatus' 时，status 先睡 0.8 秒再照常完成，WORKTREE_FAST_SUBS 照常，其余（读提交历史）先睡 5 秒；
 * 为 'all' 时每次调用都先睡 5 秒。
 * sleep 不占用标准输入输出，实现按预算杀掉这次调用时不会被它拖住（实测 spawnSync 的 timeout 能准时返回）。
 * 返回 {dir（放进 PATH 用）, calls()（[{phase:'start'|'done', sub}]）}。
 */
function fakeGit(p, mode) {
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8', env: process.env }).stdout.trim();
  assert.ok(real.startsWith('/'), `测试准备：找不到真实的 git（${real}）`);
  const dir = p.scratch(`fake-git-${mode}`);
  fs.mkdirSync(dir);
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(log, '');
  const script = [
    '#!/bin/sh',
    `LOG='${log}'`,
    "sub=''",
    'skip=0',
    'for a in "$@"; do',
    '  if [ "$skip" = 1 ]; then skip=0; continue; fi',
    '  case "$a" in',
    '    -c|-C) skip=1 ;;',
    '    -*) ;;',
    '    *) sub="$a"; break ;;',
    '  esac',
    'done',
    'echo "start $sub" >> "$LOG"',
    `case "${mode}:$sub" in`,
    '  history:status|history:rev-parse|history:config|history:) ;;',
    '  worktree:rev-parse|worktree:config|worktree:) ;;',
    '  slowstatus:rev-parse|slowstatus:config|slowstatus:) ;;',
    '  slowstatus:status) /bin/sleep 0.8 </dev/null >/dev/null 2>&1 ;;',
    '  *) /bin/sleep 5 </dev/null >/dev/null 2>&1 ;;',
    'esac',
    `'${real}' "$@"`,
    'code=$?',
    'echo "done $sub" >> "$LOG"',
    'exit $code',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'git'), script);
  fs.chmodSync(path.join(dir, 'git'), 0o755);
  const calls = () =>
    fs
      .readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [phase, ...rest] = l.split(' ');
        return { phase, sub: rest.join(' ') };
      });
  return { dir, calls };
}

/**
 * 限长行的检查（修订第 5 条）：line 以 label 开头，紧跟着依次列出 expected 的前 k 项（每项原文完整），没有别的项；
 * 末尾写「等 (total − k) 个」；整行不超过 limit；并且只去掉了放不下的——按实际的分隔符再多列一项（N 相应减一）就会超过 limit。
 * cap 是这一行本来最多列几项（未提交改动是 8）。返回 k。
 */
function assertTrimmedLine(line, { label, expected, total, limit, cap = Number.POSITIVE_INFINITY, what }) {
  assert.ok(line.startsWith(label), `A：${what}应以「${label}」开头，实际：${line}`);
  assert.ok(line.length <= limit, `A：${what}一行不应超过 ${limit} 字，实际 ${line.length} 字：${line}`);
  const spans = [];
  let from = label.length;
  for (const item of expected) {
    const at = line.indexOf(item, from);
    if (at < 0) break;
    spans.push([at, at + item.length]);
    from = at + item.length;
  }
  const k = spans.length;
  assert.ok(k >= 2, `A：${what}按顺序应至少完整列出前 2 项（${limit} 字放得下），实际：${line}`);
  assert.equal(spans[0][0], label.length, `A：${what}第一项应紧跟在「${label}」之后，实际：${line}`);
  assert.equal(parenCount(line), k, `A：${what}列出的每项都应完整、依次是排在最前的 ${k} 项，不应有被截断或多出的项，实际：${line}`);
  const rest = total - k;
  assert.ok(rest > 0, `A：${what}本用例的内容放不下，应少列几项，实际全部列出了：${line}`);
  assert.ok(line.endsWith(`等 ${rest} 个`), `A：${what}列了 ${k} 项，末尾应写「等 ${rest} 个」，实际：${line}`);
  if (k < Math.min(cap, expected.length)) {
    const sep = line.slice(spans[0][1], spans[1][0]);
    const tail = line.slice(spans[k - 1][1]);
    const newTail = rest - 1 > 0 ? tail.replace(/等 \d+ 个$/, `等 ${rest - 1} 个`) : '';
    const candidate = `${line.slice(0, spans[k - 1][1])}${sep}${expected[k]}${newTail}`;
    assert.ok(
      candidate.length > limit,
      `A：${what}只应去掉放不下的项：再多列一项「${expected[k]}」也只有 ${candidate.length} 字，不超过 ${limit}，实际：${line}`,
    );
  }
  return k;
}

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

  it('A11b 开机标识不同（重启前留下的锁）或锁里没有 boot：心跳再新也写「已过期」', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const hb = new Date(NOW - 60_000).toISOString();
    writeLock(p, 'BOOT-A', { agent: 'same-boot', heartbeat_at: hb });
    writeLock(p, 'BOOT-B', { agent: 'old-boot', heartbeat_at: hb, boot: 'boot-before-reboot' });
    writeRawLock(p, 'BOOT-C', { task: 'BOOT-C', agent: 'no-boot', session: 's', acquired_at: hb, heartbeat_at: hb, ttl_sec: 1800 });
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_LOCKS], `A：只有任务锁时只应有「任务锁」一行，实际：\n${s}`);
    const line = lineOf(s, L_LOCKS);
    assertInOrder(
      line,
      ['BOOT-A ←same-boot（心跳 08:59Z，有效）', 'BOOT-B ←old-boot（心跳 08:59Z，已过期）', 'BOOT-C ←no-boot（心跳 08:59Z，已过期）'],
      '「任务锁」（与 lockIsLive 一致：boot 必须与当前开机标识相同）',
    );
    assert.equal(parenCount(line), 3, `A：应正好 3 项，实际：${line}`);
  });

  it('A11c 开机标识按 sameBoot 比较：两边都是整数分钟时相差 2 以内算同一次开机，相差 3 算重启过', (t) => {
    const p = gitRepo(t);
    const hb = new Date(NOW - 60_000).toISOString();
    writeLock(p, 'NUM-A', { agent: 'diff-0', heartbeat_at: hb, boot: '29924487' });
    writeLock(p, 'NUM-B', { agent: 'diff-2', heartbeat_at: hb, boot: '29924489' });
    writeLock(p, 'NUM-C', { agent: 'diff-minus-2', heartbeat_at: hb, boot: '29924485' });
    writeLock(p, 'NUM-D', { agent: 'diff-3', heartbeat_at: hb, boot: '29924484' });
    // 当前开机标识改成整数分钟：在子进程里调用，实现缓存开机标识也不影响
    const s = faChild(p.root, { now: NOW, env: { ENG_BOOT: '29924487' } });
    assertInOrder(
      lineOf(s, L_LOCKS),
      [
        'NUM-A ←diff-0（心跳 08:59Z，有效）',
        'NUM-B ←diff-2（心跳 08:59Z，有效）',
        'NUM-C ←diff-minus-2（心跳 08:59Z，有效）',
        'NUM-D ←diff-3（心跳 08:59Z，已过期）',
      ],
      '「任务锁」（sameBoot 的容差）',
    );
  });

  it('A11d ttl_sec 按 lockIsLive 的 (ttl_sec ?? 1800)：缺失或为 null 按 1800 秒；存在但不是数字时比较为假，判「已过期」；为 0 时不换成 1800', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const hb20 = new Date(NOW - 20 * 60_000).toISOString(); // 08:40，20 分钟前
    const hb40 = new Date(NOW - 40 * 60_000).toISOString(); // 08:20，40 分钟前
    // agent 名取得短：5 项要放进任务锁一行的 160 字上限（修订第 5 条）
    const base = (task, agent, heartbeat_at) => ({ task, agent, session: 's', boot: BOOT, acquired_at: heartbeat_at, heartbeat_at });
    writeRawLock(p, 'TTL-A', base('TTL-A', 'm20', hb20));
    writeRawLock(p, 'TTL-B', base('TTL-B', 'm40', hb40));
    writeRawLock(p, 'TTL-C', { ...base('TTL-C', 'n20', hb20), ttl_sec: null });
    writeRawLock(p, 'TTL-D', { ...base('TTL-D', 's20', hb20), ttl_sec: 'abc' });
    writeRawLock(p, 'TTL-E', { ...base('TTL-E', 'z20', hb20), ttl_sec: 0 });
    const line = lineOf(fa(p.root, { now: NOW }), L_LOCKS);
    assertInOrder(
      line,
      [
        'TTL-A ←m20（心跳 08:40Z，有效）',
        'TTL-B ←m40（心跳 08:20Z，已过期）',
        'TTL-C ←n20（心跳 08:40Z，有效）',
        'TTL-D ←s20（心跳 08:40Z，已过期）',
        'TTL-E ←z20（心跳 08:40Z，已过期）',
      ],
      '「任务锁」（缺 ttl_sec 或为 null 按 1800；"abc" 比较为假；0 就是 0）',
    );
    assert.equal(parenCount(line), 5, `A：应正好 5 项，实际：${line}`);
  });

  it('A11e 真实 eng 命令认领后写出的锁（不设 ENG_BOOT、ENG_NOW：按本机开机标识与当前时间）显示为「有效」', async (t) => {
    await loadFA();
    const p = makeProject({ git: true, init: true });
    t.after(() => p.cleanup());
    const real = { ENG_NOW: undefined, ENG_BOOT: undefined };
    okData(p.run(['task', 'add', '--id', 'T-LIVE', '--title', '任务 T-LIVE'], { env: real }), '准备：task add');
    okData(p.run(['task', 'claim', 'T-LIVE', '--agent', 'claude-live'], { env: real }), '准备：task claim');
    const lock = p.readJson('.eng/locks/task-T-LIVE.lock');
    const s = faChild(p.root, { env: real });
    const item = `T-LIVE ←claude-live（心跳 ${lock.heartbeat_at.slice(11, 16)}Z，有效）`;
    assert.ok(lineOf(s, L_LOCKS).includes(item), `A：刚认领的锁应显示为「${item}」（开机标识按 util.mjs 的 bootId() 与 sameBoot 比较），实际：\n${s}\n锁文件：${JSON.stringify(lock)}`);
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
    assert.ok(!line.includes('first.txt') && !items.some((x) => h.c0.startsWith(x.hash)), `A：第 6 次（最早的）提交不应列出：${line}`);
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

  it('A25 三行都有大量内容时：三行都出现、每行在各自上限内（未提交改动 380、任务锁 160）、整段不超过 800，每项完整', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    // 提交里的文件名约 40 字：即使前两行都顶到上限，也至少放得下一个完整的提交项（放不下时怎么办规格没说，这里避开）
    for (let i = 0; i < 6; i++) {
      const files = {};
      for (let j = 0; j < 4; j++) files[`c${i}/file-${j}-${'n'.repeat(28)}.txt`] = `${i}-${j}\n`;
      commitFiles(p, { title: `commit ${i}`, trailers: [`Eng-Actor: an-agent-with-a-really-long-actor-name-${i}`], at: utc(7, i * 5), files });
    }
    const dir = 'a-really-long-directory-name/with-several-nested-levels/and-even-more-nesting-here';
    for (let i = 0; i < 12; i++) put(p, `${dir}/untracked-${String(i).padStart(2, '0')}-with-a-long-descriptive-name.txt`, `${i}\n`, utc(9, i));
    for (let i = 0; i < 10; i++) {
      writeLock(p, `LONG-TASK-${String(i).padStart(2, '0')}`, { agent: `holder-with-a-rather-long-agent-name-${i}`, heartbeat_at: '2026-11-28T08:50:00.000Z' });
    }
    const s = fa(p.root, { now: NOW });
    assert.ok(s.length <= 800, `A：整段不应超过 800 个字符，实际 ${s.length} 个：\n${s}`);
    assert.deepEqual(linesOf(s).map(labelOf), LABELS, `A：三行只要有内容就都要出现（截短不能截掉整行），实际：\n${s}`);

    const changes = lineOf(s, L_CHANGES);
    assert.ok(changes.length <= 380, `A：「未提交改动」一行不应超过 380 字，实际 ${changes.length} 字：${changes}`);
    const changeGroups = changes.match(/（[^（）]*）/g) ?? [];
    assert.ok(changeGroups.length >= 1, `A：「未提交改动」至少应列出 1 项，实际：${changes}`);
    for (const g of changeGroups) assert.match(g, /^（(改|新|删|冲突)( \d{2}:\d{2}Z)?）$/, `A：「未提交改动」的每项应完整（标记与时间都在），实际：${changes}`);
    assert.ok(changes.endsWith(`等 ${12 - changeGroups.length} 个`), `A：列了 ${changeGroups.length} 项，末尾应写「等 ${12 - changeGroups.length} 个」，实际：${changes}`);

    const locks = lineOf(s, L_LOCKS);
    assert.ok(locks.length <= 160, `A：「任务锁」一行不应超过 160 字，实际 ${locks.length} 字：${locks}`);
    const lockGroups = locks.match(/（[^（）]*）/g) ?? [];
    assert.ok(lockGroups.length >= 1, `A：「任务锁」至少应列出 1 项，实际：${locks}`);
    for (const g of lockGroups) assert.match(g, /^（心跳 \d{2}:\d{2}Z，(有效|已过期)）$/, `A：「任务锁」的每项应完整，实际：${locks}`);
    assert.ok(locks.endsWith(`等 ${10 - lockGroups.length} 个`), `A：列了 ${lockGroups.length} 项，末尾应写「等 ${10 - lockGroups.length} 个」，实际：${locks}`);

    const commits = parseCommits(lineOf(s, L_COMMITS));
    assert.ok(commits.length >= 1, `A：「最近提交」至少应留下 1 条完整的提交，实际：\n${s}`);
    for (const c of commits) {
      assert.ok(c.count === 4 && c.more && c.files.length === 3, `A：「最近提交」留下的每条都应完整（4 个文件，列 3 个加「等」），实际：${c.raw}`);
    }
  });

  it('A26 字段不合法的锁（内容是 null 或数组、缺 agent、heartbeat_at 不是时间）不连累其余内容，也不输出 undefined、NaN 之类', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', trailers: ['Eng-Actor: codex'], at: utc(8, 0), files: { 'README.md': '# r\n' } });
    put(p, 'README.md', '# r v2\n', utc(9, 0));
    writeLock(p, 'AAA-01', { agent: 'aaa-holder', heartbeat_at: '2026-11-28T08:55:00.000Z' });
    p.write('.eng/locks/task-BAD-03.lock', 'null');
    p.write('.eng/locks/task-BAD-04.lock', '[]');
    p.write('.eng/locks/task-BAD-05.lock', JSON.stringify({ task: 'BAD-05', heartbeat_at: '2026-11-28T08:00:00.000Z', ttl_sec: 1800 }));
    p.write('.eng/locks/task-BAD-06.lock', JSON.stringify({ task: 'BAD-06', agent: 'bad-date', boot: BOOT, heartbeat_at: 'not-a-date', ttl_sec: 1800 }));
    writeLock(p, 'ZZZ-09', { agent: 'zzz-holder', heartbeat_at: '2026-11-28T07:00:00.000Z' });
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), LABELS, `A：个别锁不合法时，三行都应照常输出，实际：\n${s}`);
    const line = lineOf(s, L_LOCKS);
    assertInOrder(line, ['AAA-01 ←aaa-holder（心跳 08:55Z，有效）', 'ZZZ-09 ←zzz-holder（心跳 07:00Z，已过期）'], '「任务锁」');
    for (const junk of ['undefined', 'NaN', 'Invalid', 'null']) assert.ok(!s.includes(junk), `A：不合法的锁应跳过，不应输出「${junk}」，实际：\n${s}`);
    // 修订第 1 条：heartbeat_at 不是合法时间就不是有效锁。列不列由实现定，列出来就必须是「已过期」
    const bad = /BAD-06 ←bad-date（[^（）]*）/.exec(line);
    if (bad) assert.ok(bad[0].endsWith('，已过期）'), `A：heartbeat_at 不是合法时间的锁若列出，应写「已过期」，实际：${bad[0]}`);
  });

  it('A27 只读、可重复：连续调用结果相同，不改动工作区与 .eng/ 里的文件（内容与修改时间），也不改暂存区、HEAD 与引用', async (t) => {
    const fa = await loadFA();
    const { p } = fullRepo(t);
    const files = () => {
      const out = {};
      const walk = (dir, rel) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const r = rel ? `${rel}/${ent.name}` : ent.name;
          if (r === '.git') continue;
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(full, r);
          else out[r] = `${fs.statSync(full).mtimeMs} ${fs.readFileSync(full).toString('base64')}`;
        }
      };
      walk(p.root, '');
      return out;
    };
    const gitState = () => ({
      status: p.git(['status', '--porcelain=v1', '-z', '-uall']).stdout,
      head: p.git(['rev-parse', 'HEAD']).stdout,
      refs: p.git(['for-each-ref', '--format=%(refname) %(objectname)']).stdout,
      stash: p.git(['stash', 'list']).stdout,
    });
    const before = files();
    const gitBefore = gitState();
    const first = fa(p.root, { now: NOW });
    const second = fa(p.root, { now: NOW });
    const third = fa(p.root, { now: NOW });
    assert.ok(first.length > 0, 'A：前提——这个仓库有文件动态');
    assert.equal(second, first, 'A：同一状态下连续调用的结果应相同');
    assert.equal(third, first, 'A：同一状态下连续调用的结果应相同');
    assert.deepEqual(files(), before, 'A：fileActivitySummary 只读，不应新建、删除或改动工作区与 .eng/ 里的文件（含修改时间）');
    assert.deepEqual(gitState(), gitBefore, 'A：fileActivitySummary 只读，不应改暂存区（git add 等）、HEAD、分支与标签或 stash');
  });

  // ---- 修订第 2 条：时间预算 ----

  /** 时间预算用例的仓库：一次提交、一个改动、一个有效的锁；git 正常时三行都有。 */
  function budgetRepo(t, fa) {
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', trailers: ['Eng-Actor: codex'], at: utc(8, 0), files: { 'src/app.ts': 'v1\n' } });
    put(p, 'src/app.ts', 'v2：改过\n', utc(9, 30));
    writeLock(p, 'ENG-12', { agent: 'lead-claude', heartbeat_at: '2026-11-28T08:55:00.000Z' });
    assert.deepEqual(linesOf(fa(p.root, { now: NOW })).map(labelOf), LABELS, '测试前提：git 正常时三行都有');
    return p;
  }

  it('A28 时间预算：git 读提交历史卡住时约 1.2 秒内返回；已完成的部分照常输出，没完成的「最近提交」不输出', async (t) => {
    const fa = await loadFA();
    const p = budgetRepo(t, fa);
    const g = fakeGit(p, 'history');
    const t0 = Date.now();
    const s = withEnv({ PATH: g.dir }, () => fa(p.root, { now: NOW }));
    const elapsed = Date.now() - t0;
    const calls = g.calls();
    assert.ok(
      calls.some((c) => c.phase === 'start' && !FAST_SUBS.includes(c.sub)),
      `测试前提：实现读提交历史时应调用了被拖慢的 git 子命令（log、show 等），实际调用：${JSON.stringify(calls)}`,
    );
    assert.ok(elapsed < 2500, `A：三次 git 调用共用约 1.2 秒的预算，git 卡住时应很快返回，实际用了 ${elapsed} 毫秒`);
    linesOf(s);
    assert.ok(!s.includes(L_COMMITS), `A：读提交历史没有完成，不应输出「最近提交」，实际：\n${s}`);
    if (calls.some((c) => c.phase === 'done' && c.sub === 'status')) {
      assert.ok(lineOf(s, L_CHANGES).includes('src/app.ts（改 09:30Z）'), `A：git status 已经完成，「未提交改动」应照常输出，实际：\n${s}`);
      assert.ok(lineOf(s, L_LOCKS).includes('ENG-12 ←lead-claude（心跳 08:55Z，有效）'), `A：已确认是 git 仓库，任务锁应照常输出，实际：\n${s}`);
    }
  });

  it('A29 时间预算是三次调用共用的：每次 git 调用都卡住时总共也只等约 1.2 秒（不是每次 1.2 秒），依赖 git 的两行都不输出', async (t) => {
    const fa = await loadFA();
    const p = budgetRepo(t, fa);
    const g = fakeGit(p, 'all');
    const t0 = Date.now();
    const s = withEnv({ PATH: g.dir }, () => fa(p.root, { now: NOW }));
    const elapsed = Date.now() - t0;
    assert.ok(g.calls().some((c) => c.phase === 'start'), `测试前提：实现应调用了 git，实际调用：${JSON.stringify(g.calls())}`);
    assert.ok(elapsed < 2500, `A：预算用完就跳过剩下的 git 调用，总共应只等约 1.2 秒，实际用了 ${elapsed} 毫秒`);
    linesOf(s);
    assert.ok(!s.includes(L_CHANGES) && !s.includes(L_COMMITS), `A：git 调用都没完成时不应输出「未提交改动」「最近提交」，实际：\n${s}`);
  });

  it('A29b 预算是共用的，不是每次 1.2 秒：判断仓库之后的 git 调用（status 与读提交历史）都卡住时，总共也只等约 1.2 秒；不依赖 git 的任务锁照常输出', async (t) => {
    const fa = await loadFA();
    const p = budgetRepo(t, fa);
    const g = fakeGit(p, 'worktree');
    const t0 = Date.now();
    const s = withEnv({ PATH: g.dir }, () => fa(p.root, { now: NOW }));
    const elapsed = Date.now() - t0;
    const calls = g.calls();
    assert.ok(
      calls.some((c) => c.phase === 'start' && !WORKTREE_FAST_SUBS.includes(c.sub)),
      `测试前提：确认是仓库之后，实现应调用了被拖慢的 git 子命令（status、log 等），实际调用：${JSON.stringify(calls)}`,
    );
    assert.ok(elapsed < 2000, `A：status 与读提交历史都卡住时，共用的预算应在约 1.2 秒后停下（每次各给 1.2 秒就要 2.4 秒），实际用了 ${elapsed} 毫秒`);
    linesOf(s);
    assert.ok(!s.includes(L_CHANGES) && !s.includes(L_COMMITS), `A：status 与读提交历史都没完成，不应输出「未提交改动」「最近提交」，实际：\n${s}`);
    if (calls.some((c) => c.phase === 'done' && c.sub === 'rev-parse')) {
      assert.ok(lineOf(s, L_LOCKS).includes('ENG-12 ←lead-claude（心跳 08:55Z，有效）'), `A：已确认是 git 仓库，任务锁不依赖 git，应照常输出，实际：\n${s}`);
    }
  });

  it('A29c 预算按剩余时间给：status 用掉 0.8 秒后，读提交历史只能用剩下的约 0.4 秒（不能再给满 1.2 秒）；status 拿到的部分照常输出', async (t) => {
    const fa = await loadFA();
    const p = budgetRepo(t, fa);
    const g = fakeGit(p, 'slowstatus');
    const t0 = Date.now();
    const s = withEnv({ PATH: g.dir }, () => fa(p.root, { now: NOW }));
    const elapsed = Date.now() - t0;
    const calls = g.calls();
    assert.ok(
      calls.some((c) => c.phase === 'done' && c.sub === 'status'),
      `测试前提：status 只慢 0.8 秒，应在预算内完成，实际调用：${JSON.stringify(calls)}`,
    );
    assert.ok(
      calls.some((c) => c.phase === 'start' && !WORKTREE_FAST_SUBS.includes(c.sub) && c.sub !== 'status'),
      `测试前提：实现读提交历史时应调用了被拖慢的 git 子命令，实际调用：${JSON.stringify(calls)}`,
    );
    assert.ok(elapsed < 1800, `A：三次调用共用约 1.2 秒，status 用掉 0.8 秒后读历史只剩约 0.4 秒（再给满 1.2 秒就要 2 秒），实际用了 ${elapsed} 毫秒`);
    assert.ok(lineOf(s, L_CHANGES).includes('src/app.ts（改 09:30Z）'), `A：status 已经完成，「未提交改动」应照常输出，实际：\n${s}`);
    assert.ok(lineOf(s, L_LOCKS).includes('ENG-12 ←lead-claude（心跳 08:55Z，有效）'), `A：任务锁应照常输出，实际：\n${s}`);
    assert.ok(!s.includes(L_COMMITS), `A：读提交历史没有完成，不应输出「最近提交」，实际：\n${s}`);
  });

  // ---- 修订第 3 条：改名与复制 ----

  it('A30 改名与复制：X 或 Y 为 R、C 时跳过随后的原路径（git mv 的「R 」、改名后 git add -N 的「 R」、status.renames=copies 时的「C 」）', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, {
      title: 'init',
      at: utc(7, 0),
      files: {
        'old-name.txt': 'rename me\nline 2\nline 3\nline 4\n',
        'tracked-old.txt': 'worktree rename\nline 2\nline 3\nline 4\n',
        'orig.txt': 'copy source\nline 2\nline 3\nline 4\n',
      },
    });
    p.git(['mv', 'old-name.txt', 'new-name.txt']);
    fs.renameSync(p.abs('tracked-old.txt'), p.abs('tracked-new.txt'));
    p.git(['add', '-N', '--', 'tracked-new.txt']);
    p.git(['config', 'status.renames', 'copies']);
    fs.copyFileSync(p.abs('orig.txt'), p.abs('copy.txt'));
    p.write('orig.txt', 'copy source\nline 2\nline 3\nline 4\nmodified\n');
    p.git(['add', '--', 'copy.txt', 'orig.txt']);
    touch(p, 'orig.txt', utc(9, 4));
    touch(p, 'new-name.txt', utc(9, 3));
    touch(p, 'tracked-new.txt', utc(9, 2));
    touch(p, 'copy.txt', utc(9, 1));
    const raw = p.git(['status', '--porcelain', '-z', '-uall']).stdout;
    for (const entry of ['R  new-name.txt\0old-name.txt\0', ' R tracked-new.txt\0tracked-old.txt\0', 'C  copy.txt\0orig.txt\0']) {
      assert.ok(raw.includes(entry), `测试前提：git status 应报出 ${JSON.stringify(entry)}，实际 ${JSON.stringify(raw)}`);
    }
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    // 改名、复制后的路径标「改」或「新」都接受；关了改名检测的实现会多出原路径的「删」，也接受
    const live = [
      ['orig.txt', ['改'], '09:04Z'],
      ['new-name.txt', ['改', '新'], '09:03Z'],
      ['tracked-new.txt', ['改', '新'], '09:02Z'],
      ['copy.txt', ['改', '新'], '09:01Z'],
    ];
    let rest = line.slice(L_CHANGES.length);
    const found = [];
    for (const [file, marks, time] of live) {
      const hits = marks.map((m) => `${file}（${m} ${time}）`).filter((x) => line.includes(x));
      assert.equal(hits.length, 1, `A：${file} 应恰好列一次，写成「${file}（${marks.join('/')} ${time}）」，实际：${line}`);
      found.push(hits[0]);
      rest = rest.replace(hits[0], '');
    }
    assertInOrder(line, found, '「未提交改动」（按修改时间倒序）');
    for (const gone of ['old-name.txt（删）', 'tracked-old.txt（删）']) rest = rest.replace(gone, '');
    assert.ok(!rest.includes('（'), `A：R、C 之后的原路径（old-name.txt、tracked-old.txt、orig.txt）不应被当成另一项，多出了：${rest}\n整行：${line}`);
    assert.equal(line.split('orig.txt（').length - 1, 1, `A：orig.txt 只应列一次（复制条目里的原路径要跳过），实际：${line}`);
  });

  // ---- 修订第 4 条：控制字符 ----

  /** s 里的控制字符（行与行之间的换行除外）：C0 与 DEL；c1 为真时也算 U+0080–U+009F。 */
  const controlCharsIn = (s, { c1 = false } = {}) =>
    [...s].filter((ch) => {
      const c = ch.codePointAt(0);
      return (c < 0x20 && c !== 0x0a) || c === 0x7f || (c1 && c >= 0x80 && c <= 0x9f);
    });
  /** 输出里除了行与行之间的换行，不应再有 C0 控制字符和 DEL。 */
  const assertNoC0 = (s) => assert.deepEqual(controlCharsIn(s), [], `A：输出里不应留下控制字符，实际：${JSON.stringify(s)}`);

  it('A31 未提交改动里文件名的换行、回车、制表符、ESC、BEL、DEL 一律换成「?」，不能伪造出新的一行', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', at: utc(7, 0), files: { 'README.md': '# r\n' } });
    put(p, 'forge\n最近提交：fake.txt', 'x\n', utc(9, 10));
    put(p, 'cr\rtab\tesc\u001bbel\u0007del\u007fend.txt', 'x\n', utc(9, 9));
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_CHANGES, L_COMMITS], `A：文件名里的换行不能伪造出新的一行，实际：\n${s}`);
    assertNoC0(s);
    const line = lineOf(s, L_CHANGES);
    assertInOrder(line, ['forge?最近提交：fake.txt（新 09:10Z）', 'cr?tab?esc?bel?del?end.txt（新 09:09Z）'], '「未提交改动」（控制字符各换成一个「?」）');
    assert.ok(!line.includes('"') && !line.includes('\\'), `A：不应是 git 的引号转义形式，实际：${line}`);
  });

  it('A31c 最近提交里文件名的换行、制表符、ESC 一律换成「?」，不是 git 的引号转义形式，也不能伪造出新的一行', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', at: utc(7, 0), files: { 'README.md': '# r\n' } });
    const c1 = commitFiles(p, {
      title: '带控制字符的文件名',
      trailers: ['Eng-Actor: gemini'],
      at: utc(8, 0),
      files: { 'in-commit\n未提交改动：forged.txt': 'x\n', 'tab\there\u001besc.txt': 'y\n' },
    });
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_COMMITS], `A：提交里的文件名不能伪造出新的一行，实际：\n${s}`);
    assertNoC0(s);
    const line = lineOf(s, L_COMMITS);
    assert.ok(!line.includes('"') && !line.includes('\\'), `A：提交里的文件名不应是 git 的引号转义形式（"…\\n…"），实际：${line}`);
    const items = parseCommits(line);
    assertCommit(
      items[0],
      { full: c1, time: '08:00Z', actor: 'gemini', files: ['in-commit?未提交改动：forged.txt', 'tab?here?esc.txt'] },
      '第 1 项（文件名里的控制字符各换成一个「?」）',
    );
  });

  it('A31b C1 控制字符（如 U+0085 NEL）同样换成「?」（控制字符按 Unicode 的 Cc 类理解）', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    put(p, 'nel\u0085line.txt', 'x\n', utc(9, 5));
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(controlCharsIn(s, { c1: true }), [], `A：输出里不应留下 C1 控制字符，实际：${JSON.stringify(s)}`);
    assert.ok(lineOf(s, L_CHANGES).includes('nel?line.txt（新 09:05Z）'), `A：U+0085 应换成「?」，实际：${JSON.stringify(s)}`);
  });

  it('A32 任务锁里的 agent 与 task 带换行、回车、ESC 时换成「?」，不能伪造出新的一行', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    writeRawLock(p, 'CTRL-01', {
      task: 'CTRL-01\n最近提交：fake',
      agent: 'evil\ragent\n未提交改动：x\u001b',
      session: 's',
      boot: BOOT,
      acquired_at: '2026-11-28T08:55:00.000Z',
      heartbeat_at: '2026-11-28T08:55:00.000Z',
      ttl_sec: 1800,
    });
    writeLock(p, 'NORM-01', { agent: 'norm-holder', heartbeat_at: '2026-11-28T08:56:00.000Z' });
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_LOCKS], `A：锁里的换行不能伪造出新的一行，实际：\n${s}`);
    assertNoC0(s);
    assertInOrder(
      lineOf(s, L_LOCKS),
      ['CTRL-01?最近提交：fake ←evil?agent?未提交改动：x?（心跳 08:55Z，有效）', 'NORM-01 ←norm-holder（心跳 08:56Z，有效）'],
      '「任务锁」（控制字符换成「?」）',
    );
  });

  it('A33 提交署名（Eng-Actor 尾注值）里的回车、ESC、BEL 换成「?」，不能伪造出新的一行', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const c1 = commitFiles(p, { rawMessage: 'feat: 署名里有控制字符\n\nEng-Actor: bad\u001bactor\u0007x\rcr\n', at: utc(8, 0), files: { 'b.txt': 'b\n' } });
    const trailer = p.git(['log', '-1', '--format=%(trailers:key=Eng-Actor,valueonly)']).stdout;
    assert.ok(trailer.includes('bad\u001bactor\u0007x\rcr'), `测试前提：git 应保留尾注里的控制字符，实际 ${JSON.stringify(trailer)}`);
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_COMMITS], `A：署名里的回车不能伪造出新的一行，实际：${JSON.stringify(s)}`);
    assertNoC0(s);
    const items = parseCommits(lineOf(s, L_COMMITS));
    assertCommit(items[0], { full: c1, time: '08:00Z', actor: 'bad?actor?x?cr', files: ['b.txt'] }, '第 1 项（署名里的控制字符各换成一个「?」）');
  });

  // ---- 修订第 5 条：每行限长 ----

  it('A34 未提交改动一行不超过 380 字：放不下就少列几项、写「等 N 个」；列出的是修改时间最新的几项、每项完整，只去掉放不下的', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    // 路径 37 字、每项 48 字：8 项放不下、7 项放得下（与起点 8 差奇数项，“一次少两项”之类的实现会少列，被最后的检查抓到）
    const name = (i) => `dir-${'q'.repeat(12)}/file-${String(i).padStart(2, '0')}-${'z'.repeat(8)}.txt`;
    for (let i = 0; i < 10; i++) put(p, name(i), `${i}\n`, utc(9, i + 1)); // i 越大越新
    const expected = [];
    for (let i = 9; i >= 0; i--) expected.push(`${name(i)}（新 09:${String(i + 1).padStart(2, '0')}Z）`);
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    assertTrimmedLine(line, { label: L_CHANGES, expected, total: 10, limit: 380, cap: 8, what: '「未提交改动」' });
  });

  it('A35 单个路径太长：截短并以「…」开头、保留末尾，项仍完整（带标记与时间），整行不超过 380 字', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const long = `${'d'.repeat(200)}/${'e'.repeat(200)}/tail-marker-file.txt`;
    put(p, long, 'x\n', utc(9, 0));
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    const tail = '（新 09:00Z）';
    assert.ok(line.length <= 380, `A：单个路径太长时也不应超过 380 字，实际 ${line.length} 字`);
    assert.ok(line.startsWith(`${L_CHANGES}…`), `A：太长的路径应截短并以「…」开头，实际开头：${line.slice(0, 40)}`);
    assert.ok(line.endsWith(`tail-marker-file.txt${tail}`), `A：截短时应保留路径末尾，项仍以「${tail}」结束，实际结尾：${line.slice(-60)}`);
    const shown = line.slice(L_CHANGES.length + 1, line.length - tail.length);
    assert.ok(long.endsWith(shown) && shown.length < long.length, `A：「…」之后应是原路径的末尾一段，实际：${shown.slice(0, 60)}…`);
    assert.equal(parenCount(line), 1, `A：应正好 1 项，实际：${line}`);
  });

  it('A36 任务锁一行不超过 160 字：放不下就写「等 N 个」；列出的是按任务 ID 排在前面的几项、每项完整，只去掉放不下的', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const expected = [];
    // agent 名 22 字、每项 44 字：6 项里只放得下 3 项（与起点 6 差奇数项，“一次少两项”之类的实现会少列）
    for (let i = 1; i <= 6; i++) {
      const id = `LIM-0${i}`;
      const agent = `agent-${'w'.repeat(14)}-${i}`;
      writeLock(p, id, { agent, heartbeat_at: '2026-11-28T08:55:00.000Z' });
      expected.push(`${id} ←${agent}（心跳 08:55Z，有效）`);
    }
    const line = lineOf(fa(p.root, { now: NOW }), L_LOCKS);
    assertTrimmedLine(line, { label: L_LOCKS, expected, total: 6, limit: 160, what: '「任务锁」' });
  });

  it('A37 最近提交整条去掉最旧的，直到总长不超过 800：留下的是最新的几条、每条完整，再多留一条就会超过 800；三行都还在', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', at: utc(7, 0), files: { 'README.md': '# r\n' } });
    const hashes = {};
    const filesOf = (i) => [0, 1, 2, 3].map((j) => `commit${i}/file-${j}-${'a'.repeat(50)}.txt`); // 每个 69 字，各提交的项一样长
    for (let i = 1; i <= 5; i++) {
      hashes[i] = commitFiles(p, { title: `c${i}`, trailers: ['Eng-Actor: gemini'], at: utc(8, i), files: Object.fromEntries(filesOf(i).map((f) => [f, `${i}\n`])) });
    }
    // 前两行约 200 字：5 条提交里只留得下 2 条（与起点 5 差奇数条，“一次去掉两条”之类的实现会多去掉，被最后的检查抓到）
    put(p, 'README.md', '# r v2\n', utc(9, 0));
    for (let i = 1; i <= 3; i++) put(p, `notes/a-much-longer-note-name-0${i}.md`, `${i}\n`, utc(9, i));
    writeLock(p, 'ENG-12', { agent: 'lead-claude', heartbeat_at: '2026-11-28T08:55:00.000Z' });
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), LABELS, `A：三行都应出现，实际：\n${s}`);
    assert.ok(s.length <= 800, `A：整段不应超过 800 个字符，实际 ${s.length} 个`);
    const items = parseCommits(lineOf(s, L_COMMITS));
    assert.ok(items.length >= 1 && items.length < 5, `A：5 条提交放不下，应去掉最旧的几条但至少留 1 条，实际留了 ${items.length} 条：\n${s}`);
    items.forEach((it, idx) => {
      const i = 5 - idx;
      assertCommit(it, { full: hashes[i], time: `08:0${i}Z`, actor: 'gemini', files: filesOf(i), truncOk: true }, `第 ${idx + 1} 项（应是第 ${idx + 1} 新的提交）`);
    });
    assert.ok(
      s.length + '；'.length + items[0].raw.length > 800,
      `A：只应去掉放不下的提交：再多留一条（${items[0].raw.length} 字）总长也只有 ${s.length + 1 + items[0].raw.length}，不超过 800，实际：\n${s}`,
    );
  });

  // ---- 修订第 6 条：合并提交 ----

  it('A38 合并提交（父提交多于一个）写「短哈希 HH:MMZ 署名：合并提交」，不写成「只改了工程状态」；没有署名时写「未署名：合并提交」', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, { title: 'init', at: utc(7, 0), files: { 'README.md': '# r\n' } });
    p.git(['checkout', '-q', '-b', 'side']);
    const s1 = commitFiles(p, { title: 'side 1', trailers: ['Eng-Actor: gemini'], at: utc(8, 10), files: { 'side.txt': 's1\n' } });
    p.git(['checkout', '-q', 'main']);
    const m1 = commitFiles(p, { title: 'main 1', trailers: ['Eng-Actor: codex'], at: utc(8, 20), files: { 'main.txt': 'm1\n' } });
    p.git(['merge', '--no-ff', '-q', '-m', '合并 side', '-m', 'Eng-Actor: claude', 'side'], { env: gitDates(utc(8, 30)) });
    const merge1 = p.git(['rev-parse', 'HEAD']).stdout.trim();
    p.git(['checkout', '-q', 'side']);
    const s2 = commitFiles(p, { title: 'side 2', trailers: ['Eng-Actor: gemini'], at: utc(8, 40), files: { 'side2.txt': 's2\n' } });
    p.git(['checkout', '-q', 'main']);
    p.git(['merge', '--no-ff', '-q', '-m', '再次合并，没有署名', 'side'], { env: gitDates(utc(8, 50)) });
    const merge2 = p.git(['rev-parse', 'HEAD']).stdout.trim();
    for (const m of [merge1, merge2]) {
      assert.equal(p.git(['rev-list', '--parents', '-n', '1', m]).stdout.trim().split(' ').length, 3, '测试前提：合并提交应有两个父提交');
    }
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_COMMITS], `A：工作区干净、没有锁时只应有「最近提交」一行，实际：\n${s}`);
    const items = parseCommits(lineOf(s, L_COMMITS));
    assert.equal(items.length, 5, `A：应列 5 次提交，实际：\n${s}`);
    assertCommit(items[0], { full: merge2, time: '08:50Z', actor: '未署名', merge: true }, '第 1 项（没有署名的合并提交）');
    assertCommit(items[1], { full: s2, time: '08:40Z', actor: 'gemini', files: ['side2.txt'] }, '第 2 项');
    assertCommit(items[2], { full: merge1, time: '08:30Z', actor: 'claude', merge: true }, '第 3 项（claude 署名的合并提交）');
    assertCommit(items[3], { full: m1, time: '08:20Z', actor: 'codex', files: ['main.txt'] }, '第 4 项');
    assertCommit(items[4], { full: s1, time: '08:10Z', actor: 'gemini', files: ['side.txt'] }, '第 5 项');
  });

  // ---- 修订第 7 条：折行的 Eng-Actor 尾注 ----

  it('A39 折行的 Eng-Actor 尾注（续行以空白开头）不能被当成文件名：该提交只列真实改动的文件，下一条提交也不受影响', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    const c1 = commitFiles(p, {
      rawMessage: 'feat: 折行尾注\n\nEng-Actor: claude\n  continued-part\nCo-Authored-By: Test Claude <claude-test@example.invalid>\n',
      at: utc(8, 0),
      files: { 'real-file.txt': 'real\n' },
    });
    const c2 = commitFiles(p, { title: 'feat: 下一次提交', trailers: ['Eng-Actor: gemini'], at: utc(8, 30), files: { 'other.txt': 'other\n' } });
    const trailer = p.git(['log', '-1', '--format=%(trailers:key=Eng-Actor,valueonly)', c1]).stdout;
    assert.ok(trailer.includes('continued-part'), `测试前提：git 应把续行算进 Eng-Actor 尾注，实际 ${JSON.stringify(trailer)}`);
    const s = fa(p.root, { now: NOW });
    assert.deepEqual(linesOf(s).map(labelOf), [L_COMMITS], `A：只应有「最近提交」一行，实际：\n${s}`);
    const items = parseCommits(lineOf(s, L_COMMITS));
    assert.equal(items.length, 2, `A：应列 2 次提交，实际：\n${s}`);
    assertCommit(items[0], { full: c2, time: '08:30Z', actor: 'gemini', files: ['other.txt'] }, '第 1 项');
    const folded = items[1];
    assert.ok(c1.startsWith(folded.hash) && folded.time === '08:00Z', `A：第 2 项应是带折行尾注的那次提交，实际：${folded.raw}`);
    assert.ok(folded.actor.startsWith('claude'), `A：折行尾注的署名应以 claude 开头，实际：${folded.raw}`);
    assert.ok(!folded.merge && !folded.stateOnly, `A：带折行尾注的提交改了真实文件，实际：${folded.raw}`);
    assert.equal(folded.count, 1, `A：续行不能被当成文件名，应写「1 个文件」，实际：${folded.raw}`);
    assert.deepEqual(folded.files, ['real-file.txt'], `A：续行不能被当成文件名，只应列 real-file.txt，实际：${folded.raw}`);
  });

  // ---- 修订第 8 条：冲突 ----

  it('A40 冲突状态（DD、AU、UD、UA、DU、AA、UU）标「冲突」并带修改时间；文件不存在时（DD）不带时间', async (t) => {
    const fa = await loadFA();
    const p = gitRepo(t);
    commitFiles(p, {
      title: 'base',
      at: utc(7, 0),
      files: { 'conf.txt': 'base\n', 'moddel.txt': 'base\n', 'delmod.txt': 'base\n', 'orig.txt': 'rename source\nline\nline\nline\n' },
    });
    p.git(['checkout', '-q', '-b', 'other']);
    p.write('conf.txt', 'other side\n');
    p.write('both-added.txt', 'other add\n');
    fs.rmSync(p.abs('moddel.txt'));
    p.write('delmod.txt', 'other modified\n');
    p.git(['mv', 'orig.txt', 'b-side.txt']);
    p.git(['add', '-A']);
    p.git(['commit', '-q', '-m', 'other'], { env: gitDates(utc(7, 10)) });
    p.git(['checkout', '-q', 'main']);
    p.write('conf.txt', 'main side\n');
    p.write('both-added.txt', 'main add\n');
    p.write('moddel.txt', 'main modified\n');
    fs.rmSync(p.abs('delmod.txt'));
    p.git(['mv', 'orig.txt', 'a-side.txt']);
    p.git(['add', '-A']);
    p.git(['commit', '-q', '-m', 'main'], { env: gitDates(utc(7, 20)) });
    p.git(['merge', 'other', '-m', 'merge'], { check: false, env: gitDates(utc(7, 30)) });
    const raw = p.git(['status', '--porcelain', '-z', '-uall']).stdout;
    for (const code of ['AU a-side.txt', 'UA b-side.txt', 'AA both-added.txt', 'UU conf.txt', 'DU delmod.txt', 'UD moddel.txt', 'DD orig.txt']) {
      assert.ok(raw.includes(`${code}\0`), `测试前提：git status 应报出冲突「${code}」，实际 ${JSON.stringify(raw)}`);
    }
    assert.ok(!fs.existsSync(p.abs('orig.txt')), '测试前提：DD 的 orig.txt 在工作区里不存在');
    const timed = [
      ['a-side.txt', 7],
      ['b-side.txt', 6],
      ['both-added.txt', 5],
      ['conf.txt', 4],
      ['delmod.txt', 3],
      ['moddel.txt', 2],
    ];
    for (const [f, m] of timed) touch(p, f, utc(9, m));
    const line = lineOf(fa(p.root, { now: NOW }), L_CHANGES);
    assertInOrder(
      line,
      timed.map(([f, m]) => `${f}（冲突 09:0${m}Z）`),
      '「未提交改动」（冲突带修改时间，按修改时间倒序）',
    );
    assert.ok(line.includes('orig.txt（冲突）'), `A：DD 冲突的文件不存在，应写「orig.txt（冲突）」不带时间，实际：${line}`);
    assert.equal(parenCount(line), 7, `A：7 个冲突文件应各列一项，实际：${line}`);
    assert.ok(!/（(改|新|删)/.test(line), `A：冲突文件不应标成改、新或删，实际：${line}`);
  });
});

// ---------------------------------------------------------------------------
// B、C 共用的夹具：HANDOVER.md、.eng/state.json（让 ENG-11 的两段照常出现）与一个有文件动态的 git 仓库
// ---------------------------------------------------------------------------

/** 原有输出的开头（ENG-11 起保持不变）。 */
const HOOK_HEAD = '[本地项目交接 · HANDOVER.md] 这段记录用于理解项目进度。用户要求继续时，按最新交接的未完项接手；本轮有具体要求时以用户消息为准。\n';
const AUTO_MARK = '[工程状态 · 自动生成]';
const FILE_MARK = '[文件动态 · 自动生成]';

/** 原有输出：HANDOVER.md 手写部分的第一个二级标题区段，超过 2400 字截断。 */
function originalHookOutput(section) {
  const limit = 2400;
  const excerpt = section.length > limit ? `${section.slice(0, limit)}…（完整内容见 HANDOVER.md 顶部）` : section;
  return `${HOOK_HEAD}## ${excerpt}\n`;
}

const SECTION = '2026-11-28 交接（Gemini 写）\n\n- ENG-12 验收测试已写完，等实现。\n- 下一步：实现文件级动态。';
const HANDOVER = [
  '# 工程交接',
  '',
  `## ${SECTION}`,
  '',
  '## 2026-11-27 更早的交接',
  '',
  '更早的区段不注入。',
  '',
  '<!-- eng:auto:start -->',
  '## 自动生成区（钩子不读这里）',
  '',
  '<!-- eng:auto:end -->',
  '',
].join('\n');

/** 手写的 .eng/state.json：一个进行中、一个就绪、一个检查点，stateSummary 不为空。 */
function writeState(p) {
  const task = (id, status, extra = {}) => ({
    id,
    title: `任务 ${id}`,
    kind: 'infra',
    priority: 'P0',
    status,
    deps: [],
    fps: [],
    notes: [],
    evidence: [],
    attempts: 1,
    created_at: '2026-11-28T00:00:00.000Z',
    updated_at: '2026-11-28T00:00:00.000Z',
    ...extra,
  });
  const state = {
    schema: 1,
    seq: 10,
    head: '0'.repeat(64),
    tasks: {
      'ENG-12': task('ENG-12', 'in_progress', { claimed_by: 'lead-claude', in_progress_since: '2026-11-28T08:00:00.000Z' }),
      'RDY-01': task('RDY-01', 'ready'),
    },
    checkpoints: {
      'CP-000009': { id: 'CP-000009', saved_at: '2026-11-28T08:40:00.000Z', note: 'ENG-12 用例检查点', trigger: 'manual', commit_requested: false, wip_requested: false, task: null, write_error: null },
    },
    agents: {},
    tests: {},
    requirements: {},
    blockers: {},
    backups: {},
    counters: {},
    figma: {},
    env: {},
    db: {},
  };
  p.write('.eng/state.json', `${JSON.stringify(state, null, 2)}\n`);
}

const loadSummary = async () => (await importEng('lib/handoff-summary.mjs', ['stateSummary'])).stateSummary;

/** 把钩子脚本与 lib/ 复制到临时项目里相同的相对位置（脚本按自身位置找项目根 ../../）。 */
function installHook(p) {
  fs.mkdirSync(p.abs('tools/eng'), { recursive: true });
  fs.copyFileSync(path.join(ENG_DIR, 'handoff-context.mjs'), p.abs('tools/eng/handoff-context.mjs'));
  fs.cpSync(path.join(ENG_DIR, 'lib'), p.abs('tools/eng/lib'), { recursive: true });
}

/** 复制进来的脚本不算项目改动：在 .git/info/exclude（不受版本控制）里忽略 /tools/。 */
function excludeTools(p) {
  fs.mkdirSync(p.abs('.git/info'), { recursive: true });
  fs.appendFileSync(p.abs('.git/info/exclude'), '\n/tools/\n');
}

/**
 * 有文件动态的项目：一次 gemini 署名的提交（src/app.ts），之后改了 src/app.ts、新建了带中文的文件，
 * 还有一个心跳在 1 分钟前的有效任务锁（钩子和 relay 都不传 now，按当前时间判断）。
 * HANDOVER.md 与 .eng/state.json 是噪声，不会出现在文件动态里。
 */
function activityRepo(t, { handover = true, state = true, hook = true } = {}) {
  const p = gitRepo(t);
  if (hook) installHook(p);
  excludeTools(p);
  if (handover) p.write('HANDOVER.md', HANDOVER);
  if (state) writeState(p);
  const c1 = commitFiles(p, { title: 'feat: app', trailers: ['Eng-Actor: gemini'], at: utc(8, 30), files: { 'src/app.ts': 'v1\n' } });
  put(p, 'src/app.ts', 'v2：改过\n', utc(9, 30));
  put(p, '文档/新需求.md', '新需求\n', utc(9, 31));
  const hb = new Date(Date.now() - 60_000).toISOString();
  writeLock(p, 'ENG-12', { agent: 'lead-claude', heartbeat_at: hb, ttl_sec: 1800 });
  const items = ['文档/新需求.md（新 09:31Z）', 'src/app.ts（改 09:30Z）', `ENG-12 ←lead-claude（心跳 ${hb.slice(11, 16)}Z，有效）`, ' gemini：1 个文件（src/app.ts）'];
  return { p, c1, items };
}

// ---------------------------------------------------------------------------
// B  tools/eng/handoff-context.mjs（Claude 侧 SessionStart / UserPromptSubmit 钩子）
// ---------------------------------------------------------------------------

/**
 * 像 Claude Code 那样运行钩子：stdin 给一段事件 JSON，收 stdout 与退出码。
 * 不给 ENG_NOW，与进程内调用一样按当前时间；ENG_BOOT 与本进程相同（helpers 的默认值 boot-1 会让夹具里的锁都算重启前留下的）。
 */
function runHook(p, { cwd, env } = {}) {
  const r = spawnSync(process.execPath, [p.abs('tools/eng/handoff-context.mjs')], {
    cwd: cwd ?? p.root,
    env: childEnv({ ENG_NOW: undefined, ENG_BOOT: BOOT, ...env }),
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '继续' }),
    encoding: 'utf8',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', signal: r.signal ?? null, spawnError: r.error?.message ?? null };
}

const hookInfo = (r) =>
  [
    '',
    `  退出码: ${r.code}${r.signal ? `（信号 ${r.signal}）` : ''}${r.spawnError ? `（启动失败 ${r.spawnError}）` : ''}`,
    `  stdout: ${r.stdout || '（空）'}`,
    `  stderr: ${r.stderr.trim().slice(-1500) || '（空）'}`,
  ].join('\n');

const countOf = (text, sub) => text.split(sub).length - 1;

describe('B handoff-context.mjs 在工程状态段之后追加「[文件动态 · 自动生成]」段', () => {
  it('B1 交接、状态与文件动态都在：原有输出与工程状态段在前且不变，其后是文件动态段，原样包含 fileActivitySummary', async (t) => {
    const fa = await loadFA();
    const stateSummary = await loadSummary();
    const { p, items } = activityRepo(t);
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    const original = originalHookOutput(SECTION);
    assert.ok(r.stdout.startsWith(original), `B：原有输出（第一个区段）应原样在最前面，期望开头：\n${original}${hookInfo(r)}`);
    const rest = r.stdout.slice(original.length);
    assert.equal(countOf(r.stdout, FILE_MARK), 1, `B：「${FILE_MARK}」应恰好出现一次${hookInfo(r)}`);
    const fileAt = rest.indexOf(FILE_MARK);
    const stateSeg = rest.slice(0, fileAt);
    const summary = stateSummary(p.root);
    assert.ok(summary.length > 0, 'B：夹具的 stateSummary 不应为空（测试前提）');
    assert.ok(stateSeg.replace(/^\n+/, '').startsWith(AUTO_MARK), `B：原有输出之后应先是「${AUTO_MARK}」段，文件动态段在它之后${hookInfo(r)}`);
    assert.ok(stateSeg.includes(summary), `B：工程状态段应照旧原样包含 stateSummary：\n${summary}${hookInfo(r)}`);
    assert.ok(!stateSeg.includes('src/app.ts'), `B：文件动态不应混进工程状态段${hookInfo(r)}`);
    const fileSeg = rest.slice(fileAt);
    const activity = fa(p.root);
    assert.ok(activity.length > 0, 'B：夹具的 fileActivitySummary 不应为空（测试前提）');
    assert.ok(fileSeg.includes(activity), `B：文件动态段应原样包含 fileActivitySummary(项目根)：\n${activity}${hookInfo(r)}`);
    for (const item of items) assert.ok(fileSeg.includes(item), `B：文件动态段应含「${item}」${hookInfo(r)}`);
  });

  it('B2 不是 git 仓库（即使有任务锁）：没有文件动态段，原有输出与工程状态段照旧，退出码 0', async (t) => {
    const stateSummary = await loadSummary();
    const p = tmpProject(t);
    installHook(p);
    p.write('HANDOVER.md', HANDOVER);
    writeState(p);
    writeLock(p, 'ENG-12', { agent: 'lead-claude', heartbeat_at: new Date(Date.now() - 60_000).toISOString() });
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.ok(r.stdout.startsWith(originalHookOutput(SECTION)), `B：原有输出应照旧${hookInfo(r)}`);
    assert.ok(r.stdout.includes(AUTO_MARK) && r.stdout.includes(stateSummary(p.root)), `B：工程状态段应照旧${hookInfo(r)}`);
    assert.ok(!r.stdout.includes(FILE_MARK), `B：不是 git 仓库时 fileActivitySummary 为空，不应输出「${FILE_MARK}」${hookInfo(r)}`);
    assert.ok(!r.stdout.includes('（心跳'), `B：不是 git 仓库时不应输出任务锁${hookInfo(r)}`);
  });

  it('B3 git 仓库里只有噪声改动、没有提交和任务锁：fileActivitySummary 为空，不输出文件动态标记', async (t) => {
    const fa = await loadFA();
    const stateSummary = await loadSummary();
    const p = gitRepo(t);
    installHook(p);
    excludeTools(p);
    p.write('HANDOVER.md', HANDOVER);
    writeState(p);
    assert.equal(fa(p.root), '', 'B：只有 HANDOVER.md 与 .eng/ 这类噪声改动时 fileActivitySummary 应为空');
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.ok(r.stdout.startsWith(originalHookOutput(SECTION)), `B：原有输出应照旧${hookInfo(r)}`);
    assert.ok(r.stdout.includes(stateSummary(p.root)), `B：工程状态段应照旧${hookInfo(r)}`);
    assert.ok(!r.stdout.includes(FILE_MARK), `B：fileActivitySummary 为空时不应输出「${FILE_MARK}」${hookInfo(r)}`);
  });

  it('B4 git 不可用（PATH 里没有 git）：退出码 0，原有输出与工程状态段照旧，没有文件动态段', async (t) => {
    const stateSummary = await loadSummary();
    const { p } = activityRepo(t);
    const normal = runHook(p);
    assert.ok(normal.stdout.includes(FILE_MARK), `B：前提——git 可用时这个项目应输出「${FILE_MARK}」段${hookInfo(normal)}`);
    const empty = p.scratch('empty-bin');
    fs.mkdirSync(empty);
    const r = runHook(p, { env: { PATH: empty } });
    assert.equal(r.code, 0, `B：git 不可用时钩子退出码也应为 0${hookInfo(r)}`);
    assert.ok(r.stdout.startsWith(originalHookOutput(SECTION)), `B：git 不可用时原有输出应照旧${hookInfo(r)}`);
    assert.ok(r.stdout.includes(stateSummary(p.root)), `B：git 不可用时工程状态段应照旧${hookInfo(r)}`);
    assert.ok(!r.stdout.includes(FILE_MARK), `B：git 不可用时不应输出「${FILE_MARK}」${hookInfo(r)}`);
  });

  it('B5 没有 HANDOVER.md 和 state.json、只有文件动态：只输出文件动态段', async (t) => {
    const fa = await loadFA();
    const { p, items } = activityRepo(t, { handover: false, state: false });
    const r = runHook(p);
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.ok(!r.stdout.includes(HOOK_HEAD.trim()), `B：没有 HANDOVER.md 时不应输出原有交接段${hookInfo(r)}`);
    assert.ok(!r.stdout.includes(AUTO_MARK), `B：没有 state.json 时不应输出工程状态段${hookInfo(r)}`);
    const seg = r.stdout.replace(/^\n+/, '');
    assert.ok(seg.startsWith(FILE_MARK), `B：只有文件动态时输出应以「${FILE_MARK}」开头${hookInfo(r)}`);
    assert.ok(seg.includes(fa(p.root)), `B：文件动态段应原样包含 fileActivitySummary(项目根)${hookInfo(r)}`);
    assert.ok(seg.includes(items[1]), `B：文件动态段应含「${items[1]}」${hookInfo(r)}`);
  });

  it('B6 按脚本自身位置找项目根：当前目录是另一个有改动、提交和任务锁的 git 仓库时也不读它', async (t) => {
    const { p, items } = activityRepo(t);
    const decoy = p.scratch('decoy');
    fs.mkdirSync(decoy);
    gitIn(decoy, ['init', '-q', '-b', 'main']);
    configRepo(decoy);
    fs.writeFileSync(path.join(decoy, 'decoy-committed.txt'), 'decoy\n');
    gitIn(decoy, ['add', '-A']);
    gitIn(decoy, ['commit', '-q', '-m', 'decoy', '-m', 'Eng-Actor: decoy-actor']);
    fs.writeFileSync(path.join(decoy, 'decoy-untracked.txt'), 'decoy\n');
    fs.mkdirSync(path.join(decoy, '.eng', 'locks'), { recursive: true });
    fs.writeFileSync(
      path.join(decoy, '.eng', 'locks', 'task-DECOY-77.lock'),
      JSON.stringify({ task: 'DECOY-77', agent: 'decoy-holder', heartbeat_at: new Date().toISOString(), ttl_sec: 1800 }),
    );
    const r = runHook(p, { cwd: decoy });
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.ok(r.stdout.includes(FILE_MARK), `B：应输出脚本所在项目的文件动态段${hookInfo(r)}`);
    for (const item of items) assert.ok(r.stdout.includes(item), `B：文件动态应来自脚本所在的项目，缺「${item}」${hookInfo(r)}`);
    for (const x of ['decoy-committed', 'decoy-untracked', 'decoy-actor', 'DECOY-77', 'decoy-holder']) {
      assert.ok(!r.stdout.includes(x), `B：不应读当前目录（另一个仓库）的文件动态，却出现了 ${x}${hookInfo(r)}`);
    }
  });

  it('B7 git 读提交历史卡住时（修订第 2 条）：钩子仍在 3 秒内退出、退出码 0，原有输出与工程状态段照旧，已完成的文件动态照常输出', async (t) => {
    const stateSummary = await loadSummary();
    const { p, items } = activityRepo(t);
    const g = fakeGit(p, 'history');
    const t0 = Date.now();
    const r = runHook(p, { env: { PATH: g.dir } });
    const elapsed = Date.now() - t0;
    const calls = g.calls();
    assert.equal(r.code, 0, `B：钩子退出码应为 0${hookInfo(r)}`);
    assert.ok(elapsed < 3000, `B：钩子的超时只有 3 秒，git 卡住时钩子应在 3 秒内退出，实际用了 ${elapsed} 毫秒${hookInfo(r)}`);
    assert.ok(
      calls.some((c) => c.phase === 'start' && !FAST_SUBS.includes(c.sub)),
      `测试前提：实现读提交历史时应调用了被拖慢的 git 子命令，实际调用：${JSON.stringify(calls)}`,
    );
    assert.ok(r.stdout.startsWith(originalHookOutput(SECTION)), `B：原有输出应照旧${hookInfo(r)}`);
    assert.ok(r.stdout.includes(stateSummary(p.root)), `B：工程状态段应照旧${hookInfo(r)}`);
    assert.ok(!r.stdout.includes(L_COMMITS), `B：读提交历史没有完成，不应输出「最近提交」${hookInfo(r)}`);
    if (calls.some((c) => c.phase === 'done' && c.sub === 'status')) {
      assert.ok(r.stdout.includes(FILE_MARK) && r.stdout.includes(items[1]), `B：git status 已经完成，文件动态段应照常输出「${items[1]}」${hookInfo(r)}`);
    }
  });
});

// ---------------------------------------------------------------------------
// C  tools/eng/agy-relay.mjs（Gemini / Antigravity 侧）
// ---------------------------------------------------------------------------

const loadRelay = () => importEng('agy-relay.mjs', ['summarizeWorkspaceProgress', 'handleHookEvent']);

/** 在临时项目里模拟 Antigravity 的 SessionStart，返回注入的 systemMessage（skipCliSideEffects：不执行 eng session start 之类的命令）。 */
async function sessionStartMessage(handleHookEvent, p, conversationId) {
  const out = await handleHookEvent('session-start', { conversationId, modelName: 'gemini-4-carbon-high' }, { root: p.root, skipCliSideEffects: true });
  const msg = out?.injectSteps?.[0]?.systemMessage?.systemMessage;
  assert.equal(typeof msg, 'string', `C：session-start 应注入 systemMessage，实际 ${JSON.stringify(out)}`);
  return msg;
}

/** 不是 git 仓库、但有交接、状态和任务锁的项目。 */
function nonGitProject(t) {
  const p = tmpProject(t);
  p.write('HANDOVER.md', HANDOVER);
  writeState(p);
  writeLock(p, 'ENG-12', { agent: 'lead-claude', heartbeat_at: new Date(Date.now() - 60_000).toISOString() });
  return p;
}

describe('C agy-relay：summarizeWorkspaceProgress 带 fileActivity，Gemini 侧 session-start 注入带文件动态', () => {
  it('C1 summarizeWorkspaceProgress(root).fileActivity 等于 fileActivitySummary(root)；ENG-11 的字段照旧', async (t) => {
    const { summarizeWorkspaceProgress } = await loadRelay();
    const fa = await loadFA();
    const stateSummary = await loadSummary();
    const { p, items } = activityRepo(t, { hook: false });
    const r = summarizeWorkspaceProgress(p.root);
    assert.equal(typeof r.fileActivity, 'string', `C：返回值应有字符串字段 fileActivity，实际 ${JSON.stringify(r.fileActivity)}`);
    const activity = fa(p.root);
    assert.ok(activity.length > 0, 'C：夹具的 fileActivitySummary 不应为空（测试前提）');
    assert.equal(r.fileActivity, activity, 'C：fileActivity 字段应等于 fileActivitySummary(root)');
    for (const item of items) assert.ok(r.fileActivity.includes(item), `C：fileActivity 应含「${item}」，实际：\n${r.fileActivity}`);
    assert.equal(r.stateSummary, stateSummary(p.root), 'C：ENG-11 的 stateSummary 字段应照旧等于 stateSummary(root)');
    assert.ok(String(r.handoverExcerpt).startsWith(SECTION.split('\n')[0]), `C：handoverExcerpt 应照旧是 HANDOVER.md 的第一个区段，实际 ${JSON.stringify(r.handoverExcerpt)}`);
    assert.ok(Array.isArray(r.inProgress) && r.inProgress.some((x) => String(x).includes('ENG-12')), `C：inProgress 应照旧含 ENG-12，实际 ${JSON.stringify(r.inProgress)}`);
  });

  it('C2 不是 git 仓库时 fileActivity 为空字符串（即使有任务锁），stateSummary 照旧', async (t) => {
    const { summarizeWorkspaceProgress } = await loadRelay();
    const stateSummary = await loadSummary();
    const p = nonGitProject(t);
    const r = summarizeWorkspaceProgress(p.root);
    assert.equal(r.fileActivity, '', `C：不是 git 仓库时 fileActivity 应为空字符串，实际 ${JSON.stringify(r.fileActivity)}`);
    assert.equal(r.stateSummary, stateSummary(p.root), 'C：stateSummary 字段应照旧');
  });

  it('C3 Gemini 侧 session-start 注入的 systemMessage 原样包含 fileActivitySummary(root)，原有交接摘录与工程状态照旧', async (t) => {
    const { handleHookEvent } = await loadRelay();
    const fa = await loadFA();
    const stateSummary = await loadSummary();
    const { p, items } = activityRepo(t, { hook: false });
    const msg = await sessionStartMessage(handleHookEvent, p, 'conv-eng12-c3');
    const activity = fa(p.root);
    assert.ok(activity.length > 0, 'C：夹具的 fileActivitySummary 不应为空（测试前提）');
    assert.ok(msg.includes(activity), `C：Gemini 注入的上下文应原样含 fileActivitySummary(root)：\n${activity}\n实际：\n${msg}`);
    for (const item of items) assert.ok(msg.includes(item), `C：Gemini 注入的上下文应含「${item}」，实际：\n${msg}`);
    assert.ok(msg.includes(stateSummary(p.root)), `C：ENG-11 的工程状态应照旧注入，实际：\n${msg}`);
    assert.ok(msg.includes(SECTION.split('\n')[0]), `C：原有的 HANDOVER.md 交接摘录应照旧注入，实际：\n${msg}`);
  });

  it('C4 Gemini 侧注入同样带「[文件动态 · 自动生成]」标记，文件动态写在标记之后（ENG-12 验收标准：两侧注入都附这一段）', async (t) => {
    const { handleHookEvent } = await loadRelay();
    const fa = await loadFA();
    const { p } = activityRepo(t, { hook: false });
    const msg = await sessionStartMessage(handleHookEvent, p, 'conv-eng12-c4');
    assert.equal(countOf(msg, FILE_MARK), 1, `C：Gemini 注入的上下文应恰有一个「${FILE_MARK}」标记，实际：\n${msg}`);
    const activity = fa(p.root);
    assert.ok(activity.length > 0 && msg.indexOf(activity) > msg.indexOf(FILE_MARK), `C：文件动态应写在「${FILE_MARK}」标记之后，实际：\n${msg}`);
  });

  it('C5 不是 git 仓库时 Gemini 侧注入不加文件动态段，ENG-11 的工程状态与交接摘录照旧', async (t) => {
    const { handleHookEvent } = await loadRelay();
    const stateSummary = await loadSummary();
    const p = nonGitProject(t);
    const msg = await sessionStartMessage(handleHookEvent, p, 'conv-eng12-c5');
    assert.ok(!msg.includes(FILE_MARK), `C：fileActivity 为空时不应加「${FILE_MARK}」，实际：\n${msg}`);
    assert.ok(!msg.includes('（心跳'), `C：不是 git 仓库时不应注入任务锁，实际：\n${msg}`);
    assert.ok(msg.includes(stateSummary(p.root)), `C：ENG-11 的工程状态应照旧注入，实际：\n${msg}`);
    assert.ok(msg.includes(SECTION.split('\n')[0]), `C：原有的 HANDOVER.md 交接摘录应照旧注入，实际：\n${msg}`);
  });
});
