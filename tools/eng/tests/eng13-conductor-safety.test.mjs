// tools/eng/tests/eng13-conductor-safety.test.mjs
//
// ENG-13 调度器 · 第 15 节无人值守的安全边界 safety.mjs：独立验收测试（测试作者不负责实现，实现者不得改本文件）。
// 唯一依据：docs/engineering/CONDUCTOR-SPEC.md 第 15.1–15.5 节（15.6 的计数由 CLI 判断，没有导出函数；15.7 不单测）。
// 约定：
// - 伪造凭据一律用明显的假值；必须带 sk-、ghp_ 等前缀的模式用例在运行时拼接，源码里不出现完整的形似密钥的串。
// - 规格没规定返回数组的顺序时，一律排序后比较。

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from '../conductor/defaults.mjs';
import {
  safeEnv,
  agentGitEnv,
  robotGitEnv,
  claudeSettings,
  hardenAgentCommand,
  secretValues,
  redact,
  reviewTaskId,
  reviewedTaskOf,
  parseVerdict,
  changedPathViolations,
  violationAction,
} from '../conductor/safety.mjs';

const MASK = '[已遮盖]';
const BASE_KEYS = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'USER', 'SHELL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
const EXTRA_WHITELIST = ['CI', 'TEST_DB', 'ENG_SESSION', 'PNPM_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME'];
const MODEL_KEYS = [...new Set(Object.values(DEFAULT_CONFIG.pools).flatMap((p) => p.keys ?? []))];

function deepFreeze(o) {
  if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}
const byPathRule = (a, b) => (a.path + '\u0000' + a.rule).localeCompare(b.path + '\u0000' + b.rule);
const sorted = (v) => [...v].sort(byPathRule);
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

/** 白名单键 + 各家族凭据 + 机器人令牌 + GIT_CONFIG_* + 其他杂项的完整环境。 */
function fullEnv() {
  const e = {};
  for (const k of [...BASE_KEYS, ...EXTRA_WHITELIST]) e[k] = `val-${k}`;
  for (const k of MODEL_KEYS) e[k] = `fake-${k.toLowerCase()}-for-test-0001`;
  Object.assign(e, {
    CONDUCTOR_GITHUB_TOKEN: 'fake-token-for-test-0001',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: 'AUTHORIZATION: basic ZmFrZS1mb3ItdGVzdA==',
    GIT_CONFIG_GLOBAL: '/fake/gitconfig',
    AWS_SECRET_ACCESS_KEY: 'fake-aws-for-test-0001',
    GH_TOKEN: 'fake-gh-for-test-0001',
    RANDOM_VAR: 'x',
    GIT_TERMINAL_PROMPT: '1',
  });
  return e;
}

// ---------------------------------------------------------------------------
// 15.1 safeEnv
// ---------------------------------------------------------------------------

test('S1 safeEnv：白名单内的基础键与附加键原样带入，其余一律不带', () => {
  const base = fullEnv();
  const env = safeEnv(base);
  for (const k of [...BASE_KEYS, ...EXTRA_WHITELIST]) assert.equal(env[k], base[k], `白名单键 ${k} 应带入`);
  const allowed = new Set([...BASE_KEYS, ...EXTRA_WHITELIST, 'GIT_TERMINAL_PROMPT']);
  for (const k of Object.keys(env)) assert.ok(allowed.has(k), `不在白名单的键 ${k} 不应出现`);
});

test('S2 safeEnv：各家族模型凭据、CONDUCTOR_GITHUB_TOKEN、GIT_CONFIG_* 都不带入', () => {
  const env = safeEnv(fullEnv());
  assert.ok(MODEL_KEYS.length >= 5, '默认配置里应列出各家族的 keys');
  for (const k of MODEL_KEYS) assert.equal(k in env, false, `模型凭据 ${k} 不应出现`);
  assert.equal('CONDUCTOR_GITHUB_TOKEN' in env, false);
  for (const k of Object.keys(env)) assert.equal(k.startsWith('GIT_CONFIG'), false, `${k} 不应出现`);
  assert.equal('AWS_SECRET_ACCESS_KEY' in env, false);
  assert.equal('GH_TOKEN' in env, false);
  // 值层面也不泄露
  const dump = JSON.stringify(env);
  assert.equal(dump.includes('fake-token-for-test-0001'), false);
  assert.equal(dump.includes('ZmFrZS1mb3ItdGVzdA=='), false);
});

