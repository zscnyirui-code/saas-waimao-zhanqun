// FU-C3-PUCK-D-GW-2A 安全审查后的回归测试 · ai-gateway 侧（用量口径换算）
// 由非实现方编写并锁定，实现者不得修改。
//
// 目标行为：OpenAI/LiteLLM 的 prompt_tokens 含缓存命中；网关计价口径是“输入不含缓存”
// （输入价 × inputTokens + 缓存价 × cachedTokens + 输出价 × outputTokens）。
// - withExclusiveCachedUsage(transport)：cached 先夹到 [0, 原 input]；input = 原 input − 夹后 cached；
//   cachedTokens = 夹后值；outputTokens 与其余字段不变；错误原样抛出。
// - createLiteLlmTransport({client, templateFor}) = withExclusiveCachedUsage(createPromptTemplateTransport(...))。
//
// 只用内存里的假客户端与假传输，不发网络请求，不是真实 LiteLLM 集成。
// 新导出用 `import * as` 取，缺失时每条用例各自失败。
//
// 测试作者的假设：
// - “其余字段不变”覆盖 rawText、parsedJson、units。
// - 包装器不得改写内层返回的 usage 对象：同一个 usage 对象被返回多次（重放）时，每次换算结果相同、只扣一次缓存。
// - 端到端成本以 gateway.ts 的公式计算期望值：tokenCostMicros(各项) 求和为 rawCostMicrosUsd，
//   applyMarkup(raw, 默认加价) 为 chargedMicrosUsd / costMicrosUsd / 钱包扣费额。

import { AppError, applyMarkup, tokenCostMicros } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { LlmTransport, ModelCallRecord, ModelEndpointDef, TransportCompletionRequest, TransportCompletionResult } from '../src/index.ts'
import * as gatewayModule from '../src/index.ts'
import { createEndpointsMap, createFakeTransport, createFakeWalletGate, makeGatewayContext } from './fixtures.ts'

// ---------------------------------------------------------------- 被测出口

interface ClientReq {
  model: string
  messages: readonly { role: 'system' | 'user'; content: string }[]
  jsonSchema?: { name: string; schema: Record<string, unknown> }
  maxTokens?: number
  idempotencyKey?: string
}
interface ClientRes {
  text: string
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number }
  finishReason: string | null
}
type TransportDeps = {
  client: { complete: (req: ClientReq) => Promise<ClientRes> }
  templateFor: (promptVersion: string) => Promise<string | null>
}

function exported<T>(name: string): T {
  const f = (gatewayModule as Record<string, unknown>)[name]
  if (typeof f !== 'function') throw new Error(`@platform/ai-gateway 未导出 ${name}`)
  return f as T
}
const wrap = (t: LlmTransport): LlmTransport => exported<(t: LlmTransport) => LlmTransport>('withExclusiveCachedUsage')(t)
const liteLlm = (d: TransportDeps): LlmTransport => exported<(d: TransportDeps) => LlmTransport>('createLiteLlmTransport')(d)
const promptTpl = (d: TransportDeps): LlmTransport => exported<(d: TransportDeps) => LlmTransport>('createPromptTemplateTransport')(d)

// ---------------------------------------------------------------- 夹具

const PV = 'site.patch@3'
const TEMPLATE = 'You are a site editor. Keep {{instruction}} literal.'

function endpoint(): ModelEndpointDef {
  const ep = createEndpointsMap().get('qwen_intl_sg')
  if (!ep) throw new Error('fixture endpoint missing')
  return ep
}

function makeReq(overrides: Partial<TransportCompletionRequest> = {}): TransportCompletionRequest {
  return {
    endpoint: endpoint(),
    virtualKeyId: 'vk-001',
    taskKey: 'site.patch',
    promptVersion: PV,
    variables: { title: 'Ball valves', instruction: 'shorter' },
    attempt: 1,
    ...overrides,
  }
}

function fakeClient(handler: (req: ClientReq, index: number) => Promise<ClientRes> | ClientRes): {
  client: { complete: (req: ClientReq) => Promise<ClientRes> }
  calls: ClientReq[]
} {
  const calls: ClientReq[] = []
  return {
    calls,
    client: {
      async complete(req) {
        calls.push(req)
        return handler(req, calls.length)
      },
    },
  }
}

const templates = async (v: string): Promise<string | null> => (v === PV ? TEMPLATE : null)

