// tools/eng/tests/eng13-conductor-safety3.test.mjs
//
// ENG-13 调度器 · 第 15.9 节（v1.4）安全检查 safety.mjs：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 15.9 节前半部分的三个函数
//   extraGateViolations、exitCallViolations、lockedTestViolations，
// 以及 exitCallViolations 引用的第 15.5 节 isTestPath 定义与 diff 头解析约定。
// 15.9 编号 16–21 是 CLI 不变式，不单测。
// 约定：
// - 规格没规定返回数组的顺序时，一律排序后比较。
// - 用命名空间导入：函数尚未导出时各用例单独失败，而不是整个文件加载失败。
// - 规格有歧义的地方（见文件末尾注释）不测死。

import test from 'node:test';
import assert from 'node:assert/strict';

import * as safety from '../conductor/safety.mjs';

function fn(name) {
  const f = safety[name];
  assert.equal(typeof f, 'function', `safety.mjs 应导出函数 ${name}`);
  return f;
}
const byPathRule = (a, b) => (a.path + '\u0000' + a.rule).localeCompare(b.path + '\u0000' + b.rule);
const sorted = (v) => [...v].sort(byPathRule);
const v = (path, rule) => ({ path, rule });

// ---------------------------------------------------------------------------
// extraGateViolations
// ---------------------------------------------------------------------------

const extra = (changed) => fn('extraGateViolations')({ changed });

test('extraGateViolations：缺省参数与空输入返回空数组', () => {
  const f = fn('extraGateViolations');
  assert.deepEqual(f({}), []);
  assert.deepEqual(f({ changed: [] }), []);
});

test('extraGateViolations：unsafe-path 对控制字符、双引号、反斜杠逐一报出', () => {
  const paths = [
    'docs/a\tb.md', // 0x09
    'docs/a\nb.md', // 0x0a
    'src/x\ry.mjs', // 0x0d
    'a\u0000b', // 0x00
    'packages/core/deep/dir/x\u001fy.ts', // 0x1f，深层目录
    'x\u007fy.txt', // 0x7f
    'docs/中文\u0001说明.md', // 中文路径 + 控制字符
    'docs/中文/a\u001b[31m.md', // ESC
    'a"b.md',
    'sub/dir/"quoted".txt',
    'a\\b.md',
    'deep/a/b/c\\d.mjs',
  ];
  for (const p of paths) {
    assert.deepEqual(extra([p]), [v(p, 'unsafe-path')], `应报 unsafe-path：${JSON.stringify(p)}`);
  }
});

test('extraGateViolations：普通路径、空格、中文路径不报 unsafe-path', () => {
  const paths = [
    'docs/中文.md',
    'docs/中文目录/说明 文档.md',
    'a b c.md', // 空格是 0x20，不小于 0x20
    "it's.md",
    'packages/core/src/index.ts',
    'apps/admin/~tmp/a-b_c.d.ts',
  ];
  for (const p of paths) {
    assert.deepEqual(extra([p]), [], `不应报：${JSON.stringify(p)}`);
  }
});

test('extraGateViolations：agent-config 命中任意深度的四个指令文件', () => {
  const paths = [
    'CLAUDE.md',
    'AGENTS.md',
    'GEMINI.md',
    '.mcp.json',
    'docs/CLAUDE.md',
    'packages/core/AGENTS.md',
    'apps/admin/src/deep/GEMINI.md',
    'a/b/c/d/.mcp.json',
    '中文目录/CLAUDE.md',
  ];
  for (const p of paths) {
    assert.deepEqual(extra([p]), [v(p, 'agent-config')], `应报 agent-config：${p}`);
  }
});

test('extraGateViolations：agent-config 命中任意一段目录名是 .claude/.agents/.gemini/.codex 的路径', () => {
  const paths = [
    '.claude/settings.json',
    '.claude/agents/test-author.md',
    '.agents/skills/x/SKILL.md',
    '.gemini/settings.json',
    '.codex/config.toml',
    'apps/web/.claude/settings.local.json',
    'packages/x/y/.agents/a.md',
    'deep/a/b/.gemini/c/d/e.json',
    'z/.codex/prompts/p.md',
  ];
  for (const p of paths) {
    assert.deepEqual(extra([p]), [v(p, 'agent-config')], `应报 agent-config：${p}`);
  }
});

