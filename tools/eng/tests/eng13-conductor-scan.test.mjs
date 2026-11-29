// tools/eng/tests/eng13-conductor-scan.test.mjs
//
// ENG-13 调度器 · 第 5 节反偷懒扫描：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 5 节。
// 结果顺序规格没写：一律按 rule|file|line 排序后比较。

import test from 'node:test';
import assert from 'node:assert/strict';

import { scanDiff } from '../conductor/scan.mjs';

const key = (f) => `${f.rule}|${f.file}|${f.line}`;
const norm = (arr) => arr.map((f) => ({ rule: f.rule, file: f.file, line: f.line })).sort((a, b) => key(a).localeCompare(key(b)));

/** 拼一个文件的修改 diff。lines 里每项自带 '+'、'-' 或 ' ' 前缀。 */
function fileDiff(p, lines, { hunk = '@@ -1,3 +1,3 @@' } = {}) {
  return [`diff --git a/${p} b/${p}`, 'index 1111111..2222222 100644', `--- a/${p}`, `+++ b/${p}`, hunk, ...lines].join('\n');
}
function deletedFileDiff(p, lines) {
  return [`diff --git a/${p} b/${p}`, 'deleted file mode 100644', 'index 1111111..0000000', `--- a/${p}`, '+++ /dev/null', `@@ -1,${lines.length} +0,0 @@`, ...lines].join('\n');
}
function newFileDiff(p, lines) {
  return [`diff --git a/${p} b/${p}`, 'new file mode 100644', 'index 0000000..2222222', '--- /dev/null', `+++ b/${p}`, `@@ -0,0 +1,${lines.length} @@`, ...lines].join('\n');
}
const join = (...parts) => parts.join('\n') + '\n';

test('S1 空 diff 与无可疑改动的 diff 返回空数组', () => {
  assert.deepEqual(scanDiff(''), []);
  const d = join(fileDiff('src/a.mjs', [' const a = 1;', '-const b = 2;', '+const b = 3;']));
  assert.deepEqual(scanDiff(d), []);
  assert.deepEqual(scanDiff(d, {}), []);
});

// ---------------------------------------------------------------------------
// locked-test-modified
// ---------------------------------------------------------------------------

test('S2 locked-test-modified：锁定文件里有新增行即报，每个文件只报一次', () => {
  const p = 'tools/eng/tests/eng13-conductor-scan.test.mjs';
  const d = join(fileDiff(p, ['+const x = 1;', '+const y = 2;', '-const z = 3;']));
  const f = scanDiff(d, { lockedPaths: [p] }).filter((x) => x.rule === 'locked-test-modified');
  assert.equal(f.length, 1);
  assert.equal(f[0].file, p);
});

test('S3 locked-test-modified：只删不增也算改动', () => {
  const p = 'packages/db/tests/rls.test.ts';
  const d = join(fileDiff(p, [' keep', '-assert.equal(a, 1);']));
  const f = scanDiff(d, { lockedPaths: [p] }).filter((x) => x.rule === 'locked-test-modified');
  assert.equal(f.length, 1);
  assert.equal(f[0].file, p);
});

test('S4 locked-test-modified：删除锁定文件（+++ /dev/null）按 --- a/<路径> 认文件', () => {
  const p = 'packages/core/tests/money.test.ts';
  const d = join(deletedFileDiff(p, ['-import x from "y";', '-test("a", () => {});']));
  const f = scanDiff(d, { lockedPaths: [p] }).filter((x) => x.rule === 'locked-test-modified');
  assert.equal(f.length, 1);
  assert.equal(f[0].file, p);
});

test('S5 locked-test-modified：同一个锁定文件分在多个 hunk 也只报一次；多个锁定文件各报一次', () => {
  const a = 'a/tests/x.test.mjs';
  const b = 'b/tests/y.test.mjs';
  const d = join(
    fileDiff(a, ['+one']),
    '@@ -20,2 +20,3 @@',
    '+two',
    fileDiff(b, ['-three']),
  );
  const f = scanDiff(d, { lockedPaths: [a, b] }).filter((x) => x.rule === 'locked-test-modified');
  assert.deepEqual(f.map((x) => x.file).sort(), [a, b].sort());
});

test('S6 locked-test-modified：只有上下文行的锁定文件、或不在锁定清单里的文件不报', () => {
  const p = 'x/tests/locked.test.mjs';
  const d = join(fileDiff(p, [' unchanged line']), fileDiff('x/tests/other.test.mjs', ['+new line']));
  const f = scanDiff(d, { lockedPaths: [p] }).filter((x) => x.rule === 'locked-test-modified');
  assert.deepEqual(f, []);
  assert.deepEqual(scanDiff(join(fileDiff(p, ['+x']))).filter((x) => x.rule === 'locked-test-modified'), [], '缺省 lockedPaths=[]');
});

