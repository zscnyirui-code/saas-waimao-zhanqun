// FIX-M-I6 第二轮独立验收测试（J2-03，非实现方编写）：I6-01 日志脱敏漏网格式、长串平方级耗时、模型用量字段误遮蔽。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01“结构化日志不含个人数据；上报前清洗敏感字段”、I6-05“日志里没有明文密钥”），
// 修复后独立安全审查 M4（值内凭据漏网）、平方级回溯（100KB 连续字母数字要 10 秒以上）、低级（inputTokens 等被整体遮蔽）。
// 约定（接口）：
//   - redactSensitivePayload 对下列任意字符串值里的凭据部分遮蔽，原值片段不得出现在输出里。
//   - 单个 100KB 字符串的脱敏在 500ms 内完成；允许把超长字符串截断（建议上限 8KB），截断时输出必须带 [TRUNCATED 标记，
//     且截断点之后的凭据也不得泄漏（截掉或遮蔽都算）。
//   - 模型用量字段 inputTokens、outputTokens、maxTokens 的数值与 tokenizer 的字符串原样保留；
//     sessionToken 等真正的令牌键仍整体遮蔽（与已锁定 fix-m-i6-redaction.test.ts 一致）。
// 纯函数测试，不连数据库。凭据样例一律运行时拼接，避免被密钥扫描误报。

import { Worker } from 'node:worker_threads'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

const J = (...parts: string[]) => parts.join('')
/** 生成指定长度、指定字符集的确定性串，用于构造各家凭据格式的主体 */
function body(len: number, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', seed = 7): string {
  let out = ''
  let x = seed
  for (let i = 0; i < len; i += 1) {
    x = (x * 1103515245 + 12345) % 2147483648
    out += alphabet[x % alphabet.length]
  }
  return out
}
const UPPER_DIGIT = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function out(value: unknown): string {
  return JSON.stringify(svc().redactSensitivePayload(value))
}

