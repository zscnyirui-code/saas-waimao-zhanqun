// tools/eng/tests/eng13-conductor-runners.test.mjs
//
// ENG-13 调度器 · 第 6 节模型驱动：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 6 节。
// 只检查 buildCommand 生成的命令，不调用真实的 claude / codex / gemini。

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from '../conductor/defaults.mjs';
import { buildCommand } from '../conductor/runners.mjs';

const WHITELIST = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'USER', 'SHELL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
const PROMPT = '实现 M-B1："报价" 模块；不要跑 $(rm -rf /) 或 `id`；\n第二行 && echo pwned; \'单引号\' * ?';

/** 测试用配置：每个家族的 keys 明确写出，便于检查“不带入别家凭据”。 */
function testConfig() {
  const c = structuredClone(DEFAULT_CONFIG);
  c.pools.claude.keys = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];
  c.pools.codex.keys = ['OPENAI_API_KEY', 'CODEX_HOME'];
  c.pools.gemini.keys = ['GEMINI_API_KEY', 'GOOGLE_API_KEY'];
  c.pools.deepseek.keys = ['DEEPSEEK_API_KEY'];
  c.pools.deepseek.baseUrl = 'https://deepseek.example.test/anthropic';
  for (const f of ['claude', 'codex', 'gemini', 'deepseek']) { delete c.pools[f].command; delete c.pools[f].args; }
  return c;
}

function fullEnv() {
  const e = {};
  for (const k of WHITELIST) e[k] = `val-${k}`;
  Object.assign(e, {
    ANTHROPIC_API_KEY: 'sk-ant-xxx',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-xxx',
    OPENAI_API_KEY: 'sk-openai-xxx',
    CODEX_HOME: '/codex/home',
    GEMINI_API_KEY: 'gem-xxx',
    GOOGLE_API_KEY: 'goog-xxx',
    DEEPSEEK_API_KEY: 'ds-xxx',
    AWS_SECRET_ACCESS_KEY: 'aws-xxx',
    GH_TOKEN: 'gh-xxx',
    NODE_OPTIONS: '--require /evil.js',
    CONDUCTOR_ENABLED: 'true',
    PWD: '/somewhere',
  });
  return e;
}

// ---------------------------------------------------------------------------
// 默认命令与参数
// ---------------------------------------------------------------------------

test('U1 claude 默认命令：claude -p {prompt} --output-format json --model {model} --permission-mode acceptEdits', () => {
  const r = buildCommand({ family: 'claude', model: 'claude-sonnet-5-5', prompt: PROMPT, baseEnv: fullEnv(), config: testConfig() });
  assert.equal(r.cmd, 'claude');
  assert.deepEqual(r.args, ['-p', PROMPT, '--output-format', 'json', '--model', 'claude-sonnet-5-5', '--permission-mode', 'acceptEdits']);
});

test('U2 codex 默认命令：codex exec -m {model} --sandbox workspace-write {prompt}', () => {
  const r = buildCommand({ family: 'codex', model: 'gpt-x', prompt: PROMPT, baseEnv: fullEnv(), config: testConfig() });
  assert.equal(r.cmd, 'codex');
  assert.deepEqual(r.args, ['exec', '-m', 'gpt-x', '--sandbox', 'workspace-write', PROMPT]);
});

test('U3 gemini 默认命令：gemini -p {prompt} -m {model} --approval-mode auto_edit', () => {
  const r = buildCommand({ family: 'gemini', model: 'gemini-y', prompt: PROMPT, baseEnv: fullEnv(), config: testConfig() });
  assert.equal(r.cmd, 'gemini');
  assert.deepEqual(r.args, ['-p', PROMPT, '-m', 'gemini-y', '--approval-mode', 'auto_edit']);
});

test('U4 deepseek 用与 claude 相同的命令和参数（Claude Code 作外壳）', () => {
  const r = buildCommand({ family: 'deepseek', model: 'deepseek-chat', prompt: PROMPT, baseEnv: fullEnv(), config: testConfig() });
  assert.equal(r.cmd, 'claude');
  assert.deepEqual(r.args, ['-p', PROMPT, '--output-format', 'json', '--model', 'deepseek-chat', '--permission-mode', 'acceptEdits']);
});