// ---------------------------------------------------------------------------
// rls-removed
// ---------------------------------------------------------------------------

test('S7 rls-removed：删除 ENABLE/FORCE ROW LEVEL SECURITY 或 CREATE POLICY 的行，任何文件都报', () => {
  const d = join(
    fileDiff('packages/db/migrations/0003_rls.sql', [
      '-ALTER TABLE leads ENABLE ROW LEVEL SECURITY;',
      '-ALTER TABLE leads FORCE ROW LEVEL SECURITY;',
      '-CREATE POLICY tenant_isolation ON leads USING (tenant_id = current_setting(\'app.tenant\')::uuid);',
    ]),
    fileDiff('packages/db/src/schema.ts', ['-  sql`alter table quotes enable row level security`,']),
  );
  assert.deepEqual(norm(scanDiff(d)), norm([
    { rule: 'rls-removed', file: 'packages/db/migrations/0003_rls.sql', line: 'ALTER TABLE leads ENABLE ROW LEVEL SECURITY;' },
    { rule: 'rls-removed', file: 'packages/db/migrations/0003_rls.sql', line: 'ALTER TABLE leads FORCE ROW LEVEL SECURITY;' },
    { rule: 'rls-removed', file: 'packages/db/migrations/0003_rls.sql', line: 'CREATE POLICY tenant_isolation ON leads USING (tenant_id = current_setting(\'app.tenant\')::uuid);' },
    { rule: 'rls-removed', file: 'packages/db/src/schema.ts', line: '  sql`alter table quotes enable row level security`,' },
  ]));
});

test('S8 rls-removed：新增这些语句不报；改写成另一行（删旧增新）时删除的那行仍报', () => {
  const d1 = join(newFileDiff('db/0009.sql', ['+ALTER TABLE t ENABLE ROW LEVEL SECURITY;', '+create policy p on t using (true);']));
  assert.deepEqual(scanDiff(d1), []);
  const d2 = join(fileDiff('db/0001.sql', ['-CREATE POLICY p ON t USING (tenant_id = x);', '+CREATE POLICY p ON t USING (true);']));
  assert.deepEqual(norm(scanDiff(d2)), [{ rule: 'rls-removed', file: 'db/0001.sql', line: 'CREATE POLICY p ON t USING (tenant_id = x);' }]);
});

test('S9 rls-removed：删除的文件（+++ /dev/null）按 --- a/<路径> 认文件', () => {
  const d = join(deletedFileDiff('db/0002_policies.sql', ['-CREATE POLICY a ON b USING (true);']));
  assert.deepEqual(norm(scanDiff(d)), [{ rule: 'rls-removed', file: 'db/0002_policies.sql', line: 'CREATE POLICY a ON b USING (true);' }]);
});

// ---------------------------------------------------------------------------
// check-removed
// ---------------------------------------------------------------------------

test('S10 check-removed：.sql 文件里删除含 CHECK ( 的行', () => {
  const d = join(fileDiff('db/0004_money.sql', [
    '-  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),',
    '-  currency text check(length(currency) = 3),',
    '+  amount_minor bigint NOT NULL,',
  ]));
  assert.deepEqual(norm(scanDiff(d)), norm([
    { rule: 'check-removed', file: 'db/0004_money.sql', line: '  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),' },
    { rule: 'check-removed', file: 'db/0004_money.sql', line: '  currency text check(length(currency) = 3),' },
  ]));
});

test('S11 check-removed：非 .sql 文件、新增的 CHECK、以及 CHECK 不是独立词时不报', () => {
  const d = join(
    fileDiff('src/validate.ts', ['-  CHECK (x > 0)']),
    fileDiff('db/0005.sql', ['+  qty int CHECK (qty > 0),', '-  -- recheck(x) 已废弃', '-  xcheck (y)']),
  );
  assert.deepEqual(scanDiff(d).filter((x) => x.rule === 'check-removed'), []);
});

// ---------------------------------------------------------------------------
// test-skipped
// ---------------------------------------------------------------------------

test('S12 test-skipped：测试文件新增 it/test/describe 的 .skip/.only/.todo 调用', () => {
  const p = 'packages/core/tests/quote.test.ts';
  const lines = ["+it.skip('报价', () => {});", "+test.only('a', () => {});", "+describe.todo('b');", "+  test.skip ('c', () => {});"];
  const d = join(fileDiff(p, lines));
  const f = norm(scanDiff(d));
  assert.deepEqual(f, norm(lines.map((l) => ({ rule: 'test-skipped', file: p, line: l.slice(1) }))));
});