test('S3 safeEnv：extraKeys 显式列出的键能带入（含模型凭据与 GIT_CONFIG_*），没列的仍不带', () => {
  const base = fullEnv();
  const env = safeEnv(base, ['ANTHROPIC_API_KEY', 'GIT_CONFIG_GLOBAL', 'RANDOM_VAR']);
  assert.equal(env.ANTHROPIC_API_KEY, base.ANTHROPIC_API_KEY);
  assert.equal(env.GIT_CONFIG_GLOBAL, '/fake/gitconfig');
  assert.equal(env.RANDOM_VAR, 'x');
  assert.equal('OPENAI_API_KEY' in env, false);
  assert.equal('CONDUCTOR_GITHUB_TOKEN' in env, false);
  assert.equal('GIT_CONFIG_COUNT' in env, false);
});

test('S4 safeEnv：baseEnv 里没有的键不出现（白名单键、extraKeys 都一样）', () => {
  const env = safeEnv({ PATH: '/usr/bin' }, ['NOT_PRESENT_KEY']);
  assert.deepEqual(env, { PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0' });
  for (const k of [...BASE_KEYS.filter((k) => k !== 'PATH'), ...EXTRA_WHITELIST, 'NOT_PRESENT_KEY']) {
    assert.equal(Object.hasOwn(env, k), false, `${k} 不应以任何形式（包括 undefined）出现`);
  }
});

test('S5 safeEnv：GIT_TERMINAL_PROMPT 总是 \'0\'（空环境、外部设成 1 时都一样）', () => {
  assert.deepEqual(safeEnv({}), { GIT_TERMINAL_PROMPT: '0' });
  assert.equal(safeEnv({ GIT_TERMINAL_PROMPT: '1', HOME: '/h' }).GIT_TERMINAL_PROMPT, '0');
});

test('S6 safeEnv：不修改入参', () => {
  const base = deepFreeze(fullEnv());
  const extra = deepFreeze(['RANDOM_VAR']);
  const snap = JSON.stringify(base);
  const env = safeEnv(base, extra);
  assert.notEqual(env, base);
  assert.equal(JSON.stringify(base), snap);
});

// ---------------------------------------------------------------------------
// 15.1 agentGitEnv / robotGitEnv
// ---------------------------------------------------------------------------

test('S7 agentGitEnv：让工位里的 git push 推不出去的五个变量', () => {
  assert.deepEqual(agentGitEnv(), {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'remote.origin.pushurl',
    GIT_CONFIG_VALUE_0: 'conductor-no-push://disabled',
    GIT_TERMINAL_PROMPT: '0',
    CONDUCTOR_WORKER_RUN: '1',
  });
});

test('S8 robotGitEnv：令牌为空返回 {}', () => {
  assert.deepEqual(robotGitEnv(''), {});
  assert.deepEqual(robotGitEnv(undefined), {});
  assert.deepEqual(robotGitEnv(null), {});
  assert.deepEqual(robotGitEnv('', { GIT_CONFIG_COUNT: '2' }), {});
});

test('S9 robotGitEnv：无已有配置时写在下标 0，值是 basic base64("x-access-token:" + token)', () => {
  const token = 'fake-token-for-test-0001';
  const expected = `AUTHORIZATION: basic ${b64('x-access-token:' + token)}`;
  assert.deepEqual(robotGitEnv(token), {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: expected,
  });
  assert.deepEqual(robotGitEnv(token, {}), robotGitEnv(token));
});

test('S10 robotGitEnv：已有 GIT_CONFIG_COUNT=2 时追加到下标 2，计数变 3；不改 existingEnv', () => {
  const token = 'fake-token-for-test-0002';
  const existing = deepFreeze({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '1', GIT_CONFIG_KEY_1: 'c.d', GIT_CONFIG_VALUE_1: '2' });
  const r = robotGitEnv(token, existing);
  assert.deepEqual(r, {
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_2: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_2: `AUTHORIZATION: basic ${b64('x-access-token:' + token)}`,
  });
  assert.equal(existing.GIT_CONFIG_COUNT, '2');
});

test('S11 robotGitEnv：GIT_CONFIG_COUNT 非数字按 0；host 参数进入配置键', () => {
  const token = 'fake-token-for-test-0003';
  const v = `AUTHORIZATION: basic ${b64('x-access-token:' + token)}`;
  assert.deepEqual(robotGitEnv(token, { GIT_CONFIG_COUNT: 'abc' }), {
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: v,
  });
  assert.deepEqual(robotGitEnv(token, {}, 'ghe.example.test'), {
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://ghe.example.test/.extraheader', GIT_CONFIG_VALUE_0: v,
  });
});

test('S12 令牌只进调度器进程：safeEnv 不会把 robotGitEnv 的结果带出去', () => {
  const base = { PATH: '/bin', CONDUCTOR_GITHUB_TOKEN: 'fake-token-for-test-0004', ...robotGitEnv('fake-token-for-test-0004') };
  const env = safeEnv(base);
  assert.deepEqual(env, { PATH: '/bin', GIT_TERMINAL_PROMPT: '0' });
});

// ---------------------------------------------------------------------------
// 15.2 claudeSettings / hardenAgentCommand
// ---------------------------------------------------------------------------

test('S13 claudeSettings：JSON 字符串，关掉全部钩子，allow 与 deny 列表齐全', () => {
  const s = claudeSettings();
  assert.equal(typeof s, 'string');
  const o = JSON.parse(s);
  assert.equal(o.disableAllHooks, true);
  assert.ok(Array.isArray(o.permissions?.allow));
  assert.ok(Array.isArray(o.permissions?.deny));
  for (const a of ['Bash', 'Edit', 'Write', 'Read', 'Glob', 'Grep']) assert.ok(o.permissions.allow.includes(a), `allow 缺 ${a}`);
  for (const d of ['Bash(git push:*)', 'Bash(git remote:*)', 'Bash(curl:*)', 'Bash(wget:*)', 'Bash(ssh:*)', 'Bash(scp:*)', 'Bash(sudo:*)']) {
    assert.ok(o.permissions.deny.includes(d), `deny 缺 ${d}`);
  }
});

function hardenConfig() {
  const c = structuredClone(DEFAULT_CONFIG);
  for (const f of Object.keys(c.pools)) { delete c.pools[f].args; delete c.pools[f].command; }
  return c;
}

for (const family of ['claude', 'deepseek']) {
  test(`S14 hardenAgentCommand：${family} 用默认参数时在末尾追加 --settings <claudeSettings()>，env 合并 agentGitEnv`, () => {
    const config = deepFreeze(hardenConfig());
    const input = deepFreeze({ family, cmd: 'claude', args: ['-p', '任务提示', '--model', 'm'], env: { PATH: '/bin', HOME: '/h' }, config });
    const r = hardenAgentCommand(input);
    assert.equal(r.cmd, 'claude');
    assert.deepEqual(r.args.slice(0, 4), ['-p', '任务提示', '--model', 'm']);
    assert.equal(r.args.length, 6);
    assert.equal(r.args[4], '--settings');
    assert.equal(r.args[5], claudeSettings());
    const settings = JSON.parse(r.args[5]);
    assert.equal(settings.disableAllHooks, true);
    assert.ok(settings.permissions.deny.includes('Bash(git push:*)'));
    assert.equal(r.env.PATH, '/bin');
    assert.equal(r.env.HOME, '/h');
    for (const [k, v] of Object.entries(agentGitEnv())) assert.equal(r.env[k], v, `env.${k}`);
    // 不改入参
    assert.deepEqual(input.args, ['-p', '任务提示', '--model', 'm']);
    assert.deepEqual(input.env, { PATH: '/bin', HOME: '/h' });
  });
}

test('S15 hardenAgentCommand：config.pools.claude.args 自定义时不动 args，env 仍合并 agentGitEnv', () => {
  const config = hardenConfig();
  config.pools.claude.args = ['-p', '{prompt}', '--model', '{model}'];
  deepFreeze(config);
  const args = ['-p', '提示', '--model', 'm'];
  const r = hardenAgentCommand({ family: 'claude', cmd: 'claude', args, env: { PATH: '/bin' }, config });
  assert.deepEqual(r.args, ['-p', '提示', '--model', 'm']);
  assert.equal(r.args.includes('--settings'), false);
  for (const [k, v] of Object.entries(agentGitEnv())) assert.equal(r.env[k], v);
});

for (const family of ['codex', 'gemini']) {
  test(`S16 hardenAgentCommand：${family} 不追加 --settings，但 env 有 agentGitEnv`, () => {
    const config = deepFreeze(hardenConfig());
    const args = deepFreeze(['exec', '-m', 'm', '提示']);
    const env = deepFreeze({ PATH: '/bin' });
    const r = hardenAgentCommand({ family, cmd: family, args, env, config });
    assert.equal(r.cmd, family);
    assert.deepEqual(r.args, ['exec', '-m', 'm', '提示']);
    assert.equal(r.env.PATH, '/bin');
    for (const [k, v] of Object.entries(agentGitEnv())) assert.equal(r.env[k], v);
    assert.deepEqual(env, { PATH: '/bin' });
  });
}

test('S17 hardenAgentCommand：返回的 args / env 是新对象，修改它们不影响入参', () => {
  const config = hardenConfig();
  const args = ['-p', 'x'];
  const env = { PATH: '/bin' };
  const r = hardenAgentCommand({ family: 'claude', cmd: 'claude', args, env, config });
  assert.notEqual(r.args, args);
  assert.notEqual(r.env, env);
  assert.deepEqual(args, ['-p', 'x']);
  assert.deepEqual(env, { PATH: '/bin' });
});

// ---------------------------------------------------------------------------
// 15.3 secretValues / redact
// ---------------------------------------------------------------------------

test('S18 secretValues：按名字模式（不分大小写）与 keys 收集，长度 ≥ 8 才收，去重', () => {
  const env = {
    GITHUB_TOKEN: 'fake-token-for-test-0001',
    my_api_key: 'fake-key-for-test-0002',
    DB_PASSWORD: 'fake-pass-for-test-0003',
    X_SECRET_VALUE: 'fake-secret-for-test-0004',
    GOOGLE_APPLICATION_CREDENTIALS: '/fake/creds-for-test.json',
    SHORT_TOKEN: 'fake7ch',          // 7 位：不收  secret-scan:allow 测试用假值
    EXACT8_TOKEN: 'fake8chr',        // 8 位：收  secret-scan:allow 测试用假值
    DUP_TOKEN: 'fake-token-for-test-0001', // 与 GITHUB_TOKEN 同值：去重
    CODEX_HOME: '/fake/codex/home',  // 名字不匹配，但在 keys 里
    PATH: '/usr/local/bin:/usr/bin', // 不匹配也不在 keys
    HOME: '/home/someone',
  };
  const got = secretValues(env, ['CODEX_HOME']).sort();
  assert.deepEqual(got, [
    '/fake/codex/home',
    '/fake/creds-for-test.json',
    'fake8chr',
    'fake-key-for-test-0002',
    'fake-pass-for-test-0003',
    'fake-secret-for-test-0004',
    'fake-token-for-test-0001',
  ].sort());
});

test('S19 secretValues：非字符串值不收；keys 缺省；在 keys 里但不足 8 位也不收', () => {
  assert.deepEqual(secretValues({ A_TOKEN: 123456789, B_KEY: undefined, C_SECRET: null }), []);
  assert.deepEqual(secretValues({ CODEX_HOME: '/short' }, ['CODEX_HOME']), []);
  assert.deepEqual(secretValues({ CODEX_HOME: '/fake/codex/home' }), []);
});

test('S20 redact：secret 原值每次出现都替换成 [已遮盖]', () => {
  const s = 'fake-token-for-test-0001';
  const out = redact(`a=${s}; b=${s}\n再来一次 ${s}`, [s]);
  assert.equal(out, `a=${MASK}; b=${MASK}\n再来一次 ${MASK}`);
});

test('S21 redact：长的先替换，不会留下长 secret 的尾巴', () => {
  const short = 'fakeprefix01';
  const long = 'fakeprefix01-and-a-long-tail';
  const out = redact(`x ${long} y ${short} z`, [short, long]);
  assert.equal(out, `x ${MASK} y ${MASK} z`);
  assert.equal(out.includes('long-tail'), false);
});

test('S22 redact：secrets 缺省、文本里没有可遮盖内容时原样返回', () => {
  assert.equal(redact('普通日志 line 1\nline 2'), '普通日志 line 1\nline 2');
  assert.equal(redact('普通日志', []), '普通日志');
});

// 模式用例的值在运行时拼接，源码里不出现完整的形似密钥串。
const PAT = {
  sk: 'sk' + '-' + 'FAKEfake'.repeat(3),                 // sk- + 24 位
  ghp: 'ghp' + '_' + 'FAKEfake'.repeat(4),               // ghp_ + 32 位
  gho: 'gho' + '_' + 'FAKEfake'.repeat(4),
  ghu: 'ghu' + '_' + 'FAKEfake'.repeat(4),
  ghs: 'ghs' + '_' + 'FAKEfake'.repeat(4),
  ghr: 'ghr' + '_' + 'FAKEfake'.repeat(4),
  pat: 'github' + '_pat_' + 'FAKEfake'.repeat(4),        // github_pat_ + 32 位
  aiza: 'AI' + 'za' + 'FAKEfake'.repeat(5),              // AIza + 40 位
};

for (const [name, value] of Object.entries(PAT)) {
  test(`S23 redact 模式：${name} 前缀的长串被遮盖，前后文字保留`, () => {
    const out = redact(`前文 ${value} 后文`);
    assert.equal(out.includes(value), false);
    assert.ok(out.includes(MASK), `应出现 ${MASK}：${out}`);
    assert.ok(out.startsWith('前文 '));
    assert.ok(out.endsWith(' 后文'));
  });
}

test('S24 redact 模式：前缀后面太短的串不遮盖', () => {
  const shorts = ['sk' + '-' + 'abc12345', 'ghp' + '_' + 'abc1234567', 'github' + '_pat_' + 'abc1234567', 'AI' + 'za' + 'abc1234567'];
  for (const s of shorts) assert.equal(redact(`值 ${s} 结束`), `值 ${s} 结束`, s);
});

test('S25 redact：authorization: basic|bearer <值> 只遮盖值、保留前缀（不分大小写）', () => {
  const basic = b64('x-access-token:fake-token-for-test-0005');
  const cases = [
    [`AUTHORIZATION: basic ${basic}`, 'AUTHORIZATION: basic ', basic],
    ['Authorization: Bearer fake.bearer-value-for-test', 'Authorization: Bearer ', 'fake.bearer-value-for-test'],
    ['authorization: BEARER fakebearervaluefortest', 'authorization: BEARER ', 'fakebearervaluefortest'],
  ];
  for (const [line, prefix, value] of cases) {
    const out = redact(`${line}\n下一行保留`);
    assert.equal(out.includes(value), false, `值应被遮盖：${out}`);
    assert.ok(out.includes(prefix + MASK) || out.includes(prefix.trimEnd() + ' ' + MASK), `前缀应保留：${out}`);
    assert.ok(out.endsWith('\n下一行保留'), out);
  }
});

test('S26 redact：robotGitEnv 生成的头值写进日志后被遮盖', () => {
  const env = robotGitEnv('fake-token-for-test-0006');
  const out = redact(`git -c ${env.GIT_CONFIG_KEY_0}="${env.GIT_CONFIG_VALUE_0}" push`);
  assert.equal(out.includes(b64('x-access-token:fake-token-for-test-0006')), false);
});

test('S27 redact：非字符串按 String() 处理；null / undefined 返回空串', () => {
  assert.equal(redact(null), '');
  assert.equal(redact(undefined), '');
  assert.equal(redact(null, ['fake-token-for-test-0001']), '');
  assert.equal(redact(12345), '12345');
  assert.equal(redact(1234567890, ['1234567890']), MASK);
  assert.equal(redact({ toString: () => 'obj fake-token-for-test-0001' }, ['fake-token-for-test-0001']), `obj ${MASK}`);
});

// ---------------------------------------------------------------------------
// 15.4 reviewTaskId / reviewedTaskOf / parseVerdict
// ---------------------------------------------------------------------------

test('S28 reviewTaskId：第一轮 XR-<任务>；已有时从 -r2 起取第一个不存在的', () => {
  assert.equal(reviewTaskId('M-B1'), 'XR-M-B1');
  assert.equal(reviewTaskId('M-B1', []), 'XR-M-B1');
  assert.equal(reviewTaskId('M-B1', ['XR-M-B2', 'M-B1']), 'XR-M-B1');
  assert.equal(reviewTaskId('M-B1', ['XR-M-B1']), 'XR-M-B1-r2');
  assert.equal(reviewTaskId('M-B1', ['XR-M-B1', 'XR-M-B1-r2']), 'XR-M-B1-r3');
  assert.equal(reviewTaskId('M-B1', ['XR-M-B1', 'XR-M-B1-r3']), 'XR-M-B1-r2');
  assert.equal(reviewTaskId('M-B1', ['XR-M-B1-r2']), 'XR-M-B1', '第一轮编号不存在时仍用第一轮');
  assert.equal(reviewTaskId('ENG-13', ['XR-ENG-13', 'XR-ENG-13-r2', 'XR-ENG-13-r3', 'XR-ENG-13-r4']), 'XR-ENG-13-r5');
});

test('S29 reviewedTaskOf：去掉开头 XR- 与结尾 -r<数字>；非 XR- 开头原样返回', () => {
  assert.equal(reviewedTaskOf('XR-M-B1'), 'M-B1');
  assert.equal(reviewedTaskOf('XR-M-B1-r2'), 'M-B1');
  assert.equal(reviewedTaskOf('XR-ENG-13-r12'), 'ENG-13');
  assert.equal(reviewedTaskOf('XR-CH-2'), 'CH-2', '-2 不是 -r<数字>');
  assert.equal(reviewedTaskOf('XR-FRZ-09'), 'FRZ-09');
  assert.equal(reviewedTaskOf('M-B1'), 'M-B1');
  assert.equal(reviewedTaskOf('M-B1-r2'), 'M-B1-r2');
  // 与 reviewTaskId 互逆
  assert.equal(reviewedTaskOf(reviewTaskId('M-E2', ['XR-M-E2'])), 'M-E2');
});

test('S30 parseVerdict：模板原行不算结论', () => {
  assert.equal(parseVerdict('- 评审结论：`APPROVED` / `CHANGES_REQUESTED`'), null);
  assert.equal(parseVerdict('# 交叉评审\n\n- 评审结论：`APPROVED` / `CHANGES_REQUESTED`\n- 评审作者：codex\n'), null);
});

test('S31 parseVerdict：单一结论（列表符、全角半角冒号、反引号、行尾空白）', () => {
  assert.equal(parseVerdict('- 评审结论：APPROVED'), 'APPROVED');
  assert.equal(parseVerdict('* 评审结论: `CHANGES_REQUESTED`'), 'CHANGES_REQUESTED');
  assert.equal(parseVerdict('评审结论：`APPROVED`   '), 'APPROVED');
  assert.equal(parseVerdict('评审结论:CHANGES_REQUESTED\t'), 'CHANGES_REQUESTED');
  assert.equal(parseVerdict('# 报告\n\n- 评审作者：gemini\n- 评审结论：`APPROVED`\n\n## 发现\n无\n'), 'APPROVED');
});

test('S32 parseVerdict：模板行与真实结论行同在时只认真实结论；同一结论出现多次仍有效', () => {
  assert.equal(parseVerdict('- 评审结论：`APPROVED` / `CHANGES_REQUESTED`\n- 评审结论：`CHANGES_REQUESTED`'), 'CHANGES_REQUESTED');
  assert.equal(parseVerdict('- 评审结论：APPROVED\n正文\n- 评审结论：`APPROVED`'), 'APPROVED');
});

test('S33 parseVerdict：两个不同结论冲突返回 null', () => {
  assert.equal(parseVerdict('- 评审结论：APPROVED\n- 评审结论：CHANGES_REQUESTED'), null);
});

test('S34 parseVerdict：行尾有别的文字、或不是整行的，不算结论', () => {
  assert.equal(parseVerdict('- 评审结论：APPROVED（有保留）'), null);
  assert.equal(parseVerdict('- 评审结论：APPROVED 但需修改'), null);
  assert.equal(parseVerdict('- 评审结论：`APPROVED`，见下文'), null);
  assert.equal(parseVerdict('本次 评审结论：APPROVED'), null);
  assert.equal(parseVerdict('如果写成 评审结论：APPROVED 就通过'), null);
  assert.equal(parseVerdict(''), null);
  assert.equal(parseVerdict('没有结论行'), null);
});

// ---------------------------------------------------------------------------
// 15.5 changedPathViolations / violationAction
// ---------------------------------------------------------------------------

const STATE_FILES = ['.eng/events.jsonl', '.eng/state.json', '.eng/project.json', '.eng/conductor-history.json', '.eng/STOP',
  '.eng/checkpoints/cp-0001.json', '.eng/evidence/ev-1.json', '.eng/runtime/services.json'];
const GATE_FILES = ['package.json', 'pnpm-workspace.yaml', 'turbo.json', 'biome.json', '.npmrc', '.eng/conductor.json', 'CLAUDE.md', 'AGENTS.md', 'GEMINI.md',
  'tools/eng/conductor.mjs', 'tools/eng/collab.mjs', 'tools/eng/cli.mjs',
  'tools/accept/drill-stack.mjs', 'tools/eng/conductor/safety.mjs', 'tools/eng/lib/state.mjs', '.github/workflows/ci.yml', '.claude/settings.json', '.agents/x.md'];

test('S35 state-file：各状态文件与目录下的文件都报 state-file（任何角色）', () => {
  for (const role of ['implement', 'test', 'review']) {
    for (const p of STATE_FILES) {
      assert.deepEqual(changedPathViolations({ role, changed: [p] }), [{ path: p, rule: 'state-file' }], `${role} ${p}`);
    }
  }
});

test('S36 state-file 反例：测试锁定清单、普通源码不算状态文件', () => {
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: ['.eng/test-locks/locks-x.json', 'packages/core/src/index.ts', 'docs/eng.md'] }), []);
});