test('U5 prompt 作为单个参数原样传入（不拆分、不转义、不经 shell）', () => {
  for (const family of ['claude', 'codex', 'gemini', 'deepseek']) {
    const r = buildCommand({ family, model: 'm1', prompt: PROMPT, baseEnv: fullEnv(), config: testConfig() });
    assert.equal(r.args.filter((a) => a === PROMPT).length, 1, `${family}：prompt 恰好是一个参数`);
    assert.ok(!['sh', 'bash', '/bin/sh', '/bin/bash', 'zsh'].includes(r.cmd), `${family}：不经 shell`);
    assert.ok(!r.args.includes('-c'), `${family}：不用 shell -c`);
  }
  const empty = buildCommand({ family: 'claude', model: 'm1', prompt: '', baseEnv: fullEnv(), config: testConfig() });
  assert.deepEqual(empty.args.slice(0, 2), ['-p', '']);
});

test('U6 prompt 里出现 {model} 字样不会被二次替换', () => {
  const p = '请保留字面量 {model} 与 {prompt}';
  const r = buildCommand({ family: 'claude', model: 'mm', prompt: p, baseEnv: fullEnv(), config: testConfig() });
  assert.equal(r.args[1], p);
});

test('U7 config.pools[家族].command、args 覆盖默认，args 中的 {prompt}、{model} 逐项替换', () => {
  const c = testConfig();
  c.pools.codex.command = '/opt/bin/codex-wrapper';
  c.pools.codex.args = ['run', '--model', '{model}', '--', '{prompt}', '--quiet'];
  const r = buildCommand({ family: 'codex', model: 'gpt-z', prompt: PROMPT, baseEnv: fullEnv(), config: c });
  assert.equal(r.cmd, '/opt/bin/codex-wrapper');
  assert.deepEqual(r.args, ['run', '--model', 'gpt-z', '--', PROMPT, '--quiet']);
});

test('U8 未知家族抛错', () => {
  assert.throws(() => buildCommand({ family: 'llama', model: 'x', prompt: 'p', baseEnv: fullEnv(), config: testConfig() }));
  assert.throws(() => buildCommand({ family: undefined, model: 'x', prompt: 'p', baseEnv: fullEnv(), config: testConfig() }));
});

// ---------------------------------------------------------------------------
// 环境变量白名单
// ---------------------------------------------------------------------------

test('U9 env 只含白名单变量与本家族 keys：claude', () => {
  const r = buildCommand({ family: 'claude', model: 'm', prompt: 'p', baseEnv: fullEnv(), config: testConfig() });
  const expected = { ...Object.fromEntries(WHITELIST.map((k) => [k, `val-${k}`])), ANTHROPIC_API_KEY: 'sk-ant-xxx', CLAUDE_CODE_OAUTH_TOKEN: 'oauth-xxx' };
  assert.deepEqual(r.env, expected);
});

test('U10 env 只含白名单变量与本家族 keys：codex 不带 Anthropic、Gemini、DeepSeek 凭据', () => {
  const r = buildCommand({ family: 'codex', model: 'm', prompt: 'p', baseEnv: fullEnv(), config: testConfig() });
  const expected = { ...Object.fromEntries(WHITELIST.map((k) => [k, `val-${k}`])), OPENAI_API_KEY: 'sk-openai-xxx', CODEX_HOME: '/codex/home' };
  assert.deepEqual(r.env, expected);
});

test('U11 env 只含白名单变量与本家族 keys：gemini', () => {
  const r = buildCommand({ family: 'gemini', model: 'm', prompt: 'p', baseEnv: fullEnv(), config: testConfig() });
  const expected = { ...Object.fromEntries(WHITELIST.map((k) => [k, `val-${k}`])), GEMINI_API_KEY: 'gem-xxx', GOOGLE_API_KEY: 'goog-xxx' };
  assert.deepEqual(r.env, expected);
});

