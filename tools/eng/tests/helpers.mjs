// tools/eng/tests/helpers.mjs
//
// 验收测试辅助：建临时项目、以黑盒方式跑 eng 命令。
// 契约见 docs/engineering/ENG-STATE-SPEC.md（下文简称“规格”）。
//
// 约定：
// - 只用 Node.js 内置模块。
// - 每个用例调用 makeProject() 得到一个独立的临时项目，结束时调用 cleanup()。
// - 所有命令都带 --root <临时目录>，工作目录也设在临时目录里；
//   绝不读写真实项目的 .eng/ 与 .git/（assertInTmp 会拒绝临时目录之外的路径）。
// - 时间与身份由 ENG_NOW / ENG_SESSION / ENG_BOOT / ENG_ACTOR 控制，不依赖真实时钟。
// - `figma upsert` 的 `--json` 是带值的选项，请用 runText()（它不会再追加全局的 --json）。

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 被测入口：tools/eng/cli.mjs（相对本文件定位，等价于 <项目根>/tools/eng/cli.mjs）。 */
export const CLI = path.resolve(import.meta.dirname, '..', 'cli.mjs');

/** 测试基准时间。 */
export const BASE_NOW = '2026-01-01T00:00:00.000Z';

/** 每次调用默认带上的环境变量，可被单次调用的 env 覆盖。 */
export const DEFAULT_ENV = Object.freeze({
  ENG_NOW: BASE_NOW,
  ENG_SESSION: 'sess-a',
  ENG_BOOT: 'boot-1',
  ENG_ACTOR: 'tester',
});

export const PROJECT_ID = 'test-proj';

/** makeProject({init:true}) 执行的初始化命令。 */
export const INIT_ARGS = Object.freeze([
  'init',
  '--project-id', PROJECT_ID,
  '--name', '测试项目',
  '--baseline-version', 'V1',
  '--arch-version', 'A1',
]);

/** 基准时间加若干分钟（可为小数）的 ISO 字符串。 */
export function at(minutes = 0) {
  return new Date(Date.parse(BASE_NOW) + Math.round(minutes * 60_000)).toISOString();
}

/** 基准时间加若干秒的 ISO 字符串。 */
export function atSec(seconds = 0) {
  return new Date(Date.parse(BASE_NOW) + Math.round(seconds * 1000)).toISOString();
}

// ---------------------------------------------------------------------------
// 安全边界与子进程环境
// ---------------------------------------------------------------------------

const TMP_REAL = fs.realpathSync(os.tmpdir());

/** 断言路径位于系统临时目录之内，返回绝对路径。 */
export function assertInTmp(p) {
  const abs = path.resolve(String(p));
  if (!abs.startsWith(TMP_REAL + path.sep)) {
    throw new Error(`测试只允许操作临时目录（${TMP_REAL}）之内的路径，拒绝：${abs}`);
  }
  return abs;
}

/**
 * 子进程环境：
 * - 去掉外面带进来的 ENG_*、GIT_*、ANTIGRAVITY_*、CLAUDE_CODE_SESSION_ID，避免真实环境干扰
 *   （ENG-11 起 actor 解析会看 ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_PROJECT_ID，在 Antigravity 终端里跑测试也不能串进来）；
 * - 隔离全局 / 系统 Git 配置，并阻止 Git 向临时目录之上寻找仓库；
 * - NODE_USE_SYSTEM_CA=0；
 * - 再叠加默认的 ENG_* 与单次调用的覆盖（值为 undefined / null 表示删除该变量）。
 */
export function childEnv(overrides = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('ENG_') || k.startsWith('GIT_') || k.startsWith('ANTIGRAVITY_')) continue;
    if (k === 'CLAUDE_CODE_SESSION_ID' || k === 'NODE_TEST_CONTEXT') continue;
    env[k] = v;
  }
  Object.assign(env, {
    NODE_USE_SYSTEM_CA: '0',
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CEILING_DIRECTORIES: TMP_REAL,
    ...DEFAULT_ENV,
  });
  for (const [k, v] of Object.entries(overrides ?? {})) {
    if (v === undefined || v === null) delete env[k];
    else env[k] = String(v);
  }
  return env;
}

