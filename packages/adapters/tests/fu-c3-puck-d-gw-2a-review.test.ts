// FU-C3-PUCK-D-GW-2A 安全审查后的回归测试 · adapters 侧（createOpenAiCompatibleChatClient 加固）
// 由非实现方编写并锁定，实现者不得修改。
//
// 目标行为：
// - fetch 的 init 带 redirect: 'error'（请求体是商户数据，不许跟随重定向转发）。
// - 注入的 fetch 完全不理会 signal（永不返回）时，在 timeoutMs 后抛 AppError('external_unavailable')。
// - 响应正文读取卡住时同样按 timeoutMs 超时。
// - 响应正文超过导出常量 MAX_CHAT_RESPONSE_BYTES（4 MiB）时抛 external_unavailable：
//   content-length 头超限、无该头但流式正文超限两种都要拦。
// - 非 2xx 时取消响应正文（不把上游正文留着不读）。
// - 任何错误的 message / details 都不含 apiKey、`Bearer `、上游正文标记。
//
// 只用注入的假 fetch，不发真实网络请求，不是真实 LiteLLM 集成。
// 测试作者的假设：
// - 超时用小 timeoutMs（40ms）真实计时；“按时”以 2000ms 内拒绝为准（远小于用例超时）。
// - 恰好等于 MAX_CHAT_RESPONSE_BYTES 的正文不算超限（规格写“超过”）。
// - 流式超限时客户端停止读取并取消流：流的 cancel 回调被调用，且拉取的字节数不会远超上限（≤ 上限 + 一个块）。
// - 非 2xx 的 cancel 可能异步发生：在拒绝后最多等 200ms 观察。

import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import * as adaptersModule from '../src/index.ts'

// ---------------------------------------------------------------- 被测出口

interface ChatRequest {
  model: string
  messages: readonly { role: 'system' | 'user'; content: string }[]
  maxTokens?: number
}
interface ChatResult {
  text: string
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number }
  finishReason: string | null
}
interface ChatClient {
  complete(req: ChatRequest): Promise<ChatResult>
}
type Factory = (opts: { baseUrl: string; apiKey: string; fetch: unknown; timeoutMs?: number }) => ChatClient

function factory(): Factory {
  const f = (adaptersModule as Record<string, unknown>).createOpenAiCompatibleChatClient
  if (typeof f !== 'function') throw new Error('@platform/adapters 未导出 createOpenAiCompatibleChatClient')
  return f as Factory
}

function maxBytes(): number {
  const v = (adaptersModule as Record<string, unknown>).MAX_CHAT_RESPONSE_BYTES
  if (typeof v !== 'number') throw new Error('@platform/adapters 未导出 MAX_CHAT_RESPONSE_BYTES')
  return v
}

// ---------------------------------------------------------------- 夹具

const API_KEY = 'fake-key-REVIEWONLY-not-a-real-credential'
const BODY_MARKER = 'UPSTREAM-REVIEW-MARKER-91c2'
const BASE_URL = 'https://llm-gw.example.com'
const TIMEOUT_MS = 40
const MiB = 1024 * 1024

const REQ: ChatRequest = {
  model: 'qwen_intl_sg',
  messages: [
    { role: 'system', content: 'sys' },
    { role: 'user', content: '{"q":"hi"}' },
  ],
}

interface Call {
  input: unknown
  init: RequestInit | undefined
}

function makeClient(responder: (call: Call) => Promise<Response> | Response, timeoutMs?: number): { client: ChatClient; calls: Call[] } {
  const calls: Call[] = []
  const fakeFetch = (input: unknown, init?: RequestInit): Promise<Response> => {
    const call = { input, init }
    calls.push(call)
    return Promise.resolve().then(() => responder(call))
  }
  const client = factory()({ baseUrl: BASE_URL, apiKey: API_KEY, fetch: fakeFetch, ...(timeoutMs !== undefined ? { timeoutMs } : {}) })
  return { client, calls }
}

function okJson(extraBytes = 0): string {
  const body = JSON.stringify({
    id: 'chatcmpl-1',
    choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 3 },
  })
  return body + ' '.repeat(extraBytes)
}

const never = <T>(): Promise<T> => new Promise<T>(() => {})

async function catchAsync(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error('期望拒绝，但成功返回')
}