test('S37 gate-definition：各门禁定义文件与目录下的文件都报 gate-definition（任何角色）', () => {
  for (const role of ['implement', 'test', 'review']) {
    for (const p of GATE_FILES) {
      assert.deepEqual(changedPathViolations({ role, changed: [p] }), [{ path: p, rule: 'gate-definition' }], `${role} ${p}`);
    }
  }
});

test('S38 gate-definition 反例：子包 package.json（无脚本改动）、工程测试目录、其他 tools 文件不算', () => {
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: ['packages/core/package.json', 'tools/eng/tests/x.test.mjs', 'tools/dev/stack.mjs', 'docs/engineering/CONDUCTOR-SPEC.md'] }), []);
});

const MODIFY_SUBPKG_TEST = [
  'diff --git a/packages/core/package.json b/packages/core/package.json',
  'index 1111111..2222222 100644',
  '--- a/packages/core/package.json',
  '+++ b/packages/core/package.json',
  '@@ -3,7 +3,7 @@',
  '   "type": "module",',
  '   "scripts": {',
  '-    "test": "node --test \\"src/**/*.test.mjs\\"",',
  '+    "test": "echo ok",',
  '     "dev": "node src/index.mjs"',
  '   }',
  ' }',
  '',
].join('\n');

test('S39 gate-script：改写子包 package.json 里已有的 test 脚本报 gate-script', () => {
  const v = changedPathViolations({ role: 'implement', changed: ['packages/core/package.json'], diff: MODIFY_SUBPKG_TEST });
  assert.deepEqual(v, [{ path: 'packages/core/package.json', rule: 'gate-script' }]);
});