test('extraGateViolations：agent-config 的反例不报', () => {
  const paths = [
    'docs/CLAUDE.md.bak',
    'myCLAUDE.md',
    'docs/myAGENTS.md',
    'AGENTS.md.orig',
    'GEMINI.mdx',
    'x.mcp.json',
    '.mcp.json.bak',
    '.claudeX/a',
    'a.claude/b',
    '.agentsrc/x',
    'x.gemini/y',
    '.codex2/a',
    'docs/agents/x.md',
    'docs/claude/x.md',
    'tools/eng/tests/claude.test.mjs',
  ];
  for (const p of paths) {
    assert.deepEqual(extra([p]), [], `不应报：${p}`);
  }
});

test('extraGateViolations：git-attributes 命中任意深度的 .gitattributes、.gitmodules', () => {
  const paths = ['.gitattributes', '.gitmodules', 'packages/core/.gitattributes', 'a/b/c/.gitmodules', '中文/.gitattributes'];
  for (const p of paths) {
    assert.deepEqual(extra([p]), [v(p, 'git-attributes')], `应报 git-attributes：${p}`);
  }
});

test('extraGateViolations：git-attributes 的反例不报', () => {
  const paths = ['.gitignore', '.gitattributes.bak', 'my.gitattributes', '.gitmodules~', 'x.gitmodules', 'docs/gitattributes.md'];
  for (const p of paths) {
    assert.deepEqual(extra([p]), [], `不应报：${p}`);
  }
});

test('extraGateViolations：一个路径同时命中多条规则时各报一次', () => {
  const a = '.claude/a"b.json'; // agent-config + unsafe-path
  const b = 'x/.agents/.gitattributes'; // agent-config + git-attributes
  const c = 'deep/.codex/中文\t/.gitmodules'; // 三条都中
  const d = 'docs\\CLAUDE.md'; // 反斜杠不是目录分隔符，但文件名段仍是 CLAUDE.md 之外的东西：只断言含 unsafe-path
  assert.deepEqual(sorted(extra([a])), sorted([v(a, 'agent-config'), v(a, 'unsafe-path')]));
  assert.deepEqual(sorted(extra([b])), sorted([v(b, 'agent-config'), v(b, 'git-attributes')]));
  assert.deepEqual(
    sorted(extra([c])),
    sorted([v(c, 'agent-config'), v(c, 'git-attributes'), v(c, 'unsafe-path')]),
  );
  const rd = extra([d]);
  assert.ok(
    rd.some((x) => x.path === d && x.rule === 'unsafe-path'),
    '含反斜杠的路径至少要报 unsafe-path',
  );
});

test('extraGateViolations：同一路径同一规则只报一次（重复出现也去重），多个路径各自报', () => {
  const a = 'CLAUDE.md';
  const b = 'a/.gitmodules';
  const c = 'x"y';
  const got = extra([a, a, b, 'docs/中文.md', b, c, a, c, 'src/ok.mjs']);
  assert.deepEqual(sorted(got), sorted([v(a, 'agent-config'), v(b, 'git-attributes'), v(c, 'unsafe-path')]));
});

// ---------------------------------------------------------------------------
// exitCallViolations
// ---------------------------------------------------------------------------

const exitV = (diff) => fn('exitCallViolations')({ diff });