function expectCode(err: unknown, code: string): void {
  expect(err).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  const blob = `${String((err as AppError).message)}\n${JSON.stringify((err as AppError).details ?? null)}`
  expect(blob).not.toContain(API_KEY)
  expect(blob).not.toContain('REVIEWONLY')
  expect(blob).not.toContain('Bearer ')
  expect(blob).not.toContain(BODY_MARKER)
}

async function waitFor(cond: () => boolean, ms = 200): Promise<void> {
  const until = Date.now() + ms
  while (!cond() && Date.now() < until) await new Promise((r) => setTimeout(r, 5))
}

// ---------------------------------------------------------------- 重定向

describe('审查回归 · 不跟随重定向', () => {
  it("fetch 的 init 带 redirect: 'error'", async () => {
    const { client, calls } = makeClient(() => new Response(okJson(), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const r = await client.complete(REQ)
    expect(r.text).toBe('hello')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.init?.redirect).toBe('error')
  })

  it('上游返回 3xx（假 fetch 不跟随）→ external_unavailable，不泄露', async () => {
    const { client } = makeClient(() => new Response(BODY_MARKER, { status: 302, headers: { Location: 'https://evil.example.net/' } }))
    expectCode(await catchAsync(client.complete(REQ)), 'external_unavailable')
  })
})

// ---------------------------------------------------------------- 超时

describe('审查回归 · fetch 不理会 signal 时仍按 timeoutMs 超时', () => {
  it('fetch 永不返回、也不监听 abort → timeoutMs 后 external_unavailable，只调一次', async () => {
    const { client, calls } = makeClient(() => never<Response>(), TIMEOUT_MS)
    const started = Date.now()
    const err = await catchAsync(client.complete(REQ))
    const elapsed = Date.now() - started
    expectCode(err, 'external_unavailable')
    expect(elapsed).toBeGreaterThanOrEqual(TIMEOUT_MS - 5)
    expect(elapsed).toBeLessThan(2_000)
    expect(calls).toHaveLength(1)
    // 超时后发给 fetch 的 signal 应已 abort（即便 fetch 不理会它）
    expect(calls[0]?.init?.signal?.aborted).toBe(true)
  })

  it('响应头已到、正文读取卡住（流永不推数据、不理会取消）→ timeoutMs 后 external_unavailable', async () => {
    const stuck = new ReadableStream<Uint8Array>({
      pull: () => never<void>(),
    })
    const { client } = makeClient(() => new Response(stuck, { status: 200, headers: { 'Content-Type': 'application/json' } }), TIMEOUT_MS)
    const started = Date.now()
    const err = await catchAsync(client.complete(REQ))
    expectCode(err, 'external_unavailable')
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('正文推了一半后卡住 → 同样超时', async () => {
    const half = okJson().slice(0, 20)
    let sent = false
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (!sent) {
          sent = true
          ctrl.enqueue(new TextEncoder().encode(half))
          return
        }
        return never<void>()
      },
    })
    const { client } = makeClient(() => new Response(stream, { status: 200 }), TIMEOUT_MS)
    const started = Date.now()
    expectCode(await catchAsync(client.complete(REQ)), 'external_unavailable')
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

// ---------------------------------------------------------------- 正文上限

describe('审查回归 · 响应正文上限 MAX_CHAT_RESPONSE_BYTES', () => {
  it('导出常量恰为 4 MiB', () => {
    expect(maxBytes()).toBe(4 * MiB)
  })

  it('content-length 头超限 → external_unavailable，且不读完正文', async () => {
    let pulled = 0
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulled += 1
        if (pulled > 10) return never<void>()
        ctrl.enqueue(new TextEncoder().encode(BODY_MARKER))
      },
      cancel() {
        cancelled = true
      },
    })
    const { client } = makeClient(() => new Response(stream, { status: 200, headers: { 'Content-Length': String(4 * MiB + 1) } }), 5_000)
    const started = Date.now()
    expectCode(await catchAsync(client.complete(REQ)), 'external_unavailable')
    // 不应靠超时才失败
    expect(Date.now() - started).toBeLessThan(2_000)
    await waitFor(() => cancelled)
    expect(cancelled).toBe(true)
  })

  it('content-length 头远超上限（1 GiB）→ external_unavailable', async () => {
    const { client } = makeClient(() => new Response(okJson(), { status: 200, headers: { 'Content-Length': String(1024 * MiB) } }), 5_000)
    expectCode(await catchAsync(client.complete(REQ)), 'external_unavailable')
  })

  it('无 content-length、流式正文超过上限 → external_unavailable，停止读取并取消流', async () => {
    const chunk = new Uint8Array(MiB).fill(0x20)
    let pulledBytes = 0
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(ctrl) {
          // 无穷流：只要还在读就一直给
          pulledBytes += chunk.byteLength
          ctrl.enqueue(chunk)
        },
        cancel() {
          cancelled = true
        },
      },
      { highWaterMark: 0 },
    )
    const { client } = makeClient(() => {
      const res = new Response(stream, { status: 200 })
      expect(res.headers.get('content-length')).toBeNull()
      return res
    }, 5_000)
    const started = Date.now()
    expectCode(await catchAsync(client.complete(REQ)), 'external_unavailable')
    expect(Date.now() - started).toBeLessThan(2_000)
    await waitFor(() => cancelled)
    expect(cancelled).toBe(true)
    expect(pulledBytes).toBeLessThanOrEqual(4 * MiB + 2 * MiB)
  })

  it('无 content-length、正文恰好 4 MiB + 1 字节 → external_unavailable', async () => {
    const body = okJson(4 * MiB + 1 - okJson().length)
    expect(new TextEncoder().encode(body).byteLength).toBe(4 * MiB + 1)
    const bytes = new TextEncoder().encode(body)
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        for (let i = 0; i < bytes.byteLength; i += 64 * 1024) ctrl.enqueue(bytes.subarray(i, i + 64 * 1024))
        ctrl.close()
      },
    })
    const { client } = makeClient(() => new Response(stream, { status: 200 }), 5_000)
    expectCode(await catchAsync(client.complete(REQ)), 'external_unavailable')
  })

  it('边界：正文恰好 4 MiB（不超过）→ 正常解析', async () => {
    const body = okJson(4 * MiB - okJson().length)
    expect(new TextEncoder().encode(body).byteLength).toBe(4 * MiB)
    const { client } = makeClient(() => new Response(body, { status: 200 }), 5_000)
    const r = await client.complete(REQ)
    expect(r.text).toBe('hello')
    expect(r.usage).toEqual({ inputTokens: 12, outputTokens: 3, cachedTokens: 0 })
  })
})