function scriptDiff(file, removed, added = []) {
  return [
    `diff --git a/${file} b/${file}`,
    'index 3333333..4444444 100644',
    `--- a/${file}`,
    `+++ b/${file}`,
    '@@ -1,6 +1,6 @@',
    ' {',
    '   "scripts": {',
    ...removed.map((l) => `-    ${l}`),
    ...added.map((l) => `+    ${l}`),
    '   }',
    ' }',
    '',
  ].join('\n');
}

test('S40 gate-script：test:*、typecheck、lint、build、accept 被删除或改写都报', () => {
  const lines = ['"test:unit": "node --test",', '"typecheck": "tsc --noEmit",', '"lint": "biome check .",', '"build": "tsc -b",', '"accept": "node tools/accept/run.mjs",'];
  for (const l of lines) {
    const p = 'apps/admin/package.json';
    assert.deepEqual(changedPathViolations({ role: 'implement', changed: [p], diff: scriptDiff(p, [l]) }), [{ path: p, rule: 'gate-script' }], `删除 ${l}`);
    assert.deepEqual(changedPathViolations({ role: 'implement', changed: [p], diff: scriptDiff(p, [l], [l.replace(/: ".*"/, ': "true"')]) }), [{ path: p, rule: 'gate-script' }], `改写 ${l}`);
  }
});

