// 按提示词登记的正文渲染消息的模型传输（FU-C3-PUCK-D-GW-2A）。
// 模板是平台写的系统消息，不做变量替换；商户数据只作为 JSON 放进 user 消息（提示注入防护）。
import { AppError } from '@platform/core'
import type { LlmTransport, TransportCompletionRequest, TransportCompletionResult } from './types.ts'

/** 结构上等同 @platform/adapters 的 OpenAiCompatibleChatClient（ai-gateway 不依赖 adapters 包） */
export interface PromptChatClient {
  complete(req: {
    model: string
    messages: readonly { role: 'system' | 'user'; content: string }[]
    jsonSchema?: { name: string; schema: Record<string, unknown> }
    maxTokens?: number
    idempotencyKey?: string
  }): Promise<{ text: string; usage: { inputTokens: number; outputTokens: number; cachedTokens: number }; finishReason: string | null }>
}

export function createPromptTemplateTransport(deps: {
  client: PromptChatClient
  templateFor: (promptVersion: string) => Promise<string | null>
}): LlmTransport {
  return {
    async complete(req: TransportCompletionRequest): Promise<TransportCompletionResult> {
      const template = await deps.templateFor(req.promptVersion)
      if (typeof template !== 'string' || template === '') throw new AppError('precondition_failed', 'prompt template not found')
      const res = await deps.client.complete({
        model: req.endpoint.key,
        messages: [
          { role: 'system', content: template },
          { role: 'user', content: JSON.stringify(req.variables) },
        ],
        ...(req.outputSchema ? { jsonSchema: { name: 'output', schema: req.outputSchema } } : {}),
        ...(req.maxOutputTokens !== undefined ? { maxTokens: req.maxOutputTokens } : {}),
      })
      const usage = { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens, cachedTokens: res.usage.cachedTokens }
      if (!req.outputSchema) return { rawText: res.text, usage }
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(res.text)
      } catch {
        parsedJson = undefined
      }
      return { rawText: res.text, parsedJson, usage }
    },
  }
}

/**
 * OpenAI/LiteLLM 口径的 prompt_tokens 已包含缓存命中的 token；网关计价与落账的口径是“输入不含缓存”（输入价 × input + 缓存价 × cached）。
 * 不换算就会把缓存部分按输入全价再收一次。这里把输入换算成不含缓存：input = max(0, input - cached)。
 */
export function withExclusiveCachedUsage(transport: LlmTransport): LlmTransport {
  return {
    async complete(req) {
      const res = await transport.complete(req)
      const cached = Math.max(0, Math.min(res.usage.cachedTokens, res.usage.inputTokens))
      return { ...res, usage: { ...res.usage, inputTokens: res.usage.inputTokens - cached, cachedTokens: cached } }
    },
  }
}

/** 接 LiteLLM（OpenAI 兼容）时用这个入口：提示词渲染加用量口径换算。真实接通（2C）必须经它，不要直接用 createPromptTemplateTransport */
export function createLiteLlmTransport(deps: { client: PromptChatClient; templateFor: (promptVersion: string) => Promise<string | null> }): LlmTransport {
  return withExclusiveCachedUsage(createPromptTemplateTransport(deps))
}