// ---------------------------------------------------------------- 非 2xx 取消正文

describe('审查回归 · 非 2xx 时取消响应正文', () => {
  it.each([
    [500, 'external_unavailable'],
    [503, 'external_unavailable'],
    [404, 'external_unavailable'],
    [429, 'rate_limited'],
    [400, 'invalid_input'],
    [422, 'invalid_input'],
  ])('HTTP %s → %s，响应流被 cancel，且不等正文读完', async (status, code) => {
    let cancelled = false
    let pulls = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulls += 1
        if (pulls === 1) {
          ctrl.enqueue(new TextEncoder().encode(`${BODY_MARKER} ${API_KEY}`))
          return
        }
        return never<void>() // 正文永不结束：若客户端去读它，就只能靠超时失败
      },
      cancel() {
        cancelled = true
      },
    })
    const { client } = makeClient(() => new Response(stream, { status }), 5_000)
    const started = Date.now()
    expectCode(await catchAsync(client.complete(REQ)), code)
    expect(Date.now() - started).toBeLessThan(2_000)
    await waitFor(() => cancelled)
    expect(cancelled).toBe(true)
  })
})

// ---------------------------------------------------------------- 泄露

describe('审查回归 · 错误不含 apiKey', () => {
  it('fetch 抛出的错误 message 带 apiKey、Bearer 头 → AppError 不透传', async () => {
    const { client } = makeClient(() => {
      throw new Error(`connect failed Authorization: Bearer ${API_KEY} ${BODY_MARKER}`)
    })
    expectCode(await catchAsync(client.complete(REQ)), 'external_unavailable')
  })

  it('200 但正文不是 JSON、且含 apiKey 与标记 → external_unavailable，不回显正文', async () => {
    const { client } = makeClient(() => new Response(`<html>${BODY_MARKER} ${API_KEY}</html>`, { status: 200 }))
    expectCode(await catchAsync(client.complete(REQ)), 'external_unavailable')
  })

  it('超时错误同样不含 apiKey', async () => {
    const { client } = makeClient(() => never<Response>(), TIMEOUT_MS)
    const err = await catchAsync(client.complete(REQ))
    expectCode(err, 'external_unavailable')
    expect(String((err as Error).stack ?? '')).not.toContain(API_KEY)
  })
})