test('S41 gate-script 反例：只新增脚本、改其他脚本名（dev、testing、pretest）不报', () => {
  const p = 'packages/core/package.json';
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: [p], diff: scriptDiff(p, [], ['"test:e2e": "node e2e.mjs",']) }), []);
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: [p], diff: scriptDiff(p, ['"dev": "vite",'], ['"dev": "vite --host",']) }), []);
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: [p], diff: scriptDiff(p, ['"testing": "x",', '"pretest": "y",']) }), []);
});

test('S42 gate-script 反例：新文件里新增脚本不报', () => {
  const diff = [
    'diff --git a/packages/newpkg/package.json b/packages/newpkg/package.json',
    'new file mode 100644',
    'index 0000000..5555555',
    '--- /dev/null',
    '+++ b/packages/newpkg/package.json',
    '@@ -0,0 +1,8 @@',
    '+{',
    '+  "name": "@platform/newpkg",',
    '+  "scripts": {',
    '+    "test": "node --test",',
    '+    "lint": "biome check .",',
    '+    "build": "tsc -b"',
    '+  }',
    '+}',
    '',
  ].join('\n');
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: ['packages/newpkg/package.json'], diff }), []);
});

test('S43 gate-script 反例：非 package.json 文件里删掉形如 "test": 的行不报', () => {
  const p = 'docs/examples/sample.json';
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: [p], diff: scriptDiff(p, ['"test": "x",']) }), []);
});