function innerReturning(result: TransportCompletionResult): { transport: LlmTransport; calls: TransportCompletionRequest[] } {
  return createFakeTransport(async () => result)
}

async function catchAsync(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error('期望拒绝，但成功返回')
}

// ---------------------------------------------------------------- withExclusiveCachedUsage

describe('withExclusiveCachedUsage · 换算', () => {
  it('10000 输入含 9000 缓存 → input 1000、cached 9000，output 不变', async () => {
    const { transport } = innerReturning({ rawText: 'x', usage: { inputTokens: 10_000, outputTokens: 100, cachedTokens: 9_000 } })
    const r = await wrap(transport).complete(makeReq())
    expect(r.usage).toEqual({ inputTokens: 1_000, outputTokens: 100, cachedTokens: 9_000 })
  })

  it.each([
    ['无缓存', { inputTokens: 500, outputTokens: 7, cachedTokens: 0 }, { inputTokens: 500, outputTokens: 7, cachedTokens: 0 }],
    ['全部命中', { inputTokens: 500, outputTokens: 7, cachedTokens: 500 }, { inputTokens: 0, outputTokens: 7, cachedTokens: 500 }],
    ['cached 大于 input → 夹到 input', { inputTokens: 300, outputTokens: 7, cachedTokens: 900 }, { inputTokens: 0, outputTokens: 7, cachedTokens: 300 }],
    ['cached 为负 → 夹到 0', { inputTokens: 300, outputTokens: 7, cachedTokens: -50 }, { inputTokens: 300, outputTokens: 7, cachedTokens: 0 }],
    ['input 为 0', { inputTokens: 0, outputTokens: 7, cachedTokens: 5 }, { inputTokens: 0, outputTokens: 7, cachedTokens: 0 }],
  ])('%s', async (_label, inUsage, outUsage) => {
    const { transport } = innerReturning({ rawText: 'x', usage: inUsage })
    const r = await wrap(transport).complete(makeReq())
    expect(r.usage).toEqual(outUsage)
    expect(r.usage.inputTokens).toBeGreaterThanOrEqual(0)
    expect(r.usage.cachedTokens).toBeGreaterThanOrEqual(0)
  })

  it('rawText、parsedJson、units 原样保留', async () => {
    const { transport } = innerReturning({
      rawText: '{"a":1}',
      parsedJson: { a: 1 },
      usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 40, units: 3 },
    })
    const r = await wrap(transport).complete(makeReq())
    expect(r.rawText).toBe('{"a":1}')
    expect(r.parsedJson).toEqual({ a: 1 })
    expect(r.usage).toEqual({ inputTokens: 60, outputTokens: 20, cachedTokens: 40, units: 3 })
  })

  it('请求原样转给内层传输，只调一次', async () => {
    const { transport, calls } = innerReturning({ rawText: 'x', usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 } })
    const req = makeReq({ attempt: 2, maxOutputTokens: 64 })
    await wrap(transport).complete(req)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual(req)
  })

  it('重放：内层多次返回同一个 usage 对象，每次结果相同（缓存只扣一次，不改写内层对象）', async () => {
    const shared = { inputTokens: 10_000, outputTokens: 100, cachedTokens: 9_000 }
    const sharedResult: TransportCompletionResult = { rawText: 'x', usage: shared }
    const { transport } = innerReturning(sharedResult)
    const w = wrap(transport)
    const r1 = await w.complete(makeReq())
    const r2 = await w.complete(makeReq())
    const r3 = await w.complete(makeReq())
    for (const r of [r1, r2, r3]) expect(r.usage).toEqual({ inputTokens: 1_000, outputTokens: 100, cachedTokens: 9_000 })
    expect(shared).toEqual({ inputTokens: 10_000, outputTokens: 100, cachedTokens: 9_000 })
    expect(sharedResult.usage).toBe(shared)
  })

  it.each([
    ['AppError(rate_limited)', new AppError('rate_limited', 'busy')],
    ['AppError(external_unavailable)', new AppError('external_unavailable', 'down')],
    ['TypeError', new TypeError('boom')],
  ])('内层抛 %s → 同一个对象原样抛出', async (_label, thrown) => {
    const { transport } = createFakeTransport(async () => {
      throw thrown
    })
    expect(await catchAsync(wrap(transport).complete(makeReq()))).toBe(thrown)
  })
})

