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
import { spawnSync } from 'node:child_process';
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
 * - 去掉外面带进来的 ENG_*、GIT_*、CLAUDE_CODE_SESSION_ID，避免真实环境干扰；
 * - 隔离全局 / 系统 Git 配置，并阻止 Git 向临时目录之上寻找仓库；
 * - NODE_USE_SYSTEM_CA=0；
 * - 再叠加默认的 ENG_* 与单次调用的覆盖（值为 undefined / null 表示删除该变量）。
 */
export function childEnv(overrides = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('ENG_') || k.startsWith('GIT_')) continue;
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
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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