test('U12 不带入任何非白名单变量（GH_TOKEN、AWS_*、NODE_OPTIONS 等）', () => {
  for (const family of ['claude', 'codex', 'gemini', 'deepseek']) {
    const { env } = buildCommand({ family, model: 'm', prompt: 'p', baseEnv: fullEnv(), config: testConfig() });
    for (const k of ['GH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'NODE_OPTIONS', 'CONDUCTOR_ENABLED', 'PWD']) {
      assert.ok(!(k in env), `${family} 不应带 ${k}`);
    }
  }
});

test('U13 白名单变量与 keys 只在 baseEnv 里有时才带，不凭空出现 undefined 键', () => {
  const base = { PATH: '/usr/bin', HOME: '/home/u' };
  const r = buildCommand({ family: 'codex', model: 'm', prompt: 'p', baseEnv: base, config: testConfig() });
  assert.deepEqual(r.env, { PATH: '/usr/bin', HOME: '/home/u' });
  for (const v of Object.values(r.env)) assert.notEqual(v, undefined);
});

test('U14 不修改 baseEnv 与 config', () => {
  const base = fullEnv();
  const snapEnv = JSON.stringify(base);
  const c = testConfig();
  const snapCfg = JSON.stringify(c);
  buildCommand({ family: 'deepseek', model: 'm', prompt: 'p', baseEnv: base, config: c });
  buildCommand({ family: 'claude', model: 'm', prompt: 'p', baseEnv: base, config: c });
  assert.equal(JSON.stringify(base), snapEnv);
  assert.equal(JSON.stringify(c), snapCfg);
});

// ---------------------------------------------------------------------------
// DeepSeek
// ---------------------------------------------------------------------------

test('U15 deepseek：ANTHROPIC_BASE_URL、ANTHROPIC_AUTH_TOKEN、ANTHROPIC_MODEL 三个变量', () => {
  const { env } = buildCommand({ family: 'deepseek', model: 'deepseek-chat', prompt: 'p', baseEnv: fullEnv(), config: testConfig() });
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://deepseek.example.test/anthropic');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'ds-xxx');
  assert.equal(env.ANTHROPIC_MODEL, 'deepseek-chat');
});

test('U16 deepseek：不含 ANTHROPIC_API_KEY、CLAUDE_CODE_OAUTH_TOKEN，也不带 OpenAI、Gemini 凭据', () => {
  const { env } = buildCommand({ family: 'deepseek', model: 'deepseek-chat', prompt: 'p', baseEnv: fullEnv(), config: testConfig() });
  for (const k of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_HOME', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) {
    assert.ok(!(k in env), `deepseek 不应带 ${k}`);
  }
  for (const k of WHITELIST) assert.equal(env[k], `val-${k}`);
});

test('U17 deepseek：即使 deepseek.keys 误配了 ANTHROPIC_API_KEY、CLAUDE_CODE_OAUTH_TOKEN，也不得带入', () => {
  const c = testConfig();
  c.pools.deepseek.keys = ['DEEPSEEK_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];
  const { env } = buildCommand({ family: 'deepseek', model: 'deepseek-chat', prompt: 'p', baseEnv: fullEnv(), config: c });
  assert.ok(!('ANTHROPIC_API_KEY' in env));
  assert.ok(!('CLAUDE_CODE_OAUTH_TOKEN' in env));
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'ds-xxx');
});

test('U18 deepseek：baseUrl 与 model 取自参数和 config，而不是写死', () => {
  const c = testConfig();
  c.pools.deepseek.baseUrl = 'https://other.example.test/v9';
  const { env, args } = buildCommand({ family: 'deepseek', model: 'deepseek-reasoner', prompt: 'p', baseEnv: { ...fullEnv(), DEEPSEEK_API_KEY: 'ds-2' }, config: c });
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://other.example.test/v9');
  assert.equal(env.ANTHROPIC_MODEL, 'deepseek-reasoner');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'ds-2');
  assert.ok(args.includes('deepseek-reasoner'));
});

test('U19 用 DEFAULT_CONFIG 时 claude 也不带 DeepSeek、OpenAI 的凭据', () => {
  const { env } = buildCommand({ family: 'claude', model: 'claude-opus-5-5', prompt: 'p', baseEnv: fullEnv(), config: DEFAULT_CONFIG });
  assert.ok(!('DEEPSEEK_API_KEY' in env));
  assert.ok(!('ANTHROPIC_AUTH_TOKEN' in env));
  assert.ok(!('ANTHROPIC_BASE_URL' in env));
  for (const k of Object.keys(env)) {
    assert.ok(WHITELIST.includes(k) || DEFAULT_CONFIG.pools.claude.keys.includes(k), `claude 带了不该带的 ${k}`);
  }
});
