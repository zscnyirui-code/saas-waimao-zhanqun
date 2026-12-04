# FU-C3-PUCK-D-GW-2A：OpenAI 兼容聊天补全客户端与提示词传输（2026-12-04）

依据：`docs/engineering/FU-C3-PUCK-D-GW-SPEC.md` §5、§10 G-5；CLAUDE.md 原则 6（外部系统经 `packages/adapters`）、“产品模型调用只走 ai-gateway”。本任务只写客户端与传输，用注入的假 `fetch` 测；不接真实 LiteLLM，不读环境变量，不改 `getModelGateway`（仍返回 null，接通在 2C）。

## A. `packages/adapters/src/openai-compatible-chat.ts`（从 `@platform/adapters` 导出）

```ts
createOpenAiCompatibleChatClient(opts: {
  baseUrl: string
  apiKey: string
  fetch: typeof fetch
  timeoutMs?: number            // 默认 60000，必须是 1..600000 的整数
  allowInsecureLocal?: boolean  // 为 true 时另许 http://127.0.0.1、http://localhost（可带端口）
}): OpenAiCompatibleChatClient

interface OpenAiCompatibleChatClient {
  complete(req: {
    model: string
    messages: readonly { role: 'system' | 'user'; content: string }[]
    jsonSchema?: { name: string; schema: Record<string, unknown> }
    maxTokens?: number
    idempotencyKey?: string
  }): Promise<{ text: string; usage: { inputTokens: number; outputTokens: number; cachedTokens: number }; finishReason: string | null }>
}
```

创建时校验（不合格抛 `AppError('invalid_input')`，消息不含 `apiKey`）：

- `baseUrl` 能被 `new URL` 解析；协议 `https:`，或 `allowInsecureLocal` 为 true 且主机是 `127.0.0.1`/`localhost` 的 `http:`；不许带用户名口令、查询串、片段。
- `apiKey` 是非空字符串（去首尾空白后）；`timeoutMs` 合法；`fetch` 是函数。

请求：

- `POST <baseUrl 去掉末尾斜杠>/v1/chat/completions`，只调一次 `fetch`（不在客户端里重试，重试由网关管）。
- 请求头：`Authorization: Bearer <apiKey>`、`Content-Type: application/json`；有 `idempotencyKey` 时加 `Idempotency-Key`。
- 请求体 JSON：`{ model, messages, stream: false }`，有 `maxTokens` 时加 `max_tokens`，有 `jsonSchema` 时加 `response_format: { type: 'json_schema', json_schema: { name, schema, strict: true } }`。
- `model` 非空、`messages` 至少一条且每条 `content` 是字符串，否则 `invalid_input`，不发请求。
- 超时用 `AbortController`：到时 abort，抛 `AppError('external_unavailable')`。

响应与错误（任何错误的 `message` 和 `details` 都不含 `apiKey`、请求头、响应正文原文）：

| 情况 | 抛出 |
|---|---|
| `fetch` 本身抛错（网络错误） | `external_unavailable` |
| HTTP 429 | `rate_limited` |
| HTTP 400、422 | `invalid_input` |
| HTTP 401、403 | `external_unavailable`（密钥问题不暴露给商户） |
| 其他非 2xx | `external_unavailable` |
| 2xx 但正文不是 JSON | `external_unavailable` |
| `choices[0].message.content` 不是字符串 | `external_unavailable` |
| `usage.prompt_tokens`、`usage.completion_tokens` 缺失或不是非负整数 | `external_unavailable`（没有用量不能交付，见 GW 审查 C3） |

成功：`text` 为 `choices[0].message.content`；`usage.inputTokens = prompt_tokens`、`outputTokens = completion_tokens`、`cachedTokens = usage.prompt_tokens_details.cached_tokens`（缺失或不合法为 0，且不大于 inputTokens 时才采用，否则 0）；`finishReason` 为 `choices[0].finish_reason`（字符串）否则 `null`。

## B. `packages/ai-gateway/src/prompt-transport.ts`（从 `@platform/ai-gateway` 导出）

```ts
createPromptTemplateTransport(deps: {
  client: { complete: OpenAiCompatibleChatClient['complete'] }   // 结构类型，ai-gateway 不依赖 adapters 包
  templateFor: (promptVersion: string) => Promise<string | null>  // promptVersion 形如 "site.patch@3"
}): LlmTransport
```

`complete(req: TransportCompletionRequest)`：

1. `templateFor(req.promptVersion)` 为 null 或空串：抛 `AppError('precondition_failed')`，不调客户端。
2. 消息恰好两条：`{ role: 'system', content: template }`、`{ role: 'user', content: JSON.stringify(req.variables) }`。商户数据只在 user 消息里作为 JSON 数据，模板不做任何变量替换（提示注入防护：模板里出现 `{{instruction}}` 之类也原样保留）。
3. `model` 为 `req.endpoint.key`（LiteLLM 里的模型别名等于端点键，GW 规格假设 A-2）。
4. 有 `req.outputSchema` 时传 `jsonSchema: { name: 'output', schema: req.outputSchema }`；有 `req.maxOutputTokens` 时传 `maxTokens`。
5. 不传 `idempotencyKey`（传输请求里没有调用幂等键；去重由网关与落账负责）。
6. 返回 `{ rawText: text, parsedJson, usage }`：有 `outputSchema` 时 `parsedJson` 为 `JSON.parse(text)` 的结果，解析失败时为 `undefined`（不抛，交给网关按不合格输出重试）；没有 `outputSchema` 时不带 `parsedJson`。`usage` 原样带回客户端的三项。
7. 客户端抛的错误原样抛出。