// ---------------------------------------------------------------- createLiteLlmTransport

describe('createLiteLlmTransport · 等于 withExclusiveCachedUsage(createPromptTemplateTransport)', () => {
  const schema = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] }

  it('消息、model、jsonSchema、maxTokens 与 createPromptTemplateTransport 完全相同', async () => {
    const a = fakeClient(() => ({ text: '{"title":"t"}', usage: { inputTokens: 10, outputTokens: 1, cachedTokens: 4 }, finishReason: 'stop' }))
    const b = fakeClient(() => ({ text: '{"title":"t"}', usage: { inputTokens: 10, outputTokens: 1, cachedTokens: 4 }, finishReason: 'stop' }))
    const req = makeReq({ outputSchema: schema, maxOutputTokens: 321 })
    await liteLlm({ client: a.client, templateFor: templates }).complete(req)
    await promptTpl({ client: b.client, templateFor: templates }).complete(req)
    expect(a.calls).toHaveLength(1)
    expect(a.calls).toEqual(b.calls)
    expect(a.calls[0]?.model).toBe('qwen_intl_sg')
    expect(a.calls[0]?.messages).toEqual([
      { role: 'system', content: TEMPLATE },
      { role: 'user', content: JSON.stringify(req.variables) },
    ])
    expect(a.calls[0]?.jsonSchema).toEqual({ name: 'output', schema })
    expect(a.calls[0]?.maxTokens).toBe(321)
  })

  it('用量已换算：prompt 10000 / cached 9000 / completion 100 → 1000 / 9000 / 100；parsedJson 照常', async () => {
    const { client } = fakeClient(() => ({
      text: '{"title":"t"}',
      usage: { inputTokens: 10_000, outputTokens: 100, cachedTokens: 9_000 },
      finishReason: 'stop',
    }))
    const r = await liteLlm({ client, templateFor: templates }).complete(makeReq({ outputSchema: schema }))
    expect(r.usage).toEqual({ inputTokens: 1_000, outputTokens: 100, cachedTokens: 9_000 })
    expect(r.rawText).toBe('{"title":"t"}')
    expect(r.parsedJson).toEqual({ title: 't' })
  })

  it('没有 outputSchema 时不带 parsedJson', async () => {
    const { client } = fakeClient(() => ({ text: '{"a":1}', usage: { inputTokens: 5, outputTokens: 1, cachedTokens: 2 }, finishReason: 'stop' }))
    const r = await liteLlm({ client, templateFor: templates }).complete(makeReq())
    expect(Object.hasOwn(r, 'parsedJson') && r.parsedJson !== undefined).toBe(false)
    expect(r.usage).toEqual({ inputTokens: 3, outputTokens: 1, cachedTokens: 2 })
  })

  it('模板缺失 → precondition_failed，不调客户端', async () => {
    const { client, calls } = fakeClient(() => ({ text: 'x', usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, finishReason: 'stop' }))
    const err = await catchAsync(liteLlm({ client, templateFor: templates }).complete(makeReq({ promptVersion: 'missing@1' })))
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('precondition_failed')
    expect(calls).toHaveLength(0)
  })

  it('客户端错误原样抛出', async () => {
    const thrown = new AppError('external_unavailable', 'down')
    const { client } = fakeClient(() => {
      throw thrown
    })
    expect(await catchAsync(liteLlm({ client, templateFor: templates }).complete(makeReq()))).toBe(thrown)
  })
})

// ---------------------------------------------------------------- 端到端计价

