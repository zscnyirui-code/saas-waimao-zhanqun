// tools/eng/tests/eng11-review-fixes.test.mjs
//
// ENG-11 代码审查修复项的独立验收测试（J2-03）。
// 测试作者不负责实现，本文件只通过黑盒 CLI、临时仓库与只读检查验证以下 5 组契约：
//   1. collab.mjs lock-tests 防护（符号链接逃逸、其余 .gitignore 路径、缺 --out 值）
//   2. Git 提交尾注防换行注入（--actor / ENG_ACTOR 含 \r/\n，ENG_COMMIT_TRAILER 纯空白）
//   3. tools/dev/check-snapshots.mjs 兼容 core.quotepath=true 中文路径与无父根提交 WIP
//   4. docs/engineering/ENG-STATE-SPEC.md 第 1 节与第 9 节契约同步
//   5. handoff-summary.mjs 最新检查点 note 含 \r?\n 时不跨行

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { at, childEnv, configRepo, describeRun, makeProject, okData } from './helpers.mjs';

const ENG_DIR = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = path.resolve(ENG_DIR, '..', '..');

const NO_AGY = Object.freeze({
  ANTIGRAVITY_LS_ADDRESS: undefined,
  ANTIGRAVITY_PROJECT_ID: undefined,
});

const SAMPLE_TEST = "import assert from 'node:assert/strict';\nassert.equal(1, 1);\n";

function tmpRoot(t, opts = { git: false, init: false }) {
  const p = makeProject(opts);
  t.after(() => p.cleanup());
  return p;
}

async function importEng(rel, names) {
  const file = path.join(ENG_DIR, rel);
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (e) {
    assert.fail(`无法加载 tools/eng/${rel}：${e?.message ?? e}`);
  }
  for (const n of names) {
    assert.equal(typeof mod[n], 'function', `tools/eng/${rel} 应导出函数 ${n}`);
  }
  return mod;
}

function collabProject(t) {
  const p = tmpRoot(t, { git: true, init: false });
  fs.mkdirSync(p.abs('tools/eng'), { recursive: true });
  fs.copyFileSync(path.join(ENG_DIR, 'collab.mjs'), p.abs('tools/eng/collab.mjs'));
  fs.cpSync(path.join(ENG_DIR, 'lib'), p.abs('tools/eng/lib'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, '.gitignore'), p.abs('.gitignore'));
  p.write('tests/sample.test.mjs', SAMPLE_TEST);
  return p;
}