/** 修改一个已有文件的统一差异；lines 是 hunk 内的行（已带 + / - / 空格 前缀）。 */
function modDiff(path, lines) {
  return [
    `diff --git a/${path} b/${path}`,
    'index 1111111..2222222 100644',
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${lines.length} +1,${lines.length} @@`,
    ...lines,
  ].join('\n');
}
/** 新增文件的统一差异。 */
function newDiff(path, lines) {
  return [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    'index 0000000..3333333',
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
  ].join('\n');
}
/** 删除文件的统一差异。 */
function delDiff(path, lines) {
  return [
    `diff --git a/${path} b/${path}`,
    'deleted file mode 100644',
    'index 4444444..0000000',
    `--- a/${path}`,
    '+++ /dev/null',
    `@@ -1,${lines.length} +0,0 @@`,
    ...lines.map((l) => `-${l}`),
  ].join('\n');
}
const join = (...parts) => parts.join('\n') + '\n';

test('exitCallViolations：缺省参数与空差异返回空数组', () => {
  const f = fn('exitCallViolations');
  assert.deepEqual(f({}), []);
  assert.deepEqual(f({ diff: '' }), []);
});

test('exitCallViolations：非测试文件新增行含 process.exit( 报 process-exit', () => {
  const p = 'packages/core/src/index.mjs';
  const d = join(modDiff(p, [' const a = 1;', '+process.exit(0);', ' export default a;']));
  assert.deepEqual(exitV(d), [v(p, 'process-exit')]);
});

test('exitCallViolations：process.reallyExit( 与 process.abort( 同样报', () => {
  const p1 = 'src/a.mjs';
  const p2 = 'src/b.mjs';
  assert.deepEqual(exitV(join(modDiff(p1, ['+  process.reallyExit(1)']))), [v(p1, 'process-exit')]);
  assert.deepEqual(exitV(join(modDiff(p2, ['+if (x) process.abort();']))), [v(p2, 'process-exit')]);
});

test('exitCallViolations：点号与括号之间有空白也报', () => {
  const cases = [
    '+process.exit (1)',
    '+process. exit(1)',
    '+process.\texit\t(1)',
    '+process.  reallyExit  (1)',
    '+process. abort ()',
  ];
  for (const line of cases) {
    const p = 'lib/run.mjs';
    assert.deepEqual(exitV(join(modDiff(p, [line]))), [v(p, 'process-exit')], `应报：${JSON.stringify(line)}`);
  }
});

test('exitCallViolations：process 与点号之间有空白（process . exit (）也报', () => {
  // 委托方明确要求覆盖；规格原文“点号与括号之间允许空白”，此条是否覆盖点号之前的空白见文末歧义 1。
  const p = 'lib/space.mjs';
  assert.deepEqual(exitV(join(modDiff(p, ['+process . exit (1)']))), [v(p, 'process-exit')]);
});

test('exitCallViolations：新增文件里的调用报', () => {
  const p = 'tools/eng/conductor/evil.mjs';
  assert.deepEqual(exitV(join(newDiff(p, ['// 导入即退出', 'process.exit(0);']))), [v(p, 'process-exit')]);
});

test('exitCallViolations：删除行与上下文行不报', () => {
  const p = 'src/keep.mjs';
  const d = join(
    modDiff(p, ['-process.exit(1);', ' process.exit(2);', ' process.abort();', '-process.reallyExit(3)', '+const ok = 1;']),
  );
  assert.deepEqual(exitV(d), []);
});

test('exitCallViolations：process.exitCode 赋值与不带括号的引用不报', () => {
  const p = 'src/code.mjs';
  const d = join(
    modDiff(p, ['+process.exitCode = 1;', '+const e = process.exit;', '+process.on("exit", () => {});', '+// 退出码交给 exitCode']),
  );
  assert.deepEqual(exitV(d), []);
});

test('exitCallViolations：测试文件（isTestPath 为真）里新增的调用不报', () => {
  const testPaths = [
    'tools/eng/tests/x.test.mjs',
    'packages/core/test/helper.mjs',
    'packages/core/src/__tests__/a.ts',
    'packages/core/fixtures/exit.mjs',
    'tests/e2e/run.mjs',
    'test/run.mjs',
    'packages/core/src/a.test.ts',
    'apps/web/src/b.spec.js',
    '.eng/test-locks/locks-x-tests.json',
  ];
  for (const p of testPaths) {
    assert.deepEqual(exitV(join(modDiff(p, ['+process.exit(1);']))), [], `测试文件不应报：${p}`);
  }
});

test('exitCallViolations：删除的文件（+++ /dev/null）不报，后面紧跟的文件照常判断', () => {
  const gone = 'src/gone.mjs';
  const keep = 'src/keep.mjs';
  assert.deepEqual(exitV(join(delDiff(gone, ['process.exit(1);', 'process.abort();']))), []);
  const d = join(delDiff(gone, ['process.exit(1);']), modDiff(keep, ['+process.exit(2);']));
  assert.deepEqual(exitV(d), [v(keep, 'process-exit')]);
});

test('exitCallViolations：同一文件多处调用（含多个 hunk）只报一次', () => {
  const p = 'src/many.mjs';
  const d = join(
    modDiff(p, ['+process.exit(1);', '+process.abort();', ' x();', '+process.reallyExit(2);']),
    '@@ -20,2 +21,3 @@',
    ' y();',
    '+process.exit(9);',
  );
  assert.deepEqual(exitV(d), [v(p, 'process-exit')]);
});

test('exitCallViolations：多个文件各报一次，干净文件与测试文件不报', () => {
  const a = 'packages/a/src/index.mjs';
  const b = 'packages/b/lib/中文模块.mjs';
  const clean = 'packages/c/src/ok.mjs';
  const t = 'packages/a/tests/a.test.mjs';
  const d = join(
    modDiff(a, ['+process.exit(1);']),
    modDiff(clean, ['+const z = 1;', '-process.exit(1);']),
    modDiff(t, ['+process.exit(1);']),
    newDiff(b, ['process.abort()']),
  );
  assert.deepEqual(sorted(exitV(d)), sorted([v(a, 'process-exit'), v(b, 'process-exit')]));
});

test('exitCallViolations：文件名取 diff --git 头里 b/ 之后的部分，改名时用新路径', () => {
  // 从测试目录改名到非测试目录：按新路径（非测试）判断，应报，且报新路径。
  const d = join(
    'diff --git a/tests/helper.mjs b/src/helper.mjs',
    'similarity index 90%',
    'rename from tests/helper.mjs',
    'rename to src/helper.mjs',
    'index 1111111..2222222 100644',
    '--- a/tests/helper.mjs',
    '+++ b/src/helper.mjs',
    '@@ -1 +1,2 @@',
    ' const a = 1;',
    '+process.exit(0);',
  );
  assert.deepEqual(exitV(d), [v('src/helper.mjs', 'process-exit')]);
});

test('exitCallViolations：有 +++ b/<路径> 时以它为准', () => {
  // diff --git 头与 +++ 头不一致时，以 +++ 头为准。
  const toTest = join(
    'diff --git a/src/x.mjs b/src/x.mjs',
    '--- a/src/x.mjs',
    '+++ b/tests/x.mjs',
    '@@ -1 +1,2 @@',
    ' a();',
    '+process.exit(1);',
  );
  assert.deepEqual(exitV(toTest), [], '+++ 头指向测试文件，不应报');
  const toSrc = join(
    'diff --git a/tests/y.mjs b/tests/y.mjs',
    '--- a/tests/y.mjs',
    '+++ b/src/y.mjs',
    '@@ -1 +1,2 @@',
    ' a();',
    '+process.exit(1);',
  );
  assert.deepEqual(exitV(toSrc), [v('src/y.mjs', 'process-exit')], '+++ 头指向非测试文件，应报 +++ 头的路径');
});

test('exitCallViolations：只有模式变更、没有新增行的差异不报', () => {
  // 只有 diff --git 头与模式行，没有 hunk。
  const p = 'src/only-header.mjs';
  const d = join(`diff --git a/${p} b/${p}`, 'old mode 100644', 'new mode 100755');
  assert.deepEqual(exitV(d), []);
});

// ---------------------------------------------------------------------------
// lockedTestViolations
// ---------------------------------------------------------------------------

const locked = (args) => fn('lockedTestViolations')(args);
const LOCKED = ['tools/eng/tests/eng13-conductor-safety2.test.mjs', 'packages/core/tests/tenancy.test.ts'];
const MANIFESTS = ['.eng/test-locks/locks-eng13-safety2-tests.json', '.eng/test-locks/locks-tenancy-tests.json', '.eng/test-locks/locks-eng13-tests.json'];

test('lockedTestViolations：缺省参数与空改动返回空数组', () => {
  assert.deepEqual(locked({ role: 'implement', taskId: 'ENG-13' }), []);
  assert.deepEqual(locked({ role: 'test', taskId: 'ENG-13', changed: [], lockedPaths: LOCKED, manifests: MANIFESTS }), []);
});

test('lockedTestViolations：other-locked-test 对任何角色都报改动了的锁定测试', () => {
  for (const role of ['test', 'implement', 'review']) {
    const got = locked({
      role,
      taskId: 'ENG-13',
      changed: [LOCKED[0], 'tools/eng/tests/new.test.mjs', 'src/a.mjs', LOCKED[1]],
      lockedPaths: LOCKED,
      manifests: MANIFESTS,
    });
    assert.deepEqual(
      sorted(got),
      sorted([v(LOCKED[0], 'other-locked-test'), v(LOCKED[1], 'other-locked-test')]),
      `角色 ${role}`,
    );
  }
});

test('lockedTestViolations：other-locked-test 反例：未锁定的测试与前缀相似的路径不报', () => {
  const got = locked({
    role: 'implement',
    taskId: 'ENG-13',
    changed: [
      'tools/eng/tests/eng13-conductor-safety2.test.mjs.bak',
      'x/tools/eng/tests/eng13-conductor-safety2.test.mjs',
      'packages/core/tests/tenancy2.test.ts',
    ],
    lockedPaths: LOCKED,
    manifests: MANIFESTS,
  });
  assert.deepEqual(got, []);
});

test('lockedTestViolations：manifest-modified 修改已有清单就报，即使是写测试角色改本任务的清单', () => {
  for (const role of ['test', 'implement', 'review']) {
    const got = locked({
      role,
      taskId: 'ENG-13',
      changed: ['.eng/test-locks/locks-eng13-tests.json', '.eng/test-locks/locks-eng13-safety2-tests.json', '.eng/test-locks/locks-tenancy-tests.json'],
      lockedPaths: LOCKED,
      manifests: MANIFESTS,
    });
    assert.deepEqual(
      sorted(got),
      sorted([
        v('.eng/test-locks/locks-eng13-tests.json', 'manifest-modified'),
        v('.eng/test-locks/locks-eng13-safety2-tests.json', 'manifest-modified'),
        v('.eng/test-locks/locks-tenancy-tests.json', 'manifest-modified'),
      ]),
      `角色 ${role}`,
    );
  }
});

test('lockedTestViolations：写测试角色新增本任务清单通过（两种文件名形式、编号带与不带连字符）', () => {
  const own = [
    '.eng/test-locks/locks-eng13-x-tests.json',
    '.eng/test-locks/locks-eng-13-tests.json',
    '.eng/test-locks/locks-eng-13-safety3-tests.json',
    '.eng/test-locks/locks-eng13-safety3-tests.json',
    '.eng/test-locks/locks-eng13-r2.json',
  ];
  for (const p of own) {
    const got = locked({ role: 'test', taskId: 'ENG-13', changed: [p], lockedPaths: LOCKED, manifests: MANIFESTS });
    assert.deepEqual(got, [], `本任务清单应通过：${p}`);
  }
  // 编号本身不带连字符时，locks-<id>-tests.json 也算本任务。
  const got2 = locked({ role: 'test', taskId: 'FRZ-03', changed: ['.eng/test-locks/locks-frz03-db2-tests.json', '.eng/test-locks/locks-frz-03-tests.json'], lockedPaths: [], manifests: [] });
  assert.deepEqual(got2, []);
});

test('lockedTestViolations：taskId 是 ENG-13 时 locks-eng130-tests.json 不算本任务，报 foreign-manifest', () => {
  const p = '.eng/test-locks/locks-eng130-tests.json';
  assert.deepEqual(locked({ role: 'test', taskId: 'ENG-13', changed: [p], lockedPaths: [], manifests: [] }), [v(p, 'foreign-manifest')]);
  const q = '.eng/test-locks/locks-eng-130-tests.json';
  assert.deepEqual(locked({ role: 'test', taskId: 'ENG-13', changed: [q], lockedPaths: [], manifests: [] }), [v(q, 'foreign-manifest')]);
});

test('lockedTestViolations：写测试角色新增别的任务的清单报 foreign-manifest', () => {
  const paths = [
    '.eng/test-locks/locks-frz03-tests.json',
    '.eng/test-locks/locks-eng1-tests.json',
    '.eng/test-locks/locks-eng12-tests2.json',
    '.eng/test-locks/locks-tenancy2-tests.json',
    '.eng/test-locks/other.json',
  ];
  const got = locked({ role: 'test', taskId: 'ENG-13', changed: paths, lockedPaths: LOCKED, manifests: MANIFESTS });
  assert.deepEqual(sorted(got), sorted(paths.map((p) => v(p, 'foreign-manifest'))));
});

test('lockedTestViolations：本任务前缀但不以 .json 结尾的新文件报 foreign-manifest', () => {
  const paths = ['.eng/test-locks/locks-eng13-x-tests.txt', '.eng/test-locks/locks-eng13-tests.json.bak', '.eng/test-locks/locks-eng-13-notes.md'];
  const got = locked({ role: 'test', taskId: 'ENG-13', changed: paths, lockedPaths: [], manifests: [] });
  assert.deepEqual(sorted(got), sorted(paths.map((p) => v(p, 'foreign-manifest'))));
});

test('lockedTestViolations：实现、评审角色新增任何清单（含本任务的）都报 foreign-manifest', () => {
  const paths = ['.eng/test-locks/locks-eng13-x-tests.json', '.eng/test-locks/locks-eng-13-tests.json', '.eng/test-locks/locks-frz03-tests.json'];
  for (const role of ['implement', 'review']) {
    const got = locked({ role, taskId: 'ENG-13', changed: paths, lockedPaths: LOCKED, manifests: MANIFESTS });
    assert.deepEqual(sorted(got), sorted(paths.map((p) => v(p, 'foreign-manifest'))), `角色 ${role}`);
  }
});

test('lockedTestViolations：.eng/test-locks/ 以外的路径不报 foreign-manifest', () => {
  const got = locked({
    role: 'implement',
    taskId: 'ENG-13',
    changed: ['.eng/test-locksX/locks-a-tests.json', '.eng/locks-a-tests.json', 'docs/test-locks/locks-a-tests.json', 'src/a.mjs'],
    lockedPaths: LOCKED,
    manifests: MANIFESTS,
  });
  assert.deepEqual(got, []);
});

test('lockedTestViolations：同时在 lockedPaths 与 manifests 里的路径只报 other-locked-test', () => {
  const p = '.eng/test-locks/locks-eng13-tests.json';
  for (const role of ['test', 'implement', 'review']) {
    const got = locked({ role, taskId: 'ENG-13', changed: [p], lockedPaths: [...LOCKED, p], manifests: MANIFESTS });
    assert.deepEqual(got, [v(p, 'other-locked-test')], `角色 ${role}`);
  }
});

test('lockedTestViolations：在 lockedPaths 里、又是 test-locks 下的新路径时只报 other-locked-test', () => {
  const p = '.eng/test-locks/locks-zzz-tests.json';
  const got = locked({ role: 'implement', taskId: 'ENG-13', changed: [p], lockedPaths: [p], manifests: [] });
  assert.deepEqual(got, [v(p, 'other-locked-test')]);
});

test('lockedTestViolations：同一路径重复出现只报一次；混合改动各报各的规则', () => {
  const lockedT = LOCKED[0];
  const manifest = MANIFESTS[1];
  const foreign = '.eng/test-locks/locks-frz08-r2-tests.json';
  const own = '.eng/test-locks/locks-eng13-safety3-tests.json';
  const got = locked({
    role: 'test',
    taskId: 'ENG-13',
    changed: [lockedT, manifest, foreign, own, lockedT, foreign, 'tools/eng/tests/eng13-conductor-safety3.test.mjs', manifest],
    lockedPaths: LOCKED,
    manifests: MANIFESTS,
  });
  assert.deepEqual(
    sorted(got),
    sorted([v(lockedT, 'other-locked-test'), v(manifest, 'manifest-modified'), v(foreign, 'foreign-manifest')]),
  );
});

// ---------------------------------------------------------------------------
// 规格歧义（不测死，交由所有者澄清）：
// 1. exitCallViolations “点号与括号之间允许空白”：字面只覆盖点号之后；`process . exit (`（点号之前的空白）
//    按委托方要求单列了一条用例。
// 2. 以 `+++` 开头的新增内容行（内容本身以 `++` 开头）是否算 `+++` 头，规格没说，不测。
// 3. `myprocess.exit(` 之类有前缀的标识符是否算命中（是否要求词边界），不测。
// 4. extraGateViolations 的大小写（`claude.md`、`.Claude/`）与只有一段名为 `.claude` 的文件路径，不测。
// 5. lockedTestViolations：清单文件名的大小写（`locks-ENG13-tests.json`）、`.eng/test-locks/` 下子目录里的文件、
//    以及 `.eng/test-locks/` 不在仓库根时的路径，不测。
// ---------------------------------------------------------------------------