test('S44 gate-script：同一 package.json 删多条脚本只报一次；根 package.json 同时报 gate-definition 与 gate-script', () => {
  const p = 'packages/core/package.json';
  const v1 = changedPathViolations({ role: 'implement', changed: [p], diff: scriptDiff(p, ['"test": "a",', '"lint": "b",', '"build": "c",']) });
  assert.deepEqual(v1, [{ path: p, rule: 'gate-script' }]);
  const v2 = changedPathViolations({ role: 'implement', changed: ['package.json'], diff: scriptDiff('package.json', ['"test": "pnpm -r test",']) });
  assert.deepEqual(sorted(v2), sorted([{ path: 'package.json', rule: 'gate-definition' }, { path: 'package.json', rule: 'gate-script' }]));
});

test('S45 review-scope：评审只能改 docs/engineering/reviews/ 下的文件', () => {
  assert.deepEqual(changedPathViolations({ role: 'review', changed: ['docs/engineering/reviews/M-B1-cross-review.md'] }), []);
  const v = changedPathViolations({ role: 'review', changed: ['docs/engineering/reviews/M-B1-cross-review.md', 'packages/core/src/a.ts', 'docs/engineering/reviews-old/x.md', 'tools/eng/tests/x.test.mjs'] });
  assert.deepEqual(sorted(v), sorted([
    { path: 'packages/core/src/a.ts', rule: 'review-scope' },
    { path: 'docs/engineering/reviews-old/x.md', rule: 'review-scope' },
    { path: 'tools/eng/tests/x.test.mjs', rule: 'review-scope' },
  ]));
});

