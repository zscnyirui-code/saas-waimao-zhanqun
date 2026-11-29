// tools/eng/tests/eng13-conductor-supervise.test.mjs
//
// ENG-13 调度器 · 第 9 节运行监督：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 9 节。
// 子进程一律是 process.execPath -e '<内联脚本>'；时限设成几百毫秒，整个文件几秒内跑完。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runSupervised } from '../conductor/supervise.mjs';

const NODE = process.execPath;
const ENV = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? os.tmpdir() };
const run = (script, opts = {}) => runSupervised({
  cmd: NODE, args: ['-e', script, ...(opts.extraArgs ?? [])], cwd: opts.cwd ?? os.tmpdir(), env: opts.env ?? ENV,
  wallMs: opts.wallMs ?? 5000, stallMs: opts.stallMs ?? 5000, probe: opts.probe,
  probeEveryMs: opts.probeEveryMs ?? 50, killGraceMs: opts.killGraceMs ?? 300,
});

test('V1 正常退出：返回退出码、stdout、stderr，timedOut 与 stalled 为假', async () => {
  const r = await run("process.stdout.write('你好 out'); process.stderr.write('err 中文'); process.exit(3)");
  assert.equal(r.code, 3);
  assert.equal(r.signal, null);
  assert.equal(r.stdout, '你好 out');
  assert.equal(r.stderr, 'err 中文');
  assert.equal(r.timedOut, false);
  assert.equal(r.stalled, false);
  assert.equal(typeof r.durationMs, 'number');
  assert.ok(r.durationMs >= 0 && r.durationMs < 5000);
});

test('V2 退出码 0', async () => {
  const r = await run("console.log('ok')");
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), 'ok');
  assert.equal(r.timedOut, false);
  assert.equal(r.stalled, false);
});

test('V3 不经 shell：参数里的 $()、反引号、分号原样传给子进程；cwd 与 env 生效', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eng13-sup-')));
  try {
    const weird = '$(echo pwned); `id` && echo "x" | cat *';
    process.env.ENG13_LEAK = 'should-not-leak';
    const r = await run('process.stdout.write(JSON.stringify({ a: process.argv[1], cwd: process.cwd(), foo: process.env.ENG13_FOO ?? null, leak: process.env.ENG13_LEAK ?? null }))', {
      extraArgs: [weird], cwd: dir, env: { ...ENV, ENG13_FOO: 'bar' },
    });
    const o = JSON.parse(r.stdout);
    assert.equal(o.a, weird);
    assert.equal(fs.realpathSync(o.cwd), dir);
    assert.equal(o.foo, 'bar');
    assert.equal(o.leak, null);
  } finally {
    delete process.env.ENG13_LEAK;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V4 env 只用传入的值，不混入父进程的环境变量', async () => {
  process.env.ENG13_PARENT_SECRET = 'parent-secret';
  try {
    const r = await run("process.stdout.write(String(process.env.ENG13_PARENT_SECRET ?? 'absent'))");
    assert.equal(r.stdout, 'absent');
  } finally {
    delete process.env.ENG13_PARENT_SECRET;
  }
});

test('V5 超过 wallMs：SIGTERM 结束，timedOut=true（持续有输出所以不是卡死）', async () => {
  const t0 = Date.now();
  const r = await run("setInterval(() => process.stdout.write('.'), 30)", { wallMs: 400, stallMs: 5000 });
  const el = Date.now() - t0;
  assert.equal(r.timedOut, true);
  assert.equal(r.stalled, false);
  assert.equal(r.signal, 'SIGTERM');
  assert.notEqual(r.code, 0);
  assert.ok(r.stdout.length > 0, '超时前的输出要保留');
  assert.ok(el >= 350, `不应提前终止（实际 ${el}ms）`);
  assert.ok(el < 3000, `应在 wallMs 附近终止（实际 ${el}ms）`);
});

test('V6 忽略 SIGTERM 的子进程：killGraceMs 后 SIGKILL', async () => {
  const t0 = Date.now();
  const r = await run("process.on('SIGTERM', () => {}); setInterval(() => process.stdout.write('.'), 30)", { wallMs: 300, stallMs: 5000, killGraceMs: 300 });
  const el = Date.now() - t0;
  assert.equal(r.timedOut, true);
  assert.equal(r.signal, 'SIGKILL');
  assert.ok(el >= 550, `应等满宽限期再 SIGKILL（实际 ${el}ms）`);
  assert.ok(el < 3000, `实际 ${el}ms`);
});

test('V7 连续 stallMs 无输出：终止并 stalled=true、timedOut=false', async () => {
  const t0 = Date.now();
  const r = await run('setTimeout(() => {}, 20000)', { wallMs: 5000, stallMs: 300 });
  const el = Date.now() - t0;
  assert.equal(r.stalled, true);
  assert.equal(r.timedOut, false);
  assert.notEqual(r.code, 0);
  assert.ok(el >= 250 && el < 3000, `实际 ${el}ms`);
});

