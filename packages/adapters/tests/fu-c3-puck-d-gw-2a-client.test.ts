// FU-C3-PUCK-D-GW-2A 独立验收测试 · 规格 A（docs/engineering/FU-C3-PUCK-D-GW-2A-SPEC.md §A）
// OpenAI 兼容聊天补全客户端 createOpenAiCompatibleChatClient（从 @platform/adapters 出口导出）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 只用注入的假 fetch（记录调用、返回任意 Response 或挂起），不发真实网络请求，不是真实 LiteLLM 集成。
// 新导出在实现之前不存在：用 `import * as` 取出口，每条用例各自失败，而不是整个文件加载失败。
//
// 测试作者替规格定下的假设：
// - 请求 URL 按字符串比较：`<baseUrl 去末尾斜杠>/v1/chat/completions`；baseUrl 可带路径前缀。
// - 请求头 Content-Type 恰为 `application/json`（不带 charset）；Authorization 恰为 `Bearer <apiKey>`。
// - 没有 maxTokens / jsonSchema 时请求体恰为 { model, messages, stream: false }，不带多余字段。
// - “不泄露”的检查对象：错误的 message 与 JSON.stringify(details)；不得含 apiKey、`Bearer `、响应正文里的标记串。
// - 网络错误（fetch 抛错）本身的 message 里带了 apiKey 时，也不得把它透传进 AppError。
// - 超时：到时后 fetch 收到的 signal 处于 aborted 状态，complete 以 external_unavailable 拒绝；
//   默认 60000ms 用 vitest 假定时器验证（规格写明用 AbortController 计时）。
// - usage 的“非负整数”指 Number.isInteger 且 >= 0 的 number；字符串数字不算。
// - cachedTokens 等于 inputTokens 时采用（规格“不大于”）。

import { AppError } from '@platform/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as adaptersModule from '../src/index.ts'

// ---------------------------------------------------------------- 被测出口

interface ChatRequest {
  model: string
  messages: readonly { role: 'system' | 'user'; content: string }[]
  jsonSchema?: { name: string; schema: Record<string, unknown> }
  maxTokens?: number
  idempotencyKey?: string
}
interface ChatResult {
  text: string
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number }
  finishReason: string | null
}
interface ChatClient {
  complete(req: ChatRequest): Promise<ChatResult>
}
interface ClientOpts {
  baseUrl: unknown
  apiKey: unknown
  fetch: unknown
  timeoutMs?: unknown
  allowInsecureLocal?: boolean
}
type Factory = (opts: ClientOpts) => ChatClient

function factory(): Factory {
  const f = (adaptersModule as Record<string, unknown>).createOpenAiCompatibleChatClient
  if (typeof f !== 'function') throw new Error('@platform/adapters 未导出 createOpenAiCompatibleChatClient')
  return f as Factory
}

// ---------------------------------------------------------------- 假 fetch

const API_KEY = 'sk-test-SECRETKEY-0123456789abcdef'
const BODY_MARKER = 'UPSTREAM-BODY-MARKER-7f3a'
const BASE_URL = 'https://llm-gw.example.com'

interface RecordedCall {
  url: string
  method: string
  headers: Headers
  bodyText: string | null
  signal: AbortSignal | null
}

type Responder = (call: RecordedCall, index: number) => Promise<Response> | Response

function createFakeFetch(responder: Responder): { fetch: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    let url: string
    let method = init?.method ?? 'GET'
    const headers = new Headers()
    let bodyText: string | null = null
    let signal: AbortSignal | null = init?.signal ?? null
    if (typeof input === 'string') url = input
    else if (input instanceof URL) url = input.href
    else {
      url = input.url
      method = init?.method ?? input.method
      input.headers.forEach((v, k) => headers.set(k, v))
      if (input.body !== null && init?.body === undefined) bodyText = await input.clone().text()
      signal = init?.signal ?? input.signal
    }
    new Headers(init?.headers).forEach((v, k) => headers.set(k, v))
    if (init?.body !== undefined && init.body !== null) {
      bodyText = typeof init.body === 'string' ? init.body : await new Response(init.body).text()
    }
    const call: RecordedCall = { url, method: method.toUpperCase(), headers, bodyText, signal }
    calls.push(call)
    return responder(call, calls.length)
  }
  return { fetch: fakeFetch as typeof fetch, calls }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function okBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content: 'hello world' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
    ...overrides,
  }
}