// ---------------------------------------------------------------------------
// 跑命令
// ---------------------------------------------------------------------------

/**
 * 以黑盒方式执行 eng：node <cli.mjs> <args…> --root <root> [--json]。
 * 参数里出现 `--`（test run 的命令分隔符）时，全局选项插在它之前。
 * 返回 {code, json, stdout, stderr, signal, args}；json 是解析后的 stdout（解析失败为 null）。
 */
export function runEng(root, args, { env, input, json = false, cwd, timeout = 120_000 } = {}) {
  const absRoot = assertInTmp(root);
  const list = args.map(String);
  const globalOpts = ['--root', absRoot, ...(json ? ['--json'] : [])];
  const dd = list.indexOf('--');
  const full = dd === -1 ? [...list, ...globalOpts] : [...list.slice(0, dd), ...globalOpts, ...list.slice(dd)];
  const workdir = cwd ?? (fs.existsSync(absRoot) ? absRoot : path.dirname(absRoot));
  const r = spawnSync(process.execPath, [CLI, ...full], {
    cwd: workdir,
    env: childEnv(env),
    input,
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const stdout = r.stdout ?? '';
  const stderr = r.stderr ?? '';
  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = null;
  }
  return {
    code: r.status,
    json: parsed,
    stdout,
    stderr,
    signal: r.signal ?? null,
    spawnError: r.error ? String(r.error.message ?? r.error) : null,
    args: full,
  };
}

/**
 * 拼出 cli.mjs 之后的完整参数：<args…> --root <root> [--json]。
 * 参数里出现 `--` 时，全局选项插在它之前（与 runEng 的拼法相同）。
 */
export function engArgv(root, args, { json = false } = {}) {
  const absRoot = assertInTmp(root);
  const list = args.map(String);
  const globalOpts = ['--root', absRoot, ...(json ? ['--json'] : [])];
  const dd = list.indexOf('--');
  return dd === -1 ? [...list, ...globalOpts] : [...list.slice(0, dd), ...globalOpts, ...list.slice(dd)];
}

/**
 * 异步起一个 eng 子进程，不等它结束就返回（并发与崩溃用例用）。命令行的拼法与 runEng 相同。
 *
 * 返回 {pid, args, done, kill, exited}：
 * - done            ：Promise，子进程结束（或启动失败）后兑现为与 runEng 同形状的结果
 *                     {code, json, stdout, stderr, signal, spawnError, args}，另加 {pid, timedOut}；永不拒绝。
 * - kill(signal)    ：给子进程发信号（默认 SIGKILL），返回是否发出；子进程已结束时返回 false。
 * - exited()        ：子进程是否已经结束。
 *
 * timeout 只是防止用例挂死的保险（到点 SIGKILL，结果里 timedOut=true），不是被测行为的一部分。
 */
export function spawnEng(root, args, { env, json = false, cwd, timeout = 120_000 } = {}) {
  const absRoot = assertInTmp(root);
  const full = engArgv(absRoot, args, { json });
  const workdir = cwd ?? (fs.existsSync(absRoot) ? absRoot : path.dirname(absRoot));
  const child = spawn(process.execPath, [CLI, ...full], {
    cwd: workdir,
    env: childEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdout = '';
  let stderr = '';
  let finished = false;
  let timedOut = false;
  let spawnError = null;
  let exitInfo = null;
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (d) => {
    stdout += d;
  });
  child.stderr?.on('data', (d) => {
    stderr += d;
  });

  const done = new Promise((resolve) => {
    let guard = null;
    let grace = null;
    const finish = (code, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(guard);
      clearTimeout(grace);
      let parsed = null;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        parsed = null;
      }
      resolve({
        code: code ?? null,
        json: parsed,
        stdout,
        stderr,
        signal: signal ?? null,
        spawnError,
        args: full,
        pid: child.pid ?? null,
        timedOut,
      });
    };
    guard = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      // 进程已死但输出管道被别的进程占着不关时，也不能让用例一直挂着。
      grace = setTimeout(() => finish(exitInfo?.code ?? null, exitInfo?.signal ?? 'SIGKILL'), 2_000);
    }, timeout);
    child.on('error', (e) => {
      spawnError = String(e?.message ?? e);
      if (child.pid === undefined) finish(null, null);
    });
    child.on('exit', (code, signal) => {
      exitInfo = { code, signal };
    });
    child.on('close', (code, signal) => finish(code, signal));
  });

  return {
    pid: child.pid ?? null,
    args: full,
    done,
    kill: (signal = 'SIGKILL') => (finished || exitInfo !== null ? false : child.kill(signal)),
    exited: () => finished || exitInfo !== null,
  };
}