describe('端到端：createLiteLlmTransport 接进 createModelGateway，按“输入不含缓存”计价', () => {
  const schema = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false }

  function expectedRaw(ep: ModelEndpointDef, input: number, cached: number, output: number): number {
    return (
      tokenCostMicros(input, ep.inputPricePerMillionMicros) +
      tokenCostMicros(output, ep.outputPricePerMillionMicros) +
      tokenCostMicros(cached, ep.cachedPricePerMillionMicros)
    )
  }

  it('单次调用：成本 = 输入价×1000 + 缓存价×9000 + 输出价×100（不是 10000 全价）', async () => {
    const ep = endpoint()
    const { client } = fakeClient(() => ({
      text: '{"title":"ok"}',
      usage: { inputTokens: 10_000, outputTokens: 100, cachedTokens: 9_000 },
      finishReason: 'stop',
    }))
    const wallet = createFakeWalletGate(10_000_000)
    const records: ModelCallRecord[] = []
    const gateway = gatewayModule.createModelGateway(
      makeGatewayContext({ transport: liteLlm({ client, templateFor: templates }), promptVersionForTask: () => PV, walletGate: wallet.gate, records }),
    )
    const res = await gateway.invoke<{ title: string }>({
      taskKey: 'site.patch',
      dataLevel: 'INTERNAL',
      modality: 'TEXT',
      variables: { title: 'x' },
      outputSchema: schema,
      initiator: { kind: 'MEMBER', country: 'SG' },
      idempotencyKey: 'review-e2e-001',
    })
    const raw = expectedRaw(ep, 1_000, 9_000, 100)
    // qwen_intl_sg 价目：1.5 / 0.3 / 6.0 USD 每百万 → 1500 + 2700 + 600 微美元
    expect(raw).toBe(4_800)
    const wrongFullPrice = expectedRaw(ep, 10_000, 9_000, 100)
    expect(wrongFullPrice).not.toBe(raw)

    expect(res.usage).toEqual({ inputTokens: 1_000, outputTokens: 100, cachedTokens: 9_000 })
    expect(records).toHaveLength(1)
    expect(records[0]?.rawCostMicrosUsd).toBe(raw)
    expect(records[0]?.chargedMicrosUsd).toBe(applyMarkup(raw))
    expect(res.costMicrosUsd).toBe(applyMarkup(raw))
    expect(wallet.charges).toEqual([{ taskKey: 'site.patch', costMicrosUsd: applyMarkup(raw), idempotencyKey: 'review-e2e-001' }])
  })

  it('结构化重试两次：两次用量各自换算后累加，缓存不会被重复按输入价计', async () => {
    const ep = endpoint()
    const { client, calls } = fakeClient((_req, i) => ({
      text: i === 1 ? 'not json' : '{"title":"ok"}',
      usage: { inputTokens: 10_000, outputTokens: 100, cachedTokens: 9_000 },
      finishReason: 'stop',
    }))
    const wallet = createFakeWalletGate(10_000_000)
    const records: ModelCallRecord[] = []
    const gateway = gatewayModule.createModelGateway(
      makeGatewayContext({ transport: liteLlm({ client, templateFor: templates }), promptVersionForTask: () => PV, walletGate: wallet.gate, records }),
    )
    const res = await gateway.invoke<{ title: string }>({
      taskKey: 'site.patch',
      dataLevel: 'INTERNAL',
      modality: 'TEXT',
      variables: { title: 'x' },
      outputSchema: schema,
      initiator: { kind: 'MEMBER', country: 'SG' },
      idempotencyKey: 'review-e2e-002',
    })
    expect(calls).toHaveLength(2)
    expect(res.usage).toEqual({ inputTokens: 2_000, outputTokens: 200, cachedTokens: 18_000 })
    const raw = expectedRaw(ep, 2_000, 18_000, 200)
    expect(records[0]?.rawCostMicrosUsd).toBe(raw)
    expect(wallet.charges).toHaveLength(1)
    expect(wallet.charges[0]?.costMicrosUsd).toBe(applyMarkup(raw))
  })

  it('对照：未包装的 createPromptTemplateTransport 会按 10000 全价计（说明包装是必需的）', async () => {
    const ep = endpoint()
    const { client } = fakeClient(() => ({
      text: '{"title":"ok"}',
      usage: { inputTokens: 10_000, outputTokens: 100, cachedTokens: 9_000 },
      finishReason: 'stop',
    }))
    const records: ModelCallRecord[] = []
    const gateway = gatewayModule.createModelGateway(
      makeGatewayContext({ transport: promptTpl({ client, templateFor: templates }), promptVersionForTask: () => PV, records }),
    )
    await gateway.invoke({
      taskKey: 'site.patch',
      dataLevel: 'INTERNAL',
      modality: 'TEXT',
      variables: { title: 'x' },
      outputSchema: schema,
      initiator: { kind: 'MEMBER', country: 'SG' },
      idempotencyKey: 'review-e2e-003',
    })
    expect(records[0]?.rawCostMicrosUsd).toBe(expectedRaw(ep, 10_000, 9_000, 100))
    expect(records[0]?.rawCostMicrosUsd).toBeGreaterThan(expectedRaw(ep, 1_000, 9_000, 100))
  })
})