function runCollab(p, args) {
  const r = spawnSync(process.execPath, [p.abs('tools/eng/collab.mjs'), ...args], {
    cwd: p.root,
    env: childEnv(),
    encoding: 'utf8',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  return {
    code: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    signal: r.signal ?? null,
    spawnError: r.error?.message ?? null,
  };
}

function collabInfo(r, args) {
  return [
    '',
    `  命令: collab.mjs ${args.join(' ')}`,
    `  退出码: ${r.code}${r.signal ? `（信号 ${r.signal}）` : ''}${r.spawnError ? `（启动失败 ${r.spawnError}）` : ''}`,
    `  stdout: ${r.stdout.trim().slice(-1500) || '（空）'}`,
    `  stderr: ${r.stderr.trim().slice(-1500) || '（空）'}`,
  ].join('\n');
}

function assertLockTestsRefused(p, out, { json = false, forbiddenTarget = null } = {}) {
  const args = ['lock-tests', 'tests/sample.test.mjs', '--out', out, ...(json ? ['--json'] : [])];
  const r = runCollab(p, args);
  assert.notEqual(r.code, 0, `lock-tests --out ${out} 应拒绝并退出码非 0${collabInfo(r, args)}`);
  assert.ok(r.code !== null, `collab.mjs 应正常报错退出而非被信号终止${collabInfo(r, args)}`);
  if (json) {
    let doc = null;
    try {
      doc = JSON.parse(r.stdout);
    } catch {
      doc = null;
    }
    assert.ok(doc && doc.ok === false, `--json 被拒绝时 stdout 应输出 ok:false${collabInfo(r, args)}`);
  }
  const resolved = path.isAbsolute(out) ? out : path.resolve(p.root, out);
  assert.ok(!fs.existsSync(resolved), `被拒绝时不应写出目标文件 ${out}${collabInfo(r, args)}`);
  if (forbiddenTarget) {
    assert.ok(!fs.existsSync(forbiddenTarget), `被拒绝时不应通过符号链接写出 ${forbiddenTarget}${collabInfo(r, args)}`);
  }
  return r;
}

// ---------------------------------------------------------------------------
// 1. collab.mjs lock-tests 防护
// ---------------------------------------------------------------------------

describe('1. collab.mjs lock-tests 防护', () => {
  it('1.1 拒绝指向 .eng/runtime/ 的符号链接路径作为 --out', (t) => {
    const p = collabProject(t);
    fs.mkdirSync(p.abs('.eng/runtime'), { recursive: true });
    fs.mkdirSync(p.abs('.eng/test-locks'), { recursive: true });
    fs.symlinkSync(p.abs('.eng/runtime'), p.abs('.eng/test-locks/link-runtime'));
    fs.symlinkSync(p.abs('.eng/runtime'), p.abs('rt-link'));

    assertLockTestsRefused(p, '.eng/test-locks/link-runtime/a-tests.json', {
      forbiddenTarget: p.abs('.eng/runtime/a-tests.json'),
    });
    assertLockTestsRefused(p, 'rt-link/b-tests.json', {
      forbiddenTarget: p.abs('.eng/runtime/b-tests.json'),
    });
  });

  it('1.2 拒绝指向仓库外目录的符号链接路径作为 --out', (t) => {
    const p = collabProject(t);
    const outsideDir = p.scratch('outside-dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(p.abs('.eng/test-locks'), { recursive: true });
    fs.symlinkSync(outsideDir, p.abs('.eng/test-locks/link-outside'));
    fs.symlinkSync(outsideDir, p.abs('outside-link'));

    assertLockTestsRefused(p, '.eng/test-locks/link-outside/a-tests.json', {
      forbiddenTarget: path.join(outsideDir, 'a-tests.json'),
    });
    assertLockTestsRefused(p, 'outside-link/b-tests.json', {
      forbiddenTarget: path.join(outsideDir, 'b-tests.json'),
    });
  });

  it('1.3 拒绝其他被 .gitignore 忽略的 --out 路径（.eng/locks、.eng/quarantine、.eng/test-locks/*.log）', (t) => {
    const p = collabProject(t);
    for (const ignoredOut of ['.eng/locks/a.json', '.eng/quarantine/a.json', '.eng/test-locks/a.log']) {
      assertLockTestsRefused(p, ignoredOut);
      assertLockTestsRefused(p, ignoredOut, { json: true });
    }

    // 对照：合法路径 .eng/test-locks/valid-tests.json 仍应正常写出
    const okArgs = ['lock-tests', 'tests/sample.test.mjs', '--out', '.eng/test-locks/valid-tests.json'];
    const okRes = runCollab(p, okArgs);
    assert.equal(okRes.code, 0, `合法路径应成功${collabInfo(okRes, okArgs)}`);
    assert.ok(p.exists('.eng/test-locks/valid-tests.json'));
  });

  it('1.4 lock-tests <file> --out 漏掉 --out 参数值时以非 0 退出码报错', (t) => {
    const p = collabProject(t);
    const args = ['lock-tests', 'tests/sample.test.mjs', '--out'];
    const r = runCollab(p, args);
    assert.notEqual(r.code, 0, `漏掉 --out 参数值时应报错退出${collabInfo(r, args)}`);
    assert.ok(r.code !== null, `collab.mjs 应正常退出${collabInfo(r, args)}`);
    assert.ok(r.stderr.trim().length > 0, `漏掉 --out 参数值时应在 stderr 输出错误说明${collabInfo(r, args)}`);

    const jsonArgs = ['lock-tests', 'tests/sample.test.mjs', '--out', '--json'];
    const jr = runCollab(p, jsonArgs);
    assert.notEqual(jr.code, 0, `带 --json 且漏掉 --out 参数值时应报错退出${collabInfo(jr, jsonArgs)}`);
    let doc = null;
    try {
      doc = JSON.parse(jr.stdout);
    } catch {
      doc = null;
    }
    assert.ok(doc && doc.ok === false, `--json 时应返回 ok:false${collabInfo(jr, jsonArgs)}`);
  });
});

// ---------------------------------------------------------------------------
// 2. Git 提交尾注防换行注入（util.mjs + checkpoint.mjs）
// ---------------------------------------------------------------------------

const ACTOR_ENV_KEYS = ['ENG_ACTOR', 'ANTIGRAVITY_LS_ADDRESS', 'ANTIGRAVITY_PROJECT_ID', 'CLAUDE_CODE_SESSION_ID'];

function withActorEnv(vars, fn) {
  const saved = Object.fromEntries(ACTOR_ENV_KEYS.map((k) => [k, process.env[k]]));
  try {
    for (const k of ACTOR_ENV_KEYS) {
      const v = Object.hasOwn(vars, k) ? vars[k] : undefined;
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

function assertNoTrailerInjection(t, { args = [], env = {}, label }) {
  const p = tmpRoot(t, { git: true, init: true });
  const headBefore = p.git(['rev-parse', 'HEAD']).stdout.trim();
  p.write('work/item.txt', `change ${crypto.randomUUID()}\n`);

  const res = p.run(['checkpoint', 'save', '--note', '防注入测试', '--commit', ...args], {
    env: { ENG_NOW: at(5), ...NO_AGY, ...env },
  });

  if (res.code !== 0) {
    assert.ok(res.code !== null, `${label}：应正常报错退出而非被信号终止${describeRun(res)}`);
    assert.equal(res.json?.ok, false, `${label}：拒绝时 --json 应返回 ok:false${describeRun(res)}`);
    assert.equal(p.git(['rev-parse', 'HEAD']).stdout.trim(), headBefore, `${label}：被拒绝时不应产生新提交`);
    return;
  }

  const data = okData(res, label);
  if (data.commit === null) {
    assert.ok(
      typeof data.checkpoint?.git?.write_error === 'string' && data.checkpoint.git.write_error.length > 0,
      `${label}：未生成提交时应记录 write_error${describeRun(res)}`,
    );
    assert.equal(p.git(['rev-parse', 'HEAD']).stdout.trim(), headBefore, `${label}：Git 写入被拒时不应产生新提交`);
    return;
  }

  assert.match(String(data.commit), /^[0-9a-f]{40}$/, `${label}：提交哈希应合法${describeRun(res)}`);
  const msg = p.git(['log', '-1', '--format=%B', data.commit]).stdout;
  const lines = msg.split(/\r?\n/).map((l) => l.trimEnd());
  assert.ok(
    !lines.some((l) => /^Co-Authored-By:/i.test(l)),
    `${label}：绝不能在提交信息里注入伪造的第二行 trailer，实际：\n${msg}`,
  );
  const trailers = p.git(['log', '-1', '--format=%(trailers)', data.commit]).stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  assert.equal(trailers.length, 1, `${label}：只应有一行 Eng-Actor trailer，实际 trailers：\n${trailers.join('\n')}`);
  assert.match(trailers[0], /^Eng-Actor:/, `${label}：唯一 trailer 应以 Eng-Actor: 开头，实际：${trailers[0]}`);
}

describe('2. Git 提交尾注防换行注入（util.mjs + checkpoint.mjs）', () => {
  it('2.1 util.mjs actorId 对含 \\n / \\r 的 --actor 或 ENG_ACTOR 拒绝或剥离换行', async () => {
    const { actorId } = await importEng('lib/util.mjs', ['actorId']);
    const checks = [
      () => actorId({ actor: 'gemini\nCo-Authored-By: Fake <f@x>' }),
      () => withActorEnv({ ENG_ACTOR: 'gemini\r\nCo-Authored-By: Fake <f@x>' }, () => actorId({})),
      () => withActorEnv({ ENG_ACTOR: 'gemini\rCo-Authored-By: Fake <f@x>' }, () => actorId({})),
    ];
    for (const runCheck of checks) {
      let thrown = false;
      let val = null;
      try {
        val = runCheck();
      } catch {
        thrown = true;
      }
      if (!thrown) {
        assert.equal(typeof val, 'string', 'actorId 未抛错时应返回字符串');
        assert.ok(!/[\r\n]/.test(val), `actorId 返回值不得包含换行或回车符，实际：${JSON.stringify(val)}`);
      }
    }
  });

  it('2.2 checkpoint save --commit 对含 \\n / \\r 的 --actor 绝不产生伪造的第二行 trailer', (t) => {
    assertNoTrailerInjection(t, {
      args: ['--actor', 'gemini\nCo-Authored-By: Fake <f@x>'],
      label: '--actor 含 \\n',
    });
  });

  it('2.3 checkpoint save --commit 对含 \\r\\n / \\r 的 ENG_ACTOR 绝不产生伪造的第二行 trailer', (t) => {
    assertNoTrailerInjection(t, {
      env: { ENG_ACTOR: 'gemini\r\nCo-Authored-By: Fake <f@x>' },
      label: 'ENG_ACTOR 含 \\r\\n',
    });
    assertNoTrailerInjection(t, {
      env: { ENG_ACTOR: 'gemini\rCo-Authored-By: Fake <f@x>' },
      label: 'ENG_ACTOR 含 \\r',
    });
  });

  it('2.4 ENG_COMMIT_TRAILER="   \\n  "（纯空白）时不产生空白尾注行', (t) => {
    for (const verbatim of [true, false]) {
      const p = tmpRoot(t, { git: true, init: true });
      if (verbatim) p.git(['config', 'commit.cleanup', 'verbatim']);
      okData(
        p.run(['project', 'set', '--commit-trailer', 'Co-Authored-By: Claude <c@example.invalid>'], {
          env: { ENG_NOW: at(1) },
        }),
        '准备：设置 commit_trailer',
      );
      p.write('work/item.txt', `change ${crypto.randomUUID()}\n`);
      const res = p.run(['checkpoint', 'save', '--note', '空白尾注测试', '--commit', '--actor', 'claude'], {
        env: { ENG_NOW: at(5), ...NO_AGY, ENG_COMMIT_TRAILER: '   \n  ' },
      });
      const data = okData(res, `ENG_COMMIT_TRAILER 纯空白（verbatim=${verbatim}）`);
      assert.equal(data.checkpoint?.git?.write_error ?? null, null, `Git 写入不应失败${describeRun(res)}`);
      assert.match(String(data.commit ?? ''), /^[0-9a-f]{40}$/);

      const msg = p.git(['log', '-1', '--format=%B', data.commit]).stdout;
      const bodyLines = msg.replace(/\n+$/, '').split('\n');
      assert.deepEqual(
        bodyLines,
        [`checkpoint(${data.checkpoint.id}): 空白尾注测试`, '', 'Eng-Actor: claude'],
        `纯空白 ENG_COMMIT_TRAILER 不应留下空白尾注行（verbatim=${verbatim}），实际：\n${JSON.stringify(msg)}`,
      );
      assert.ok(!/Co-Authored-By:/i.test(msg), 'ENG_COMMIT_TRAILER 为空白时不应回退加上项目默认 Co-Authored-By');
    }
  });
});

// ---------------------------------------------------------------------------
// 3. tools/dev/check-snapshots.mjs 中文路径与根提交兼容
// ---------------------------------------------------------------------------

function setupSnapshotRepo(t, { gitInit = true } = {}) {
  const p = tmpRoot(t, { git: gitInit, init: false });
  if (!gitInit) {
    p.git(['init', '-q', '-b', 'main']);
    configRepo(p.root);
  }
  p.git(['config', 'core.quotepath', 'true']);
  fs.mkdirSync(p.abs('tools/dev'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'tools/dev/check-snapshots.mjs'), p.abs('tools/dev/check-snapshots.mjs'));
  return p;
}

function runCheckSnapshots(p) {
  const r = spawnSync(process.execPath, [p.abs('tools/dev/check-snapshots.mjs')], {
    cwd: p.root,
    env: childEnv(),
    encoding: 'utf8',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  return {
    code: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    signal: r.signal ?? null,
    spawnError: r.error?.message ?? null,
  };
}

function createWipCommit(p, ref, { parent = null, filesToStage = null } = {}) {
  const tmpIdx = p.scratch(`wip-idx-${crypto.randomUUID()}`);
  const env = { GIT_INDEX_FILE: tmpIdx };
  if (parent) p.git(['read-tree', parent], { env });
  if (filesToStage) {
    for (const f of filesToStage) p.git(['add', f], { env });
  } else {
    p.git(['add', '-A'], { env });
  }
  const tree = p.git(['write-tree'], { env }).stdout.trim();
  const args = ['commit-tree', tree, '-m', `wip(${ref}): snapshot`];
  if (parent) args.push('-p', parent);
  const sha = p.git(args).stdout.trim();
  p.git(['update-ref', ref, sha]);
  return sha;
}

describe('3. tools/dev/check-snapshots.mjs 中文路径与根提交兼容', () => {
  it('3.1 core.quotepath=true 且含中文路径任务进度/卡.md 与正常父提交 WIP 快照时正常退出', (t) => {
    const p = setupSnapshotRepo(t, { gitInit: true });
    const head = p.git(['rev-parse', 'HEAD']).stdout.trim();
    p.write('任务进度/卡.md', '# 任务卡\n这是一段用于验证中文路径快照比较的测试正文内容\n');
    createWipCommit(p, 'refs/eng/wip/CP-000001', { parent: head, filesToStage: ['任务进度/卡.md'] });

    // 将同一文件提交到 main（不把临时复制的 tools/dev/check-snapshots.mjs 纳入提交）
    p.git(['add', '任务进度/卡.md']);
    p.git(['commit', '-q', '-m', 'add chinese card']);

    const r = runCheckSnapshots(p);
    assert.equal(r.code, 0, `check-snapshots.mjs 应正常退出 0，stderr：${r.stderr}\nstdout：${r.stdout}`);
    assert.match(r.stdout, /wip CP-000001：1 个文件 · 与 main 相同 1 .* 需人工看 0/, `输出应准确识别中文路径：\n${r.stdout}`);
  });

  it('3.2 core.quotepath=true 且中文路径内容在 main 已演进时 diff -U0 路径参数也兼容', (t) => {
    const p = setupSnapshotRepo(t, { gitInit: true });
    const head = p.git(['rev-parse', 'HEAD']).stdout.trim();
    const line1 = '这是一段超过八个字符的中文测试内容用来验证 diff 保留率';
    p.write('任务进度/卡.md', `# 任务卡\n${line1}\n`);
    createWipCommit(p, 'refs/eng/wip/CP-000002', { parent: head, filesToStage: ['任务进度/卡.md'] });

    p.write('任务进度/卡.md', `# 任务卡\n${line1}\n后续在 main 上又追加的一行中文内容\n`);
    p.git(['add', '任务进度/卡.md']);
    p.git(['commit', '-q', '-m', 'evolve chinese card']);

    const r = runCheckSnapshots(p);
    assert.equal(r.code, 0, `check-snapshots.mjs 应正常退出 0，stderr：${r.stderr}\nstdout：${r.stdout}`);
    assert.match(r.stdout, /wip CP-000002：1 个文件 · .* main 已演进且保留了改动 1 .* 需人工看 0/, `输出应识别保留改动：\n${r.stdout}`);
  });

  it('3.3 无父根提交的 WIP 快照（refs/eng/wip/*）与 core.quotepath=true 兼容且不崩溃', (t) => {
    const p = setupSnapshotRepo(t, { gitInit: false });
    p.write('任务进度/卡.md', '# 根提交任务卡\n无父提交的根快照中文路径内容行\n');
    const rootSha = createWipCommit(p, 'refs/eng/wip/CP-000001', {
      parent: null,
      filesToStage: ['任务进度/卡.md'],
    });
    assert.equal(
      p.git(['rev-list', '--parents', '-n', '1', 'refs/eng/wip/CP-000001']).stdout.trim(),
      rootSha,
      '准备：该 WIP 快照必须是没有父提交的根提交',
    );

    p.git(['add', '任务进度/卡.md']);
    p.git(['commit', '-q', '-m', 'initial commit on main']);

    const r = runCheckSnapshots(p);
    assert.equal(r.code, 0, `根提交 WIP 快照应兼容并退出 0，stderr：${r.stderr}\nstdout：${r.stdout}`);
    assert.match(r.stdout, /wip CP-000001：1 个文件 · 与 main 相同 1 .* 需人工看 0/, `根提交 WIP 应与 main 正常比对：\n${r.stdout}`);
  });
});

// ---------------------------------------------------------------------------
// 4. docs/engineering/ENG-STATE-SPEC.md 契约同步检查
// ---------------------------------------------------------------------------

function specSection(specText, num) {
  const startMatch = new RegExp(`^## ${num}\\.\\s`, 'm').exec(specText);
  assert.ok(startMatch, `ENG-STATE-SPEC.md 应包含第 ${num} 节`);
  const afterStart = specText.slice(startMatch.index);
  const nextMatch = new RegExp(`\\n## ${num + 1}\\.\\s`).exec(afterStart);
  return nextMatch ? afterStart.slice(0, nextMatch.index) : afterStart;
}

describe('4. docs/engineering/ENG-STATE-SPEC.md 契约同步检查', () => {
  it('4.1 第 1 节写明 Antigravity 环境（ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_PROJECT_ID → gemini）优先级', () => {
    const spec = fs.readFileSync(path.join(REPO_ROOT, 'docs/engineering/ENG-STATE-SPEC.md'), 'utf8');
    const sec1 = specSection(spec, 1);

    assert.ok(sec1.includes('ANTIGRAVITY_LS_ADDRESS'), '第 1 节应写明 ANTIGRAVITY_LS_ADDRESS');
    assert.ok(sec1.includes('ANTIGRAVITY_PROJECT_ID'), '第 1 节应写明 ANTIGRAVITY_PROJECT_ID');
    assert.ok(sec1.includes('gemini'), '第 1 节应写明 Antigravity 环境映射为 gemini');

    const actorLine = sec1.split('\n').find((l) => /操作者\s*actor/i.test(l));
    assert.ok(actorLine, '第 1 节应有“操作者 actor”规则行');

    const iFlag = actorLine.indexOf('--actor');
    const iEnv = actorLine.indexOf('ENG_ACTOR');
    const iAgy = actorLine.search(/ANTIGRAVITY_LS_ADDRESS|ANTIGRAVITY_PROJECT_ID|Antigravity|gemini/i);
    const iClaude = actorLine.indexOf('CLAUDE_CODE_SESSION_ID');
    const iCli = actorLine.lastIndexOf('cli');
    assert.ok(
      iFlag >= 0 && iEnv > iFlag && iAgy > iEnv && iClaude > iAgy && iCli > iClaude,
      `第 1 节 actor 优先级应为 --actor ＞ ENG_ACTOR ＞ Antigravity(gemini) ＞ CLAUDE_CODE_SESSION_ID ＞ cli，实际行：\n${actorLine}`,
    );
  });

  it('4.2 第 9 节写明 Eng-Actor 与 ENG_COMMIT_TRAILER 提交署名规则', () => {
    const spec = fs.readFileSync(path.join(REPO_ROOT, 'docs/engineering/ENG-STATE-SPEC.md'), 'utf8');
    const sec9 = specSection(spec, 9);

    assert.ok(sec9.includes('Eng-Actor'), '第 9 节应写明 Eng-Actor 提交署名规则');
    assert.ok(sec9.includes('ENG_COMMIT_TRAILER'), '第 9 节应写明 ENG_COMMIT_TRAILER 提交尾注规则');
    assert.match(sec9, /claude|commit_trailer|尾注|署名/, '第 9 节应说明提交署名与尾注规则');
  });
});

// ---------------------------------------------------------------------------
// 5. handoff-summary.mjs 备注换行折叠
// ---------------------------------------------------------------------------

describe('5. handoff-summary.mjs 备注换行折叠', () => {
  it('5.1 最新检查点 note 含 \\n 与 \\r\\n 时，最新检查点行不跨行且无残留 \\r', async (t) => {
    const stateSummary = await importEng('lib/handoff-summary.mjs', ['stateSummary']).then((m) => m.stateSummary);
    const p = tmpRoot(t);
    p.write(
      '.eng/state.json',
      JSON.stringify(
        {
          schema: 1,
          seq: 10,
          head: '0'.repeat(64),
          tasks: {},
          checkpoints: {
            'CP-000001': { id: 'CP-000001', saved_at: '2026-11-28T09:00:00.000Z', note: '较早的检查点' },
            'CP-000002': {
              id: 'CP-000002',
              saved_at: '2026-11-28T10:00:00.000Z',
              note: '第一行进度\n第二行详情\r\n第三行收尾',
            },
          },
        },
        null,
        2,
      ),
    );

    const out = stateSummary(p.root);
    assert.ok(!out.includes('\r'), `stateSummary 输出不应包含 \\r，实际：${JSON.stringify(out)}`);
    const lines = out.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, `仅检查点且 note 含换行时应只输出 1 行，实际：\n${out}`);
    assert.ok(lines[0].startsWith('最新检查点：CP-000002 2026-11-28T10:00 '), `行首格式不对：${lines[0]}`);
    for (const part of ['第一行进度', '第二行详情', '第三行收尾']) {
      assert.ok(lines[0].includes(part), `折叠后应在单行里保留「${part}」，实际：${lines[0]}`);
    }
  });

  it('5.2 有任务且超长多行 note 含 \\r?\\n 时仍只占一行并正常截断', async (t) => {
    const stateSummary = await importEng('lib/handoff-summary.mjs', ['stateSummary']).then((m) => m.stateSummary);
    const p = tmpRoot(t);
    const longMultilineNote = '甲乙丙丁戊己庚辛壬癸\n子丑寅卯辰巳午未申酉\r\n一二三四五六七八九十\n赵钱孙李周吴郑王冯陈\r\n超长尾巴ABCDE1234567890';
    p.write(
      '.eng/state.json',
      JSON.stringify(
        {
          schema: 1,
          seq: 20,
          head: '0'.repeat(64),
          tasks: {
            'ENG-11': { id: 'ENG-11', status: 'in_progress', claimed_by: 'gemini-lead' },
          },
          checkpoints: {
            'CP-000003': {
              id: 'CP-000003',
              saved_at: '2026-11-28T11:30:00.000Z',
              note: longMultilineNote,
            },
          },
        },
        null,
        2,
      ),
    );

    const out = stateSummary(p.root);
    assert.ok(!out.includes('\r'), `stateSummary 输出不应包含 \\r，实际：${JSON.stringify(out)}`);
    const lines = out.split('\n').filter(Boolean);
    assert.equal(lines.length, 2, `应恰有进行中与最新检查点共 2 行，实际：\n${out}`);
    assert.ok(lines[0].startsWith('进行中：ENG-11 ←gemini-lead'));
    assert.ok(lines[1].startsWith('最新检查点：CP-000003 2026-11-28T11:30 '));
    assert.ok(lines[1].endsWith('…'), `超长多行备注折叠后仍应截断并带省略号：${lines[1]}`);
    assert.ok(!lines[1].includes('超长尾巴'), `第 40 字之后的内容不应留在该行：${lines[1]}`);
  });
});