function makeClient(responder: Responder, extra: Partial<ClientOpts> = {}): { client: ChatClient; calls: RecordedCall[] } {
  const { fetch: f, calls } = createFakeFetch(responder)
  const client = factory()({ baseUrl: BASE_URL, apiKey: API_KEY, fetch: f, ...extra })
  return { client, calls }
}

const BASIC_REQ: ChatRequest = {
  model: 'qwen_intl_sg',
  messages: [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: '{"q":"hi"}' },
  ],
}

function catchSync(fn: () => unknown): unknown {
  try {
    fn()
  } catch (e) {
    return e
  }
  throw new Error('期望抛错，但没有抛')
}

async function catchAsync(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error('期望拒绝，但成功返回')
}

function expectNoLeak(err: unknown): void {
  const e = err as AppError
  const blob = `${String(e.message)}\n${JSON.stringify(e.details ?? null)}`
  expect(blob).not.toContain(API_KEY)
  expect(blob).not.toContain('SECRETKEY')
  expect(blob).not.toContain('Bearer ')
  expect(blob).not.toContain(BODY_MARKER)
}

function expectAppErrorCode(err: unknown, code: string): void {
  expect(err).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  expectNoLeak(err)
}

const noCallFetch: Responder = () => {
  throw new Error('不应调用 fetch')
}

afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------- 创建校验

describe('A · 创建时校验（invalid_input，消息不含 apiKey）', () => {
  const validFetch = createFakeFetch(noCallFetch).fetch

  it.each([
    ['不能被 URL 解析', 'not a url'],
    ['http 公网主机', 'http://llm-gw.example.com'],
    ['http 本机但未开 allowInsecureLocal（127.0.0.1）', 'http://127.0.0.1:4000'],
    ['http 本机但未开 allowInsecureLocal（localhost）', 'http://localhost:4000'],
    ['带用户名口令', 'https://user:pass@llm-gw.example.com'],
    ['只带用户名', 'https://user@llm-gw.example.com'],
    ['带查询串', 'https://llm-gw.example.com/?k=v'],
    ['带片段', 'https://llm-gw.example.com/#frag'],
    ['ftp 协议', 'ftp://llm-gw.example.com'],
    ['空串', ''],
  ])('baseUrl %s → invalid_input', (_label, baseUrl) => {
    const err = catchSync(() => factory()({ baseUrl, apiKey: API_KEY, fetch: validFetch }))
    expectAppErrorCode(err, 'invalid_input')
  })

  it.each([
    ['http 公网主机', 'http://llm-gw.example.com'],
    ['http 其他内网地址', 'http://10.0.0.5:4000'],
    ['http 127.0.0.2', 'http://127.0.0.2:4000'],
    ['本机但带口令', 'http://u:p@127.0.0.1:4000'],
    ['本机但带查询串', 'http://localhost:4000/?x=1'],
  ])('allowInsecureLocal=true 时 %s 仍 → invalid_input', (_label, baseUrl) => {
    const err = catchSync(() => factory()({ baseUrl, apiKey: API_KEY, fetch: validFetch, allowInsecureLocal: true }))
    expectAppErrorCode(err, 'invalid_input')
  })

  it.each([
    ['https 主机', 'https://llm-gw.example.com', false],
    ['https 末尾斜杠', 'https://llm-gw.example.com/', false],
    ['https 带端口与路径', 'https://llm-gw.example.com:8443/litellm', false],
    ['http://127.0.0.1（允许本机）', 'http://127.0.0.1', true],
    ['http://127.0.0.1:4000（允许本机）', 'http://127.0.0.1:4000', true],
    ['http://localhost:4000（允许本机）', 'http://localhost:4000', true],
  ])('合法 baseUrl：%s', (_label, baseUrl, allowInsecureLocal) => {
    const client = factory()({ baseUrl, apiKey: API_KEY, fetch: validFetch, allowInsecureLocal })
    expect(typeof client.complete).toBe('function')
  })

  it.each([
    ['空串', ''],
    ['全空白', '   \t '],
    ['非字符串', 12345],
    ['undefined', undefined],
  ])('apiKey %s → invalid_input', (_label, apiKey) => {
    const err = catchSync(() => factory()({ baseUrl: BASE_URL, apiKey, fetch: validFetch }))
    expectAppErrorCode(err, 'invalid_input')
  })

  it.each([
    ['0', 0],
    ['负数', -1],
    ['超过 600000', 600_001],
    ['小数', 1.5],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['字符串', '1000'],
  ])('timeoutMs %s → invalid_input', (_label, timeoutMs) => {
    const err = catchSync(() => factory()({ baseUrl: BASE_URL, apiKey: API_KEY, fetch: validFetch, timeoutMs }))
    expectAppErrorCode(err, 'invalid_input')
  })

  it.each([1, 600_000, 30_000])('timeoutMs 边界合法值 %s', (timeoutMs) => {
    const client = factory()({ baseUrl: BASE_URL, apiKey: API_KEY, fetch: validFetch, timeoutMs })
    expect(typeof client.complete).toBe('function')
  })

  it.each([
    ['undefined', undefined],
    ['字符串', 'fetch'],
    ['对象', {}],
  ])('fetch 不是函数（%s）→ invalid_input', (_label, f) => {
    const err = catchSync(() => factory()({ baseUrl: BASE_URL, apiKey: API_KEY, fetch: f }))
    expectAppErrorCode(err, 'invalid_input')
  })

  it('apiKey 合法但其他字段非法时，错误消息与 details 都不含 apiKey', () => {
    const err = catchSync(() => factory()({ baseUrl: 'http://evil.example.com', apiKey: API_KEY, fetch: validFetch }))
    expectAppErrorCode(err, 'invalid_input')
  })
})

