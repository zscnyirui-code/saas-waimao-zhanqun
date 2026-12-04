// OpenAI 兼容的聊天补全客户端（FU-C3-PUCK-D-GW-2A）：给自托管 LiteLLM 用。fetch 由调用方注入，不读环境变量。
// 只调一次 fetch（重试由模型网关管）；任何错误都不带密钥、请求头或响应正文原文。
import { AppError } from '@platform/core'

export interface ChatMessage {
  readonly role: 'system' | 'user'
  readonly content: string
}

export interface ChatCompletionRequest {
  readonly model: string
  readonly messages: readonly ChatMessage[]
  readonly jsonSchema?: { readonly name: string; readonly schema: Record<string, unknown> }
  readonly maxTokens?: number
  readonly idempotencyKey?: string
}

export interface ChatCompletionResult {
  readonly text: string
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly cachedTokens: number }
  readonly finishReason: string | null
}

export interface OpenAiCompatibleChatClient {
  complete(req: ChatCompletionRequest): Promise<ChatCompletionResult>
}

export interface OpenAiCompatibleChatOptions {
  readonly baseUrl: string
  readonly apiKey: string
  readonly fetch: typeof fetch
  readonly timeoutMs?: number
  readonly allowInsecureLocal?: boolean
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])
/** 响应正文上限：聊天补全的正常响应远小于此，超过即按上游异常处理，防止灌入超大正文耗尽内存 */
export const MAX_CHAT_RESPONSE_BYTES = 4 * 1024 * 1024
const TIMEOUT = Symbol('timeout')

/** 读响应正文并限制字节数；超限取消读取 */
async function readCapped(res: Response): Promise<string> {
  const len = Number(res.headers?.get?.('content-length') ?? Number.NaN)
  if (Number.isFinite(len) && len > MAX_CHAT_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error('response too large')
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text()
    if (text.length > MAX_CHAT_RESPONSE_BYTES) throw new Error('response too large')
    return text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_CHAT_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new Error('response too large')
    }
    chunks.push(value)
  }
  const all = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    all.set(c, off)
    off += c.byteLength
  }
  return new TextDecoder().decode(all)
}
const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

function invalid(message: string): never {
  throw new AppError('invalid_input', message)
}
function unavailable(message = '模型服务暂时不可用'): never {
  throw new AppError('external_unavailable', message)
}

export function createOpenAiCompatibleChatClient(opts: OpenAiCompatibleChatOptions): OpenAiCompatibleChatClient {
  let url: URL
  try {
    url = new URL(String(opts?.baseUrl ?? ''))
  } catch {
    return invalid('baseUrl is not a valid URL')
  }
  const localHttp = url.protocol === 'http:' && opts.allowInsecureLocal === true && LOCAL_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !localHttp) invalid('baseUrl must use https')
  if (url.username || url.password) invalid('baseUrl must not contain credentials')
  if (url.search || url.hash) invalid('baseUrl must not contain a query or fragment')
  if (typeof opts.apiKey !== 'string' || opts.apiKey.trim() === '') invalid('apiKey is required')
  if (typeof opts.fetch !== 'function') invalid('fetch is required')
  const timeoutMs = opts.timeoutMs ?? 60_000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) invalid('timeoutMs must be an integer between 1 and 600000')

  const endpoint = `${url.origin}${url.pathname.replace(/\/+$/, '')}/v1/chat/completions`
  const apiKey = opts.apiKey.trim()
  const doFetch = opts.fetch

  return {
    async complete(req) {
      if (typeof req?.model !== 'string' || req.model.trim() === '') invalid('model is required')
      if (!Array.isArray(req.messages) || req.messages.length === 0) invalid('messages must not be empty')
      for (const m of req.messages) {
        if (!m || (m.role !== 'system' && m.role !== 'user') || typeof m.content !== 'string') invalid('each message needs a role and string content')
      }
      const body: Record<string, unknown> = { model: req.model, messages: req.messages.map((m) => ({ role: m.role, content: m.content })), stream: false }
      if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens
      if (req.jsonSchema)
        body.response_format = { type: 'json_schema', json_schema: { name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: true } }
      const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
      if (req.idempotencyKey !== undefined) headers['Idempotency-Key'] = req.idempotencyKey

      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, timeoutMs)
      // 注入的 fetch 不理会 signal 时也要按时返回：与超时信号竞速
      const timeoutRace = new Promise<typeof TIMEOUT>((resolve) => controller.signal.addEventListener('abort', () => resolve(TIMEOUT), { once: true }))
      let res: Response
      let raw: string
      try {
        try {
          // 不跟随重定向：请求体是商户数据，不许被转发到别的地址
          const r = await Promise.race([
            doFetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal, redirect: 'error' }),
            timeoutRace,
          ])
          if (r === TIMEOUT) return unavailable('模型服务响应超时')
          res = r
        } catch {
          return unavailable(timedOut ? '模型服务响应超时' : '模型服务连接失败')
        }
        const discard = (): void => {
          void res.body?.cancel().catch(() => undefined)
        }
        if (res.status === 429) {
          discard()
          throw new AppError('rate_limited', '模型服务繁忙，请稍后再试')
        }
        if (res.status === 400 || res.status === 422) {
          discard()
          invalid('模型服务拒绝了请求参数')
        }
        if (res.status < 200 || res.status >= 300) {
          discard()
          unavailable()
        }
        try {
          const r = await Promise.race([readCapped(res), timeoutRace])
          if (r === TIMEOUT) return unavailable('模型服务响应超时')
          raw = r
        } catch {
          return unavailable(timedOut ? '模型服务响应超时' : '模型服务连接失败')
        }
      } finally {
        clearTimeout(timer)
      }
      let json: unknown
      try {
        json = JSON.parse(raw)
      } catch {
        return unavailable('模型服务返回的不是 JSON')
      }
      const o = (json ?? {}) as { choices?: unknown; usage?: unknown }
      const choice = Array.isArray(o.choices) ? (o.choices[0] as { message?: { content?: unknown }; finish_reason?: unknown } | undefined) : undefined
      const text = choice?.message?.content
      if (typeof text !== 'string') unavailable('模型服务返回缺少内容')
      const usage = (o.usage ?? null) as { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } } | null
      if (!usage || !isNonNegInt(usage.prompt_tokens) || !isNonNegInt(usage.completion_tokens)) unavailable('模型服务没有回报用量')
      const inputTokens = usage.prompt_tokens as number
      const cachedRaw = usage.prompt_tokens_details?.cached_tokens
      const cachedTokens = isNonNegInt(cachedRaw) && cachedRaw <= inputTokens ? cachedRaw : 0
      return {
        text: text as string,
        usage: { inputTokens, outputTokens: usage.completion_tokens as number, cachedTokens },
        finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
      }
    },
  }
}