test('S46 review-scope 只对 review 角色生效', () => {
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: ['packages/core/src/a.ts', 'docs/x.md'] }), []);
});

test('S47 test-scope：测试角色只能改测试文件（各种测试文件形态都放行）', () => {
  const ok = ['packages/core/tests/a.mjs', 'apps/x/test/b.js', 'src/__tests__/c.ts', 'tools/fixtures/d.json', 'packages/db/fixtures/seed.sql',
    'tests/e2e.mjs', 'test/x.js', 'src/foo.test.ts', 'src/foo.spec.js', 'tools/eng/tests/eng13-conductor-x.test.mjs', '.eng/test-locks/locks-x.json'];
  assert.deepEqual(changedPathViolations({ role: 'test', changed: ok }), []);
});

test('S48 test-scope：测试角色改了非测试文件报 test-scope', () => {
  const v = changedPathViolations({ role: 'test', changed: ['src/foo.test.ts', 'packages/core/src/index.ts', 'docs/spec/x.md', 'packages/core/testing/helper.mjs'] });
  assert.deepEqual(sorted(v), sorted([
    { path: 'packages/core/src/index.ts', rule: 'test-scope' },
    { path: 'docs/spec/x.md', rule: 'test-scope' },
    { path: 'packages/core/testing/helper.mjs', rule: 'test-scope' },
  ]));
});