// ---------------------------------------------------------------- 请求

describe('A · 请求的 URL、方法、头与体', () => {
  it('POST 到 <baseUrl>/v1/chat/completions，只调一次 fetch', async () => {
    const { client, calls } = makeClient(() => jsonResponse(okBody()))
    await client.complete(BASIC_REQ)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://llm-gw.example.com/v1/chat/completions')
    expect(calls[0]?.method).toBe('POST')
  })

  it.each([
    ['末尾一个斜杠', 'https://llm-gw.example.com/', 'https://llm-gw.example.com/v1/chat/completions'],
    ['带路径前缀', 'https://llm-gw.example.com/litellm', 'https://llm-gw.example.com/litellm/v1/chat/completions'],
    ['带路径前缀且末尾斜杠', 'https://llm-gw.example.com/litellm/', 'https://llm-gw.example.com/litellm/v1/chat/completions'],
    ['本机 http（允许）', 'http://127.0.0.1:4000', 'http://127.0.0.1:4000/v1/chat/completions'],
  ])('baseUrl %s 拼出正确地址', async (_label, baseUrl, expected) => {
    const { client, calls } = makeClient(() => jsonResponse(okBody()), { baseUrl, allowInsecureLocal: true })
    await client.complete(BASIC_REQ)
    expect(calls[0]?.url).toBe(expected)
  })

  it('请求头带 Authorization: Bearer <apiKey> 与 Content-Type: application/json；无 idempotencyKey 时不带 Idempotency-Key', async () => {
    const { client, calls } = makeClient(() => jsonResponse(okBody()))
    await client.complete(BASIC_REQ)
    const h = calls[0]?.headers
    expect(h?.get('authorization')).toBe(`Bearer ${API_KEY}`)
    expect(h?.get('content-type')).toBe('application/json')
    expect(h?.has('idempotency-key')).toBe(false)
  })

  it('有 idempotencyKey 时加 Idempotency-Key 头', async () => {
    const { client, calls } = makeClient(() => jsonResponse(okBody()))
    await client.complete({ ...BASIC_REQ, idempotencyKey: 'idem-abc-001' })
    expect(calls[0]?.headers.get('idempotency-key')).toBe('idem-abc-001')
  })

  it('基本请求体恰为 { model, messages, stream: false }', async () => {
    const { client, calls } = makeClient(() => jsonResponse(okBody()))
    await client.complete(BASIC_REQ)
    const body = JSON.parse(calls[0]?.bodyText ?? 'null')
    expect(body).toEqual({ model: 'qwen_intl_sg', messages: BASIC_REQ.messages, stream: false })
    expect(body).not.toHaveProperty('max_tokens')
    expect(body).not.toHaveProperty('response_format')
  })

  it('有 maxTokens 时加 max_tokens；有 jsonSchema 时加 response_format(json_schema, strict)', async () => {
    const schema = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] }
    const { client, calls } = makeClient(() => jsonResponse(okBody()))
    await client.complete({ ...BASIC_REQ, maxTokens: 512, jsonSchema: { name: 'output', schema } })
    const body = JSON.parse(calls[0]?.bodyText ?? 'null')
    expect(body).toEqual({
      model: 'qwen_intl_sg',
      messages: BASIC_REQ.messages,
      stream: false,
      max_tokens: 512,
      response_format: { type: 'json_schema', json_schema: { name: 'output', schema, strict: true } },
    })
  })

  it('请求体不含 apiKey', async () => {
    const { client, calls } = makeClient(() => jsonResponse(okBody()))
    await client.complete({ ...BASIC_REQ, idempotencyKey: 'k1' })
    expect(calls[0]?.bodyText).not.toContain(API_KEY)
  })

  it.each([
    ['model 为空串', { ...BASIC_REQ, model: '' }],
    ['messages 为空数组', { ...BASIC_REQ, messages: [] }],
    ['messages 某条 content 不是字符串', { ...BASIC_REQ, messages: [{ role: 'user', content: 42 }] }],
    [
      'messages 某条 content 为 null',
      {
        ...BASIC_REQ,
        messages: [
          { role: 'system', content: 'ok' },
          { role: 'user', content: null },
        ],
      },
    ],
  ])('%s → invalid_input 且不发请求', async (_label, req) => {
    const { client, calls } = makeClient(() => jsonResponse(okBody()))
    const err = await catchAsync(client.complete(req as unknown as ChatRequest))
    expectAppErrorCode(err, 'invalid_input')
    expect(calls).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- 超时

describe('A · 超时（AbortController）', () => {
  it('到 timeoutMs 时 abort 并抛 external_unavailable，只调一次 fetch', async () => {
    let seenSignal: AbortSignal | null = null
    const { client, calls } = makeClient(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          seenSignal = call.signal
          if (call.signal === null) return // 没给 signal：永远挂起，靠用例超时暴露
          call.signal.addEventListener('abort', () => {
            const e = new Error(`aborted ${API_KEY}`)
            e.name = 'AbortError'
            reject(e)
          })
        }),
      { timeoutMs: 30 },
    )
    const started = Date.now()
    const err = await catchAsync(client.complete(BASIC_REQ))
    expectAppErrorCode(err, 'external_unavailable')
    expect(calls).toHaveLength(1)
    expect(seenSignal).not.toBeNull()
    expect((seenSignal as AbortSignal | null)?.aborted).toBe(true)
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('默认超时 60000ms：59999ms 时未 abort，60000ms 时 abort', async () => {
    vi.useFakeTimers()
    let seenSignal: AbortSignal | null = null
    const { client } = makeClient(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          seenSignal = call.signal
          call.signal?.addEventListener('abort', () => {
            const e = new Error('aborted')
            e.name = 'AbortError'
            reject(e)
          })
        }),
    )
    const settled = client.complete(BASIC_REQ).then(
      () => ({ ok: true as const, err: null }),
      (err: unknown) => ({ ok: false as const, err }),
    )
    await vi.advanceTimersByTimeAsync(59_999)
    expect(seenSignal).not.toBeNull()
    expect((seenSignal as AbortSignal | null)?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect((seenSignal as AbortSignal | null)?.aborted).toBe(true)
    const r = await settled
    expect(r.ok).toBe(false)
    expectAppErrorCode(r.err, 'external_unavailable')
  })
})

// ---------------------------------------------------------------- 错误映射

describe('A · 响应错误映射（只调一次 fetch，不泄露 apiKey / 请求头 / 响应正文）', () => {
  const leakyBody = { error: { message: `${BODY_MARKER} invalid key ${API_KEY}`, type: 'auth' } }

  it('fetch 本身抛错 → external_unavailable', async () => {
    const { client, calls } = makeClient(() => {
      throw new TypeError(`fetch failed: ${API_KEY} ${BODY_MARKER}`)
    })
    const err = await catchAsync(client.complete(BASIC_REQ))
    expectAppErrorCode(err, 'external_unavailable')
    expect(calls).toHaveLength(1)
  })

  it.each([
    [429, 'rate_limited'],
    [400, 'invalid_input'],
    [422, 'invalid_input'],
    [401, 'external_unavailable'],
    [403, 'external_unavailable'],
    [404, 'external_unavailable'],
    [408, 'external_unavailable'],
    [500, 'external_unavailable'],
    [502, 'external_unavailable'],
    [503, 'external_unavailable'],
  ])('HTTP %s → %s，且不重试', async (status, code) => {
    const { client, calls } = makeClient(() => jsonResponse(leakyBody, status))
    const err = await catchAsync(client.complete(BASIC_REQ))
    expectAppErrorCode(err, code)
    expect(calls).toHaveLength(1)
  })

  it('非 2xx 且正文不是 JSON（纯文本含标记）→ external_unavailable，不带出正文', async () => {
    const { client, calls } = makeClient(() => new Response(`<html>${BODY_MARKER} ${API_KEY}</html>`, { status: 502 }))
    const err = await catchAsync(client.complete(BASIC_REQ))
    expectAppErrorCode(err, 'external_unavailable')
    expect(calls).toHaveLength(1)
  })

  it('2xx 但正文不是 JSON → external_unavailable', async () => {
    const { client } = makeClient(() => new Response(`not json ${BODY_MARKER}`, { status: 200 }))
    expectAppErrorCode(await catchAsync(client.complete(BASIC_REQ)), 'external_unavailable')
  })

  it.each([
    ['choices 缺失', { choices: undefined }],
    ['choices 为空数组', { choices: [] }],
    ['message 缺失', { choices: [{ index: 0, finish_reason: 'stop' }] }],
    ['content 为 null', { choices: [{ index: 0, message: { role: 'assistant', content: null }, finish_reason: 'stop' }] }],
    ['content 为数字', { choices: [{ index: 0, message: { role: 'assistant', content: 7 }, finish_reason: 'stop' }] }],
    ['content 为数组', { choices: [{ index: 0, message: { role: 'assistant', content: [{ type: 'text', text: BODY_MARKER }] }, finish_reason: 'stop' }] }],
  ])('2xx 但 %s → external_unavailable', async (_label, overrides) => {
    const { client } = makeClient(() => jsonResponse(okBody(overrides)))
    expectAppErrorCode(await catchAsync(client.complete(BASIC_REQ)), 'external_unavailable')
  })

  it.each([
    ['usage 缺失', { usage: undefined }],
    ['usage 为 null', { usage: null }],
    ['prompt_tokens 缺失', { usage: { completion_tokens: 30 } }],
    ['completion_tokens 缺失', { usage: { prompt_tokens: 120 } }],
    ['prompt_tokens 为负', { usage: { prompt_tokens: -1, completion_tokens: 30 } }],
    ['completion_tokens 为小数', { usage: { prompt_tokens: 120, completion_tokens: 1.5 } }],
    ['prompt_tokens 为字符串数字', { usage: { prompt_tokens: '120', completion_tokens: 30 } }],
    ['completion_tokens 为 null', { usage: { prompt_tokens: 120, completion_tokens: null } }],
  ])('2xx 但 %s → external_unavailable（没有用量不能交付）', async (_label, overrides) => {
    const { client } = makeClient(() => jsonResponse(okBody(overrides)))
    expectAppErrorCode(await catchAsync(client.complete(BASIC_REQ)), 'external_unavailable')
  })

  it('同一客户端连续两次失败，每次各只调一次 fetch（客户端内不重试）', async () => {
    const { client, calls } = makeClient(() => jsonResponse(leakyBody, 503))
    await catchAsync(client.complete(BASIC_REQ))
    await catchAsync(client.complete(BASIC_REQ))
    expect(calls).toHaveLength(2)
  })
})

// ---------------------------------------------------------------- 成功与用量

describe('A · 成功响应与用量解析', () => {
  it('text、usage、finishReason 按规格取值；cached_tokens 缺失为 0', async () => {
    const { client, calls } = makeClient(() => jsonResponse(okBody()))
    const r = await client.complete(BASIC_REQ)
    expect(r).toEqual({ text: 'hello world', usage: { inputTokens: 120, outputTokens: 30, cachedTokens: 0 }, finishReason: 'stop' })
    expect(calls).toHaveLength(1)
  })

  it('usage 允许为 0（非负整数）', async () => {
    const { client } = makeClient(() => jsonResponse(okBody({ usage: { prompt_tokens: 0, completion_tokens: 0 } })))
    const r = await client.complete(BASIC_REQ)
    expect(r.usage).toEqual({ inputTokens: 0, outputTokens: 0, cachedTokens: 0 })
  })

  it('content 为空串也是字符串，照常返回', async () => {
    const { client } = makeClient(() => jsonResponse(okBody({ choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }] })))
    const r = await client.complete(BASIC_REQ)
    expect(r.text).toBe('')
    expect(r.finishReason).toBe('length')
  })

  it.each([
    ['合法且小于 inputTokens', 40, 40],
    ['等于 inputTokens', 120, 120],
    ['为 0', 0, 0],
    ['大于 inputTokens → 0', 121, 0],
    ['为负 → 0', -5, 0],
    ['为小数 → 0', 3.5, 0],
    ['为字符串 → 0', '40', 0],
    ['为 null → 0', null, 0],
  ])('cachedTokens：prompt_tokens_details.cached_tokens %s', async (_label, cached, expected) => {
    const { client } = makeClient(() =>
      jsonResponse(okBody({ usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: cached } } })),
    )
    const r = await client.complete(BASIC_REQ)
    expect(r.usage).toEqual({ inputTokens: 120, outputTokens: 30, cachedTokens: expected })
  })

  it('prompt_tokens_details 为 null 时 cachedTokens 为 0', async () => {
    const { client } = makeClient(() => jsonResponse(okBody({ usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: null } })))
    expect((await client.complete(BASIC_REQ)).usage.cachedTokens).toBe(0)
  })

  it.each([
    ['缺失', undefined],
    ['null', null],
    ['数字', 1],
  ])('finish_reason %s → finishReason 为 null', async (_label, fr) => {
    const { client } = makeClient(() => jsonResponse(okBody({ choices: [{ index: 0, message: { role: 'assistant', content: 'x' }, finish_reason: fr }] })))
    expect((await client.complete(BASIC_REQ)).finishReason).toBeNull()
  })

  it('同一请求调用两次各发一次请求，结果一致（客户端无隐藏缓存/重放副作用）', async () => {
    const { client, calls } = makeClient(() => jsonResponse(okBody()))
    const a = await client.complete({ ...BASIC_REQ, idempotencyKey: 'same-key' })
    const b = await client.complete({ ...BASIC_REQ, idempotencyKey: 'same-key' })
    expect(a).toEqual(b)
    expect(calls).toHaveLength(2)
    expect(calls.map((c) => c.headers.get('idempotency-key'))).toEqual(['same-key', 'same-key'])
  })
})