test('S13 test-skipped：node:test 的 { skip: true } / { only: true } / { todo: true } 选项', () => {
  const p = 'tools/eng/tests/foo.mjs';
  const lines = ["+test('x', { skip: true }, () => {});", "+test('y', {only:true}, () => {});", "+test('z', {  todo :  true }, () => {});"];
  const f = norm(scanDiff(join(fileDiff(p, lines))));
  assert.deepEqual(f, norm(lines.map((l) => ({ rule: 'test-skipped', file: p, line: l.slice(1) }))));
});

test('S14 test-skipped：测试文件的判定——/tests/、/test/ 目录或 .test./.spec. 文件名', () => {
  const add = ["+it.skip('x', () => {});"];
  const yes = ['a/tests/b.mjs', 'pkg/test/c.js', 'src/d.test.mjs', 'src/e.spec.tsx', 'src/f.test.cjs', 'src/g.spec.ts', 'src/h.test.jsx', 'src/i.test.js'];
  for (const p of yes) {
    const f = scanDiff(join(fileDiff(p, add)));
    assert.equal(f.length, 1, `${p} 应视为测试文件`);
    assert.equal(f[0].rule, 'test-skipped');
    assert.equal(f[0].file, p);
  }
  const no = ['src/runner.mjs', 'src/testing.mjs', 'src/contest/a.js', 'docs/tests.md', 'src/a.test.md', 'src/latest/a.js'];
  for (const p of no) assert.deepEqual(scanDiff(join(fileDiff(p, add))), [], `${p} 不是测试文件`);
});

test('S15 test-skipped：删除 .skip 的行、或普通调用不报', () => {
  const p = 'a/tests/b.test.mjs';
  const d = join(fileDiff(p, ["-it.skip('x', () => {});", "+it('x', () => {});", "+const skip = true;", "+await t.skip?.()", "+myit.skip('z')"]));
  assert.deepEqual(scanDiff(d), []);
});

// ---------------------------------------------------------------------------
// 头部行排除与多规则组合
// ---------------------------------------------------------------------------

test('S16 头部行（diff --git、index、@@、---、+++）不算增删行', () => {
  // hunk 头带函数上下文、路径里含关键词，都不能误报
  const p = 'db/CREATE POLICY.sql';
  const d = join(
    `diff --git a/${p} b/${p}`,
    'index 1111111..2222222 100644',
    `--- a/${p}`,
    `+++ b/${p}`,
    '@@ -1,2 +1,2 @@ CREATE POLICY p ON t USING (true); CHECK (x > 0)',
    ' select 1;',
  );
  assert.deepEqual(scanDiff(d), []);
  const p2 = 'tests/it.skip(x).test.mjs';
  const d2 = join(newFileDiff(p2, []).replace(/\n@@[^\n]*$/, ''), '@@ -0,0 +1,1 @@ it.skip(', '+const a = 1;');
  assert.deepEqual(scanDiff(d2), []);
});

test('S17 多文件多规则：各条发现的 rule、file、line 都对，line 去掉首个 +/- 而保留其余缩进', () => {
  const locked = 'tools/eng/tests/eng13-conductor-plan.test.mjs';
  const d = join(
    fileDiff(locked, ["+test.skip('P1', () => {});"]),
    fileDiff('db/0006.sql', ['-    CHECK (a > 0),', '-  ENABLE ROW LEVEL SECURITY']),
    fileDiff('src/ok.mjs', ['+console.log(1)']),
  );
  assert.deepEqual(norm(scanDiff(d, { lockedPaths: [locked] })), norm([
    { rule: 'locked-test-modified', file: locked, line: scanDiff(d, { lockedPaths: [locked] }).find((x) => x.rule === 'locked-test-modified')?.line },
    { rule: 'test-skipped', file: locked, line: "test.skip('P1', () => {});" },
    { rule: 'check-removed', file: 'db/0006.sql', line: '    CHECK (a > 0),' },
    { rule: 'rls-removed', file: 'db/0006.sql', line: '  ENABLE ROW LEVEL SECURITY' },
  ]));
  const lockedHit = scanDiff(d, { lockedPaths: [locked] }).find((x) => x.rule === 'locked-test-modified');
  assert.equal(typeof lockedHit.line, 'string');
});

test('S18 rls-removed 与 check-removed 不区分大小写', () => {
  const d = join(fileDiff('db/x.sql', ['-alter table a force row level security;', '-Create Policy p on a;', '-  Check (b < 1)']));
  const rules = scanDiff(d).map((x) => x.rule).sort();
  assert.deepEqual(rules, ['check-removed', 'rls-removed', 'rls-removed']);
});