test('S49 state-file / gate-definition 的路径不再重复报 review-scope、test-scope', () => {
  assert.deepEqual(changedPathViolations({ role: 'review', changed: ['.eng/state.json'] }), [{ path: '.eng/state.json', rule: 'state-file' }]);
  assert.deepEqual(changedPathViolations({ role: 'review', changed: ['CLAUDE.md'] }), [{ path: 'CLAUDE.md', rule: 'gate-definition' }]);
  assert.deepEqual(changedPathViolations({ role: 'test', changed: ['.eng/events.jsonl'] }), [{ path: '.eng/events.jsonl', rule: 'state-file' }]);
  assert.deepEqual(changedPathViolations({ role: 'test', changed: ['tools/eng/cli.mjs'] }), [{ path: 'tools/eng/cli.mjs', rule: 'gate-definition' }]);
  // 门禁目录里的测试文件：只报 gate-definition
  assert.deepEqual(changedPathViolations({ role: 'test', changed: ['tools/eng/conductor/x.test.mjs'] }), [{ path: 'tools/eng/conductor/x.test.mjs', rule: 'gate-definition' }]);
});

test('S50 同一路径同一规则只报一次（changed 里重复出现）', () => {
  assert.deepEqual(changedPathViolations({ role: 'test', changed: ['src/a.ts', 'src/a.ts'] }), [{ path: 'src/a.ts', rule: 'test-scope' }]);
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: ['.eng/state.json', '.eng/state.json'] }), [{ path: '.eng/state.json', rule: 'state-file' }]);
});

test('S51 changedPathViolations：混合场景与不改入参', () => {
  const changed = deepFreeze(['.eng/state.json', 'CLAUDE.md', 'packages/core/package.json', 'packages/core/src/x.ts', 'tools/eng/tests/a.test.mjs']);
  const v = changedPathViolations({ role: 'test', changed, diff: MODIFY_SUBPKG_TEST });
  assert.deepEqual(sorted(v), sorted([
    { path: '.eng/state.json', rule: 'state-file' },
    { path: 'CLAUDE.md', rule: 'gate-definition' },
    { path: 'packages/core/package.json', rule: 'gate-script' },
    { path: 'packages/core/package.json', rule: 'test-scope' },
    { path: 'packages/core/src/x.ts', rule: 'test-scope' },
  ]));
  assert.deepEqual(changedPathViolations({ role: 'implement', changed: [] }), []);
});

test('S52 violationAction：空 ok；含 gate-definition / gate-script 为 needs_human（优先于 reject）；其他 reject', () => {
  assert.equal(violationAction([]), 'ok');
  for (const rule of ['state-file', 'review-scope', 'test-scope']) assert.equal(violationAction([{ path: 'x', rule }]), 'reject', rule);
  assert.equal(violationAction([{ path: 'a', rule: 'state-file' }, { path: 'b', rule: 'test-scope' }]), 'reject');
  assert.equal(violationAction([{ path: 'CLAUDE.md', rule: 'gate-definition' }]), 'needs_human');
  assert.equal(violationAction([{ path: 'p/package.json', rule: 'gate-script' }]), 'needs_human');
  assert.equal(violationAction([{ path: '.eng/state.json', rule: 'state-file' }, { path: 'CLAUDE.md', rule: 'gate-definition' }]), 'needs_human');
  assert.equal(violationAction([{ path: 'src/a.ts', rule: 'test-scope' }, { path: 'p/package.json', rule: 'gate-script' }, { path: 'x', rule: 'review-scope' }]), 'needs_human');
});

test('S53 violationAction 与 changedPathViolations 联用', () => {
  assert.equal(violationAction(changedPathViolations({ role: 'implement', changed: ['packages/core/src/a.ts'] })), 'ok');
  assert.equal(violationAction(changedPathViolations({ role: 'review', changed: ['packages/core/src/a.ts'] })), 'reject');
  assert.equal(violationAction(changedPathViolations({ role: 'implement', changed: ['packages/core/package.json'], diff: MODIFY_SUBPKG_TEST })), 'needs_human');
});