// [标签, 输入文本, 不得出现在输出里的片段]
const LEAKS: Array<[string, string, string]> = (() => {
  const pw = body(14, undefined, 11)
  const cs = body(24, undefined, 12)
  const ant = body(90, undefined, 13)
  const proj = body(64, undefined, 14)
  const asia = body(16, UPPER_DIGIT, 15)
  const aiza = body(35, undefined, 16)
  const glpat = body(20, undefined, 17)
  const ghpat = body(82, undefined, 18)
  const ghx = body(36, undefined, 19)
  const awsSecret = J(body(20, undefined, 20), '/', body(19, undefined, 21))
  const pp = body(22, undefined, 22)
  const pem = body(64, undefined, 23)
  const code = J('4/0A', body(30, undefined, 24))
  const dbpw = body(16, undefined, 25)
  const rpw = body(16, undefined, 26)
  const httppw = body(16, undefined, 27)
  const tokenAuth = body(32, undefined, 28)
  const digestResp = body(32, 'abcdef0123456789', 29)
  const nego = body(40, undefined, 30)
  const ck1 = body(26, undefined, 31)
  const ck2 = body(18, undefined, 32)
  const sck = body(30, undefined, 33)
  return [
    ['JSON 字符串里的 "password":"…"', J('{"user":"ops","pass', 'word":"', pw, '"}'), pw],
    ['JSON 字符串里的 "client_secret": "…"（冒号后有空格）', J('{"client_', 'secret": "', cs, '"}'), cs],
    ['YAML 风格 client_secret 冒号引号值', J('client_', 'secret', ':', ' "', cs, '"'), cs],
    ['Anthropic sk-ant- 密钥', J('calling with sk-', 'ant-api03-', ant, 'AA'), ant],
    ['OpenAI sk-proj- 密钥', J('key=sk-', 'proj-', proj), proj],
    ['AWS 临时访问键 ASIA…', J('temp creds ', 'AS', 'IA', asia, ' expire soon'), asia],
    ['Google API 密钥 AIza…', J('maps ', 'AI', 'za', aiza), aiza],
    ['GitLab 个人令牌 glpat-', J('gl', 'pat-', glpat), glpat],
    ['GitHub 细粒度令牌 github_pat_', J('git', 'hub_pat_', ghpat), ghpat],
    ['GitHub ghu_ 令牌', J('gh', 'u_', ghx), ghx],
    ['GitHub ghs_ 令牌', J('gh', 's_', ghx), ghx],
    ['GitHub ghr_ 令牌', J('gh', 'r_', ghx), ghx],
    ['aws_secret_access_key 等号赋值（值含斜杠）', J('aws_secret_', 'access_key', '=', awsSecret), awsSecret],
    ['AWS_SECRET_ACCESS_KEY 冒号赋值', J('AWS_SECRET_', 'ACCESS_KEY', ':', ' ', awsSecret), awsSecret],
    ['passphrase=…', J('pass', 'phrase=', pp), pp],
    ['PEM 私钥块', J('key loaded:\n-----BEGIN ', 'PRIVATE KEY-----\n', pem, '\n', pem.slice(8), '\n-----END ', 'PRIVATE KEY-----\n'), pem],
    ['PEM RSA 私钥块（单行）', J('-----BEGIN RSA ', 'PRIVATE KEY-----', pem, '-----END RSA ', 'PRIVATE KEY-----'), pem],
    ['PEM OPENSSH 私钥块', J('-----BEGIN OPENSSH ', 'PRIVATE KEY-----\n', pem, '\n-----END OPENSSH ', 'PRIVATE KEY-----'), pem],
    ['OAuth 回调 code=', J('GET https://app.partner.example/oauth/cb?co', 'de=', code, '&state=xyz'), code.slice(4)],
    ['postgres:// 用户名口令', J('postgres://app:', dbpw, '@10.0.0.5:5432/db'), dbpw],
    ['redis:// 只有口令', J('redis://:', rpw, '@cache:6379/0'), rpw],
    ['https:// userinfo 口令', J('fetch https://deploy:', httppw, '@git.partner.example/repo.git'), httppw],
    ['Authorization: Token 整行', J('Author', 'ization: Token ', tokenAuth), tokenAuth],
    ['Proxy-Authorization: Digest 整行', J('Proxy-Author', 'ization: Digest username="ops", realm="r", response="', digestResp, '"'), digestResp],
    ['Authorization: Negotiate 整行', J('Author', 'ization: Negotiate ', nego), nego],
    ['Cookie 第一个值', J('Cookie: sid=', ck1, '; theme=', ck2), ck1],
    ['Cookie 后续值也遮蔽', J('Cookie: sid=', ck1, '; theme=', ck2), ck2],
    ['Set-Cookie 值', J('Set-Cookie: session=', sck, '; Path=/; HttpOnly'), sck],
  ]
})()

describe('FIX-M-I6 第二轮 · M4 值内凭据漏网格式', () => {
  for (const [label, text, secret] of LEAKS) {
    it(`${label}：原值不出现在输出里（顶层字符串与嵌套字段都一样）`, () => {
      expect(out(text), label).not.toContain(secret)
      expect(out({ note: text, nested: { list: [text] } }), label).not.toContain(secret)
    })
  }

  it('对输出再脱敏一次，凭据也不会因二次处理复现', () => {
    const sec = svc()
    for (const [label, text, secret] of LEAKS) {
      const once = sec.redactSensitivePayload({ note: text })
      const twice = sec.redactSensitivePayload(once)
      expect(JSON.stringify(twice), label).not.toContain(secret)
    }
  })
})

interface TimedRedaction {
  readonly status: 'done' | 'timeout' | 'error'
  readonly elapsedMs: number
  readonly output?: string
  readonly error?: string
}

const GROWTH_OPS_URL = new URL('../src/index.ts', import.meta.url).href