/**
 * 等若干毫秒的真实时间。只给并发 / 崩溃用例“挑一个时刻”用；
 * 不许用它去等被测程序的超时（ttl、锁失效一律用 ENG_NOW 推进）。
 */
export function pause(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 在临时目录里的某个目录执行 git。默认失败即抛错；{check:false} 时返回退出码由调用方判断。 */
export function gitIn(dir, args, { check = true, input, env } = {}) {
  const cwd = assertInTmp(dir);
  const list = args.map(String);
  const r = spawnSync('git', list, {
    cwd,
    env: childEnv(env),
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const res = { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  if (check && res.code !== 0) {
    const why = r.error ? String(r.error.message ?? r.error) : res.stderr.trim();
    throw new Error(`测试准备失败：git ${list.join(' ')}（退出码 ${res.code}）：${why}`);
  }
  return res;
}

/** 给临时仓库设置仓库级身份并关闭签名。 */
export function configRepo(dir) {
  gitIn(dir, ['config', 'user.name', 'Eng Test']);
  gitIn(dir, ['config', 'user.email', 'eng-test@example.invalid']);
  gitIn(dir, ['config', 'commit.gpgsign', 'false']);
  gitIn(dir, ['config', 'tag.gpgsign', 'false']);
  // 临时仓库不做自动 gc / 后台维护：否则清理临时目录时后台进程还在写 .git/objects，
  // rmSync 会偶尔撞上 ENOTEMPTY（accept 全量跑时更容易复现）
  gitIn(dir, ['config', 'gc.auto', '0']);
  gitIn(dir, ['config', 'maintenance.auto', 'false']);
}

// ---------------------------------------------------------------------------
// 临时项目
// ---------------------------------------------------------------------------

/**
 * 在 os.tmpdir() 下建一个独立的临时项目。
 *
 * 目录布局：<tmp>/eng-test-XXXXXX/            ← base（cleanup 时整体删除）
 *            ├── proj/                         ← root（临时项目）
 *            └── <scratch(name)>               ← 用例自己要用的其它目录（恢复目标、备份目的地…）
 *
 * git=true ：git init -b main，仓库级 user.name / user.email / commit.gpgsign=false，
 *            放一个 README.md 并做一次初始提交。
 * init=true：执行 eng init --project-id test-proj --name 测试项目 --baseline-version V1 --arch-version A1，
 *            失败则清理并抛错。
 *
 * 返回 {root, run, runText, git, write, read, exists, cleanup}，另附
 * {base, scratch, abs, readJson, rm, commitAll} 几个便利成员。
 */
export function makeProject({ git = true, init = true } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eng-test-')));
  const root = path.join(base, 'proj');

  const cleanup = () => {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };

  const abs = (rel = '.') => {
    const a = path.resolve(root, String(rel));
    if (a !== root && !a.startsWith(root + path.sep)) {
      throw new Error(`路径越出了临时项目：${rel}`);
    }
    return a;
  };

  /** 追加 --root <root> 与 --json 执行，返回 {code, json, stdout, stderr}。 */
  const run = (args, { env, input, cwd, timeout } = {}) => runEng(root, args, { env, input, cwd, timeout, json: true });

  /** 同 run，但不加 --json（给人看的文本输出）。 */
  const runText = (args, { env, input, cwd, timeout } = {}) => runEng(root, args, { env, input, cwd, timeout, json: false });

  /** 在临时项目里执行 git，返回 {code, stdout, stderr}；默认失败抛错，{check:false} 时不抛。 */
  const gitc = (args, opts = {}) => gitIn(root, args, opts);

  /** 写临时项目里的文件（自动建父目录），返回绝对路径。 */
  const write = (rel, text, { mode } = {}) => {
    const file = abs(rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    if (mode !== undefined) fs.chmodSync(file, mode);
    return file;
  };

  /** 读临时项目里的文件（UTF-8）。 */
  const read = (rel) => fs.readFileSync(abs(rel), 'utf8');

  /** 临时项目里的路径是否存在。 */
  const exists = (rel) => fs.existsSync(abs(rel));

  const readJson = (rel) => JSON.parse(read(rel));

  /** 删除临时项目里的文件或目录（不存在也不报错）。 */
  const rm = (rel) => fs.rmSync(abs(rel), { recursive: true, force: true });

  /** base 下、临时项目之外的一个路径（不会预先创建），用作恢复目标、备份目的地等。 */
  const scratch = (name) => {
    const a = path.resolve(base, String(name));
    if (!a.startsWith(base + path.sep) || a === root || a.startsWith(root + path.sep)) {
      throw new Error(`scratch 路径必须在 ${base} 之内且在临时项目之外：${name}`);
    }
    return a;
  };

  /** git add -A && git commit，返回新的 HEAD。 */
  const commitAll = (message = 'test commit') => {
    gitc(['add', '-A']);
    gitc(['commit', '-q', '--allow-empty', '-m', message]);
    return gitc(['rev-parse', 'HEAD']).stdout.trim();
  };

  try {
    fs.mkdirSync(root);
    if (git) {
      gitc(['init', '-q', '-b', 'main']);
      configRepo(root);
      write('README.md', '# 临时测试项目\n');
      gitc(['add', 'README.md']);
      gitc(['commit', '-q', '-m', 'init']);
    }
    if (init) {
      const r = run(INIT_ARGS);
      if (r.code !== 0 || !r.json || r.json.ok !== true) {
        throw new Error(`eng init 失败：规格 §12 要求 init 成功时退出码 0 并输出 {"ok":true,"data":{…}}${describeRun(r)}`);
      }
    }
  } catch (e) {
    cleanup();
    throw e;
  }

  return { root, run, runText, git: gitc, write, read, exists, cleanup, base, scratch, abs, readJson, rm, commitAll };
}

// ---------------------------------------------------------------------------
// 断言辅助
// ---------------------------------------------------------------------------

const clip = (s, n = 1500) => (s.length > n ? `…${s.slice(-n)}` : s);

/** 把一次命令执行的现场拼成字符串，接在断言信息后面便于定位。 */
export function describeRun(res) {
  const cmd = Array.isArray(res.args) ? `eng ${res.args.join(' ')}` : '（未知）';
  return [
    '',
    `  命令: ${cmd}`,
    `  退出码: ${res.code}${res.signal ? `（信号 ${res.signal}）` : ''}${res.spawnError ? `（启动失败 ${res.spawnError}）` : ''}`,
    `  stdout: ${clip(String(res.stdout ?? '').trim()) || '（空）'}`,
    `  stderr: ${clip(String(res.stderr ?? '').trim()) || '（空）'}`,
  ].join('\n');
}

/** 断言命令成功（规格 §1：退出码 0，stdout 是 {"ok":true,"data":{…}}），返回 data。 */
export function okData(res, what = '命令') {
  assert.equal(res.code, 0, `${what}：应成功并退出码 0（规格 §1）${describeRun(res)}`);
  assert.ok(
    res.json !== null && typeof res.json === 'object' && res.json.ok === true,
    `${what}：带 --json 时 stdout 应只输出一个 {"ok":true,"data":{…}} 文档（规格 §1）${describeRun(res)}`,
  );
  assert.ok(
    res.json.data !== null && typeof res.json.data === 'object',
    `${what}：成功时应带 data 对象（规格 §1）${describeRun(res)}`,
  );
  return res.json.data;
}

/** 断言命令失败：退出码与 {"ok":false,"error":{"code":…}} 的错误码（规格 §1）。 */
export function expectError(res, exitCode, errorCode, what = '命令') {
  assert.equal(res.code, exitCode, `${what}：应退出码 ${exitCode}（规格 §1）${describeRun(res)}`);
  assert.ok(
    res.json !== null && typeof res.json === 'object' && res.json.ok === false,
    `${what}：失败时 stdout 应输出 {"ok":false,"error":{"code","message"}}（规格 §1）${describeRun(res)}`,
  );
  assert.equal(
    res.json.error?.code,
    errorCode,
    `${what}：错误码应为 ${errorCode}，实际 ${res.json.error?.code}${describeRun(res)}`,
  );
}

/**
 * 从一次校验类命令（verify / audit / checkpoint verify / backup verify）的 JSON 输出里
 * 收集所有 problems[].code。规格没有写明“校验未通过”时外层信封长什么样，
 * 所以这里不挑位置：凡是名为 problems 的数组都收，外层 error.code 也收。
 */
export function problemCodes(res) {
  const out = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (v !== null && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        if (k === 'problems' && Array.isArray(val)) {
          for (const p of val) {
            if (typeof p === 'string') out.add(p);
            else if (p && typeof p.code === 'string') out.add(p.code);
          }
        }
        walk(val);
      }
    }
  };
  walk(res.json);
  if (typeof res.json?.error?.code === 'string') out.add(res.json.error.code);
  return [...out];
}

// ---------------------------------------------------------------------------
// 规格里定义的 canonical 与哈希（§2.1）
// ---------------------------------------------------------------------------

/** canonical(x)：对象的键递归按字典序排序后 JSON.stringify，不加空白。 */
export function canonical(x) {
  if (Array.isArray(x)) return `[${x.map((v) => canonical(v === undefined ? null : v)).join(',')}]`;
  if (x !== null && typeof x === 'object') {
    const parts = [];
    for (const k of Object.keys(x).sort()) {
      if (x[k] === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${canonical(x[k])}`);
    }
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(x);
}

/** 十六进制小写的 sha256。 */
export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** 读事件日志里的完整行（原始文本，不解析）。 */
export function eventLines(root) {
  const file = path.join(assertInTmp(root), '.eng', 'events.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 0);
}

/**
 * 不借助被测程序，独立按规格 §2.1 核对事件日志：
 * - 每行一个 JSON，文件以换行结束（否则最后一行是半行）；
 * - seq 从 1 开始连续递增；
 * - prev 等于上一条的 hash（第一条是 64 个 0）；
 * - hash = sha256( prev + "\n" + canonical({seq,ts,type,actor,session,data}) )。
 * 返回 {count, head, problems:[文字说明]}；count 是行数，head 是最后一条事件的 hash（没有事件时为 null）。
 */
export function checkEventChain(root) {
  const file = path.join(assertInTmp(root), '.eng', 'events.jsonl');
  if (!fs.existsSync(file)) return { count: 0, head: null, problems: ['events.jsonl 不存在'] };
  const text = fs.readFileSync(file, 'utf8');
  const problems = [];
  if (text.length > 0 && !text.endsWith('\n')) problems.push('最后一行没有以换行结束（半行）');
  const lines = text.split('\n').filter((l) => l.length > 0);
  let prev = '0'.repeat(64);
  let head = null;
  let n = 0;
  for (const line of lines) {
    n += 1;
    let e = null;
    try {
      e = JSON.parse(line);
    } catch {
      e = null;
    }
    if (e === null || typeof e !== 'object') {
      problems.push(`第 ${n} 行不是合法的 JSON 对象`);
      break;
    }
    if (e.seq !== n) problems.push(`第 ${n} 行的 seq 是 ${JSON.stringify(e.seq)}，应为 ${n}（seq 从 1 开始连续递增）`);
    if (e.prev !== prev) problems.push(`第 ${n} 行的 prev 与上一条的 hash 不衔接`);
    const expected = sha256(
      `${e.prev}\n${canonical({ seq: e.seq, ts: e.ts, type: e.type, actor: e.actor, session: e.session, data: e.data })}`,
    );
    if (e.hash !== expected) problems.push(`第 ${n} 行的 hash 与按 §2.1 重算的结果不一致`);
    prev = typeof e.hash === 'string' ? e.hash : prev;
    head = prev;
  }
  return { count: lines.length, head, problems };
}

// ---------------------------------------------------------------------------
// Git、打包文件与目录的观察辅助（检查点与备份用例用）
// ---------------------------------------------------------------------------

/** 在临时目录里的仓库解析一个引用（可带 ^{commit} 等后缀）；解析不到返回 null。 */
export function revParse(dir, ref) {
  const r = gitIn(dir, ['rev-parse', '--verify', '--quiet', ref], { check: false });
  return r.code === 0 ? r.stdout.trim() : null;
}

/** 列出 .tar.gz 里的条目（去掉开头的 ./ 与结尾的 /，按字典序）。不能用 tar 列出时抛错。 */
export function tarEntries(file) {
  const abs = assertInTmp(file);
  const r = spawnSync('tar', ['-tzf', abs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    throw new Error(`${path.basename(abs)} 不能用 tar -tzf 列出（退出码 ${r.status}）：${r.stderr ?? r.error}`);
  }
  return r.stdout
    .split('\n')
    .map((l) => l.replace(/^\.\//, '').replace(/\/$/, ''))
    .filter((l) => l.length > 0 && l !== '.')
    .sort();
}

/** 把 .tar.gz 解到 dest（两者都必须在临时目录里；dest 不存在时自动创建）。解包失败时抛错。 */
export function tarExtract(file, dest) {
  const abs = assertInTmp(file);
  const out = assertInTmp(dest);
  fs.mkdirSync(out, { recursive: true });
  const r = spawnSync('tar', ['-xzf', abs, '-C', out], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    throw new Error(`${path.basename(abs)} 不能用 tar -xzf 解开（退出码 ${r.status}）：${r.stderr ?? r.error}`);
  }
  return out;
}

/** 递归列出目录下所有普通文件的相对路径（/ 分隔，按字典序）；不跟随符号链接。目录不存在时返回 []。 */
export function listFilesRecursive(dir) {
  const top = assertInTmp(dir);
  if (!fs.existsSync(top)) return [];
  const out = [];
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(path.join(d, ent.name), r);
      else if (ent.isFile()) out.push(r);
    }
  };
  walk(top, '');
  return out.sort();
}

/**
 * 把一棵目录树设为只读（去掉每个目录的写权限，文件本身不动），用来模拟“沙盒禁止写 .git”。
 * Git 的一切写入都要在目录里新建锁文件，所以目录只读就足以让它写失败。
 *
 * 返回恢复函数（幂等，可以多次调用）；用例结束前必须调用，否则临时目录删不掉。
 * 当前进程不受权限约束（例如以 root 运行）时无法模拟：恢复原状并返回 null，由调用方跳过用例。
 */
export function makeTreeReadOnly(dir) {
  const top = assertInTmp(dir);
  const dirs = [];
  const walk = (d) => {
    dirs.push([d, fs.statSync(d).mode & 0o7777]);
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.isDirectory()) walk(path.join(d, ent.name));
    }
  };
  walk(top);
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    for (const [d, mode] of dirs) {
      try {
        fs.chmodSync(d, mode);
      } catch {
        // 目录可能已被删掉，忽略
      }
    }
  };
  for (const [d, mode] of dirs) fs.chmodSync(d, mode & ~0o222);
  const probe = path.join(top, `.eng-test-probe-${process.pid}`);
  try {
    fs.writeFileSync(probe, 'x');
    fs.rmSync(probe, { force: true });
    restore();
    return null;
  } catch {
    return restore;
  }
}

// ---------------------------------------------------------------------------
// 根目录解析与“只读”用例的辅助
// ---------------------------------------------------------------------------

/**
 * 不加 --root 执行 eng：node <cli.mjs> <args…> [--json]，工作目录是 cwd（必须在临时目录里）。
 * 给“根目录解析顺序”（规格 §1）的用例用：根目录交给被测程序按 ENG_ROOT ＞ Git 主工作区 ＞ 当前目录自己找。
 * 参数里出现 `--` 时，--json 插在它之前。返回值与 runEng 同形状。
 */
export function runEngAt(cwd, args, { env, input, json = false, timeout = 120_000 } = {}) {
  const workdir = assertInTmp(cwd);
  const list = args.map(String);
  const globalOpts = json ? ['--json'] : [];
  const dd = list.indexOf('--');
  const full = dd === -1 ? [...list, ...globalOpts] : [...list.slice(0, dd), ...globalOpts, ...list.slice(dd)];
  const r = spawnSync(process.execPath, [CLI, ...full], {
    cwd: workdir,
    env: childEnv(env),
    input,
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const stdout = r.stdout ?? '';
  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = null;
  }
  return {
    code: r.status,
    json: parsed,
    stdout,
    stderr: r.stderr ?? '',
    signal: r.signal ?? null,
    spawnError: r.error ? String(r.error.message ?? r.error) : null,
    args: full,
  };
}

/**
 * 给一棵目录树拍“内容快照”：每个目录记一行 `d <相对路径>`，每个普通文件记一行 `f <相对路径> <sha256>`，
 * 符号链接记 `l <相对路径> -> <目标>`；按字典序排好。不跟随符号链接。目录不存在时返回 []。
 * 用来断言某条命令“不修改任何文件”（新建、删除、改内容都会让快照不同）。
 */
export function snapshotTree(dir) {
  const top = assertInTmp(dir);
  if (!fs.existsSync(top)) return [];
  const out = [];
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      const full = path.join(d, ent.name);
      if (ent.isSymbolicLink()) out.push(`l ${r} -> ${fs.readlinkSync(full)}`);
      else if (ent.isDirectory()) {
        out.push(`d ${r}`);
        walk(full, r);
      } else if (ent.isFile()) out.push(`f ${r} ${sha256(fs.readFileSync(full))}`);
      else out.push(`? ${r}`);
    }
  };
  if (fs.statSync(top).isDirectory()) walk(top, '');
  else out.push(`f . ${sha256(fs.readFileSync(top))}`);
  return out.sort();
}

/** 两份 snapshotTree 结果的差异说明（多出、缺少的行）；没有差异时返回空字符串。 */
export function treeDiff(before, after) {
  const a = new Set(before);
  const b = new Set(after);
  const added = after.filter((x) => !a.has(x));
  const removed = before.filter((x) => !b.has(x));
  if (added.length === 0 && removed.length === 0) return '';
  return [
    ...added.slice(0, 20).map((x) => `  + ${x}`),
    ...removed.slice(0, 20).map((x) => `  - ${x}`),
  ].join('\n');
}