test('V8 先有输出后沉默：从最后一次输出起算 stallMs', async () => {
  const t0 = Date.now();
  const r = await run("let n = 0; const t = setInterval(() => { process.stdout.write('x'); if (++n === 6) clearInterval(t); }, 100); setTimeout(() => {}, 20000)", { wallMs: 5000, stallMs: 400 });
  const el = Date.now() - t0;
  assert.equal(r.stalled, true);
  assert.equal(r.stdout, 'xxxxxx');
  assert.ok(el >= 900, `前 600ms 一直有输出，不应在那之前判卡死（实际 ${el}ms）`);
  assert.ok(el < 3000, `实际 ${el}ms`);
});

test('V9 持续输出（间隔小于 stallMs）算进展，正常退出不判卡死', async () => {
  const r = await run("let n = 0; const t = setInterval(() => { process.stderr.write('.'); if (++n === 8) { clearInterval(t); process.exit(0); } }, 100)", { wallMs: 5000, stallMs: 300 });
  assert.equal(r.code, 0);
  assert.equal(r.stalled, false);
  assert.equal(r.timedOut, false);
  assert.equal(r.stderr, '........');
});

test('V10 子进程无输出，但 probe 返回值不断变化：算进展，不判卡死', async () => {
  let i = 0;
  const r = await run('setTimeout(() => process.exit(0), 1000)', { wallMs: 5000, stallMs: 300, probeEveryMs: 50, probe: () => `rev-${i++}` });
  assert.equal(r.code, 0);
  assert.equal(r.stalled, false);
  assert.equal(r.timedOut, false);
  assert.ok(i >= 3, `probe 应被周期调用（实际 ${i} 次）`);
});

test('V11 probe 可以是异步函数', async () => {
  let i = 0;
  const probe = async () => { await new Promise((res) => setTimeout(res, 5)); return String(i++); };
  const r = await run('setTimeout(() => process.exit(0), 1000)', { wallMs: 5000, stallMs: 300, probeEveryMs: 50, probe });
  assert.equal(r.code, 0);
  assert.equal(r.stalled, false);
});

test('V12 probe 返回值一直不变：不算进展，照样判卡死', async () => {
  let calls = 0;
  const r = await run('setTimeout(() => {}, 20000)', { wallMs: 5000, stallMs: 300, probeEveryMs: 50, probe: () => { calls++; return 'same'; } });
  assert.equal(r.stalled, true);
  assert.equal(r.timedOut, false);
  assert.ok(calls >= 1);
});

test('V13 wallMs 不因有进展而延长', async () => {
  let i = 0;
  const t0 = Date.now();
  const r = await run('setTimeout(() => {}, 20000)', { wallMs: 500, stallMs: 5000, probeEveryMs: 50, probe: () => String(i++) });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 3000);
});

test('V14 命令不存在：以 code=127 结束，stderr 含错误信息，不抛异常', async () => {
  const r = await runSupervised({ cmd: path.join(os.tmpdir(), 'eng13-no-such-command-xyz'), args: ['a'], cwd: os.tmpdir(), env: ENV, wallMs: 2000, stallMs: 2000, probeEveryMs: 50, killGraceMs: 100 });
  assert.equal(r.code, 127);
  assert.equal(typeof r.stderr, 'string');
  assert.ok(r.stderr.length > 0);
  assert.equal(r.timedOut, false);
  assert.equal(r.stalled, false);
  const r2 = await runSupervised({ cmd: 'eng13-definitely-not-on-path', args: [], cwd: os.tmpdir(), env: ENV, wallMs: 2000, stallMs: 2000, probeEveryMs: 50, killGraceMs: 100 });
  assert.equal(r2.code, 127);
  assert.ok(r2.stderr.length > 0);
});

test('V15 stdout 只保留最后 5 MB（保留尾部而不是头部）', async () => {
  const script = "const c = 'a'.repeat(1024 * 1024); let n = 0; (function w(){ while (n < 6) { n++; if (!process.stdout.write(c)) { process.stdout.once('drain', w); return; } } process.stdout.write('END-MARK'); })()";
  const r = await run(script, { wallMs: 8000, stallMs: 4000 });
  assert.equal(r.code, 0);
  assert.ok(r.stdout.endsWith('END-MARK'), '尾部必须保留');
  assert.ok(r.stdout.length <= 5 * 1024 * 1024, `长度 ${r.stdout.length} 超过 5 MB`);
  assert.ok(r.stdout.length >= 4_500_000, `长度 ${r.stdout.length}：应保留约 5 MB 的尾部`);
});