/** worker 里跑一次 redactSensitivePayload，返回调用耗时与 JSON 输出；超时终止，避免回溯拖垮测试进程 */
function redactInWorker(text: string, hardTimeoutMs = 5000): Promise<TimedRedaction> {
  const code = `
const { parentPort, workerData } = require('node:worker_threads');
import(workerData.mod).then((m) => {
  const s = m.createSecurityAndObservabilityService({ db: {} });
  const t = performance.now();
  const r = s.redactSensitivePayload(workerData.text);
  parentPort.postMessage({ status: 'done', elapsedMs: performance.now() - t, output: JSON.stringify(r) });
}).catch((e) => parentPort.postMessage({ status: 'error', elapsedMs: 0, error: String(e && e.message || e) }));
`
  return new Promise((resolve) => {
    const started = performance.now()
    const worker = new Worker(code, { eval: true, workerData: { mod: GROWTH_OPS_URL, text } })
    const timer = setTimeout(() => {
      void worker.terminate()
      resolve({ status: 'timeout', elapsedMs: performance.now() - started })
    }, hardTimeoutMs)
    worker.once('message', (msg: TimedRedaction) => {
      clearTimeout(timer)
      void worker.terminate()
      resolve(msg)
    })
    worker.once('error', (err) => {
      clearTimeout(timer)
      resolve({ status: 'error', elapsedMs: 0, error: err.message })
    })
  })
}

describe('FIX-M-I6 第二轮 · 长字符串脱敏耗时（平方级回溯）', () => {
  const N = 100_000
  const inputs: Array<[string, string]> = [
    ['连续字母 a', 'a'.repeat(N)],
    ['连续 ey（JWT 前缀）', 'ey'.repeat(N / 2)],
    ['a_ 交替（键值前缀）', 'a_'.repeat(N / 2)],
    ['a@ 后接 a. 重复（邮箱域名）', `a@${'a.'.repeat(N / 2)}`],
  ]
  for (const [label, text] of inputs) {
    it(`100KB ${label}：500ms 内完成，截断时带 [TRUNCATED 标记`, async () => {
      const r = await redactInWorker(text)
      expect(r.error, r.error).toBeUndefined()
      expect(r.status, `${label} 5 秒内没有返回`).toBe('done')
      expect(r.elapsedMs, `${label} 耗时 ${r.elapsedMs.toFixed(0)}ms`).toBeLessThan(500)
      const value = JSON.parse(r.output ?? '""') as string
      expect(typeof value).toBe('string')
      if (value.length < text.length) expect(value).toContain('[TRUNCATED')
    }, 15_000)
  }

  it('100KB 填充之后的口令：500ms 内完成，且口令不泄漏（截掉或遮蔽都可以）', async () => {
    const pw = body(20, undefined, 40)
    const r = await redactInWorker(J('a'.repeat(N), ' pass', 'word=', pw))
    expect(r.status).toBe('done')
    expect(r.elapsedMs).toBeLessThan(500)
    expect(r.output ?? '').not.toContain(pw)
  }, 15_000)
})

describe('FIX-M-I6 第二轮 · 模型用量字段不被误遮蔽', () => {
  it('inputTokens、outputTokens、maxTokens 数值与 tokenizer 原样保留，sessionToken 仍被遮蔽', () => {
    const sessionTok = J('MRK', 'SESS', body(12, undefined, 50))
    const redacted = svc().redactSensitivePayload({
      model: 'claude-x',
      inputTokens: 1234,
      outputTokens: 567,
      maxTokens: 4096,
      tokenizer: 'cl100k_base',
      usage: { inputTokens: 10, outputTokens: 20 },
      sessionToken: sessionTok,
    }) as Record<string, unknown>
    expect(redacted.inputTokens).toBe(1234)
    expect(redacted.outputTokens).toBe(567)
    expect(redacted.maxTokens).toBe(4096)
    expect(redacted.tokenizer).toBe('cl100k_base')
    expect(redacted.usage).toEqual({ inputTokens: 10, outputTokens: 20 })
    expect(JSON.stringify(redacted)).not.toContain(sessionTok)
  })
})
